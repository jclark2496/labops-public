"use strict";

// Detections-first pilot host.
//
// The Initech legacy simulation (scenario pool, AI Defense batches, watchlist rotation, scheduled
// plans, workday/history/identity jobs) was removed in chore/remove-initech-legacy. This module now
// exists only to host the detections-first pilot (./fusion-pilot.js), sharing the claim/deliver
// state path (hard-link ledger + HTTP Ingest delivery) that the pilot's batch runner injects.

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { prepareHttpIngest } = require("./ai-http-ingest");
const createFusionPilot = require("./fusion-pilot");

const digest = (value) => crypto.createHash("sha256").update(value).digest("hex");
const failure = (status, message) => Object.assign(new Error(message), { status });

function allowFields(input, fields) {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some((k) => !fields.includes(k))
  )
    throw failure(400, "Unsupported simulation settings.");
}

function read(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}
function names(dir) {
  try {
    return fs.readdirSync(dir);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}
function syncDir(dir) {
  const fd = fs.openSync(dir, "r");
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

module.exports = function createSimulations({
  stateDir,
  sophos,
  atomicWriteJson,
  ownerEligible,
  now = () => new Date(),
  prepare = prepareHttpIngest,
  runGuest = null,
  simTarget = () => ({ vmid: null, host: null }),
  collectorConfigured = false,
}) {
  const root = path.join(stateDir, "fusion-simulations");
  const directory = (id) => path.join(root, digest(id));
  function latest(dir, prefix) {
    const file = names(dir)
      .filter((n) => n.startsWith(prefix) && n.endsWith(".json"))
      .sort()
      .pop();
    return file ? read(path.join(dir, file)) : null;
  }
  // Immutable revision and slot names are compare-and-set keys shared by API processes.
  function insert(file, value) {
    const dir = path.dirname(file),
      temp = path.join(dir, crypto.randomUUID() + ".tmp");
    atomicWriteJson(temp, value);
    try {
      fs.linkSync(temp, file);
      syncDir(dir);
      syncDir(root);
      syncDir(stateDir);
      return true;
    } catch (error) {
      if (error.code === "EEXIST") return false;
      throw error;
    } finally {
      fs.unlinkSync(temp);
    }
  }
  function context(expected) {
    const status = sophos.status(),
      tenant = status.tenant;
    if (!tenant || (expected !== undefined && expected !== tenant.id))
      throw failure(409, "The connected Fusion tenant changed. Reopen Simulations.");
    const grant = sophos.savedHttpIngest();
    const integrationId = grant?.tenantId === tenant.id ? grant.integrationId : null;
    const dir = directory(tenant.id),
      plan = latest(dir, "plan-");
    return {
      tenant,
      dir,
      plan,
      revision: plan?.revision || 0,
      connectedAt: status.connectedAt,
      integrationId,
      grant,
    };
  }
  function requireDestination(input) {
    if (!input?.tenantId) throw failure(400, "Review the connected tenant.");
    return context(input.tenantId);
  }
  // Detections-first pilot: the sim engine + detections-pilot pack, sharing this engine's claim/deliver path.
  const fusionPilot = createFusionPilot({
    context, insert, read, now, atomicWriteJson, sophos, runGuest, simTarget, collectorConfigured,
    worldFile: undefined,
    pilotFile: (c, started, key) => path.join(c.dir, "pilotbatch-" + started.replace(/[^0-9]/g, "") + "-" + key + ".json"),
    deliverRecords: async (c, records, claimKey, sink) => {
      // Only an explicit syslog route targets the (future) collector; otherwise records go to HTTP Ingest
      // regardless of their emitter's natural sink.
      if (sink === "syslog") return "blocked-no-collector";
      if (!c.integrationId) return "blocked-no-ingest";
      if (!records.length) return "empty";
      const wireText = records.map(r => r.line).join("\n") + "\n";
      const contentType = records[0].line.trim().startsWith("{") ? "application/json" : "text/plain";
      const file = path.join(c.dir, "pilotdeliver-" + digest(claimKey) + ".json");
      const receipt = { claimKey, tenantId: c.tenant.id, started: now().toISOString(), count: records.length, status: "uncertain" };
      if (!insert(file, receipt)) return (read(file) || receipt).status;
      try {
        const request = prepare({ grant: c.grant, raw: wireText, contentType });
        const result = await request.send();
        receipt.status = result.status; receipt.httpStatus = result.httpStatus;
        atomicWriteJson(file, receipt);
        return receipt.status;
      } catch { return "uncertain"; }
    },
  });
  function pilotRead(c, runId) {
    const file = names(c.dir).filter(n => n.startsWith("pilotbatch-") && n.endsWith(".json"))
      .map(n => read(path.join(c.dir, n))).find(r => r && r.runId === runId);
    return file || null;
  }
  // Minimal connection snapshot: the detect-pack UI needs the connected tenant id to drive pilot
  // preview/poll. Returns tenant:null when no Fusion tenant is connected.
  function snapshot() {
    const tenant = sophos.status().tenant;
    if (!tenant) return { tenant: null, integrationId: null };
    const c = context();
    return { tenant: c.tenant, integrationId: c.integrationId };
  }
  async function pilotCatalog() { return fusionPilot.catalog(); }
  function detectionsPilotPreview(input) { allowFields(input, ["tenantId", "day", "which"]); return fusionPilot.previewBatch(input); }
  async function pilotRun(input, owner) {
    allowFields(input, ["tenantId", "day", "which"]);
    if (!ownerEligible(owner)) throw failure(403, "Owner access required.");
    return fusionPilot.runBatch(input, owner);
  }
  async function pilotPoll(input) {
    allowFields(input, ["tenantId", "runId", "host"]);
    const c = requireDestination(input);
    return fusionPilot.pollBatch({ tenantId: c.tenant.id, run: pilotRead(c, input.runId), host: input.host });
  }
  return { snapshot, pilotCatalog, pilotPreview: detectionsPilotPreview, pilotRun, pilotPoll };
};
