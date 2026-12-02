"use strict";
// Name-based identifiers. Never reuse a real tenant, endpoint or Entra object id as fixture data.
const { createHash } = require("node:crypto");

function hash(...parts) { return createHash("sha256").update(JSON.stringify(parts)).digest(); }
function uuid(...parts) {
  const b = hash("labops-sim", ...parts).subarray(0, 16);
  b[6] = (b[6] & 0x0f) | 0x80; // RFC 9562 UUIDv8 (custom)
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
function shortId(...parts) { return hash("labops-sim", ...parts).toString("hex").slice(0, 16); }
// Unsigned integer in [min, max] derived from a name. Used for session ids and ports.
function intFrom(min, max, ...parts) {
  const n = hash("labops-sim-int", ...parts).readUInt32BE(0);
  return min + (n % (max - min + 1));
}
module.exports = { uuid, shortId, intFrom };
