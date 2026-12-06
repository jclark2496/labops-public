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
  assert.deepEqual(by.amsi.allowlist.urls, []);
  assert.equal(by.amsi.expect.detection, "AMSI/Mimikatz-D: Process activity blocked");
  assert.equal(by.amsi.expectedDetection, "AMSI/Mimikatz-D: Process activity blocked");
  const items = catalog.buildProducts({ manifest: m }).products.flatMap(p => p.items || []);
  assert.equal(items.find(i => i.id === "exfil-cloud-web").trafficOnly, true);
  assert.ok(!items.find(i => i.id === "amsi").trafficOnly);
  const pack = path.join(__dirname, "..", "detect-pack", "LabOpsDetect", "scenarios");
  const amsi = fs.readFileSync(path.join(pack, "amsi.ps1"), "utf8");
  assert.ok(amsi.includes("Invoke-LabOpsIsolatedScenario -Id 'cred-dump-signature'"), "amsi reuses the chain's credential-dump step through the isolated runner");
  assert.ok(!amsi.includes("Invoke-WebRequest") && !amsi.includes("Start-Transcript"), "amsi no longer runs the EICAR download test");
  assert.ok(amsi.includes("LABOPS-AMSI-T") && amsi.includes("chain-form-before") && amsi.includes("chain-form-after"), "amsi emits progress markers");
  assert.ok(!/sekurlsa|lsadump/.test(amsi), "the credential strings live only in cred-dump-signature.ps1");
  const stage = fs.readFileSync(path.join(pack, "exfil-stage.ps1"), "utf8");
  assert.ok(stage.includes("tar.exe") && stage.includes("labops-stage"));
});

test("readback matches Impact_6a to ransom-canary and the temp-extract detector to exfil-stage", () => {
  assert.ok(rb.titleMatches("Impact_6a (T1486): Process activity blocked", rb.matchGroupsFor({ id: "ransom-canary" })));
  assert.ok(rb.titleMatches("PowerShell Extracting Archive into Temp Directory", rb.matchGroupsFor({ id: "exfil-stage" })));
});
