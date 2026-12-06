"use strict";
// Dec 6 fixes: ran-blocked status, traffic-only sims, and manifest wiring for amsi / exfil-stage / exfil-cloud-web.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const rb = require("../api/fusion-readback.js");
const catalog = require("../api/detect-pack-catalog.js");

const T0 = Date.parse("2026-12-06T03:08:20Z"), MIN = 60000;

test("ransom-canary: a guest-transport error plus an Impact_6a detection reads as detected, ran-blocked", () => {
  const sims = [{ id: "ransom-canary", expectedDetection: "Ransomware behaviour" }];
  const runs = [{ kind: "vm-run", endedAt: T0, results: [{ vmid: 200, scenario: "ransom-canary", status: "error", diagnostic: "guest-transport" }] }];
  const detections = [{ id: "d1", title: "Impact_6a (T1486): Process activity blocked (C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe)",
    createdAt: new Date(T0 + 2 * MIN).toISOString() }];
  const out = rb.buildReadback({ sims, runs, detections, checkedAt: new Date(T0 + 10 * MIN).toISOString(), window: {}, nowMs: T0 + 10 * MIN });
  assert.equal(out.sims[0].result, "detected");
  assert.equal(out.sims[0].runStatus, "ran-blocked");
});

test("a guest-transport error with no detection is still a run (not 'not-run') and is flagged", () => {
  const sims = [{ id: "ransom-canary", expectedDetection: "Ransomware behaviour", slaMin: 30 }];
  const runs = [{ kind: "vm-run", endedAt: T0, results: [{ vmid: 200, scenario: "ransom-canary", status: "error", diagnostic: "guest-transport" }] }];
  const out = rb.buildReadback({ sims, runs, detections: [], checkedAt: "x", window: {}, nowMs: T0 + 120 * MIN });
  assert.equal(out.sims[0].result, "not-seen");
  assert.equal(out.sims[0].runStatus, "transport-lost");
});

test("other run errors still do not count as a run", () => {
  const sims = [{ id: "amsi", expectedDetection: "AMSI" }];
  const runs = [{ kind: "vm-run", endedAt: T0, results: [{ vmid: 200, scenario: "amsi", status: "error", diagnostic: "guest-auth" }] }];
  const out = rb.buildReadback({ sims, runs, detections: [], checkedAt: "x", window: {}, nowMs: T0 + 120 * MIN });
  assert.equal(out.sims[0].result, "not-run");
});

test("traffic-only sims report traffic-only, but still credit a detection if one appears", () => {
  const sims = [{ id: "exfil-cloud-web", expectedDetection: "Traffic only", trafficOnly: true }];
  const runs = [{ kind: "vm-run", endedAt: T0, results: [{ vmid: 200, scenario: "exfil-cloud-web", status: "ran" }] }];
  let out = rb.buildReadback({ sims, runs, detections: [], checkedAt: "x", window: {}, nowMs: T0 + 1 * MIN });
  assert.equal(out.sims[0].result, "traffic-only", "no waiting state for traffic-only");
  out = rb.buildReadback({ sims, runs, detections: [{ id: "d", title: "File sharing site blocked", createdAt: new Date(T0 + MIN).toISOString() }],
    checkedAt: "x", window: {}, nowMs: T0 + 5 * MIN });
  assert.equal(out.sims[0].result, "detected");
});

test("manifest: exfil-cloud-web is traffic only; exfil-stage and amsi carry the new expectations", () => {
  const m = catalog.loadManifest();
  const by = Object.fromEntries(m.scenarios.map(s => [s.id, s]));
  assert.equal(by["exfil-cloud-web"].expect.trafficOnly, true);
  assert.equal(by["exfil-stage"].confidence, "best-effort");
  assert.deepEqual(by.amsi.allowlist.urls, ["https://sophostest.com/files/sophostest_av_eicar.com"]);
  const items = catalog.buildProducts({ manifest: m }).products.flatMap(p => p.items || []);
  assert.equal(items.find(i => i.id === "exfil-cloud-web").trafficOnly, true);
  assert.ok(!items.find(i => i.id === "amsi").trafficOnly);
  const pack = path.join(__dirname, "..", "detect-pack", "LabOpsDetect", "scenarios");
  const amsi = fs.readFileSync(path.join(pack, "amsi.ps1"), "utf8");
  assert.ok(amsi.includes("Invoke-WebRequest") && amsi.includes("Assert-UrlAllowed") && amsi.includes("Invoke-Mimikatz"));
  assert.ok((amsi.match(/Invoke-WebRequest -UseBasicParsing -TimeoutSec 20/g) || []).length === 2, "every amsi web call is basic-parsed with a 20s timeout");
  assert.ok(amsi.includes("-match 'ScriptContainedMaliciousContent'") && !/Exception\.Message\)\s*\)?\s*-match/.test(amsi), "amsi IsBlocked matches only the error id");
  assert.ok(amsi.includes("LABOPS-AMSI-T") && amsi.includes("-EndOnTimeout"), "amsi emits task progress markers and ends a hung task");
  assert.ok(amsi.includes("Start-Transcript") && amsi.includes("LABOPS-AMSI") && amsi.includes("-File $fb"), "amsi logs a transcript + marker and runs the fallback as a file");
  const stage = fs.readFileSync(path.join(pack, "exfil-stage.ps1"), "utf8");
  assert.ok(stage.includes("tar.exe") && stage.includes("labops-stage"));
});

test("readback matches Impact_6a to ransom-canary and the temp-extract detector to exfil-stage", () => {
  assert.ok(rb.titleMatches("Impact_6a (T1486): Process activity blocked", rb.matchGroupsFor({ id: "ransom-canary" })));
  assert.ok(rb.titleMatches("PowerShell Extracting Archive into Temp Directory", rb.matchGroupsFor({ id: "exfil-stage" })));
});
