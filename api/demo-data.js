"use strict";
// Simulations → Demo data: "Light up Fusion". One orchestration over code that already exists: the
// HTTP Ingest log sims (populateFusionLogs in server.js) for the licensed products, with the Organization's
// identity sims first when the Organization is new or has changed. Nothing here touches a VM.
// This module is pure (no network, no server state) so it can be unit-tested; server.js wires it up.
const fs = require("fs");
const { nextDue, parseHHMM } = require("./detect-schedules.js");

const MODES = ["off", "every6h", "daily", "oneoff"];
const SIX_HOURS = 6 * 3600 * 1000;
// A schedule that is overdue by more than this when the api looks at it (the api was down) is skipped, not
// fired late. A demo you scheduled for 9:00 should not start at 4 pm because the box was off.
const MISSED_GRACE_MS = 30 * 60 * 1000;
// Coverage tiles, in order. Email & cloud folds into XDR (its two sims are Microsoft 365 audit signals).
const TILES = Object.freeze([
  { id: "endpoint", label: "Endpoint", products: ["endpoint"] },
  { id: "xdr", label: "XDR", products: ["xdr", "email"] },
  { id: "itdr", label: "ITDR", products: ["itdr"] },
  { id: "ai-defense", label: "AI Defense", products: ["ai-defense"] },
  { id: "firewall", label: "Firewall", products: ["firewall"] },
]);
const IDENTITY_TILE = "itdr"; // the Organization step sends the identity (Entra / Microsoft 365 sign-in) sims

const bad = message => Object.assign(new Error(message), { status: 400 });

// ---- schedule ----
function validateSchedule(input, nowMs = Date.now()) {
  input = input || {};
  const mode = String(input.mode || "");
  if (!MODES.includes(mode)) throw bad("Choose off, every 6 hours, daily or one time.");
  if (mode === "daily") {
    if (!parseHHMM(input.time)) throw bad("Daily needs a time like 07:30.");
    const hm = parseHHMM(input.time);
    return { mode, time: String(hm.h).padStart(2, "0") + ":" + String(hm.mi).padStart(2, "0") };
  }
  if (mode === "oneoff") {
    const at = typeof input.at === "number" ? input.at : Date.parse(String(input.at || ""));
    if (!Number.isFinite(at)) throw bad("Pick a date and time for the one-time run.");
    if (at <= nowMs) throw bad("Pick a time in the future.");
    if (at > nowMs + 366 * 86400000) throw bad("Pick a time within the next year.");
    return { mode, at: Math.round(at) };
  }
  return { mode };
}

// Next fire time (ms) strictly after fromMs, or null when nothing is scheduled.
function nextRunFor(schedule, fromMs) {
  if (!schedule || schedule.mode === "off") return null;
  if (schedule.mode === "every6h") return fromMs + SIX_HOURS;
  if (schedule.mode === "daily") return nextDue({ type: "daily", time: schedule.time }, fromMs);
  if (schedule.mode === "oneoff") return schedule.at > fromMs ? schedule.at : null;
  return null;
}

function describeSchedule(s) {
  if (!s || s.mode === "off") return "Off";
  if (s.mode === "every6h") return "Every 6 hours";
  if (s.mode === "daily") return "Daily at " + s.time;
  return "One time";
}

// ---- persisted config + last run ----
const RUN_HISTORY = 20;
const withRunId = run => (run && run.runId ? run : { ...run, runId: "light-up-" + (Number(run && run.startedAt) || 0) });
// Light up Fusion runs as Activity entries (the same shape as a task, read-only, never polled).
function activityEntries(runs) {
  const iso = ms => new Date(Number(ms) || 0).toISOString();
  return (Array.isArray(runs) ? runs : []).filter(r => r && r.runId).map(r => ({
    id: r.runId, operation: "light-up-fusion", state: "complete", outcome: r.result || "failed",
    createdAt: iso(r.startedAt), updatedAt: iso(r.endedAt || r.startedAt), requestedBy: r.owner || null, vmid: null,
    lightUp: { trigger: r.trigger === "schedule" ? "schedule" : "manual", sims: Number(r.sims) || 0, accepted: Number(r.accepted) || 0,
      rejected: Number(r.rejected) || 0, events: Number(r.events) || 0, durationMs: Number(r.durationMs) || 0,
      org: (r.org && r.org.state) || null, products: Object.keys(r.products || {}).length,
      message: r.message ? String(r.message).slice(0, 200) : null, notes: (r.notes || []).slice(0, 3).map(n => String(n).slice(0, 200)) },
  }));
}
function createDemoStore({ file, atomicWriteJson, now = () => Date.now() }) {
  const blank = () => ({ schedule: { mode: "off" }, nextRunAt: null, lastRun: null, runs: [], org: { hash: null, at: null }, lastMissedAt: null });
  function load() {
    try {
      const d = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!d || typeof d !== "object") return blank();
      const out = { ...blank(), ...d };
      if (!out.schedule || !MODES.includes(out.schedule.mode)) out.schedule = { mode: "off" };
      if (!out.org || typeof out.org !== "object") out.org = { hash: null, at: null };
      if (!Array.isArray(out.runs)) out.runs = [];
      // Installs from before the run history kept only the last run: it becomes the first history entry.
      if (out.lastRun && !out.lastRun.runId) out.lastRun = withRunId(out.lastRun);
      if (!out.runs.length && out.lastRun) out.runs = [out.lastRun];
      return out;
    } catch { return blank(); }
  }
  const save = st => { atomicWriteJson(file, st); return st; };
  return {
    get: load,
    setSchedule(valid) {
      const st = load();
      st.schedule = valid;
      st.nextRunAt = nextRunFor(valid, now());
      return save(st);
    },
    // Called when a scheduled run starts: advance to the next slot (a one-time run turns the schedule off).
    markFired(nowMs) {
      const st = load();
      if (st.schedule.mode === "oneoff") { st.schedule = { mode: "off" }; st.nextRunAt = null; }
      else st.nextRunAt = nextRunFor(st.schedule, nowMs);
      return save(st);
    },
    markMissed(nowMs) {
      const st = load();
      st.lastMissedAt = nowMs;
      if (st.schedule.mode === "oneoff") { st.schedule = { mode: "off" }; st.nextRunAt = null; }
      else st.nextRunAt = nextRunFor(st.schedule, nowMs);
      return save(st);
    },
    // Keeps the last run for the Demo data page and a short history for Activity.
    recordRun(run) {
      const st = load(), r = withRunId(run);
      st.lastRun = r;
      st.runs = [r, ...st.runs.filter(x => x && x.runId !== r.runId)].slice(0, RUN_HISTORY);
      return save(st);
    },
    setOrg(org) { const st = load(); st.org = { hash: org.hash || null, at: org.at || now() }; return save(st); },
    due(nowMs) { const st = load(); return st.schedule.mode !== "off" && st.nextRunAt && st.nextRunAt <= nowMs ? st : null; },
  };
}

// Fire a due schedule at most once. runFn() runs the same orchestration the button runs.
async function tick(store, nowMs, runFn) {
  const st = store.due(nowMs);
  if (!st) return "idle";
  if (nowMs - st.nextRunAt > MISSED_GRACE_MS) { store.markMissed(nowMs); return "missed"; }
  store.markFired(nowMs); // advance first so a slow run cannot be fired twice
  await runFn();
  return "fired";
}

// ---- licensed products and the sims they cover ----
function licenseState(licenses, productId) {
  const st = licenses && licenses.products && licenses.products[productId];
  return st === "licensed" || st === "not-licensed" ? st : "unknown";
}
const tileOfProduct = productId => (TILES.find(t => t.products.includes(productId)) || {}).id || null;

// logVariety: container-lane catalog (HTTP Ingest sims). vmSims: [{id, product}] pack scenarios (VM).
// licenses: the 1.0.1 rail licence status. "unknown" counts as included; only an explicit "not-licensed" skips.
function planIngest({ logVariety = [], vmSims = [], licenses = null } = {}) {
  const tiles = TILES.map(t => ({
    id: t.id, label: t.label, state: licenseState(licenses, t.id), included: false,
    ingestIds: [], vmCount: 0,
  }));
  const byId = new Map(tiles.map(t => [t.id, t]));
  const known = new Set(TILES.flatMap(t => t.products));
  for (const e of logVariety) {
    const product = known.has(e.product) ? e.product : (e.category === "firewall" ? "firewall" : e.category === "m365" ? "xdr" : "ai-defense");
    const tile = byId.get(tileOfProduct(product));
    if (tile) tile.ingestIds.push(e.id);
  }
  for (const s of vmSims) { const tile = byId.get(tileOfProduct(s.product || "endpoint")); if (tile) tile.vmCount++; }
  for (const t of tiles) {
    t.included = t.state !== "not-licensed" && t.ingestIds.length > 0;
    t.simCount = t.ingestIds.length;
  }
  const ids = tiles.filter(t => t.included).flatMap(t => t.ingestIds);
  const identity = byId.get(IDENTITY_TILE);
  // The Organization step sends the identity sims first; with no identity product in the plan there is nothing to send.
  const orgIds = identity && identity.included ? identity.ingestIds.slice() : [];
  return { tiles, ids, orgIds, productCount: tiles.filter(t => t.included).length };
}

// Is the Organization step due? Yes when it has never been populated, or its hash differs from the last populate.
function orgDue({ hash, lastHash, hasIdentitySims }) {
  if (!hasIdentitySims) return { due: false, reason: "no-identity-sims" };
  if (!lastHash) return { due: true, reason: "never" };
  if (hash && hash !== lastHash) return { due: true, reason: "changed" };
  return { due: false, reason: "unchanged" };
}

const sumEvents = results => (results || []).filter(r => r.status === "accepted").reduce((n, r) => n + (Number(r.count) || 0), 0);

// The orchestration. `send(ids, label)` is populateFusionLogs bound to the saved HTTP Ingest; it returns
// { status, accepted, rejected, results:[{id,count,status}], message? }.
async function lightUp({ plan, org, send, now = () => Date.now(), trigger = "manual", onProgress }) {
  const startedAt = now();
  const run = { startedAt, trigger, org: { state: "skipped", people: org.people ?? null, devices: org.devices ?? null },
    sims: 0, events: 0, accepted: 0, rejected: 0, products: {}, notes: [] };
  const tally = (out, ids) => {
    const results = (out && out.results) || [];
    run.sims += results.length;
    run.accepted += results.filter(r => r.status === "accepted").length;
    run.rejected += results.filter(r => r.status !== "accepted").length;
    run.events += sumEvents(results);
    for (const r of results) {
      const t = plan.tiles.find(x => x.ingestIds.includes(r.id)); if (!t) continue;
      const p = run.products[t.id] || (run.products[t.id] = { sims: 0, events: 0 });
      if (r.status === "accepted") { p.sims++; p.events += Number(r.count) || 0; }
    }
    return ids;
  };
  const attempted = new Set();
  const step = org && orgDue({ hash: org.hash, lastHash: org.lastHash, hasIdentitySims: plan.orgIds.length > 0 });
  if (!step.due) run.org.state = step.reason === "unchanged" ? "unchanged" : "skipped";
  else {
    if (onProgress) onProgress({ phase: "organization" });
    try {
      const out = await send(plan.orgIds, "organization");
      if (out && out.status === "blocked-no-ingest") return finish({ ...run, result: "blocked", message: out.message || "HTTP Ingest is not set up." });
      plan.orgIds.forEach(id => attempted.add(id));
      tally(out);
      run.org.state = out && out.accepted > 0 ? "applied" : "failed";
      run.org.reason = step.reason;
      if (run.org.state === "failed") run.notes.push("Organization step failed: no identity sim was accepted. Ingest continued.");
    } catch (e) {
      plan.orgIds.forEach(id => attempted.add(id));
      run.org.state = "failed";
      run.notes.push("Organization step failed: " + String((e && e.message) || e).slice(0, 120) + ". Ingest continued.");
    }
  }
  const rest = plan.ids.filter(id => !attempted.has(id));
  if (onProgress) onProgress({ phase: "ingest", total: plan.ids.length });
  if (rest.length) {
    try {
      const out = await send(rest, "ingest");
      if (out && out.status === "blocked-no-ingest") return finish({ ...run, result: "blocked", message: out.message || "HTTP Ingest is not set up." });
      tally(out);
    } catch (e) { run.notes.push("Ingest failed: " + String((e && e.message) || e).slice(0, 120)); }
  }
  return finish(run);
  function finish(r) {
    const endedAt = now();
    const out = { ...r, endedAt, durationMs: Math.max(0, endedAt - startedAt) };
    if (!out.result) out.result = out.accepted === 0 ? "failed" : (out.rejected > 0 || out.org.state === "failed" || out.notes.length ? "partial" : "succeeded");
    return out;
  }
}

// ---- one run per VM at a time (Live attacks) ----
function createVmBusy({ now = () => Date.now() } = {}) {
  const busy = new Map();
  return {
    // Claim every VM or none. Returns a release function. Throws a 409 naming the busy VM.
    acquire(vmids, info = {}) {
      const ids = [...new Set((vmids || []).map(Number))].filter(n => Number.isInteger(n) && n > 0);
      for (const id of ids) {
        if (busy.has(id)) throw Object.assign(new Error("VM " + id + " is already running something. Wait for it to finish."), { status: 409, vmid: id });
      }
      const token = Symbol("claim");
      for (const id of ids) busy.set(id, { ...info, vmid: id, since: now(), token });
      let released = false;
      return () => { if (released) return; released = true; for (const id of ids) { const b = busy.get(id); if (b && b.token === token) busy.delete(id); } };
    },
    assertFree(vmids) {
      for (const id of (vmids || []).map(Number)) if (busy.has(id)) throw Object.assign(new Error("VM " + id + " is already running something. Wait for it to finish."), { status: 409, vmid: id });
    },
    get(vmid) { const b = busy.get(Number(vmid)); return b ? { kind: b.kind || null, label: b.label || null, runId: b.runId || null, since: b.since } : null; },
    list() { return [...busy.keys()]; },
  };
}

module.exports = { MODES, TILES, MISSED_GRACE_MS, validateSchedule, nextRunFor, describeSchedule, createDemoStore, tick,
  licenseState, planIngest, orgDue, lightUp, createVmBusy, sumEvents, activityEntries, RUN_HISTORY };
