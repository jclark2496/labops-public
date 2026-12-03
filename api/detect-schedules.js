"use strict";
// Simple, server-side schedules for the Detection Pack: a category set + targets + a plain recurrence
// (daily/weekly at a time, or every N hours). Stored in one JSON file and executed by the api's existing
// tick loop. Deliberately NOT a cron engine -- just enough to say "run the AI apps on TARGET1 every day
// at 09:00". All time math uses the server's local zone (the box is set to the user's zone).
const fs = require("fs");
const crypto = require("crypto");

const RECUR_TYPES = new Set(["daily", "weekly", "interval"]);
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const SCHEDULE_ID = /^sch-[a-f0-9]{10}$/;

function parseHHMM(t) {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(t == null ? "" : t));
  return m ? { h: +m[1], mi: +m[2] } : null;
}

// Validate+normalize a schedule request. `categoryIds` (optional) constrains the categories.
// `chainIds` (optional) constrains attack chains. A schedule needs at least one category OR chain.
function validateSchedule(input, { categoryIds, chainIds, maxTargets = 64, maxCategories = 16, maxChains = 8 } = {}) {
  input = input || {};
  const out = {};
  out.categories = Array.isArray(input.categories) ? [...new Set(input.categories.map(String))] : [];
  out.chains = Array.isArray(input.chains) ? [...new Set(input.chains.map(String))] : [];
  if (!out.categories.length && !out.chains.length) throw new Error("a schedule needs at least one category or attack chain");
  if (out.categories.length > maxCategories) throw new Error("too many categories");
  if (out.chains.length > maxChains) throw new Error("too many attack chains");
  for (const c of out.categories) if (categoryIds && !categoryIds.includes(c)) throw new Error("unknown category: " + c);
  for (const c of out.chains) if (chainIds && !chainIds.includes(c)) throw new Error("unknown attack chain: " + c);
  out.targets = Array.isArray(input.targets) ? [...new Set(input.targets)] : [];
  if (!out.targets.length) throw new Error("a schedule needs at least one target");
  if (out.targets.length > maxTargets) throw new Error("too many targets");
  for (const t of out.targets) if (!Number.isInteger(t) || t <= 0) throw new Error("invalid target vmid");
  const r = input.recurrence || {};
  if (!RECUR_TYPES.has(r.type)) throw new Error("recurrence.type must be daily, weekly or interval");
  const rec = { type: r.type };
  if (r.type === "daily" || r.type === "weekly") {
    if (!parseHHMM(r.time)) throw new Error("recurrence.time must be HH:MM (24h)");
    rec.time = r.time;
    if (r.type === "weekly") {
      const wd = WEEKDAYS.indexOf(String(r.weekday || "").toLowerCase());
      if (wd < 0) throw new Error("recurrence.weekday (sun..sat) is required for a weekly schedule");
      rec.weekday = WEEKDAYS[wd];
    }
  } else {
    const n = Number(r.hours);
    if (!Number.isFinite(n) || n < 1 || n > 168) throw new Error("recurrence.hours must be 1..168");
    rec.hours = Math.floor(n);
  }
  out.recurrence = rec;
  out.label = typeof input.label === "string" ? input.label.slice(0, 80) : "";
  return out;
}

// Next fire time (ms, server-local) strictly after fromMs.
function nextDue(rec, fromMs) {
  if (rec.type === "interval") return fromMs + rec.hours * 3600 * 1000;
  const hm = parseHHMM(rec.time) || { h: 0, mi: 0 };
  const cand = new Date(fromMs);
  cand.setHours(hm.h, hm.mi, 0, 0);
  if (rec.type === "daily") {
    if (cand.getTime() <= fromMs) cand.setDate(cand.getDate() + 1);
    return cand.getTime();
  }
  const target = WEEKDAYS.indexOf(rec.weekday);
  const delta = (target - cand.getDay() + 7) % 7;
  cand.setDate(cand.getDate() + delta);
  if (cand.getTime() <= fromMs) cand.setDate(cand.getDate() + 7);
  return cand.getTime();
}

function describe(rec) {
  if (rec.type === "interval") return "every " + rec.hours + "h";
  if (rec.type === "weekly") return "weekly " + rec.weekday + " " + rec.time;
  return "daily " + rec.time;
}

function createStore({ file, atomicWriteJson, now = () => Date.now(), maxRuns = 50 }) {
  function load() {
    try { const d = JSON.parse(fs.readFileSync(file, "utf8")); if (Array.isArray(d.schedules)) return { schedules: d.schedules, runs: Array.isArray(d.runs) ? d.runs : [] }; } catch {}
    return { schedules: [], runs: [] };
  }
  const save = st => atomicWriteJson(file, st);
  return {
    list() { return load().schedules; },
    runs() { return load().runs; },
    add(valid) {
      const st = load();
      const createdAt = now();
      const s = { id: "sch-" + crypto.randomBytes(5).toString("hex"), ...valid, enabled: true,
        createdAt, lastRunAt: null, nextRunAt: nextDue(valid.recurrence, createdAt), summary: describe(valid.recurrence) };
      st.schedules.push(s); save(st); return s;
    },
    setEnabled(id, enabled) { const st = load(); const s = st.schedules.find(x => x.id === id); if (!s) return null; s.enabled = !!enabled; save(st); return s; },
    remove(id) { const st = load(); const n = st.schedules.length; st.schedules = st.schedules.filter(x => x.id !== id); if (st.schedules.length === n) return false; save(st); return true; },
    due(nowMs) { return load().schedules.filter(s => s.enabled && s.nextRunAt && s.nextRunAt <= nowMs); },
    markRan(id, nowMs) { const st = load(); const s = st.schedules.find(x => x.id === id); if (!s) return; s.lastRunAt = nowMs; s.nextRunAt = nextDue(s.recurrence, nowMs); save(st); },
    recordRun(entry) { const st = load(); st.runs = [{ at: now(), ...entry }, ...st.runs].slice(0, maxRuns); save(st); },
    // Patch the most recent run with this runId (chain runs record "running" first, then the outcome).
    updateRun(runId, patch) { const st = load(); const r = st.runs.find(x => x.runId === runId); if (!r) return null; Object.assign(r, patch); save(st); return r; },
  };
}

// Execute every due schedule exactly once via runFn(schedule)->Promise. Marks ran BEFORE running so a
// slow/looping tick cannot double-fire the same schedule.
async function tick(store, nowMs, runFn) {
  const due = store.due(nowMs);
  for (const s of due) {
    store.markRan(s.id, nowMs);
    try { const result = await runFn(s); store.recordRun({ scheduleId: s.id, categories: s.categories, chains: s.chains || [], targets: s.targets, result: result || "dispatched" }); }
    catch (e) { store.recordRun({ scheduleId: s.id, categories: s.categories, chains: s.chains || [], targets: s.targets, error: String((e && e.message) || e) }); }
  }
  return due.length;
}

module.exports = { validateSchedule, nextDue, parseHHMM, describe, createStore, tick, RECUR_TYPES, WEEKDAYS, SCHEDULE_ID };
