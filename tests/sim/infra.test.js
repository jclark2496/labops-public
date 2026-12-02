"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const dgram = require("node:dgram");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createSyslogSink } = require("../../api/sim/sinks/syslog");
const { createLedger } = require("../../api/sim/jobs/ledger");
const { evaluate, summarize } = require("../../api/sim/verify/expectations");
const { runDue, preview } = require("../../api/sim");

test("UDP syslog sink delivers one datagram per record to a local listener", async () => {
  const server = dgram.createSocket("udp4"), got = [];
  await new Promise(r => server.bind(0, "127.0.0.1", r));
  server.on("message", m => got.push(m.toString()));
  const sink = createSyslogSink({ host: "127.0.0.1", port: server.address().port, ratePerSec: 1000 });
  const res = await sink.send(["one", "two {\"x\":1}"]);
  await new Promise(r => setTimeout(r, 50));
  server.close();
  assert.equal(res.sent, 2);
  assert.deepEqual(got, ["one", "two {\"x\":1}"]);
});

test("syslog sink refuses an unconfigured collector", () => {
  assert.throws(() => createSyslogSink({ host: "COLLECTOR_IP" }), /not configured/);
});

test("ledger claims are idempotent", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-"));
  const l = createLedger({ stateDir: dir, tenantId: "t1" });
  assert.equal(l.claim("r1"), true);
  assert.equal(l.claim("r1"), false);
  assert.equal(l.isClaimed("r1"), true);
});

test("expectation states", () => {
  const events = [{ id: "e1", atMs: 0 }, { id: "e2", atMs: 0 }, { id: "e3", atMs: 0 }];
  const expectations = [
    { eventId: "e1", surface: "datalake", slaMin: 10 },
    { eventId: "e2", surface: "ai-activity", slaMin: 10, expectDevice: "TARGET1" },
    { eventId: "e3", surface: "detection", rule: "DET-010", expect: "suppressed", slaMin: 10 },
  ];
  const r = evaluate({ expectations, events, nowMs: 11 * 60000, observations: [
    { eventId: "e1", surface: "datalake", seenMs: 60000 },
    { eventId: "e2", surface: "ai-activity", seenMs: 60000, device: "" },
  ] });
  assert.deepEqual(r.map(x => x.state), ["seen", "seen-no-device", "suppressed"]);
  assert.ok(summarize(r).datalake.seen === 1);
});

test("runDue sends due records once (dry run), and a second pass sends nothing", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "run-"));
  const ledger = createLedger({ stateDir: dir, tenantId: "t1" });
  const dry = path.join(dir, "syslog.log");
  const sent = [];
  const sinks = { syslog: createSyslogSink({ dryRunFile: dry }), httpIngest: { send: async recs => { sent.push(...recs); return { accepted: recs.length }; } } };
  const nowMs = Date.parse("2026-12-01T20:00:00Z");
  const a = await runDue({ ledger, sinks, nowMs, lookbackMin: 600 });
  assert.ok(a.receipts.some(r => r.sink === "syslog" && r.count > 0));
  const lines = fs.readFileSync(dry, "utf8").trim().split("\n");
  assert.ok(lines.some(l => l.includes("CEF: 0|Fortinet|Fortigate|")));
  assert.ok(lines.some(l => l.startsWith('{"TimeReceived":')));
  const b = await runDue({ ledger, sinks, nowMs, lookbackMin: 600 });
  assert.equal(b.receipts.length, 0);
});

test("preview never sends and reports counts", () => {
  const p = preview({ startDay: "2026-12-01", endDay: "2026-12-01", nowMs: Date.parse("2026-12-02T06:00:00Z") });
  assert.ok(p.counts.fortigate > 0 && p.counts.paloalto > 0 && p.counts.m365 > 0);
  assert.ok(p.launcherActions > 0);
});

test("syslog sink adds an optional <PRI> prefix", async () => {
  const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
  const { createSyslogSink } = require("../../api/sim/sinks/syslog.js");
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pri-")), "out.log");
  await createSyslogSink({ dryRunFile: f, pri: 173 }).send(["Dec  1 08:00:00 CTL-FGT-AUS CEF: 0|x"]);
  require("node:assert").strictEqual(fs.readFileSync(f, "utf8"), "<173>Dec  1 08:00:00 CTL-FGT-AUS CEF: 0|x\n");
});
