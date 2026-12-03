"use strict";
// Per-tenant ledger: an immutable claim per record id (hard link, same immutable hard-link claim pattern as fusion-simulations.js insert())
// so a record is never sent twice even across crashes, plus a small state file with what Fusion has seen.
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");

const sha = s => createHash("sha256").update(s).digest("hex");

function createLedger({ stateDir, tenantId }) {
  const dir = path.join(stateDir, "sim-ledger", sha(String(tenantId)).slice(0, 24));
  const claims = path.join(dir, "claims");
  fs.mkdirSync(claims, { recursive: true, mode: 0o700 });
  const stateFile = path.join(dir, "state.json"), journal = path.join(dir, "journal.ndjson");

  function writeAtomic(file, value) {
    const tmp = path.join(dir, randomUUID() + ".tmp");
    fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }
  // true if this call claimed the record; false if it was already claimed (sent or in flight).
  function claim(recordId, meta = {}) {
    const tmp = path.join(dir, randomUUID() + ".tmp");
    fs.writeFileSync(tmp, JSON.stringify({ recordId, at: new Date().toISOString(), ...meta }), { mode: 0o600 });
    try { fs.linkSync(tmp, path.join(claims, sha(recordId).slice(0, 40))); return true; }
    catch (e) { if (e.code === "EEXIST") return false; throw e; }
    finally { fs.unlinkSync(tmp); }
  }
  const isClaimed = recordId => fs.existsSync(path.join(claims, sha(recordId).slice(0, 40)));
  function record(entry) { fs.appendFileSync(journal, JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n"); }
  function state() {
    try { return JSON.parse(fs.readFileSync(stateFile, "utf8")); }
    catch { return { seenApps: [], lastDet010: {}, observedApps: [] }; }
  }
  function saveState(s) { writeAtomic(stateFile, s); }
  function entries() {
    if (!fs.existsSync(journal)) return [];
    return fs.readFileSync(journal, "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l));
  }
  return { dir, claim, isClaimed, record, state, saveState, entries };
}
module.exports = { createLedger };
