"use strict";
// plan(): world + window + ledger snapshot -> SimEvent[] and Expectation[]. Pure and deterministic:
// the same world, days and ledger snapshot always give the same events, ids, ports and session numbers.
const { createRng } = require("./rng");
const { uuid, intFrom } = require("./ids");
const { instant, isWorkday, weekday, daysInWindow, minutes } = require("./calendar");
const { planRotation } = require("../rotation/hero-rotation");
const { vendorEmitter } = require("../emitters");
const { planPilot, PILOT } = require("../scenarios/detections-pilot");

const INTENSITY = { quiet: 0.5, normal: 1, busy: 2 };
const M365_PER_DAY = { Exchange: [6, 14], SharePoint: [4, 14], MicrosoftTeams: [2, 8], OneDrive: [0, 4] };
const FILES = ["Q4-forecast.xlsx", "Onboarding-checklist.docx", "Vendor-list.xlsx", "Board-deck.pptx", "Runbook.docx", "Pricing-2027.xlsx"];

function workSpan(person, role, day, zone, rng) {
  const s = minutes(role.hours.start) + Math.round(rng.normal(0, role.hours.start_sd || 20));
  const e = minutes(role.hours.end) + Math.round(rng.normal(0, role.hours.end_sd || 30));
  const at = m => instant(day, `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`, zone);
  return [at(Math.max(300, s)), at(Math.min(1380, Math.max(s + 240, e)))];
}

function choosePersonApps(person, role, day, rng) {
  const wd = weekday(day), apps = [];
  for (const a of role.ai.daily) apps.push([a, 3]);
  for (const a of role.ai.weekly) if (createRng("weekly-day", person.id, a).int(1, 5) === wd) apps.push([a, 2]);
  return apps;
}

function plan(idx, opts) {
  const { startDay, endDay, nowMs = Infinity, intensity = "normal", ledger = {} } = opts;
  const w = idx.world, zone = w.timezone, mult = INTENSITY[intensity] ?? 1;
  const seenApps = new Set(ledger.seenApps || []);
  const lastDet010 = { ...(ledger.lastDet010 || {}) };
  const events = [];
  const pilotSteps = [];
  const add = (ev) => { ev.id = uuid("ev", w.id, ev.day, ev.kind, ev.actor, ev.atMs, ev.attrs?.app || ev.attrs?.workload || "", ev.n || 0); ev.at = new Date(ev.atMs).toISOString(); events.push(ev); return ev; };

  const mode = opts.mode || "company";
  for (const day of daysInWindow(startDay, endDay)) {
    if (!isWorkday(day, w.calendar)) continue;
    const dayRng = createRng(w.seed, day);
    if (mode === "single-user") {
      // Detections-first: everything runs as the existing TARGET1 user. No rotation, no 25-person baseline.
      const su = idx.singleUser;
      if (!su) throw new Error("single-user mode needs world.single_user");
      const device = idx.devices.get(su.device);
      const srng = dayRng.fork("single-user");
      // A light day of real AI browsing from TARGET1 (seen by the real firewall + endpoint).
      const launcherApps = (w.rotations?.["vm200-heroes"]?.launcher_apps) || idx.world.apps.ai.map(a => a.id);
      const base = instant(day, "09:30", zone);
      const visits = srng.int(4, 8);
      for (let k = 0; k < visits; k++)
        add({ day, n: k, atMs: base + srng.int(0, 7 * 3600) * 1000, kind: "ai.visit", actor: su.id, device: device.id, site: device.site,
          attrs: { app: srng.pick(launcherApps) }, route: { emitter: null, sink: "launcher", observedBy: ["sophos-firewall-real", "sophos-endpoint"] } });
      // The ordered pilot pack.
      if (opts.pilot !== false) {
        const pp = planPilot({ idx, day, nowMs, user: su, which: opts.pilotWhich || null });
        for (const ev of pp.events) { events.push(ev); }
        for (const st of pp.steps) pilotSteps.push({ ...st, day });
      }
      continue;
    }
    // 1. Hero rotation on bound VMs.
    const heroPresent = new Set();
    for (const [rid, rot] of Object.entries(w.rotations || {})) {
      for (const s of planRotation({ day, rotationId: rid, rotation: rot, idx, rng: dayRng.fork("rotation", rid) })) {
        heroPresent.add(s.member);
        const device = idx.devices.get(rot.device);
        add({ day, atMs: s.logonMs, kind: "hero.session", actor: s.member, device: device.id, site: device.site,
          attrs: { login: s.login, vmid: s.vmid, logoffMs: s.logoffMs, sessionId: s.id, actions: s.actions.length },
          route: { emitter: null, sink: "launcher" } });
        s.actions.forEach((a, n) => add({ day, atMs: a.atMs, n, kind: "ai.visit", actor: s.member, device: device.id, site: device.site,
          attrs: { app: a.app, session: s.id }, route: { emitter: null, sink: "launcher", observedBy: ["sophos-firewall-real", "sophos-endpoint"] } }));
      }
    }
    // 2. Everyone's baseline (heroes get M365 + Entra history; their web traffic is real, from the launcher).
    for (const person of w.people) {
      const role = w.roles[person.role], prng = dayRng.fork("person", person.id);
      const remote = (person.remote_days || []).includes(weekday(day));
      const siteId = remote ? "remote" : person.site, site = idx.sites.get(siteId);
      if (person.hero && !remote && !heroPresent.has(person.id)) continue;
      const [start, end] = workSpan(person, role, day, zone, prng.fork("span"));
      add({ day, atMs: start + prng.int(0, 120) * 1000, kind: "entra.signin", actor: person.id, device: person.device, site: siteId,
        attrs: { result: "success" }, route: { emitter: "entra", sink: "http-ingest" } });
      for (const [workload, [lo, hi]] of Object.entries(M365_PER_DAY)) {
        const n = Math.round(prng.int(lo, hi) * mult);
        for (let k = 0; k < n; k++) add({ day, n: k, atMs: start + Math.floor(prng.float() * (end - start)), kind: "m365.op", actor: person.id,
          device: person.device, site: siteId, attrs: { workload, file: prng.pick(FILES) }, route: { emitter: "m365", sink: "http-ingest" } });
      }
      if (person.hero && !remote) continue; // hero web traffic comes from the real VM
      const pool = choosePersonApps(person, role, day, prng.fork("apps"));
      if (prng.chance(role.ai.experiment_rate)) {
        const others = w.apps.ai.map(a => a.id).filter(a => !pool.some(([p]) => p === a));
        if (others.length) pool.push([prng.pick(others), 1]);
      }
      const visits = Math.max(0, Math.round(prng.normal(role.ai_visits_per_day * mult, 1.5)));
      const emitter = vendorEmitter[site.firewall.vendor];
      for (let k = 0; k < visits && pool.length; k++)
        add({ day, n: k, atMs: start + Math.floor(prng.float() * (end - start)), kind: "ai.visit", actor: person.id, device: person.device,
          site: siteId, attrs: { app: prng.weighted(pool) }, route: { emitter, sink: idxSink(emitter) } });
    }
  }
  events.sort((a, b) => a.atMs - b.atMs || a.id.localeCompare(b.id));
  // 3. Per-firewall wire details assigned in time order: monotonic session ids and sequence numbers.
  const counters = new Map();
  for (const ev of events) {
    if (ev.kind !== "ai.visit" || !ev.route.emitter) continue;
    const fw = idx.sites.get(ev.site).firewall.name, key = fw + "|" + ev.day;
    const c = counters.get(key) ?? { n: 0, last: intFrom(10000, 900000, "session-base", fw, ev.day) };
    c.n++; c.last += intFrom(1, 7, "stride", ev.id); counters.set(key, c);
    ev.sessionId = c.last;
    ev.sport = intFrom(49152, 65535, "sport", ev.id);
    ev.bytesOut = intFrom(80, 2400, "bytes", ev.id);
    ev.sequenceNo = (7300000000000000000n + BigInt(Math.floor(ev.atMs / 1000)) * 1000n + BigInt(c.n % 1000)).toString();
    ev.receivedLagMs = intFrom(5, 15, "lag", ev.id) * 1000;
  }
  // 4. Expectations (what Fusion should do), using and updating the ledger snapshot in time order.
  const expectations = [];
  for (const ev of events) {
    if (ev.atMs > nowMs) continue;
    if (ev.kind === "pilot.vm-action") {
      const e = ev.attrs.expect || {};
      expectations.push({ eventId: ev.id, surface: "detection", scenario: ev.scenario, rule: e.detection || null,
        slaMin: e.slaMin || 30, confidence: "endpoint-action", expect: "new", expectDevice: idx.devices.get(ev.device).hostname });
      continue;
    }
    if (ev.kind !== "ai.visit") {
      if (ev.route.sink === "http-ingest") expectations.push({ eventId: ev.id, surface: "datalake", slaMin: 15 });
      continue;
    }
    const app = idx.apps.get(ev.attrs.app);
    const thirdParty = ["fortigate", "paloalto"].includes(ev.route.emitter);
    expectations.push({ eventId: ev.id, surface: "datalake", slaMin: thirdParty ? 20 : 15 });
    expectations.push({ eventId: ev.id, surface: "ai-activity", app: app.name, slaMin: 45, confidence: thirdParty ? "unverified-source" : "proven-source",
      expectDevice: ev.route.sink === "launcher" ? idx.devices.get(ev.device).hostname : null });
    if (!seenApps.has(app.id)) { expectations.push({ eventId: ev.id, surface: "detection", rule: "DET-011", app: app.name, expect: "new", slaMin: 60 }); seenApps.add(app.id); }
    if (app.high_risk) expectations.push({ eventId: ev.id, surface: "detection", rule: "DET-900", app: app.name, expect: "may-fire", slaMin: 60 });
    if (!app.sanctioned) {
      const last = lastDet010[app.id];
      const fresh = last === undefined || ev.atMs - last >= 60 * 60000;
      expectations.push({ eventId: ev.id, surface: "detection", rule: "DET-010", app: app.name, expect: fresh ? "may-fire" : "suppressed", slaMin: 60 });
      if (fresh) lastDet010[app.id] = ev.atMs;
    }
  }
  return { events, expectations, pilotSteps, ledgerAfter: { seenApps: [...seenApps], lastDet010 } };
}
function idxSink(emitter) { return emitter === "sfos" ? "http-ingest" : "syslog"; }
module.exports = { plan, INTENSITY };
