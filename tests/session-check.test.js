"use strict";
// Console session check: a read-only look at who is signed in at a VM's console and whether it is locked.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const gs = require("../api/guest-session.js");
const cat = require("../api/detect-pack-catalog.js");

const read = f => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const sess = (over = {}) => ({ id: 1, station: "Console", user: "lab", domain: "LAB", state: "active", ...over });
const rep = (sessions, lockScreenSessions = []) => ({ status: "ok", sessions, lockScreenSessions });

test("classify: signed in and unlocked is active", () => {
  const c = gs.classifySessionReport(rep([sess()]));
  assert.deepEqual([c.state, c.user, c.locked], ["active", "lab", false]);
});
test("classify: a lock screen on the console session is locked", () => {
  assert.equal(gs.classifySessionReport(rep([sess()], [1])).state, "locked");
});
test("classify: a disconnected session is disconnected, even if it shows a lock screen", () => {
  assert.equal(gs.classifySessionReport(rep([sess({ state: "disconnected", station: "" })])).state, "disconnected");
  assert.equal(gs.classifySessionReport(rep([sess({ state: "disconnected" })], [1])).state, "disconnected");
});
test("classify: sessions with no user (the sign-in screen, services) mean signed out", () => {
  const c = gs.classifySessionReport(rep([sess({ id: 0, station: "Services", user: "", state: "disconnected" }), sess({ id: 2, user: null, state: "connected" })]));
  assert.deepEqual([c.state, c.user, c.sessionCount], ["signed-out", null, 0]);
});
test("classify: the console session wins over a remote one", () => {
  const c = gs.classifySessionReport(rep([sess({ id: 3, station: "RDP-Tcp#1", user: "remote" }), sess({ id: 1, station: "console", user: "lab", state: "active" })], [1]));
  assert.deepEqual([c.state, c.user], ["locked", "lab"]);
});
test("classify: unrecognised or hostile reports are rejected, not guessed at", () => {
  for (const bad of [null, "x", {}, { status: "error" }, { status: "ok" }, rep([{ id: "1" }]), rep(Array.from({ length: 65 }, (_, i) => sess({ id: i })))])
    assert.equal(gs.classifySessionReport(bad), null);
  // user names with markup or control characters are dropped rather than shown
  assert.equal(gs.classifySessionReport(rep([sess({ user: "<img src=x>" })])).state, "signed-out");
});

test("view: each state has a label, a tooltip and a tone; unknown carries the reason", () => {
  for (const state of ["active", "locked", "disconnected", "signed-out"]) {
    const v = gs.sessionView({ state, user: "lab" }, { checkedAt: "2026-12-05T18:00:00.000Z" });
    assert.ok(v.label && v.tip.length > 20, state);
    assert.equal(v.signedIn, state !== "signed-out");
  }
  assert.equal(gs.sessionView({ state: "active", user: "lab" }).tone, "ok");
  assert.equal(gs.sessionView({ state: "locked", user: "lab" }).locked, true);
  const u = gs.sessionView(null, { reason: "The VM must be running." });
  assert.deepEqual([u.state, u.label, u.tip, u.signedIn, u.locked], ["unknown", "Not checked", "The VM must be running.", null, null]);
});
test("pre-run: only a ready console passes without a warning", () => {
  const w = state => gs.preRunWarning("TARGET1", gs.sessionView({ state, user: "lab" }));
  assert.equal(w("active"), null);
  assert.match(w("locked"), /TARGET1 is locked.*lab.*Unlock/);
  assert.match(w("signed-out"), /No one is signed in on TARGET1/);
  assert.match(w("disconnected"), /disconnected session/);
  assert.match(gs.preRunWarning("TARGET1", gs.sessionView(null)), /could not be checked/);
});

test("the guest report is parsed from the playbook's marker like the other detect jobs", () => {
  const report = rep([sess()], [1]);
  const out = `ok: [labops-target] => {\n    "msg": "LABOPS_SESSION_CHECK_${Buffer.from(JSON.stringify(report)).toString("base64")}"\n}`;
  assert.deepEqual(cat.parseDetectEvidence(out, "session-check"), report);
  assert.equal(gs.classifySessionReport(cat.parseDetectEvidence(out, "session-check")).state, "locked");
});

test("the job is wired through the runner, the API route and the image", () => {
  const runner = read("scripts/lab-bench-guest-runner.js");
  assert.match(runner, /DETECT_JOBS = new Set\(\[[^\]]*"session-check"/);
  assert.match(runner, /"session-check", "vm-accounts"\]\.includes/);
  assert.match(runner, /session-check-windows\.yml/);
  const server = read("api/server.js");
  assert.match(server, /\/sophos\/simulations\/live\/session/);
  assert.match(server, /\["run-detections", "software-labops-detect", "session-check"\]\.includes\(payload\.jobType\)/);
  assert.match(server, /preRunSessionCheck\(tgts\)/);
  assert.match(server, /preRunSessionCheck\(targets\)/);
  const docker = read("api/Dockerfile");
  for (const f of ["guest-session.js", "session-check-windows.yml", "session_check.ps1"]) assert.ok(docker.includes(f), f);
});
test("the route is owner-only and refuses Linux", () => {
  const server = read("api/server.js");
  const route = server.slice(server.indexOf('path === "/sophos/simulations/live/session"'), server.indexOf('path === "/sophos/simulations/detect-pack/install"'));
  assert.match(route, /ownerEligible\(owner\.username\)/);
  assert.match(route, /Windows VMs/);
});

test("the guest script only reads: no sign-in, unlock, logoff or session changes", () => {
  const ps = read("proxmox/ansible/files/session_check.ps1"), yml = read("proxmox/ansible/session-check-windows.yml");
  const code = ps.replace(/^\s*#.*$/gm, "");
  for (const verb of [/Logoff/i, /\blogoff\b/i, /WTSLogoffSession/i, /WTSDisconnectSession/i, /Set-/i, /New-LocalUser/i, /net\s+user/i, /LogonUser/i, /Remove-/i, /Stop-Process/i, /Start-Process/i])
    assert.ok(!verb.test(code), String(verb));
  assert.match(code, /WTSEnumerateSessions/);
  assert.match(yml, /LABOPS_SESSION_CHECK_/);
  assert.match(yml, /no_log: true/);
  assert.ok(!/become|win_user|win_command|win_shell/.test(yml));
});

test("Live attacks shows the console session with a tooltip, a Check button and run warnings", () => {
  const ui = read("nginx/html/fusion-sim-home.js");
  assert.match(ui, /function sessionPanel\(\)/);
  assert.match(ui, /data-session-state/);
  assert.match(ui, /data-hm-session/);
  assert.match(ui, /\/live\/session/);
  assert.match(ui, /sessionNote\(res\)/);
  assert.match(ui, /never signs anyone in, unlocks, or changes the VM/);
  assert.match(read("nginx/html/shared.css"), /\.hm-sess\b/);
  assert.match(read("api/server.js"), /session: sessionCache\.get\(t\.vmid\) \|\| null/);
});

test("the changelog announces both changes (Unreleased, then the release that shipped them)", () => {
  const log = read("CHANGELOG.md");
  const section = log.slice(log.search(/^## (Unreleased|1\.3\.1)\b/m), log.indexOf("## 1.3.0"));
  assert.match(section, /Check results in Fusion/);
  assert.match(section, /Console session/);
});
