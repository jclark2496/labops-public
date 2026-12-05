"use strict";
// Simulations → Demo data while Light up Fusion runs, and finished runs in Activity.
// Pure store/mapping logic, the Demo data page rendered against a fake host, and server/UI wiring.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const dd = require("../api/demo-data.js");
const { createSimHomeUI } = require("../nginx/html/fusion-sim-home.js");

const read = f => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "labops-lightup-")), "demo-data.json");
const atomicWriteJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const T0 = Date.parse("2026-12-05T15:00:00Z");
const run = (n, extra) => ({ startedAt: T0 + n * 60000, endedAt: T0 + n * 60000 + 16000, durationMs: 16000, trigger: "manual", sims: 65,
  events: 1284, accepted: 65, rejected: 0, org: { state: "applied" }, products: { xdr: 4, itdr: 14 }, notes: [], result: "succeeded", owner: "jason", ...extra });

// ---- run history ----
test("every finished run gets a runId and joins a short history, newest first, capped", () => {
  const file = tmpFile(), store = dd.createDemoStore({ file, atomicWriteJson });
  for (let i = 0; i < dd.RUN_HISTORY + 5; i++) store.recordRun(run(i));
  const st = dd.createDemoStore({ file, atomicWriteJson }).get();
  assert.equal(st.runs.length, dd.RUN_HISTORY);
  assert.equal(st.runs[0].runId, "light-up-" + (T0 + (dd.RUN_HISTORY + 4) * 60000));
  assert.equal(st.lastRun.runId, st.runs[0].runId, "the Demo data Last run and the newest Activity entry are the same run");
  store.recordRun(st.runs[0]);
  assert.equal(store.get().runs.filter(r => r.runId === st.runs[0].runId).length, 1, "recording the same run twice keeps one entry");
});

test("an install from before the history keeps its last run, which shows in Activity", () => {
  const file = tmpFile();
  fs.writeFileSync(file, JSON.stringify({ schedule: { mode: "off" }, lastRun: run(0) }));
  const st = dd.createDemoStore({ file, atomicWriteJson }).get();
  assert.equal(st.runs.length, 1);
  assert.equal(st.runs[0].runId, "light-up-" + T0);
  assert.equal(st.lastRun.runId, "light-up-" + T0);
});

test("Activity entries look like finished tasks, so Activity never polls them", () => {
  const [e] = dd.activityEntries([dd.createDemoStore({ file: tmpFile(), atomicWriteJson }).recordRun(run(0, { trigger: "schedule", result: "partial", accepted: 60, rejected: 5 })).runs[0]]);
  assert.equal(e.id, "light-up-" + T0);
  assert.equal(e.operation, "light-up-fusion");
  assert.equal(e.state, "complete", "not submitting/running: the Activity poller ignores it");
  assert.equal(e.outcome, "partial");
  assert.equal(e.createdAt, new Date(T0).toISOString());
  assert.equal(e.requestedBy, "jason");
  assert.deepEqual({ trigger: e.lightUp.trigger, sims: e.lightUp.sims, accepted: e.lightUp.accepted, rejected: e.lightUp.rejected, org: e.lightUp.org, products: e.lightUp.products },
    { trigger: "schedule", sims: 65, accepted: 60, rejected: 5, org: "applied", products: 2 });
  assert.deepEqual(dd.activityEntries(undefined), []);
});

test("server: Activity lists Light up runs, and the running job carries live counts and the current product", () => {
  const s = read("api/server.js");
  assert.match(s, /const activitySources = \(\) => \[\.\.\.tasks\.values\(\), \.\.\.demoData\.activityEntries\(demoStore\.get\(\)\.runs\)\]/, "Activity sources include the Light up history");
  assert.match(s, /if \(!tasks\.has\(task\.id\)\) return task;/, "Light up rows are not refreshed as tasks");
  assert.match(s, /onProgress\(\{ sent: i \+ 1, total: built\.length, accepted: [^}]+, id: entry\.id \}\)/);
  for (const k of ["accepted: 0, failed: 0, product: null", "job.product = productOf(p.id)"]) assert.ok(s.includes(k), "server.js is missing " + k);
  assert.ok(!/demo-data\/(cancel|stop)/.test(s), "there is no cancel API (the page must not offer Stop)");
});

test("Activity shows a Light up run with its own title, result and summary", () => {
  const js = read("nginx/html/shared.js");
  assert.match(js, /t\.operation === "light-up-fusion"\) return t\.lightUp\?\.trigger === "schedule" \? "Light up Fusion \(scheduled\)" : "Light up Fusion"/);
  assert.match(js, /function lightUpSummary\(t\)/);
  assert.match(js, /dataset\.tipPlace === "below"/, "tooltips can open below their trigger");
});

// ---- the Demo data page ----
function page(view) {
  const host = { innerHTML: "", querySelector: () => null, querySelectorAll: () => [] };
  const ui = createSimHomeUI({ api: async () => view(), esc: s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]),
    spHelp: () => "", host: () => host, connected: () => true, bindFusion: () => {} });
  return { host, ui };
}
const baseView = extra => ({ ingestReady: true, connected: true, tiles: [], totals: { sims: 65, products: 4 },
  org: { people: 25, devices: 21, due: true, reason: "never" }, schedule: { mode: "off" }, lastRun: null, job: null, serverNow: T0 + 30000, ...extra });
const flush = () => new Promise(r => setImmediate(r));

test("running: full-colour button with a spinner and count, live chips and a live Last run card", async () => {
  const job = { status: "running", startedAt: T0, trigger: "manual", phase: "ingest", sent: 18, total: 65, accepted: 17, failed: 1, product: "ITDR" };
  const { host, ui } = page(() => baseView({ job }));
  ui.mount("demo"); await flush();
  const h = host.innerHTML;
  ui.dispose();
  const btn = h.match(/<button[^>]*id="simHomeLight"[^>]*>.*?<\/button>/)[0];
  assert.ok(!/\sdisabled/.test(btn), "the running button is not disabled (no faded look)");
  assert.match(btn, /aria-disabled="true"/);
  assert.match(btn, /hm-spin/);
  assert.match(btn, /Sending… 18\/65/);
  assert.ok(!h.includes("hm-prog"), "no detached progress bar");
  assert.match(h, /hm-step is-done[^>]*data-tip-place="below"/, "Organization is done once logs are sending");
  assert.match(h, /hm-step is-run" style="--p:28%"/, "Log sims fills to 18/65");
  assert.match(h, /<span class="hm-st">18\/65<\/span>/);
  assert.ok(!h.includes("Nothing sent yet"), "the Last run card shows the live run");
  assert.match(h, /17 accepted · <span class="hm-bad">1 not accepted/);
  assert.match(h, />ITDR</);
  assert.ok(!/>Stop</.test(h), "no Stop button: there is no cancel API");
});

test("organization phase: Organization chip runs, Log sims waits", async () => {
  const { host, ui } = page(() => baseView({ job: { status: "running", startedAt: T0, phase: "organization", sent: 0, total: 65 } }));
  ui.mount("demo"); await flush(); ui.dispose();
  assert.match(host.innerHTML, /hm-step is-run"[^>]*data-tip="First time/);
  assert.match(host.innerHTML, /Updating Organization…/);
  assert.match(host.innerHTML, /<dt>Now<\/dt><dd>Organization/);
});

test("done: chips show how the run went and View in Activity deep-links to the run", async () => {
  let n = 0;
  const last = { ...run(0), runId: "light-up-" + T0, org: { state: "unchanged" } };
  const { host, ui } = page(() => n++ === 0 ? baseView({ job: { status: "running", startedAt: T0, phase: "ingest", sent: 64, total: 65 } })
    : baseView({ org: { people: 25, devices: 21, due: false, reason: "unchanged" }, lastRun: last, job: { status: "done", result: "succeeded" } }));
  ui.mount("demo"); await flush();
  // the second load (the finish) goes through the same loader the poller uses
  ui.mount("demo"); await flush(); ui.dispose();
  const h = host.innerHTML;
  assert.ok(h.includes('href="#/activity/task/light-up-' + T0 + '">View in Activity'), "deep link to the Activity entry");
  assert.match(h, /hm-step is-skip/, "unchanged Organization reads as skipped");
  assert.match(h, /hm-step is-done/, "Log sims done");
  assert.match(h, /<span class="hm-st">65\/65<\/span>/);
  assert.ok(!/aria-disabled/.test(h));
});

test("datetime input is wide enough for the full date and time; ships the new cache versions", () => {
  const css = read("nginx/html/shared.css");
  const w = css.match(/\.hm-schedrow input\.hm-time\{width:([\d.]+)rem/);
  assert.ok(w && Number(w[1]) >= 14, "datetime-local needs about 14rem for 12/05/2026, 01:00 PM plus the picker");
  assert.ok(!/\.hm-prog[{ ]/.test(css), "the detached bar is gone");
  assert.match(css, /\.btn\.hm-big\.is-running[^{]*\{opacity:1/);
  const html = read("nginx/html/index.html");
  assert.ok(!html.includes("fusion-sim-home.js?v=h1\""), "bump the Demo data script version");
});
