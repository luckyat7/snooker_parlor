const crypto = require("crypto");
const { getContainer, readItemOrNull } = require("../shared/cosmos");
const { hashPin, getRoleFromHeaders, sendJson, getCorsHeaders } = require("../shared/auth");

function slugify(text) {
  return String(text || "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

function sanitizeParlor(p) {
  if (!p) return null;
  const { ownerPinHash, staffPinHash, ...safe } = p;
  return safe;
}

module.exports = async function (context, req) {
  const cors = getCorsHeaders(req);
  if (req.method === "OPTIONS") {
    context.res = { status: 204, headers: cors };
    return;
  }

  const body = req.body || {};
  const action = String(req.query.action || body.action || "").toLowerCase();

  try {
    // 1. Onboard a brand-new parlor
    if (req.method === "POST" && action === "onboard") {
      const name = String(body.name || "").trim();
      const ownerPin = String(body.ownerPin || "").trim();
      const staffPin = String(body.staffPin || "").trim();
      const slug = slugify(body.slug || name);

      if (!name || !slug || ownerPin.length < 4) {
        sendJson(context, 400, { error: "Name and a 4+ digit ownerPin are required" }, cors);
        return;
      }

      const existing = await readItemOrNull("parlors", slug, slug);
      if (existing) {
        sendJson(context, 409, { error: "A parlor with this slug already exists" }, cors);
        return;
      }

      const parlor = {
        id: slug,
        parlorId: slug,
        slug,
        name,
        currency: String(body.currency || "INR").toUpperCase(),
        timezone: String(body.timezone || "Asia/Kolkata"),
        themeColor: String(body.themeColor || "#10b981"),
        ownerPinHash: hashPin(ownerPin),
        staffPinHash: staffPin.length >= 4 ? hashPin(staffPin) : null,
        features: {
          addonsEnabled: body.features?.addonsEnabled !== false,
          qrSelfStartEnabled: body.features?.qrSelfStartEnabled !== false,
          freezeOnEndRequest: body.features?.freezeOnEndRequest !== false,
          tournamentsEnabled: Boolean(body.features?.tournamentsEnabled)
        },
        createdAt: new Date().toISOString()
      };

      await getContainer("parlors").items.create(parlor);

      // Seed one default zone so the parlor can start adding tables immediately
      const defaultZone = {
        id: `zone-${crypto.randomUUID().slice(0, 8)}`,
        parlorId: slug,
        name: "Main Hall",
        environment: "Non-AC",
        sortOrder: 1
      };
      await getContainer("zones").items.create(defaultZone);

      sendJson(context, 201, { parlor: sanitizeParlor(parlor), defaultZone }, cors);
      return;
    }

    // 2. Load tenant config (public-safe + role detection)
    if (req.method === "GET" && action === "config") {
      const parlorId = slugify(req.query.parlorId || req.query.slug || "");
      if (!parlorId) {
        sendJson(context, 400, { error: "Missing parlorId" }, cors);
        return;
      }

      const parlor = await readItemOrNull("parlors", parlorId, parlorId);
      if (!parlor) {
        sendJson(context, 404, { error: "Parlor not found" }, cors);
        return;
      }

      const role = getRoleFromHeaders(req, parlor);

      const [zonesRes, tablesRes] = await Promise.all([
        getContainer("zones").items.query(
          { query: "SELECT * FROM c WHERE c.parlorId = @pid", parameters: [{ name: "@pid", value: parlorId }] },
          { partitionKey: parlorId }
        ).fetchAll(),
        getContainer("tables").items.query(
          { query: "SELECT * FROM c WHERE c.parlorId = @pid", parameters: [{ name: "@pid", value: parlorId }] },
          { partitionKey: parlorId }
        ).fetchAll()
      ]);

      let menuItems = [];
      if (parlor.features?.addonsEnabled) {
        const miRes = await getContainer("menu_items").items.query(
          { query: "SELECT * FROM c WHERE c.parlorId = @pid", parameters: [{ name: "@pid", value: parlorId }] },
          { partitionKey: parlorId }
        ).fetchAll();
        menuItems = miRes.resources || [];
      }

      sendJson(context, 200, {
        parlor: sanitizeParlor(parlor),
        role,
        zones: zonesRes.resources || [],
        tables: tablesRes.resources || [],
        menuItems
      }, cors);
      return;
    }

    // 3. Owner-only: update feature flags or branding
    if (req.method === "PATCH" && action === "update_features") {
      const parlorId = slugify(body.parlorId || "");
      const parlor = await readItemOrNull("parlors", parlorId, parlorId);
      if (!parlor) { sendJson(context, 404, { error: "Parlor not found" }, cors); return; }

      const role = getRoleFromHeaders(req, parlor);
      if (role !== "owner") {
        sendJson(context, 403, { error: "Owner PIN required" }, cors);
        return;
      }

      if (body.name) parlor.name = String(body.name).trim();
      if (body.themeColor) parlor.themeColor = String(body.themeColor).trim();
      if (body.features && typeof body.features === "object") {
        parlor.features = { ...parlor.features, ...body.features };
      }

      await getContainer("parlors").items.upsert(parlor);
      sendJson(context, 200, { parlor: sanitizeParlor(parlor) }, cors);
      return;
    }

    sendJson(context, 400, { error: "Unknown action: " + action }, cors);
  } catch (err) {
    sendJson(context, 500, { error: err.message || String(err) }, cors);
  }
};
