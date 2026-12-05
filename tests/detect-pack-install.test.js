"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const cat = require("../api/detect-pack-catalog.js");
const pack = require("../api/detect-pack-install.js");

const read = f => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const b64 = o => Buffer.from(JSON.stringify(o)).toString("base64");
const ansibleDebug = (marker, o) => `\nTASK [Report] *****\nok: [labops-target] => {\n    "msg": "${marker}${b64(o)}"\n}\n`;

test("guest evidence: version probe report gives installed + pack version", () => {
  const out = ansibleDebug("LABOPS_RUN_DETECTIONS_", { status: "ok", verb: "version", result: JSON.stringify({ packName: "LabOpsDetect", packVersion: "0.6.1" }) });
  const report = cat.parseDetectEvidence(out, "run-detections");
  assert.deepEqual(cat.summarizePackReport(report, "run-detections"), { installed: true, packVersion: "0.6.1" });
});

test("guest evidence: install role report gives installed + pack version", () => {
  const out = ansibleDebug("LABOPS_SOFTWARE_LABOPS_DETECT_", { status: "installed", packVersion: "0.6.1" });
  assert.deepEqual(cat.summarizePackReport(cat.parseDetectEvidence(out, "software-labops-detect"), "software-labops-detect"), { installed: true, packVersion: "0.6.1" });
});

test("guest evidence: module-missing (probe report or failed task text) means not installed", () => {
  const probe = ansibleDebug("LABOPS_RUN_DETECTIONS_", { status: "module-missing", installRoot: "C:\\ProgramData\\LabOpsDetect" });
  assert.equal(cat.summarizePackReport(cat.parseDetectEvidence(probe, "run-detections"), "run-detections").installed, false);
  const failed = 'fatal: [labops-target]: FAILED! => {"msg": "Detection Pack status=module-missing"}';
  assert.equal(cat.summarizePackReport(cat.parseDetectEvidence(failed, "run-detections"), "run-detections").installed, false);
  assert.equal(cat.parseDetectEvidence("nothing here", "run-detections"), null);
});

test("chip states: installed, outdated, missing, unknown, Linux unsupported", () => {
  const cmp = cat.comparePackVersions;
  const st = (os, record) => pack.packStateFor({ os, record, bundledVersion: "0.6.1", compare: cmp }).state;
  assert.equal(st("windows", { installed: true, packVersion: "0.6.1" }), "installed");
  assert.equal(st("windows", { installed: true, packVersion: "0.5.0" }), "outdated");
  assert.equal(st("windows", { installed: false }), "missing");
  assert.equal(st("windows", null), "unknown");
  assert.equal(st("linux", { installed: true, packVersion: "0.6.1" }), "unsupported");
  assert.equal(pack.packChipLabel("installed", "0.6.1", "0.6.1"), "v0.6.1");
  assert.equal(pack.packChipLabel("outdated", "0.5.0", "0.6.1"), "Update to v0.6.1");
  assert.equal(pack.packChipLabel("missing"), "Not installed");
});

test("status store persists per VM next to the state file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pack-status-"));
  const file = path.join(dir, "detect-pack-status.json");
  const store = pack.createPackStatusStore({ file, atomicWriteJson: (f, v) => fs.writeFileSync(f, JSON.stringify(v)) });
  assert.equal(store.get(200), null);
  store.set(200, { installed: true, packVersion: "0.6.1" });
  store.set(201, { installed: false });
  const again = pack.createPackStatusStore({ file, atomicWriteJson: () => {} });
  assert.equal(again.get(200).packVersion, "0.6.1");
  assert.equal(again.get(201).installed, false);
});

test("runner forwards detect evidence for both detect jobs, before the terminal line", () => {
  const runner = read("scripts/lab-bench-guest-runner.js");
  assert.match(runner, /software-labops-detect"\) return playbook\(input, tunnel, "software-labops-detect-windows\.yml", undefined, true\)/);
  assert.match(runner, /phase: "detect-report"/);
  assert.match(runner, /if \(detectJobType\) emitDetectReport\(out, detectJobType\);/);
});

test("API accepts detect-report for install jobs and keeps it on failed detect jobs", () => {
  const server = read("api/server.js");
  assert.match(server, /row\.phase === "detect-report" && \["run-detections", "software-labops-detect", "session-check"\]\.includes\(payload\.jobType\)/);
  assert.match(server, /return finish\(detectReport && \["run-detections", "software-labops-detect", "session-check"\]\.includes\(payload\.jobType\) \? \{ \.\.\.failed, report: detectReport \} : failed\);/);
});

test("version probe reports a missing pack without failing the play", () => {
  const play = read("proxmox/ansible/run-detections-windows.yml");
  assert.match(play, /-not \(\$Verb -eq 'version' -and \$report\.status -eq 'module-missing'\)/);
});

test("owner routes for install and probe exist; run never installs on its own", () => {
  const server = read("api/server.js");
  assert.match(server, /path === "\/sophos\/simulations\/detect-pack\/install" \|\| path === "\/sophos\/simulations\/detect-pack\/probe"/);
  assert.match(server, /detect-pack\\\/vms\\\//);
  assert.match(server, /packMissing: true, message: PACK_MISSING_MESSAGE/);
  const runLoop = server.slice(server.indexOf("async function runDetectCategories"), server.indexOf("async function runDetectCategories") + 4000);
  assert.ok(!runLoop.includes("software-labops-detect"), "category runs must not deploy the pack");
});

test("image ships the pack status module", () => {
  assert.match(read("api/Dockerfile"), /api\/detect-pack-install\.js/);
});

test("UI: target chips show pack state, Linux disabled with tooltip, bulk install, missing message with Install", () => {
  const js = read("nginx/html/fusion-simulations.js");
  assert.match(js, /function dpPackChipHtml/);
  assert.match(js, /The Detection Pack runs on Windows only\./);
  assert.match(js, /Install on selected \(/);
  assert.match(js, /function dpShowPackMissing/);
  assert.match(js, /Install detection pack<\/button>/);
  assert.match(js, /class="dp-packnotice"/);
  assert.match(js, /data-tip="The Detection Pack runs on Windows only\."/);
  const shared = read("nginx/html/shared.js");
  assert.match(shared, /function detectPackRow/);
  assert.match(shared, /data-detect-pack-install/);
});
