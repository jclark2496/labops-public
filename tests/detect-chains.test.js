"use strict";
// Attack chains: data files under detect-pack/LabOpsDetect/chains, shared validator, run-param validation,
// and schedules that carry chains. Pure (no server, no guest).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const cat = require("../api/detect-pack-catalog.js");
const sched = require("../api/detect-schedules.js");
const variety = require("../api/container-log-variety.js");

const manifest = cat.loadManifest();
const scenarioIds = manifest.scenarios.map(s => s.id);
const logVariantIds = variety.varietyCatalog().map(v => v.id);

test("ships the Ransomware intrusion chain and every chain validates", () => {
  const chains = cat.loadChains();
  assert.ok(chains.find(c => c.id === "ransomware-intrusion"), "ransomware-intrusion present");
  for (const c of chains) assert.deepEqual(cat.validateChain(c, { scenarioIds, logVariantIds }), [], c.id);
});

test("ransomware-intrusion walks the kill chain in order", () => {
  const c = cat.loadChains().find(x => x.id === "ransomware-intrusion");
  const phases = [...new Set(c.steps.map(s => s.phase))];
  assert.deepEqual(phases, ["Initial access", "Execution", "Command and control", "Discovery", "Credential access", "Lateral movement", "Impact"]);
  const sc = c.steps.filter(s => s.scenario).map(s => s.scenario);
  assert.deepEqual(sc, ["web-filter-block", "eicar-av", "ps-hidden-encoded", "ps-streamreader", "lm-recon",
    "cred-dump-signature", "cred-lsass-dump", "lm-remote-service", "ransom-vss-delete", "ransom-canary"]);
  assert.ok(c.steps.some(s => s.logVariant === "fw-c2-beacon-fgt"), "pairs the firewall C2 beacon log step");
  assert.ok(c.mitre.includes("T1486") && c.mitre.includes("T1490"));
});

test("ships the AI data-exfil chain and walks collection -> staging -> exfil", () => {
  const c = cat.loadChains().find(x => x.id === "ai-data-exfil");
  assert.ok(c, "ai-data-exfil present");
  assert.deepEqual(cat.validateChain(c, { scenarioIds, logVariantIds }), []);
  const sc = c.steps.filter(s => s.scenario).map(s => s.scenario);
  assert.deepEqual(sc, ["exfil-collect", "exfil-stage", "exfil-ai-web", "exfil-cloud-web"]);
  const lv = c.steps.filter(s => s.logVariant).map(s => s.logVariant);
  assert.deepEqual(lv, ["fw-data-exfil", "m365-mass-download"]);
  const phases = [...new Set(c.steps.map(s => s.phase))];
  assert.deepEqual(phases, ["Collection", "Exfiltration"]);
  assert.ok(c.mitre.includes("T1567.002") && c.mitre.includes("T1041"));
  // Honest documentation of the prompt-content DLP limitation travels with the chain data.
  assert.ok(Array.isArray(c.sophosShouldShow.limitations) && c.sophosShouldShow.limitations.length >= 1);
  assert.ok(c.sophosShouldShow.limitations.join(" ").match(/prompt text/i), "notes the prompt-content DLP limit");
});

test("every endpoint step in ai-data-exfil maps to a registered exfiltration scenario", () => {
  const c = cat.loadChains().find(x => x.id === "ai-data-exfil");
  const exfilScenarios = manifest.scenarios.filter(s => s.category === "exfiltration").map(s => s.id);
  for (const id of ["exfil-collect", "exfil-stage", "exfil-ai-web", "exfil-cloud-web"]) {
    assert.ok(exfilScenarios.includes(id), id + " is an exfiltration-category scenario");
  }
  // The two browser steps require an interactive console user.
  for (const id of ["exfil-ai-web", "exfil-cloud-web"]) {
    assert.equal(manifest.scenarios.find(s => s.id === id).requiresInteractive, true);
  }
});

test("validateChain catches bad data (unknown scenario, both/neither lanes, delays, duplicates)", () => {
  const ok = { id: "x", name: "X", story: "s", mitre: [], sophosShouldShow: {}, steps: [{ id: "a", phase: "P", scenario: "eicar-av" }] };
  assert.deepEqual(cat.validateChain(ok, { scenarioIds }), []);
  const bad = (steps) => cat.validateChain({ ...ok, steps }, { scenarioIds, logVariantIds });
  assert.match(bad([{ id: "a", phase: "P", scenario: "nope" }]).join(), /unknown scenario/);
  assert.match(bad([{ id: "a", phase: "P", scenario: "eicar-av", logVariant: "fw-c2-beacon-fgt" }]).join(), /exactly one/);
  assert.match(bad([{ id: "a", phase: "P" }]).join(), /exactly one/);
  assert.match(bad([{ id: "a", phase: "P", logVariant: "nope" }]).join(), /unknown log variant/);
  assert.match(bad([{ id: "a", phase: "P", scenario: "eicar-av", delaySec: 999 }]).join(), /delaySec/);
  assert.match(bad([{ id: "a", phase: "P", scenario: "eicar-av" }, { id: "a", phase: "P", scenario: "amsi" }]).join(), /duplicate step/);
  const many = Array.from({ length: 6 }, (_, i) => ({ id: "s" + i, phase: "P", scenario: "eicar-av", delaySec: 100 }));
  assert.match(bad(many).join(), /total delay/);
  assert.match(cat.validateChain({ ...ok, id: "Bad Id" }).join(), /bad or missing id/);
});

test("buildChains enriches steps with titles, offsets and expected detections", () => {
  const [c] = cat.buildChains({ manifest, logVariants: variety.varietyCatalog() }).filter(x => x.id === "ransomware-intrusion");
  assert.equal(c.stepCount, c.steps.length);
  assert.equal(c.hostSteps + c.logSteps, c.stepCount);
  assert.equal(c.logSteps, 1);
  let prev = -1;
  for (const s of c.steps) { assert.ok(s.offsetSec >= prev); prev = s.offsetSec; assert.ok(s.title); assert.ok(s.sophosShouldShow, s.id); }
  assert.equal(c.totalDelaySec, c.steps[c.steps.length - 1].offsetSec);
  assert.ok(c.totalDelaySec <= cat.CHAIN_MAX_TOTAL_DELAY);
});

test("validateDetectRun accepts only allowlisted chain ids, with testLabAck", () => {
  const ids = cat.chainIds();
  const v = cat.validateDetectRun({ vmid: 200, verb: "run", chainId: "ransomware-intrusion", testLabAck: true, runId: "chain-1" }, scenarioIds, ids);
  assert.equal(v.chainId, "ransomware-intrusion");
  assert.equal(v.scenarioId, "all");
  assert.throws(() => cat.validateDetectRun({ vmid: 200, verb: "run", chainId: "nope", testLabAck: true }, scenarioIds, ids), /unknown attack chain/);
  assert.throws(() => cat.validateDetectRun({ vmid: 200, verb: "run", chainId: "ransomware-intrusion", testLabAck: true }, scenarioIds, []), /unknown attack chain/);
  assert.throws(() => cat.validateDetectRun({ vmid: 200, verb: "run", chainId: "ransomware-intrusion" }, scenarioIds, ids), /testLabAck/);
  assert.throws(() => cat.validateDetectRun({ vmid: 200, verb: "run", chainId: "ransomware-intrusion", scenarioId: "amsi", testLabAck: true }, scenarioIds, ids), /no scenarioId/);
  assert.throws(() => cat.validateDetectRun({ vmid: 200, verb: "run", chainId: "a; rm -rf /", testLabAck: true }, scenarioIds, ids), /unknown attack chain/);
});

test("chainsDirFor resolves the manifest's chainsDir", () => {
  assert.equal(cat.chainsDirFor(cat.DEFAULT_MANIFEST), cat.DEFAULT_CHAINS_DIR);
  assert.equal(manifest.chainsDir, "LabOpsDetect/chains");
});

test("schedules accept chains (alone or with categories) and reject unknown ones", () => {
  const rec = { type: "daily", time: "09:00" };
  const a = sched.validateSchedule({ chains: ["ransomware-intrusion"], targets: [200], recurrence: rec }, { categoryIds: ["x"], chainIds: ["ransomware-intrusion"] });
  assert.deepEqual(a.chains, ["ransomware-intrusion"]); assert.deepEqual(a.categories, []);
  const b = sched.validateSchedule({ categories: ["x"], chains: ["ransomware-intrusion"], targets: [200], recurrence: rec }, { categoryIds: ["x"], chainIds: ["ransomware-intrusion"] });
  assert.equal(b.chains.length, 1);
  assert.throws(() => sched.validateSchedule({ chains: ["nope"], targets: [200], recurrence: rec }, { chainIds: ["ransomware-intrusion"] }), /unknown attack chain/);
  assert.throws(() => sched.validateSchedule({ targets: [200], recurrence: rec }, {}), /category or attack chain/);
});

test("store.updateRun patches a recorded chain run (running -> ran)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chains-"));
  const file = path.join(dir, "s.json");
  const store = sched.createStore({ file, atomicWriteJson: (f, d) => fs.writeFileSync(f, JSON.stringify(d)) });
  store.recordRun({ kind: "chain", chainId: "ransomware-intrusion", runId: "chain-a", status: "running" });
  store.updateRun("chain-a", { status: "ran", endedAt: 5 });
  assert.equal(store.runs()[0].status, "ran");
  assert.equal(store.updateRun("missing", {}), null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("validateDetectRun accepts bounded chain step/fromStep and rejects bad values", () => {
  const ids = cat.chainIds();
  const v = cat.validateDetectRun({ vmid: 200, verb: "run", chainId: "ransomware-intrusion", step: 3, testLabAck: true, runId: "r" }, scenarioIds, ids);
  assert.equal(v.step, 3);
  const v2 = cat.validateDetectRun({ vmid: 200, verb: "run", chainId: "ransomware-intrusion", fromStep: 6, testLabAck: true }, scenarioIds, ids);
  assert.equal(v2.fromStep, 6);
  // step 0 is omitted (means "all")
  const v3 = cat.validateDetectRun({ vmid: 200, verb: "run", chainId: "ransomware-intrusion", step: 0, testLabAck: true }, scenarioIds, ids);
  assert.equal(v3.step, undefined);
  assert.throws(() => cat.validateDetectRun({ vmid: 200, verb: "run", chainId: "ransomware-intrusion", step: 999, testLabAck: true }, scenarioIds, ids), /invalid step/);
  assert.throws(() => cat.validateDetectRun({ vmid: 200, verb: "run", chainId: "ransomware-intrusion", step: -1, testLabAck: true }, scenarioIds, ids), /invalid step/);
  assert.throws(() => cat.validateDetectRun({ vmid: 200, verb: "run", chainId: "ransomware-intrusion", fromStep: "x", testLabAck: true }, scenarioIds, ids), /invalid fromStep/);
});

test("normalizeStatus folds blocked-by-sophos into the blocked lifecycle state", () => {
  assert.equal(cat.normalizeStatus("blocked-by-sophos"), "blocked");
  assert.equal(cat.normalizeStatus("ran"), "ran");
});

test("buildChainRunView: per-step state, running step, failed runner, interrupted", () => {
  const chain = cat.buildChains().find(c => c.id === "ai-data-exfil");
  const t0 = 1_000_000;
  const stepsRec = [
    { step: 1, stepId: chain.steps[0].id, status: "ran", at: t0 + 1000 },
    { step: 2, stepId: chain.steps[1].id, status: "failed", diagnostic: "runner-exit", at: t0 + 2000 },
  ];
  const run = { runId: "r1", chainId: chain.id, name: chain.name, startedAt: t0, status: "running", currentStep: 3, steps: stepsRec, logSteps: [] };
  const live = cat.buildChainRunView(chain, run, { nowMs: t0 + 5000, active: true });
  assert.equal(live.state, "running");
  assert.deepEqual(live.steps.slice(0, 4).map(s => s.state), ["done", "failed", "running", "pending"]);
  assert.equal(live.steps[1].detail, "runner-exit");
  assert.equal(live.elapsedSec, 5); assert.equal(live.currentStep, 3); assert.equal(live.done, 1); assert.equal(live.failed, 1);
  // same record, but this process is not executing it -> interrupted, unrecorded steps skipped
  const dead = cat.buildChainRunView(chain, run, { nowMs: t0 + 5000, active: false });
  assert.equal(dead.state, "interrupted"); assert.equal(dead.steps[2].state, "skipped");
  // queued run: everything pending
  const q = cat.buildChainRunView(chain, { runId: "r2", chainId: chain.id, at: t0, status: "queued", steps: [], logSteps: [] }, { nowMs: t0, active: true });
  assert.equal(q.state, "queued"); assert.ok(q.steps.every(s => s.state === "pending"));
});

test("buildChainRunView: finished run outcomes", () => {
  const chain = cat.buildChains().find(c => c.id === "ai-data-exfil");
  const mk = (statuses) => chain.steps.map((st, i) => ({ step: st.n, stepId: st.id, status: statuses(i), at: 1 }));
  const allFail = cat.buildChainRunView(chain, { runId: "a", chainId: chain.id, startedAt: 0, endedAt: 9000, status: "error", steps: mk(() => "failed"), logSteps: [] });
  assert.equal(allFail.state, "failed"); assert.equal(allFail.elapsedSec, 9);
  const some = cat.buildChainRunView(chain, { runId: "b", chainId: chain.id, startedAt: 0, endedAt: 9000, status: "ran", steps: mk(i => (i === 1 ? "failed" : "ran")), logSteps: [] });
  assert.equal(some.state, "done-with-failures");
  const ok = cat.buildChainRunView(chain, { runId: "c", chainId: chain.id, startedAt: 0, endedAt: 9000, status: "ran", steps: mk(() => "ran"), logSteps: [] });
  assert.equal(ok.state, "done");
  assert.equal(cat.stepState("blocked-no-ingest"), "blocked"); assert.equal(cat.stepState("accepted"), "done");
});

test("always-signed-in: options are allowlisted end to end and the playbook ships both helpers", () => {
  const read = f => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  const server = read("api/server.js"), runner = read("scripts/lab-bench-guest-runner.js"), play = read("proxmox/ansible/lab-bench-configure.yml"), docker = read("api/Dockerfile");
  for (const id of ["signed-in", "signed-in-restore", "no-auto-reboot", "browser-quiet"]) {
    assert.ok(server.includes('"' + id + '"'), id + " in server");
    assert.ok(runner.includes('"' + id + '"'), id + " in runner allowlist");
    assert.ok(play.includes("'" + id + "' in selected"), id + " has a playbook task");
  }
  assert.match(docker, /labops_signed_in\.ps1/); assert.match(docker, /labops_return_to_console\.ps1/);
  // the password only ever travels in no_log tasks and never in the script text
  assert.match(play, /name: Keep the lab user signed in[\s\S]*?no_log: true/);
  const ps = read("proxmox/ansible/files/labops_signed_in.ps1");
  assert.ok(!/Write-(Host|Output)[^\n]*\$pw/.test(ps), "script never prints the password");
});

test("guest runner keeps Ansible's working files in a writable place (the <1s unverified root cause)", () => {
  const runner = fs.readFileSync(path.join(__dirname, "..", "scripts/lab-bench-guest-runner.js"), "utf8");
  assert.match(runner, /ANSIBLE_HOME: ansibleHome/);
  assert.match(runner, /controller-init/);
});

test("guest runner never hands Ansible a /dev/fd socket inventory (empty inventory + ECONNRESET crash)", () => {
  const runner = fs.readFileSync(path.join(__dirname, "..", "scripts/lab-bench-guest-runner.js"), "utf8");
  assert.ok(!/--inventory", "\/dev\/fd\/3"/.test(runner));
  assert.match(runner, /mkdtempSync\(path\.join\(os\.tmpdir\(\), "labops-inv-"\)\)/);
  assert.match(runner, /mode: 0o600/);
});
