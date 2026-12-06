"use strict";
// Simulations IA v2, phase 3: Setup page and the per-sim "Result in Fusion" readback (read-only).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const rb = require("../api/fusion-readback.js");
const catalog = require("../api/detect-pack-catalog.js");
const variety = require("../api/container-log-variety.js");

const read = f => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const MIN = 60000;
const T0 = Date.parse("2026-12-04T16:00:00Z");

test("last activity per sim comes from log sends, VM runs and chain steps", () => {
  const runs = [
    { kind: "populate-fusion", startedAt: T0, endedAt: T0 + MIN, results: [
      { id: "m365-impossible-travel", status: "accepted" }, { id: "m365-mfa-fatigue", status: "rejected" }] },
    { kind: "vm-run", startedAt: T0 + 2 * MIN, endedAt: T0 + 3 * MIN, results: [
      { vmid: 201, scenario: "eicar-av", status: "ran" }, { vmid: 201, scenario: "amsi", status: "blocked" }] },
    { kind: "chain", chainId: "ai-data-exfil", vmid: 201, startedAt: T0 + 4 * MIN, steps: [
      { stepId: "collection-discover", scenario: "exfil-collect", status: "ran", at: T0 + 4 * MIN }],
      logSteps: [{ stepId: "exfil-m365", logVariant: "m365-mass-download", status: "accepted", at: T0 + 5 * MIN }] },
  ];
  const last = rb.lastActivityBySim(runs, { aiRun: { status: "accepted", timestamp: "2026-12-04T16:10:00Z" } });
  assert.equal(last.get("m365-impossible-travel").how, "logs");
  assert.ok(!last.has("m365-mfa-fatigue"), "rejected sends are not counted");
  assert.equal(last.get("eicar-av").target, 201);
  assert.ok(!last.has("amsi"), "blocked VM runs are not counted");
  assert.ok(last.has("exfil-collect"));
  assert.equal(last.get("m365-mass-download").how, "logs");
  assert.equal(last.get("ai-single-event").how, "single");
});

test("readback: not-run, waiting, detected and not-seen", () => {
  const sims = [
    { id: "m365-impossible-travel", expectedDetection: "impossible travel" },
    { id: "eicar-av", expectedDetection: "EICAR" },
    { id: "m365-mfa-fatigue", expectedDetection: "MFA fatigue" },
    { id: "fw-port-scan", expectedDetection: "port scan" },
  ];
  const runs = [
    { kind: "populate-fusion", endedAt: T0, results: [{ id: "m365-impossible-travel", status: "accepted" }, { id: "m365-mfa-fatigue", status: "accepted" }] },
    { kind: "vm-run", endedAt: T0 - 180 * MIN, results: [{ vmid: 201, scenario: "eicar-av", status: "ran" }] },
  ];
  const detections = [{ id: "d1", title: "Impossible Travel: sign-in from Lagos", createdAt: new Date(T0 + 10 * MIN).toISOString() }];
  const out = rb.buildReadback({ sims, runs, detections, checkedAt: new Date(T0 + 20 * MIN).toISOString(),
    window: { since: new Date(T0 - 200 * MIN).toISOString() }, nowMs: T0 + 20 * MIN });
  const by = Object.fromEntries(out.sims.map(s => [s.id, s]));
  assert.equal(by["m365-impossible-travel"].result, "detected");
  assert.equal(by["m365-impossible-travel"].matches[0].title, "Impossible Travel: sign-in from Lagos");
  assert.equal(by["m365-mfa-fatigue"].result, "waiting", "inside the SLA window");
  assert.equal(by["eicar-av"].result, "not-seen", "window passed with no match");
  assert.equal(by["fw-port-scan"].result, "not-run");
  assert.deepEqual(out.summary, { detected: 1, waiting: 1, "not-seen": 1, "not-run": 1 });
});

test("detections outside the window after the run are ignored", () => {
  const sims = [{ id: "eicar-av" }];
  const runs = [{ kind: "vm-run", endedAt: T0, results: [{ scenario: "eicar-av", status: "ran" }] }];
  const detections = [{ title: "EICAR-AV Test", createdAt: new Date(T0 - 120 * MIN).toISOString() }];
  const out = rb.buildReadback({ sims, runs, detections, window: {}, nowMs: T0 + 5 * MIN });
  assert.equal(out.sims[0].result, "waiting");
});

test("every catalog sim has match keywords, and short keywords match whole words", () => {
  const products = catalog.buildProducts({ manifest: catalog.loadManifest(), logVariety: variety.varietyCatalog() }).products;
  const items = products.flatMap(p => p.items);
  assert.equal(items.length, 88);
  for (const i of items) assert.ok(rb.matchGroupsFor(i).length, i.id + " has match keywords");
  assert.equal(rb.titleMatches("Beacon to C2 server", rb.matchGroupsFor({ id: "fw-c2-beacon-fgt" })), true);
  assert.equal(rb.titleMatches("ec2 instance", rb.matchGroupsFor({ id: "fw-c2-beacon-fgt" })), false);
});

test("readback endpoint is a GET that only uses the read-only detection search", () => {
  const server = read("api/server.js");
  assert.match(server, /path === "\/sophos\/simulations\/detect-pack\/fusion-results" && req\.method === "GET"/);
  assert.match(server, /path === "\/sophos\/simulations\/detect-pack\/fusion-detections" && req\.method === "GET"/);
  const fn = server.slice(server.indexOf("async function fusionResultsReadback"), server.indexOf("async function detectTargets"));
  assert.match(fn, /sophos\.detectionSearch\(/);
  assert.ok(!/method:\s*"(POST|PUT|PATCH|DELETE)"/.test(fn));
  assert.ok(!/configure|toggle|tamper/i.test(fn.replace(/\/\/.*$/gm, "")), "no tenant changes in the readback");
  assert.match(server, /async function fusionDetectionsReadback/);
  const sophos = read("api/sophos.js");
  assert.match(sophos, /DETECTION_FIELDS_RICH/);
  assert.match(sophos, /threat_score_v2/);
  assert.match(sophos, /query LabOpsPilotDetections/);
  assert.ok(!/mutation /.test(sophos));
});

test("Setup page shows pack status per VM, Organization summary and Fusion delivery", () => {
  const ui = read("nginx/html/fusion-simulations.js");
  assert.match(ui, /Detection Pack on your VMs/);
  assert.match(ui, /data-sp-pack="install"/);
  assert.match(ui, /data-sp-pack="probe"/);
  assert.match(ui, /data-sp-pack="cleanup"/);
  assert.match(ui, /href="#\/system\/sophos">Edit Organization</);
  assert.match(ui, /Fusion delivery/);
  assert.ok(!ui.includes("arrive here in a later update"));
  assert.match(ui, /id="simDpFusionCheck"/);
  assert.match(ui, /<th>Result in Fusion<\/th>/);
});
