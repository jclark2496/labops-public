"use strict";
// Simulations → Demo data and Live attacks: Light up Fusion orchestration, schedule persistence, Organization
// change detection and the per-VM busy guard. Pure logic (api/demo-data.js) plus wiring/file checks.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const dd = require("../api/demo-data.js");
const variety = require("../api/container-log-variety.js");
const catalog = require("../api/detect-pack-catalog.js");

const read = f => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "labops-demo-")), "demo-data.json");
const atomicWriteJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const T0 = Date.parse("2026-12-04T15:00:00");
const ALL_LICENSED = { status: "ready", products: { endpoint: "licensed", xdr: "licensed", itdr: "licensed", "ai-defense": "licensed", firewall: "licensed", email: "licensed", ndr: "not-licensed" } };

function realPlan(licenses) {
  const manifest = catalog.loadManifest();
  return dd.planIngest({ logVariety: variety.varietyCatalog(), vmSims: manifest.scenarios.map(s => ({ id: s.id, product: s.product })), licenses });
}

// ---- which sims, which products ----
test("licensed products only; unknown counts as included; Email & cloud folds into XDR", () => {
  const all = realPlan(ALL_LICENSED);
  assert.deepEqual(all.tiles.map(t => t.id), ["endpoint", "xdr", "itdr", "ai-defense", "firewall"]);
  const by = Object.fromEntries(all.tiles.map(t => [t.id, t]));
  assert.equal(by.endpoint.simCount, 0, "Endpoint has no ingest sims");
  assert.equal(by.endpoint.vmCount, 14);
  assert.equal(by.xdr.simCount, 4, "2 XDR + 2 Email & cloud");
  assert.ok(by.itdr.simCount >= 14 && by["ai-defense"].simCount >= 37 && by.firewall.simCount === 10);
  assert.equal(all.ids.length, 4 + by.itdr.simCount + by["ai-defense"].simCount + 10);
  assert.equal(all.productCount, 4, "Endpoint has nothing to send, so it is not counted");

  const noFw = realPlan({ status: "ready", products: { ...ALL_LICENSED.products, firewall: "not-licensed" } });
  assert.equal(noFw.tiles.find(t => t.id === "firewall").included, false);
  assert.equal(noFw.ids.length, all.ids.length - 10);

  const unknown = realPlan({ status: "unavailable", products: { endpoint: "unknown", xdr: "unknown", itdr: "unknown", "ai-defense": "unknown", firewall: "unknown" } });
  assert.equal(unknown.ids.length, all.ids.length, "unknown licence status counts as included");
  assert.equal(realPlan(null).ids.length, all.ids.length, "no licence data at all counts as included");
});

test("the plan never contains a VM sim", () => {
  const vmIds = new Set(catalog.loadManifest().scenarios.map(s => s.id));
  assert.ok(realPlan(null).ids.every(id => !vmIds.has(id)));
});

// ---- Organization change detection ----
test("Organization step is due when never populated or the hash changed", () => {
  assert.deepEqual(dd.orgDue({ hash: "a1", lastHash: null, hasIdentitySims: true }), { due: true, reason: "never" });
  assert.deepEqual(dd.orgDue({ hash: "a1", lastHash: "a1", hasIdentitySims: true }), { due: false, reason: "unchanged" });
  assert.deepEqual(dd.orgDue({ hash: "b2", lastHash: "a1", hasIdentitySims: true }), { due: true, reason: "changed" });
  assert.equal(dd.orgDue({ hash: "b2", lastHash: "a1", hasIdentitySims: false }).due, false);
});

function fakeSend(opts = {}) {
  const calls = [];
  const send = async (ids, label) => {
    calls.push({ ids: ids.slice(), label });
    if (opts.throwFor === label) throw new Error("ingest exploded");
    return { status: "completed", accepted: opts.rejectFor === label ? 0 : ids.length, rejected: opts.rejectFor === label ? ids.length : 0,
      results: ids.map(id => ({ id, count: 3, status: opts.rejectFor === label ? "rejected" : "accepted" })) };
  };
  return { send, calls };
}

test("Light up Fusion: Organization first when new, then the rest, nothing sent twice", async () => {
  const plan = realPlan(ALL_LICENSED);
  const { send, calls } = fakeSend();
  const run = await dd.lightUp({ plan, org: { hash: "h1", lastHash: null, people: 24, devices: 31 }, send });
  assert.deepEqual(calls.map(c => c.label), ["organization", "ingest"]);
  assert.deepEqual(calls[0].ids, plan.orgIds);
  const sent = calls.flatMap(c => c.ids);
  assert.equal(new Set(sent).size, sent.length, "no sim is sent twice");
  assert.equal(sent.length, plan.ids.length, "every licensed ingest sim is sent");
  assert.equal(run.org.state, "applied");
  assert.equal(run.result, "succeeded");
  assert.equal(run.events, plan.ids.length * 3);
  assert.equal(run.sims, plan.ids.length);
  assert.ok(run.durationMs >= 0 && run.endedAt >= run.startedAt);
  assert.ok(run.products.itdr.sims > 0 && run.products.firewall.events > 0);
});

test("Light up Fusion: unchanged Organization skips the org step but still sends every sim", async () => {
  const plan = realPlan(ALL_LICENSED);
  const { send, calls } = fakeSend();
  const run = await dd.lightUp({ plan, org: { hash: "h1", lastHash: "h1" }, send });
  assert.deepEqual(calls.map(c => c.label), ["ingest"]);
  assert.equal(calls[0].ids.length, plan.ids.length);
  assert.equal(run.org.state, "unchanged");
});

test("an Organization failure does not block ingest and shows in the summary", async () => {
  const plan = realPlan(ALL_LICENSED);
  for (const opts of [{ rejectFor: "organization" }, { throwFor: "organization" }]) {
    const { send, calls } = fakeSend(opts);
    const run = await dd.lightUp({ plan, org: { hash: "h2", lastHash: "h1" }, send });
    assert.deepEqual(calls.map(c => c.label), ["organization", "ingest"], "ingest still runs");
    assert.equal(run.org.state, "failed");
    assert.equal(run.result, "partial");
    assert.match(run.notes.join(" "), /Organization step failed/);
    assert.ok(run.accepted > 0);
    assert.ok(!calls[1].ids.some(id => plan.orgIds.includes(id)), "identity sims are not retried in the ingest step");
  }
});

test("no HTTP Ingest blocks the run instead of faking it", async () => {
  const plan = realPlan(ALL_LICENSED);
  const run = await dd.lightUp({ plan, org: { hash: "h", lastHash: "h" }, send: async () => ({ status: "blocked-no-ingest", results: [], message: "set it up" }) });
  assert.equal(run.result, "blocked");
  assert.equal(run.events, 0);
});

test("a run where everything is rejected is a failure", async () => {
  const plan = realPlan(ALL_LICENSED);
  const { send } = fakeSend({ rejectFor: "ingest" });
  const run = await dd.lightUp({ plan, org: { hash: "h", lastHash: "h" }, send });
  assert.equal(run.result, "failed");
});

// ---- schedule: validation, persistence, restart, firing ----
test("schedule validation: off, every 6h, daily time, one-off in the future", () => {
  assert.deepEqual(dd.validateSchedule({ mode: "off" }), { mode: "off" });
  assert.deepEqual(dd.validateSchedule({ mode: "every6h" }), { mode: "every6h" });
  assert.deepEqual(dd.validateSchedule({ mode: "daily", time: "7:30" }), { mode: "daily", time: "07:30" });
  assert.throws(() => dd.validateSchedule({ mode: "daily", time: "25:00" }), /time/);
  assert.throws(() => dd.validateSchedule({ mode: "weekly" }), /Choose/);
  assert.throws(() => dd.validateSchedule({ mode: "oneoff", at: T0 - 1000 }, T0), /future/);
  assert.throws(() => dd.validateSchedule({ mode: "oneoff", at: "not a date" }, T0), /date/);
  assert.equal(dd.validateSchedule({ mode: "oneoff", at: T0 + 3600000 }, T0).at, T0 + 3600000);
});

test("next run: every 6h, daily rolls to tomorrow, one-off, off", () => {
  assert.equal(dd.nextRunFor({ mode: "every6h" }, T0), T0 + 6 * 3600000);
  assert.equal(new Date(dd.nextRunFor({ mode: "daily", time: "16:00" }, T0)).getHours(), 16);
  assert.equal(dd.nextRunFor({ mode: "daily", time: "16:00" }, T0) - T0, 3600000);
  assert.equal(dd.nextRunFor({ mode: "daily", time: "07:30" }, T0) - T0, 16.5 * 3600000);
  assert.equal(dd.nextRunFor({ mode: "oneoff", at: T0 + 5 }, T0), T0 + 5);
  assert.equal(dd.nextRunFor({ mode: "oneoff", at: T0 - 5 }, T0), null);
  assert.equal(dd.nextRunFor({ mode: "off" }, T0), null);
});

test("schedule, last run and Organization hash survive a restart (new store, same file)", () => {
  const file = tmpFile();
  const a = dd.createDemoStore({ file, atomicWriteJson, now: () => T0 });
  a.setSchedule(dd.validateSchedule({ mode: "daily", time: "07:30" }, T0));
  a.recordRun({ startedAt: T0, endedAt: T0 + 90000, durationMs: 90000, events: 1284, result: "succeeded", sims: 54 });
  a.setOrg({ hash: "abc123", at: T0 });
  const b = dd.createDemoStore({ file, atomicWriteJson, now: () => T0 + 1000 });
  const st = b.get();
  assert.deepEqual(st.schedule, { mode: "daily", time: "07:30" });
  assert.equal(st.nextRunAt, dd.nextRunFor({ mode: "daily", time: "07:30" }, T0));
  assert.equal(st.lastRun.events, 1284);
  assert.equal(st.lastRun.durationMs, 90000);
  assert.equal(st.org.hash, "abc123");
});

test("a corrupt or missing file falls back to Off", () => {
  const file = tmpFile();
  assert.equal(dd.createDemoStore({ file, atomicWriteJson }).get().schedule.mode, "off");
  fs.writeFileSync(file, "{not json");
  assert.equal(dd.createDemoStore({ file, atomicWriteJson }).get().schedule.mode, "off");
  fs.writeFileSync(file, JSON.stringify({ schedule: { mode: "hourly" } }));
  assert.equal(dd.createDemoStore({ file, atomicWriteJson }).get().schedule.mode, "off");
});

test("tick fires a due schedule once and advances it; a one-off turns itself off", async () => {
  const file = tmpFile();
  let clock = T0;
  const store = dd.createDemoStore({ file, atomicWriteJson, now: () => clock });
  store.setSchedule(dd.validateSchedule({ mode: "every6h" }, T0));
  let fired = 0;
  assert.equal(await dd.tick(store, T0 + 1000, async () => { fired++; }), "idle", "not due yet");
  const due = T0 + 6 * 3600000 + 1000;
  assert.equal(await dd.tick(store, due, async () => { fired++; }), "fired");
  assert.equal(await dd.tick(store, due + 10000, async () => { fired++; }), "idle", "second tick does not double-fire");
  assert.equal(fired, 1);
  assert.equal(store.get().nextRunAt, due + 6 * 3600000);

  store.setSchedule(dd.validateSchedule({ mode: "oneoff", at: clock + 60000 }, clock));
  assert.equal(await dd.tick(store, clock + 61000, async () => { fired++; }), "fired");
  assert.equal(store.get().schedule.mode, "off");
  assert.equal(store.get().nextRunAt, null);
});

test("a schedule missed while the api was down is skipped, not fired hours late", async () => {
  const file = tmpFile();
  const store = dd.createDemoStore({ file, atomicWriteJson, now: () => T0 });
  store.setSchedule(dd.validateSchedule({ mode: "daily", time: "16:00" }, T0));
  let fired = 0;
  const late = T0 + 6 * 3600000; // 9 pm, five hours after the 4 pm slot
  assert.equal(await dd.tick(store, late, async () => { fired++; }), "missed");
  assert.equal(fired, 0);
  assert.equal(store.get().lastMissedAt, late);
  assert.ok(store.get().nextRunAt > late, "the next slot is tomorrow");
});

// ---- one run per VM; different VMs in parallel ----
test("per-VM busy: a busy VM refuses a second run, other VMs run in parallel", () => {
  const busy = dd.createVmBusy({ now: () => T0 });
  const releaseA = busy.acquire([201], { kind: "chain", label: "ransomware-intrusion" });
  assert.equal(busy.get(201).kind, "chain");
  assert.equal(busy.get(202), null);
  assert.throws(() => busy.acquire([201], { kind: "vm-run" }), e => e.status === 409 && e.vmid === 201);
  const releaseB = busy.acquire([202], { kind: "vm-run" });
  assert.deepEqual(busy.list().sort(), [201, 202]);
  releaseA();
  assert.equal(busy.get(201), null);
  assert.ok(busy.get(202));
  releaseA(); // releasing twice is harmless
  releaseB();
  assert.deepEqual(busy.list(), []);
});

test("per-VM busy: claiming several VMs is all or nothing", () => {
  const busy = dd.createVmBusy();
  busy.acquire([5], {});
  assert.throws(() => busy.acquire([4, 5, 6], {}), /already running/);
  assert.equal(busy.get(4), null, "VM 4 was not claimed by the failed attempt");
  assert.throws(() => busy.assertFree([6, 5]), /VM 5/);
});

test("a stale release cannot free a newer claim", () => {
  const busy = dd.createVmBusy();
  const r1 = busy.acquire([9], {});
  r1();
  const r2 = busy.acquire([9], { kind: "vm-run" });
  r1();
  assert.ok(busy.get(9), "the second claim is still held");
  r2();
  assert.equal(busy.get(9), null);
});

// ---- wiring and files (we were bitten by missing COPY lines before) ----
test("server wires the routes, the scheduler tick and the busy guard", () => {
  const s = read("api/server.js");
  for (const needle of ['"/sophos/simulations/demo-data"', '"/sophos/simulations/demo-data/run"', '"/sophos/simulations/demo-data/schedule"',
    '"/sophos/simulations/live"', "demoData.tick(", "runDetectCategoriesGuarded(", "runDetectChainsGuarded({ chains, targets", "vmBusy.assertFree(targets)", "vmBusy.acquire(args && args.targets"])
    assert.ok(s.includes(needle), "server.js is missing " + needle);
});

test("the Dockerfile copies every new api file and the web UI ships the new script", () => {
  const d = read("api/Dockerfile");
  assert.match(d, /api\/demo-data\.js/, "Dockerfile must COPY api/demo-data.js");
  const html = read("nginx/html/index.html");
  assert.match(html, /<script src="fusion-sim-home\.js[^"]*" defer><\/script>/);
  assert.ok(fs.existsSync(path.join(__dirname, "..", "nginx/html/fusion-sim-home.js")));
  assert.ok(html.indexOf("fusion-sim-home.js") < html.indexOf("fusion-simulations.js"), "the home module loads before Simulations uses it");
});
