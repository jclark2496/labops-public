"use strict";
// Public surface of the simulation module for server.js. Phase 1 exposes preview (no sending) and a job runner
// that delivers due records through injected sinks; the HTTP router is wired in server.js during integration.
const { loadWorld, defaultWorldFile } = require("./world/load");
const { plan } = require("./engine/timeline");
const { render } = require("./engine/render");
const { localDay, addDays } = require("./engine/calendar");

function preview({ worldFile = defaultWorldFile, startDay, endDay, nowMs = Date.now(), intensity = "normal", ledger = {}, mode = "company", pilotWhich = null } = {}) {
  const idx = loadWorld(worldFile);
  const today = localDay(new Date(nowMs), idx.world.timezone);
  const p = plan(idx, { startDay: startDay || today, endDay: endDay || today, nowMs, intensity, ledger, mode, pilotWhich });
  const records = p.events.filter(e => e.atMs <= nowMs).map(e => render(e, idx)).filter(Boolean);
  const counts = {};
  for (const r of records) counts[r.emitter] = (counts[r.emitter] || 0) + 1;
  const launcher = p.events.filter(e => e.route.sink === "launcher");
  return { worldHash: idx.hash, mode, events: p.events, records, counts, launcherActions: launcher.length, expectations: p.expectations, pilotSteps: p.pilotSteps || [], ledgerAfter: p.ledgerAfter };
}

// Deliver records that are due (atMs <= now) and not yet claimed. sinks: { syslog, httpIngest } with send(lines|raw).
async function runDue({ worldFile = defaultWorldFile, ledger, sinks, nowMs = Date.now(), lookbackMin = 10, intensity = "normal", mode = "company", pilotWhich = null, allowBackfill = { syslog: false, "http-ingest": true } }) {
  const idx = loadWorld(worldFile), zone = idx.world.timezone;
  const day = localDay(new Date(nowMs), zone);
  const p = plan(idx, { startDay: addDays(day, -1), endDay: day, nowMs, intensity, mode, pilotWhich, ledger: ledger.state() });
  const fromMs = nowMs - lookbackMin * 60000;
  const due = p.events.filter(e => e.atMs <= nowMs && e.route.emitter && (e.atMs >= fromMs || allowBackfill[render(e, idx).sink]));
  const batches = new Map();
  for (const e of due) {
    const r = render(e, idx);
    if (!ledger.claim(e.id, { sink: r.sink, emitter: r.emitter })) continue;
    if (!batches.has(r.sink)) batches.set(r.sink, []);
    batches.get(r.sink).push(r);
  }
  const receipts = [];
  for (const [sink, recs] of batches) {
    const result = sink === "syslog" ? await sinks.syslog.send(recs.map(r => r.line)) : await sinks.httpIngest.send(recs);
    ledger.record({ kind: "delivery", sink, count: recs.length, result, ids: recs.map(r => r.eventId) });
    receipts.push({ sink, count: recs.length, result });
  }
  return { worldHash: idx.hash, receipts, expectations: p.expectations.filter(x => due.some(e => e.id === x.eventId)) };
}
// Convenience: a single-user, detections-first preview for the pilot.
function previewPilot(opts = {}) { return preview({ ...opts, mode: "single-user" }); }
module.exports = { preview, runDue, previewPilot };
