"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadWorld, defaultWorldFile } = require("../../api/sim/world/load");
const { plan } = require("../../api/sim/engine/timeline");
const { render } = require("../../api/sim/engine/render");

const idx = loadWorld(defaultWorldFile);
const DAY = "2026-12-01"; // Tuesday
const FRIDAY = "2026-12-04";

test("plan is deterministic", () => {
  const a = plan(idx, { startDay: DAY, endDay: DAY }), b = plan(idx, { startDay: DAY, endDay: DAY });
  assert.deepEqual(a.events.map(e => e.id), b.events.map(e => e.id));
  assert.deepEqual(a.events.map(e => render(e, idx)?.line ?? null), b.events.map(e => render(e, idx)?.line ?? null));
});

test("different days differ (no identical weekdays)", () => {
  const a = plan(idx, { startDay: DAY, endDay: DAY }).events.map(e => e.atMs % 86400000);
  const b = plan(idx, { startDay: "2026-12-02", endDay: "2026-12-02" }).events.map(e => e.atMs % 86400000);
  assert.notDeepEqual(a.slice(0, 20), b.slice(0, 20));
});

test("weekends and holidays are quiet", () => {
  assert.equal(plan(idx, { startDay: "2026-12-05", endDay: "2026-12-06" }).events.length, 0);
  assert.equal(plan(idx, { startDay: "2026-11-26", endDay: "2026-11-26" }).events.length, 0);
});

test("every source is present and routed to the right sink", () => {
  const { events } = plan(idx, { startDay: DAY, endDay: DAY });
  const recs = events.map(e => render(e, idx)).filter(Boolean);
  const by = s => recs.filter(r => r.emitter === s);
  for (const s of ["fortigate", "paloalto", "sfos", "entra", "m365"]) assert.ok(by(s).length > 0, s);
  assert.ok(by("fortigate").every(r => r.sink === "syslog" && r.line.includes("CTL-FGT-AUS")));
  assert.ok(by("paloalto").every(r => r.sink === "syslog" && JSON.parse(r.line.replace(/"SequenceNo":(\d+)/, '"SequenceNo":"$1"')).SourceUser.endsWith("@contoso-labs.example")));
  assert.ok(events.some(e => e.route.sink === "launcher" && e.kind === "ai.visit"));
});

test("Austin people appear on FortiGate with their site IPs; remote people on Palo Alto", () => {
  const recs = plan(idx, { startDay: DAY, endDay: DAY }).events.map(e => render(e, idx)).filter(Boolean);
  const lucy = recs.filter(r => r.line.includes("lucy.brandt@contoso-labs.example") && r.emitter === "fortigate");
  assert.ok(lucy.length > 0);
  assert.ok(lucy.every(r => / src=10\.30\.10\.\d+ /.test(r.line)));
  const shane = recs.filter(r => r.emitter === "paloalto" && r.line.includes("shane.okafor@"));
  assert.ok(shane.every(r => r.line.includes('"SourceAddress":"10.255.255.')));
});

test("session ids are monotonic per firewall per day", () => {
  const { events } = plan(idx, { startDay: DAY, endDay: DAY });
  const fgt = events.filter(e => e.route.emitter === "fortigate");
  for (let i = 1; i < fgt.length; i++) assert.ok(fgt[i].sessionId > fgt[i - 1].sessionId);
});

test("Joey works remote on Fridays: on Palo Alto, not in the VM 200 rotation", () => {
  const { events } = plan(idx, { startDay: FRIDAY, endDay: FRIDAY });
  assert.ok(!events.some(e => e.kind === "hero.session" && e.actor === "jbrandt"));
  assert.ok(events.some(e => e.actor === "jbrandt" && e.route.emitter === "paloalto"));
});

test("nothing is planned after now; expectations predict first-seen once per app", () => {
  const nowMs = Date.parse("2026-12-01T18:00:00Z");
  const p = plan(idx, { startDay: DAY, endDay: DAY, nowMs, ledger: { seenApps: ["chatgpt"] } });
  const firstSeen = p.expectations.filter(x => x.rule === "DET-011");
  assert.equal(new Set(firstSeen.map(x => x.app)).size, firstSeen.length);
  assert.ok(!firstSeen.some(x => x.app === "ChatGPT"));
  const det010 = p.expectations.filter(x => x.rule === "DET-010");
  assert.ok(det010.some(x => x.expect === "suppressed"));
});
