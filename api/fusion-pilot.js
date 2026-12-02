"use strict";
// Detections-first pilot: one batch, run end to end, then poll Fusion for expected-vs-seen.
//
// This wires the dependency-free sim engine (./sim) and its detections-pilot pack into the existing
// Fusion Simulations job engine. It reuses the host's plumbing and holds NO secrets: the HTTP Ingest grant,
// the Fusion GraphQL credential and the guest-runner transport are all injected by fusion-simulations.js
// (which reads them from the connected tenant and the encrypted credential store, never from code).
//
// Delivery per scenario mechanism (see sim/scenarios/detections-pilot.js):
//   firewall-ai / vm-endpoint(browse)  -> a guest "software-chrome" browse job on VM 200 (proven path)
//   vm-endpoint(powershell)            -> a self-deleting, interactive-logon scheduled task on VM 200
//                                         (the pattern Hermes used); delivered through the injected guest runner
//   cef-syslog / pan-syslog            -> syslog to the collector when configured, else reported as blocked
//   http-ingest                        -> HTTP Ingest via the host's claim+deliver path
//
// All sends are claimed (hard link) so a batch is never delivered twice, and nothing runs when guest
// execution or HTTP Ingest is unavailable: those items are returned as "prepared" for review.

const { preview: simPreview } = require("./sim");
const { PILOT } = require("./sim/scenarios/detections-pilot");
const { evaluate, summarize } = require("./sim/verify/expectations");

const DAY_MS = 86400000;

// The self-deleting scheduled task that runs a benign endpoint trigger in the active interactive session.
// It registers an "At log on" task, lets it fire once, then removes itself. The command is one of the pack's
// vetted test strings (EICAR/AMSI/encoded-PowerShell); the URLs it may touch are Sophos's own test site.
function buildSelfDeletingTask(scenario, { taskName }) {
  const name = taskName || ("LabOpsPilot_" + scenario.id.replace(/[^A-Za-z0-9]/g, "_"));
  const cmd = scenario.action.command.replace(/`/g, "``").replace(/"/g, '`"').replace(/\$/g, "`$");
  // Wrap: run the trigger, then delete the task. -WindowStyle Hidden keeps it out of the user's way.
  const inner = `${scenario.action.command}; schtasks /Delete /TN '${name}' /F`;
  const b64 = Buffer.from(inner, "utf16le").toString("base64");
  return {
    name,
    // Interactive, current user, highest available non-admin; fires at next logon and self-deletes.
    register: `schtasks /Create /TN "${name}" /SC ONLOGON /RL LIMITED /F /TR "powershell.exe -NoProfile -WindowStyle Hidden -EncodedCommand ${b64}"`,
    runNow: `schtasks /Run /TN "${name}"`,
    cleanup: `schtasks /Delete /TN "${name}" /F`,
    note: scenario.action.note,
    unused: cmd,
  };
}

// A guest job descriptor for one scenario. jobType "software-chrome" is the existing browse path.
function guestJobFor(scenario, device) {
  if (scenario.mechanism === "firewall-ai")
    return { kind: "browse", jobType: "software-chrome", vmid: device.binding?.proxmox_vmid,
      urls: (scenario.apps || []).map(a => a), note: "Visit each AI app from the default simulation target through the real firewall." };
  if (scenario.mechanism === "vm-endpoint" && scenario.action.kind === "browse")
    return { kind: "browse", jobType: "software-chrome", vmid: device.binding?.proxmox_vmid,
      urls: [scenario.action.url], note: scenario.action.note };
  if (scenario.mechanism === "vm-endpoint" && scenario.action.kind === "powershell")
    return { kind: "scheduled-task", jobType: "pilot-endpoint", vmid: device.binding?.proxmox_vmid,
      task: buildSelfDeletingTask(scenario, {}), note: scenario.action.note };
  return null;
}

// Plan a pilot batch as a plain object the UI and the runner share. No side effects.
function planBatch({ worldFile, startDay, endDay, nowMs, which }) {
  const p = simPreview({ worldFile, startDay, endDay: endDay || startDay, nowMs, mode: "single-user", pilotWhich: which || null });
  const scenarios = PILOT.filter(s => !which || which.includes(s.id)).map(s => {
    const evs = p.events.filter(e => e.scenario === s.id);
    const records = p.records.filter(r => evs.some(e => e.id === r.eventId));
    return {
      id: s.id, phase: s.phase, title: s.title, mechanism: s.mechanism, confidence: s.confidence,
      needs: s.needs, expect: s.expect, evidence: s.evidence,
      events: evs.map(e => ({ id: e.id, atMs: e.atMs, kind: e.kind, app: e.attrs?.app || null })),
      records: records.map(r => ({ eventId: r.eventId, emitter: r.emitter, sink: r.sink, line: r.line })),
    };
  });
  return { worldHash: p.worldHash, mode: p.mode, scenarios, expectations: p.expectations, pilotSteps: p.pilotSteps };
}

module.exports = function createFusionPilot(deps) {
  // deps supplied by fusion-simulations.js: { context, insert, read, deliverRecords, runGuest, sophos, now,
  //   worldFile, pilotFile, atomicWriteJson, canSend }
  const { context, insert, read, deliverRecords, runGuest, sophos, now, worldFile, pilotFile, atomicWriteJson } = deps;

  function catalog() {
    return PILOT.map(s => ({ id: s.id, phase: s.phase, title: s.title, mechanism: s.mechanism,
      confidence: s.confidence, needs: s.needs, evidence: s.evidence }));
  }

  function previewBatch(input) {
    const c = context(input.tenantId);
    const today = new Date(now()).toISOString().slice(0, 10);
    const batch = planBatch({ worldFile, startDay: input.day || today, nowMs: now(), which: input.which });
    return { tenantId: c.tenant.id, integrationId: c.integrationId, collector: !!deps.collectorConfigured, ...batch };
  }

  // Deliver the whole batch at once. Returns one receipt per scenario, each with a status.
  async function runBatch(input, owner) {
    const c = context(input.tenantId);
    const started = new Date(now()).toISOString();
    const today = started.slice(0, 10);
    const batch = planBatch({ worldFile, startDay: input.day || today, nowMs: now(), which: input.which });
    const runId = "pilot-batch-" + started.replace(/[^0-9]/g, "");
    const receipts = [];
    for (const sc of batch.scenarios) {
      // The pilot device is the owner's default simulation target (none until one is chosen).
      const device = { binding: { proxmox_vmid: (deps.simTarget ? deps.simTarget().vmid : null) || null } };
      const receipt = { runId, scenario: sc.id, phase: sc.phase, mechanism: sc.mechanism, confidence: sc.confidence,
        owner, tenantId: c.tenant.id, started, status: "prepared", expect: sc.expect };
      try {
        if (sc.mechanism === "http-ingest" || (sc.records.length && sc.records.every(r => r.sink === "http-ingest"))) {
          receipt.status = c.integrationId ? await deliverRecords(c, sc.records, runId + ":" + sc.id) : "blocked-no-ingest";
        } else if (sc.mechanism === "cef-syslog" || sc.mechanism === "pan-syslog") {
          // These synthesise OTHER firewalls (FortiGate/PAN). Deliver to the collector when one exists;
          // otherwise fall back to HTTP Ingest (configured today) so the batch is useful before the collector VM.
          if (deps.collectorConfigured) {
            receipt.status = await deliverRecords(c, sc.records, runId + ":" + sc.id, "syslog"); receipt.via = "collector";
          } else {
            receipt.status = c.integrationId ? await deliverRecords(c, sc.records, runId + ":" + sc.id) : "blocked-no-ingest";
            receipt.via = "http-ingest";
          }
          receipt.records = sc.records.length;
        } else {
          const job = guestJobFor(PILOT.find(s => s.id === sc.id), device);
          receipt.guestJob = job;
          receipt.status = runGuest ? await runGuest(job, { scenario: sc.id, owner }) : "prepared";
        }
      } catch (error) {
        receipt.status = "error"; receipt.error = String(error && error.message || error);
      }
      receipts.push(receipt);
    }
    const run = { runId, tenantId: c.tenant.id, started, owner, worldHash: batch.worldHash,
      expectations: batch.expectations, receipts, pilotSteps: batch.pilotSteps };
    if (pilotFile) insert(pilotFile(c, started, "batch"), run);
    return run;
  }

  // Poll Fusion GraphQL (US-West endpoint, via sophos) and mark each expectation seen / pending / missing.
  async function pollBatch(input) {
    const c = context(input.tenantId);
    const run = input.run || (read && input.runFile ? read(input.runFile) : null);
    if (!run) return { tenantId: c.tenant.id, error: "run not found" };
    const windowStart = new Date(Date.parse(run.started) - 10 * 60000).toISOString();
    // Ask Fusion for detections since the batch started, scoped to the pilot host.
    const found = sophos.detectionSearch
      ? await sophos.detectionSearch({ tenantId: c.tenant.id, since: windowStart, host: input.host || (deps.simTarget ? deps.simTarget().host : null) || "" })
      : [];
    const observations = matchObservations(run.expectations, found, now());
    const results = evaluate({ expectations: run.expectations, events: expectationEvents(run), observations, nowMs: now() });
    return { tenantId: c.tenant.id, runId: run.runId, checkedAt: new Date(now()).toISOString(),
      found: found.length, summary: summarize(results), results };
  }

  return { catalog, previewBatch, runBatch, pollBatch, planBatch, buildSelfDeletingTask, guestJobFor };
};

// Turn Fusion detection rows into observations keyed the way verify/expectations expects.
function matchObservations(expectations, found, nowMs) {
  const obs = [];
  for (const x of expectations) {
    const hit = found.find(d => detectionMatches(x, d));
    if (hit) obs.push({ eventId: x.eventId, surface: x.surface, rule: x.rule || "",
      seenMs: Date.parse(hit.createdAt) || nowMs, new: true, device: hit.host || null });
  }
  return obs;
}
function detectionMatches(x, d) {
  const title = (d.title || "").toLowerCase();
  if (x.rule && /^DET-\d+/.test(x.rule)) {
    if (x.rule === "DET-010") return title.includes("unsanctioned");
    if (x.rule === "DET-011") return title.includes("first seen") || title.includes("first-seen");
    if (x.rule === "DET-900") return title.includes("high-risk") || title.includes("high risk");
  }
  if (x.rule && title.includes(String(x.rule).toLowerCase().split(":")[0])) return true;
  return false;
}
function expectationEvents(run) {
  const seen = new Map();
  for (const x of run.expectations) if (!seen.has(x.eventId)) seen.set(x.eventId, { id: x.eventId, atMs: Date.parse(run.started) });
  return [...seen.values()];
}
module.exports.planBatch = planBatch;
