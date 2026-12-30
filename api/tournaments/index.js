const crypto = require("crypto");
const { getContainer, readItemOrNull } = require("../shared/cosmos");
const { getRoleFromHeaders, sendJson, getCorsHeaders } = require("../shared/auth");

function slugify(text) {
  return String(text || "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

function isStaffOrOwner(role) {
  return role === "owner" || role === "staff";
}

function buildRoundRobinMatches(parlorId, tournamentId, players, bestOf) {
  const matches = [];
  let round = 1;
  for (let i = 0; i < players.length; i++) {
    for (let j = i + 1; j < players.length; j++) {
      matches.push({
        id: `m-${crypto.randomUUID().slice(0, 8)}`,
        parlorId,
        tournamentId,
        round: round++,
        playerA: players[i],
        playerB: players[j],
        bestOf,
        framesA: 0,
        framesB: 0,
        frameDiff: 0,
        winner: null,
        status: "PENDING",
        updatedAt: null
      });
    }
  }
  return matches;
}

function computeStandings(players, matches) {
  const table = new Map();
  for (const p of players) {
    table.set(p, { player: p, played: 0, wins: 0, losses: 0, framesFor: 0, framesAgainst: 0, frameDiff: 0, points: 0 });
  }
  for (const m of matches) {
    if (m.status !== "COMPLETED" || !table.has(m.playerA) || !table.has(m.playerB)) continue;
    const a = table.get(m.playerA);
    const b = table.get(m.playerB);
    a.played += 1; b.played += 1;
    a.framesFor += Number(m.framesA || 0); a.framesAgainst += Number(m.framesB || 0);
    b.framesFor += Number(m.framesB || 0); b.framesAgainst += Number(m.framesA || 0);
    a.frameDiff = a.framesFor - a.framesAgainst;
    b.frameDiff = b.framesFor - b.framesAgainst;

    if (m.winner === m.playerA) {
      a.wins += 1; a.points += 2;
      b.losses += 1;
    } else if (m.winner === m.playerB) {
      b.wins += 1; b.points += 2;
      a.losses += 1;
    }
  }
  return Array.from(table.values()).sort(
    (x, y) => y.points - x.points || y.wins - x.wins || y.frameDiff - x.frameDiff
  );
}

module.exports = async function (context, req) {
  const cors = getCorsHeaders(req);
  if (req.method === "OPTIONS") {
    context.res = { status: 204, headers: cors };
    return;
  }

  const body = req.body || {};
  const action = String(req.query.action || body.action || "").toLowerCase();
  const parlorId = slugify(req.query.parlorId || body.parlorId || "");

  if (!parlorId) {
    sendJson(context, 400, { error: "Missing parlorId" }, cors);
    return;
  }

  try {
    const parlor = await readItemOrNull("parlors", parlorId, parlorId);
    if (!parlor) { sendJson(context, 404, { error: "Parlor not found" }, cors); return; }

    if (!parlor.features?.tournamentsEnabled) {
      sendJson(context, 403, { error: "Tournament Mode is not enabled for this parlor" }, cors);
      return;
    }

    const role = getRoleFromHeaders(req, parlor);

    // 1. List tournaments & matches
    if (req.method === "GET" && action === "list") {
      const [tRes, mRes] = await Promise.all([
        getContainer("tournaments").items.query(
          { query: "SELECT * FROM c WHERE c.parlorId = @pid", parameters: [{ name: "@pid", value: parlorId }] },
          { partitionKey: parlorId }
        ).fetchAll(),
        getContainer("matches").items.query(
          { query: "SELECT * FROM c WHERE c.parlorId = @pid", parameters: [{ name: "@pid", value: parlorId }] },
          { partitionKey: parlorId }
        ).fetchAll()
      ]);

      const tournaments = (tRes.resources || []).map(t => {
        const tMatches = (mRes.resources || []).filter(m => m.tournamentId === t.id);
        return {
          ...t,
          matches: tMatches,
          standings: computeStandings(t.players || [], tMatches)
        };
      });

      sendJson(context, 200, { tournaments }, cors);
      return;
    }

    // Staff/Owner actions below
    if (!isStaffOrOwner(role)) {
      sendJson(context, 403, { error: "Staff or Owner PIN required" }, cors);
      return;
    }

    // 2. Create tournament
    if (req.method === "POST" && action === "create") {
      const name = String(body.name || "").trim();
      const format = body.format === "knockout" ? "knockout" : "round_robin";
      const bestOf = [1, 3, 5].includes(Number(body.bestOf)) ? Number(body.bestOf) : 1;
      const players = Array.isArray(body.players)
        ? body.players.map(p => String(p || "").trim()).filter(Boolean)
        : [];

      if (!name || players.length < 2) {
        sendJson(context, 400, { error: "Tournament name and at least 2 players are required" }, cors);
        return;
      }

      const entryFee = Math.max(0, Number(body.entryFee || 0));
      const topUpPool = Math.max(0, Number(body.topUpPool || 0));
      const prizePool = entryFee * players.length + topUpPool;

      const tournament = {
        id: `trn-${crypto.randomUUID().slice(0, 8)}`,
        parlorId,
        name,
        format,
        bestOf,
        players,
        entryFee,
        topUpPool,
        prizePool,
        status: "ACTIVE",
        createdAt: new Date().toISOString()
      };

      await getContainer("tournaments").items.create(tournament);

      const matches = format === "round_robin"
        ? buildRoundRobinMatches(parlorId, tournament.id, players, bestOf)
        : [];

      for (const m of matches) {
        await getContainer("matches").items.create(m);
      }

      sendJson(context, 201, { tournament: { ...tournament, matches, standings: computeStandings(players, matches) } }, cors);
      return;
    }

    // 3. Log match result
    if (req.method === "POST" && action === "log_result") {
      const matchId = String(body.matchId || "").trim();
      const framesA = Math.max(0, Number(body.framesA || 0));
      const framesB = Math.max(0, Number(body.framesB || 0));

      const match = await readItemOrNull("matches", matchId, parlorId);
      if (!match) { sendJson(context, 404, { error: "Match not found" }, cors); return; }
      if (framesA === framesB) {
        sendJson(context, 400, { error: "Frames cannot be tied; enter a winner" }, cors);
        return;
      }

      const winner = framesA > framesB ? match.playerA : match.playerB;
      const updated = {
        ...match,
        framesA,
        framesB,
        frameDiff: framesA - framesB,
        winner,
        status: "COMPLETED",
        updatedAt: new Date().toISOString()
      };
      await getContainer("matches").items.upsert(updated);
      sendJson(context, 200, { match: updated }, cors);
      return;
    }

    sendJson(context, 400, { error: "Unknown action: " + action }, cors);
  } catch (err) {
    sendJson(context, 500, { error: err.message || String(err) }, cors);
  }
};
