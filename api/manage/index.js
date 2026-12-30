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
    if (role !== "owner") {
      sendJson(context, 403, { error: "Owner PIN required" }, cors);
      return;
    }

    // --- ZONES ---
    if (action === "upsert_zone") {
      const name = String(body.name || "").trim();
      if (!name) { sendJson(context, 400, { error: "Zone name is required" }, cors); return; }

      const id = body.id ? String(body.id).trim() : `zone-${crypto.randomUUID().slice(0, 8)}`;
      const zone = {
        id,
        parlorId,
        name,
        environment: String(body.environment || "Non-AC").trim(),
        sortOrder: Number(body.sortOrder || 1)
      };
      await getContainer("zones").items.upsert(zone);
      sendJson(context, 200, { zone }, cors);
      return;
    }

    if (action === "delete_zone") {
      const id = String(body.id || req.query.id || "").trim();
      if (!id) { sendJson(context, 400, { error: "Zone id is required" }, cors); return; }

      await getContainer("zones").item(id, parlorId).delete();
      sendJson(context, 200, { deleted: id }, cors);
      return;
    }

    // --- TABLES ---
    if (action === "upsert_table") {
      const name = String(body.name || "").trim();
      const zoneId = String(body.zoneId || "").trim();
      const hourlyRate = Number(body.hourlyRate);
      if (!name || !zoneId || !Number.isFinite(hourlyRate) || hourlyRate <= 0) {
        sendJson(context, 400, { error: "name, zoneId, and valid hourlyRate are required" }, cors);
        return;
      }

      // Lock rate changes if any session is currently active for this parlor
      if (body.id) {
        const { resources: openSessions } = await getContainer("sessions").items.query(
          {
            query: "SELECT VALUE COUNT(1) FROM c WHERE c.parlorId = @pid AND c.status != 'CLOSED_PAID'",
            parameters: [{ name: "@pid", value: parlorId }]
          },
          { partitionKey: parlorId }
        ).fetchAll();
        if ((openSessions[0] || 0) > 0) {
          sendJson(context, 409, { error: "Cannot edit tables/rates while sessions are active" }, cors);
          return;
        }
      }

      const id = body.id ? String(body.id).trim() : `tbl-${crypto.randomUUID().slice(0, 8)}`;
      const table = {
        id,
        parlorId,
        zoneId,
        name,
        gameType: String(body.gameType || "Snooker").trim(),
        hourlyRate,
        minMinutes: Number(body.minMinutes ?? 15),
        active: body.active !== false
      };
      await getContainer("tables").items.upsert(table);
      sendJson(context, 200, { table }, cors);
      return;
    }

    if (action === "delete_table") {
      const id = String(body.id || req.query.id || "").trim();
      if (!id) { sendJson(context, 400, { error: "Table id is required" }, cors); return; }

      await getContainer("tables").item(id, parlorId).delete();
      sendJson(context, 200, { deleted: id }, cors);
      return;
    }

    // --- MENU ITEMS (only when addonsEnabled is true) ---
    if (action === "upsert_menu_item") {
      if (!parlor.features?.addonsEnabled) {
        sendJson(context, 400, { error: "Add-ons/canteen module is disabled for this parlor" }, cors);
        return;
      }
      const name = String(body.name || "").trim();
      const price = Number(body.price);
      if (!name || !Number.isFinite(price) || price < 0) {
        sendJson(context, 400, { error: "name and valid price are required" }, cors);
        return;
      }

      const id = body.id ? String(body.id).trim() : `mi-${crypto.randomUUID().slice(0, 8)}`;
      const item = {
        id,
        parlorId,
        name,
        category: String(body.category || "Drinks").trim(),
        price,
        inStock: body.inStock !== false
      };
      await getContainer("menu_items").items.upsert(item);
      sendJson(context, 200, { item }, cors);
      return;
    }

    if (action === "delete_menu_item") {
      const id = String(body.id || req.query.id || "").trim();
      if (!id) { sendJson(context, 400, { error: "Menu item id is required" }, cors); return; }

      await getContainer("menu_items").item(id, parlorId).delete();
      sendJson(context, 200, { deleted: id }, cors);
      return;
    }

    sendJson(context, 400, { error: "Unknown action: " + action }, cors);
  } catch (err) {
    sendJson(context, 500, { error: err.message || String(err) }, cors);
  }
};
