const crypto = require("crypto");
const { getContainer, readItemOrNull } = require("../shared/cosmos");
const { getRoleFromHeaders, sendJson, getCorsHeaders } = require("../shared/auth");
const { calcTableFee, calcAddonsTotal } = require("../shared/billing");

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
    if (!parlor) {
      sendJson(context, 404, { error: "Parlor not found" }, cors);
      return;
    }

    const role = getRoleFromHeaders(req, parlor);

    // 1. List sessions (players only see non-paid; staff/owner see full history)
    if (req.method === "GET" && action === "list") {
      const queryText = isStaffOrOwner(role)
        ? "SELECT * FROM c WHERE c.parlorId = @pid"
        : "SELECT * FROM c WHERE c.parlorId = @pid AND c.status != 'CLOSED_PAID'";

      const [sessRes, itemsRes] = await Promise.all([
        getContainer("sessions").items.query(
          { query: queryText, parameters: [{ name: "@pid", value: parlorId }] },
          { partitionKey: parlorId }
        ).fetchAll(),
        getContainer("session_items").items.query(
          { query: "SELECT * FROM c WHERE c.parlorId = @pid", parameters: [{ name: "@pid", value: parlorId }] },
          { partitionKey: parlorId }
        ).fetchAll()
      ]);

      const sessions = (sessRes.resources || []).sort(
        (a, b) => new Date(b.requestedAt) - new Date(a.requestedAt)
      );

      sendJson(context, 200, {
        role,
        sessions,
        sessionItems: itemsRes.resources || []
      }, cors);
      return;
    }

    // 2. Start a session (player if qrSelfStartEnabled, or staff/owner anytime)
    if (req.method === "POST" && action === "start") {
      const selfStartAllowed = parlor.features?.qrSelfStartEnabled !== false;
      if (!selfStartAllowed && !isStaffOrOwner(role)) {
        sendJson(context, 403, { error: "Counter approval required to start a session" }, cors);
        return;
      }

      const tableId = String(body.tableId || "").trim();
      if (!tableId) {
        sendJson(context, 400, { error: "Missing tableId" }, cors);
        return;
      }

      const table = await readItemOrNull("tables", tableId, parlorId);
      if (!table || table.active === false) {
        sendJson(context, 404, { error: "Table not found or inactive" }, cors);
        return;
      }

      const zone = table.zoneId ? await readItemOrNull("zones", table.zoneId, parlorId) : null;
      const nowIso = new Date().toISOString();
      const startedByCounter = isStaffOrOwner(role) && body.directStart === true;

      const doc = {
        id: `ses-${crypto.randomUUID().slice(0, 10)}`,
        parlorId,
        tableId: table.id,
        tableLabel: table.name,
        zoneId: table.zoneId,
        zoneName: zone?.name || "Floor",
        gameType: table.gameType,
        appliedHourlyRate: Number(table.hourlyRate || 0),
        minMinutes: Number(table.minMinutes ?? 0),
        status: startedByCounter ? "ACTIVE" : "PENDING_OWNER_START",
        requestedAt: nowIso,
        startedAt: startedByCounter ? nowIso : null,
        endRequestedAt: null,
        endedAt: null,
        tableFee: 0,
        addonFee: 0,
        totalFee: 0
      };

      await getContainer("sessions").items.create(doc);
      sendJson(context, 200, { session: doc }, cors);
      return;
    }

    // 3. Player requests end (freezes clock if freezeOnEndRequest is enabled)
    if (req.method === "POST" && action === "request_end") {
      const id = String(body.id || "").trim();
      const existing = await readItemOrNull("sessions", id, parlorId);
      if (!existing) { sendJson(context, 404, { error: "Session not found" }, cors); return; }
      if (existing.status !== "ACTIVE") {
        sendJson(context, 400, { error: "Session is not active" }, cors);
        return;
      }

      const freeze = parlor.features?.freezeOnEndRequest !== false;
      const updated = {
        ...existing,
        status: "END_REQUESTED",
        endRequestedAt: freeze ? new Date().toISOString() : null
      };
      await getContainer("sessions").items.upsert(updated);
      sendJson(context, 200, { session: updated }, cors);
      return;
    }

    // --- STAFF OR OWNER ACTIONS BELOW ---
    if (!isStaffOrOwner(role)) {
      sendJson(context, 403, { error: "Staff or Owner PIN required" }, cors);
      return;
    }

    // 4. Approve pending start
    if (req.method === "POST" && action === "approve") {
      const id = String(body.id || "").trim();
      const existing = await readItemOrNull("sessions", id, parlorId);
      if (!existing) { sendJson(context, 404, { error: "Session not found" }, cors); return; }
      if (existing.status !== "PENDING_OWNER_START") {
        sendJson(context, 400, { error: "Session is not pending start" }, cors);
        return;
      }

      const updated = { ...existing, status: "ACTIVE", startedAt: new Date().toISOString() };
      await getContainer("sessions").items.upsert(updated);
      sendJson(context, 200, { session: updated }, cors);
      return;
    }

    // 5. Add canteen/menu item (only if addonsEnabled)
    if (req.method === "POST" && action === "add_item") {
      if (!parlor.features?.addonsEnabled) {
        sendJson(context, 400, { error: "Add-ons module is disabled for this parlor" }, cors);
        return;
      }

      const sessionId = String(body.sessionId || "").trim();
      const menuItemId = String(body.menuItemId || "").trim();
      const [session, menuItem] = await Promise.all([
        readItemOrNull("sessions", sessionId, parlorId),
        readItemOrNull("menu_items", menuItemId, parlorId)
      ]);
      if (!session) { sendJson(context, 404, { error: "Session not found" }, cors); return; }
      if (!menuItem) { sendJson(context, 404, { error: "Menu item not found" }, cors); return; }

      const container = getContainer("session_items");
      const { resources } = await container.items.query(
        {
          query: "SELECT * FROM c WHERE c.parlorId = @pid AND c.sessionId = @sid AND c.menuItemId = @mid",
          parameters: [
            { name: "@pid", value: parlorId },
            { name: "@sid", value: sessionId },
            { name: "@mid", value: menuItemId }
          ]
        },
        { partitionKey: parlorId }
      ).fetchAll();

      if (resources.length > 0) {
        const item = resources[0];
        item.quantity = Number(item.quantity || 0) + 1;
        await container.items.upsert(item);
        sendJson(context, 200, { item }, cors);
      } else {
        const doc = {
          id: `si-${crypto.randomUUID().slice(0, 10)}`,
          parlorId,
          sessionId,
          menuItemId: menuItem.id,
          itemName: menuItem.name,
          unitPrice: Number(menuItem.price),
          quantity: 1,
          addedAt: new Date().toISOString()
        };
        await container.items.create(doc);
        sendJson(context, 200, { item: doc }, cors);
      }
      return;
    }

    // 6. End session & compute final bill server-side
    if (req.method === "POST" && action === "end") {
      const id = String(body.id || "").trim();
      const existing = await readItemOrNull("sessions", id, parlorId);
      if (!existing) { sendJson(context, 404, { error: "Session not found" }, cors); return; }
      if (!["ACTIVE", "END_REQUESTED"].includes(existing.status)) {
        sendJson(context, 400, { error: "Cannot end session from status " + existing.status }, cors);
        return;
      }

      const endedAt = existing.endRequestedAt || new Date().toISOString();
      const tableFee = calcTableFee({
        startedAt: existing.startedAt,
        endedAt,
        hourlyRate: existing.appliedHourlyRate,
        minMinutes: existing.minMinutes
      });

      let addonFee = 0;
      if (parlor.features?.addonsEnabled) {
        const { resources: items } = await getContainer("session_items").items.query(
          {
            query: "SELECT * FROM c WHERE c.parlorId = @pid AND c.sessionId = @sid",
            parameters: [{ name: "@pid", value: parlorId }, { name: "@sid", value: existing.id }]
          },
          { partitionKey: parlorId }
        ).fetchAll();
        addonFee = calcAddonsTotal(items || []);
      }

      const updated = {
        ...existing,
        status: "ENDED_UNPAID",
        endedAt,
        tableFee,
        addonFee,
        totalFee: tableFee + addonFee
      };
      await getContainer("sessions").items.upsert(updated);
      sendJson(context, 200, { session: updated }, cors);
      return;
    }

    // 7. Mark paid & close
    if (req.method === "POST" && action === "mark_paid") {
      const id = String(body.id || "").trim();
      const existing = await readItemOrNull("sessions", id, parlorId);
      if (!existing) { sendJson(context, 404, { error: "Session not found" }, cors); return; }

      const updated = { ...existing, status: "CLOSED_PAID", paidAt: new Date().toISOString() };
      await getContainer("sessions").items.upsert(updated);
      sendJson(context, 200, { session: updated }, cors);
      return;
    }

    sendJson(context, 400, { error: "Unknown action: " + action }, cors);
  } catch (err) {
    sendJson(context, 500, { error: err.message || String(err) }, cors);
  }
};
