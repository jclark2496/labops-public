"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { preview, previewPilot } = require("../../api/sim");
const { PILOT, planPilot } = require("../../api/sim/scenarios/detections-pilot");
const { loadWorld, defaultWorldFile } = require("../../api/sim/world/load");

const DAY = "2026-12-01";
const NOW = Date.parse("2026-12-02T06:00:00Z");
const p1 = () => previewPilot({ startDay: DAY, endDay: DAY, nowMs: NOW });

test("single-user mode runs only the existing TARGET1 user, no rotation", () => {
  const p = p1();
  assert.equal(p.mode, "single-user");
  assert.equal(p.events.filter(e => e.kind === "hero.session").length, 0, "no rotation sessions");
  const actors = new Set(p.events.map(e => e.actor));
  assert.deepEqual([...actors], ["demo"], "every event is the single demo user");
  // Every event is on TARGET1 (the enrolled VM 200).
  for (const e of p.events) assert.equal(e.device, "target1");
});

test("company mode is unchanged and still has the five-person rotation", () => {
  const c = preview({ startDay: DAY, endDay: DAY, nowMs: NOW });
  assert.equal(c.mode, "company");
  assert.ok(c.events.some(e => e.kind === "hero.session"), "company mode still rotates heroes");
  assert.ok(new Set(c.events.map(e => e.actor)).size > 5, "many actors in company mode");
});

test("pilot pack is ordered and covers endpoint, AI, syslog and a case", () => {
  const phases = PILOT.map(s => s.phase);
  // Phases are non-decreasing (A,B,C,D order preserved).
  const rank = { A: 0, B: 1, C: 2, D: 3 };
  for (let i = 1; i < phases.length; i++) assert.ok(rank[phases[i]] >= rank[phases[i - 1]], "phases ordered");
  const mechs = new Set(PILOT.map(s => s.mechanism));
  for (const m of ["vm-endpoint", "firewall-ai", "cef-syslog", "pan-syslog", "cases-api"]) assert.ok(mechs.has(m), "has " + m);
  // Every scenario has a confidence and an expectation.
  for (const s of PILOT) {
    assert.ok(["proven", "likely", "unknown"].includes(s.confidence), s.id + " confidence");
    assert.ok(s.expect && typeof s.expect === "object", s.id + " expect");
    assert.ok(s.needs, s.id + " needs");
  }
});

test("safe endpoint triggers are present and benign (EICAR, AMSI, LOLBins, web-filter)", () => {
  const p = p1();
  const actions = p.events.filter(e => e.kind === "pilot.vm-action").map(e => e.scenario);
  for (const id of ["web-filter-block", "eicar-av", "amsi", "ps-hidden-encoded", "ps-streamreader"]) assert.ok(actions.includes(id), "has " + id);
  // The EICAR action uses the standard test string and cleans up; nothing fetches a live payload.
  const eicar = p.events.find(e => e.scenario === "eicar-av");
  assert.ok(eicar.attrs.action.command.includes("EICAR-STANDARD-ANTIVIRUS-TEST-FILE"));
  assert.equal(eicar.attrs.action.cleanup, true);
  const amsi = p.events.find(e => e.scenario === "amsi");
  assert.ok(amsi.attrs.action.command.includes("AMSI Test Sample"));
  // LOLBin URLs only ever point at Sophos's own benign test site.
  for (const e of p.events.filter(e => e.kind === "pilot.vm-action")) {
    const blob = (e.attrs.action.command || "") + (e.attrs.action.url || "");
    const hosts = blob.match(/https?:\/\/[^'"\s)]+/g) || [];
    for (const h of hosts) assert.ok(h.includes("sophostest.com"), "benign host only: " + h);
  }
});

test("AI visits from TARGET1 predict DET-010, DET-011 and DET-900", () => {
  const p = p1();
  const rules = new Set(p.expectations.filter(x => x.rule).map(x => x.rule));
  for (const r of ["DET-010", "DET-011", "DET-900"]) assert.ok(rules.has(r), "predicts " + r);
  // AI-activity expectations for the real firewall visits name the device (TARGET1).
  const dev = p.expectations.filter(x => x.surface === "ai-activity" && x.expectDevice);
  assert.ok(dev.length > 0 && dev.every(x => x.expectDevice === "TARGET1"));
});

test("endpoint-action expectations name TARGET1 and carry the detection title", () => {
  const p = p1();
  const acts = p.expectations.filter(x => x.confidence === "endpoint-action");
  assert.equal(acts.length, 5);
  for (const x of acts) { assert.equal(x.expectDevice, "TARGET1"); assert.ok(x.rule); }
});

test("collector-dependent scenarios render as real FortiGate CEF and Palo Alto JSON", () => {
  const p = p1();
  assert.ok(p.counts.fortigate >= 1 && p.counts.paloalto >= 1);
  const cef = p.records.find(r => r.emitter === "fortigate");
  assert.ok(cef.line.includes("CEF:0|Fortinet|Fortigate") || cef.line.includes("CEF: 0|Fortinet|Fortigate"));
  const pan = p.records.find(r => r.emitter === "paloalto");
  assert.ok(pan.line.startsWith("{") && pan.line.includes('"LogType":"THREAT"'));
});

test("the case step links endpoint and AI detections", () => {
  const p = p1();
  assert.ok(p.pilotSteps.some(s => s.id === "pilot-case"));
  const c = PILOT.find(s => s.id === "pilot-case");
  assert.ok(c.expect.links.includes("web-filter-block") && c.expect.links.includes("ai-high-risk"));
});

test("planPilot can run a subset via which[]", () => {
  const idx = loadWorld(defaultWorldFile);
  const pp = planPilot({ idx, day: DAY, nowMs: NOW, user: idx.singleUser, which: ["eicar-av"] });
  assert.equal(pp.events.length, 1);
  assert.equal(pp.events[0].scenario, "eicar-av");
});
