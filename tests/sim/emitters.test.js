"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const fgt = require("../../api/sim/emitters/fortigate-cef");
const pan = require("../../api/sim/emitters/paloalto-json");
const sfos = require("../../api/sim/emitters/sfos");

const FIX = path.join(__dirname, "fixtures");
const fortiLines = fs.readFileSync(path.join(FIX, "fortinet-cef-samples.log"), "utf8").trim().split("\n");
const panLines = fs.readFileSync(path.join(FIX, "paloalto-threat-url-samples.ndjson"), "utf8").trim().split("\n");

test("FortiGate emitter reproduces the peer CEF samples byte for byte", () => {
  const common = { at: 1545938629000, headerZone: "America/Los_Angeles", headerHost: "FGT-A-LOG", serial: "FGT5HD4321012345",
    user: "patrick.kelly@clearstone.global", src: "10.255.254.10" };
  const rows = [
    { sessionId: 764, sport: 59194, dst: "203.0.113.60", dhost: "character.ai", path: "/chat", bytesOut: 96 },
    { sessionId: 765, sport: 59201, dst: "203.0.113.71", dhost: "perplexity.ai", path: "/search", bytesOut: 112, categoryName: "Search Engines" },
    { sessionId: 766, sport: 59202, dst: "203.0.113.72", dhost: "githubcopilot.com", path: "/suggestions", bytesOut: 88 },
  ];
  rows.forEach((r, i) => assert.equal(fgt.buildFortigateWebfilter({ ...common, ...r }), fortiLines[i]));
});

test("FortiGate live time: header and FTNTFGTeventtime describe the same instant", () => {
  const at = Date.parse("2026-12-01T15:41:07.250Z"); // 09:41:07 Chicago (CST)
  const line = fgt.buildFortigateWebfilter({ at, headerZone: "America/Chicago", headerHost: "CTL-FGT-AUS", serial: "FGT60FTK26000417",
    sessionId: 1, user: "lucy.brandt@contoso-labs.example", src: "10.30.10.21", sport: 50000, dst: "203.0.113.32", dhost: "chatgpt.com", path: "/", bytesOut: 300 });
  assert.match(line, /^Dec  1 09:41:07 CTL-FGT-AUS CEF: 0\|Fortinet\|Fortigate\|/);
  assert.match(line, / FTNTFGTeventtime=1796139667 /);
  const ns = fgt.buildFortigateWebfilter({ at, eventtimeUnit: "ns", headerZone: "UTC", headerHost: "h", serial: "s", sessionId: 1, user: "u", src: "1", sport: 1, dst: "2", dhost: "d", path: "/", bytesOut: 1 });
  assert.match(ns, / FTNTFGTeventtime=1796139667250000000 /);
});

test("CEF extension values are escaped", () => {
  assert.equal(fgt.escExt("a=b\\c\nd"), "a\\=b\\\\c\\nd");
  const line = fgt.buildFortigateWebfilter({ at: 0, headerZone: "UTC", headerHost: "h", serial: "s", sessionId: 1, user: "u", src: "1", sport: 1, dst: "2", dhost: "d", path: "/q?x=1", bytesOut: 1 });
  assert.match(line, / request=\/q\?x\\=1 /);
  assert.throws(() => fgt.buildFortigateWebfilter({ at: 0 }), /missing/);
});

test("Palo Alto emitter reproduces the peer THREAT/url samples byte for byte (91 fields, big SequenceNo)", () => {
  const rows = [
    { at: Date.parse("2026-09-02T19:42:00.918Z"), dst: "203.0.113.10", sessionId: 12345, sport: 60665, url: "midjourney.com/imagine", urlCategory: "content-delivery-networks", sequenceNo: "1234567890123456789", ruleUuid: "b1e2c3d4-5f6a-47b8-9c0d-1e2f3a4b5c6d" },
    { at: Date.parse("2026-09-03T15:58:00.918Z"), dst: "203.0.113.21", sessionId: 12346, sport: 60671, url: "perplexity.ai/search", urlCategory: "search-engines", sequenceNo: "1234567890123456790", ruleUuid: "c2d3e4f5-6a7b-48c9-9d0e-2f3a4b5c6d7e" },
    { at: Date.parse("2026-09-03T15:59:00.918Z"), dst: "203.0.113.22", sessionId: 12347, sport: 60672, url: "githubcopilot.com/suggestions", urlCategory: "computer-and-internet-info", sequenceNo: "1234567890123456791", ruleUuid: "d3e4f5a6-7b8c-49da-ae1f-3a4b5c6d7e8f" },
  ];
  rows.forEach((r, i) => assert.equal(pan.buildPanThreatUrl({ ...r, receivedLagMs: 10000, src: "10.255.255.10", user: "patrick.kelly@clearstone.global" }), panLines[i]));
  assert.equal(pan.FIELDS.length, 91);
});

test("Palo Alto writer keeps integers exact and rejects non-integers", () => {
  const line = pan.buildPanThreatUrl({ at: 0, receivedLagMs: 0, src: "1", dst: "2", user: "u", sessionId: 1, sport: 1, url: "x/", urlCategory: "c", sequenceNo: 9223372036854775807n, ruleUuid: "r" });
  assert.match(line, /"SequenceNo":9223372036854775807,/);
  assert.throws(() => pan.buildPanThreatUrl({ at: 0, receivedLagMs: 0, src: "1", dst: "2", user: "u", sessionId: "abc", sport: 1, url: "x/", urlCategory: "c", sequenceNo: 1, ruleUuid: "r" }), /integer/);
});

test("SFOS emitter keeps the proven field layout and uses a per-event con_id", () => {
  const line = sfos.buildSfosWeb({ at: Date.parse("2026-12-01T15:00:00Z"), deviceName: "CTL-XGS-DAL", serial: "LABSIM000000001", user: "pnair@contoso-labs.example", src: "10.10.20.21", sport: 51111, dst: "203.0.113.32", domain: "chatgpt.com", path: "/", app: "ChatGPT", conId: 424242 });
  assert.match(line, /log_type="Content Filtering" log_component="HTTP"/);
  assert.match(line, /app_name="ChatGPT" url="https:\/\/chatgpt.com\/"/);
  assert.match(line, /con_id=424242 activity_name="AI application access"/);
});
