const crypto = require("crypto");

function hashPin(pin, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.scryptSync(String(pin || ""), salt, 32).toString("hex");
  return `${salt}:${hash}`;
}

function verifyPin(pin, storedHash) {
  if (!pin || !storedHash || !storedHash.includes(":")) return false;
  const [salt, keyHex] = storedHash.split(":");
  const keyBuf = Buffer.from(keyHex, "hex");
  const derived = crypto.scryptSync(String(pin), salt, 32);
  if (keyBuf.length !== derived.length) return false;
  return crypto.timingSafeEqual(keyBuf, derived);
}

function getRoleFromHeaders(req, parlor) {
  const pin = String(req.headers["x-pin"] || req.headers["X-Pin"] || "").trim();
  if (!pin || !parlor) return "player";
  if (parlor.ownerPinHash && verifyPin(pin, parlor.ownerPinHash)) return "owner";
  if (parlor.staffPinHash && verifyPin(pin, parlor.staffPinHash)) return "staff";
  return "player";
}

function sendJson(context, status, body, corsHeaders = {}) {
  context.res = {
    status,
    headers: { "Content-Type": "application/json", ...corsHeaders },
    body
  };
}

function getCorsHeaders(req) {
  const allowed = (process.env.ALLOWED_ORIGINS || "*")
    .split(",")
    .map(s => s.trim())
    .filter(Boolean);
  const origin = req.headers.origin || "";
  const allowOrigin = allowed.includes("*")
    ? "*"
    : (allowed.includes(origin) ? origin : allowed[0]);

  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type,x-pin"
  };
}

module.exports = { hashPin, verifyPin, getRoleFromHeaders, sendJson, getCorsHeaders };
