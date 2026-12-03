"use strict";
// Regression: the API must accept the guest runner's progress lines on a vm-accounts job.
//
// The runner writes preflight/preparing progress before its result. runGuestRunnerOnce only let
// those progress lines through for a few phases, and vm-accounts was not one of them, so the
// first progress line ended the read as result-invalid even when the runner went on to return a
// valid "listed" report. Live on Windows VM 200 (0.9.3) the runner returned six accounts and the
// API still reported "The account report was incomplete or invalid. Reference result-invalid."
//
// This drives the real runGuestRunnerOnce from api/server.js with a stub child process that
// replays the runner's stdout, so no guest, credential or Proxmox connection is needed.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");
const diagnostics = require("../scripts/guest-diagnostics.js");

const source = fs.readFileSync(path.join(__dirname, "..", "api", "server.js"), "utf8");

function slice(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `could not find ${startMarker}`);
  return source.slice(start, end);
}

const parserSource = slice("const guestProgress = {", "async function runGuestSignInCheck(");

function fakeChild(lines, code) {
  const child = new EventEmitter();
  child.pid = 4242;
  child.stdout = new EventEmitter();
  child.stdout.setEncoding = () => {};
  child.stderr = new EventEmitter();
  setImmediate(() => {
    for (const line of lines) child.stdout.emit("data", line + "\n");
    child.emit("close", code, null);
  });
  return child;
}

function runParser(lines, code, payload) {
  const context = {
    ...diagnostics,
    spawnGuestRunner: () => fakeChild(lines, code),
    persistTasks: () => {},
    validInstallEvidence: () => true,
    setTimeout, clearTimeout, Buffer, JSON, Object,
  };
  vm.createContext(context);
  vm.runInContext(parserSource + "\nthis.runGuestRunnerOnce = runGuestRunnerOnce;", context);
  return context.runGuestRunnerOnce(payload, "vm-accounts", 5000);
}

// Shape captured from the live runner on Windows VM 200 (account names replaced with neutral ones).
const LIVE_LISTED = [
  '{"phase":"preflight","status":"started"}',
  '{"phase":"preflight","status":"complete"}',
  '{"phase":"preparing","status":"started"}',
  '{"phase":"preparing","status":"complete"}',
  '{"phase":"vm-accounts","status":"listed","accounts":[' +
    '{"name":"Administrator","identity":"S-1-5-21-111111111-222222222-333333333-500","enabled":false,"manageable":false},' +
    '{"name":"DefaultAccount","identity":"S-1-5-21-111111111-222222222-333333333-503","enabled":false,"manageable":false},' +
    '{"name":"labuser","identity":"S-1-5-21-111111111-222222222-333333333-1001","enabled":true,"manageable":false},' +
    '{"name":"Guest","identity":"S-1-5-21-111111111-222222222-333333333-501","enabled":false,"manageable":false}],"truncated":false}',
];
const PAYLOAD = { jobType: "vm-accounts", os: "windows", account: { action: "list" } };

test("vm-accounts list survives the runner's progress lines", async () => {
  const result = await runParser(LIVE_LISTED, 0, PAYLOAD);
  assert.equal(result.diagnostic, undefined, JSON.stringify(result));
  assert.equal(result.phase, "vm-accounts");
  assert.equal(result.status, "listed");
  assert.equal(result.accounts.length, 4);
  assert.equal(result.truncated, false);
});

test("vm-accounts diagnostic after progress lines is still reported", async () => {
  const lines = [
    '{"phase":"preflight","status":"started"}',
    '{"phase":"preflight","status":"complete"}',
    '{"phase":"preparing","status":"started"}',
    '{"phase":"vm-accounts","status":"unverified","diagnostic":"account-read-denied"}',
  ];
  const result = await runParser(lines, 34, PAYLOAD);
  assert.equal(result.diagnostic, "account-read-denied");
});

test("unknown progress status on vm-accounts is still rejected", async () => {
  const lines = [
    '{"phase":"preflight","status":"bogus"}',
    LIVE_LISTED[4],
  ];
  const result = await runParser(lines, 0, PAYLOAD);
  assert.equal(result.diagnostic, "result-invalid");
});
