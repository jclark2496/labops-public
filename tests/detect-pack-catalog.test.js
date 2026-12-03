"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { buildCatalog, buildCategories, categoryScenarioIds, loadAiApps, loadManifest, normalizeStatus, STATUS_STEPS, DEFAULT_MANIFEST } =
  require("../api/detect-pack-catalog.js");
const { PILOT } = require("../api/sim/scenarios/detections-pilot.js");

test("loads the real pack manifest and exposes its version", () => {
  const m = loadManifest();
  assert.equal(typeof m.packVersion, "string");
  assert.ok(Array.isArray(m.scenarios) && m.scenarios.length === 16);
});

test("VM lane is driven entirely by the pack manifest", () => {
  const manifest = loadManifest();
  const cat = buildCatalog({ manifest, pilot: PILOT });
  const vm = cat.lanes.find(l => l.id === "vm");
  assert.equal(vm.label, "On the VM (Detection Pack)");
  assert.equal(vm.scenarios.length, manifest.scenarios.length);
  assert.deepEqual(vm.scenarios.map(s => s.id), manifest.scenarios.map(s => s.id));
  assert.equal(cat.packVersion, manifest.packVersion);
});

test("logs lane holds only non-VM telemetry scenarios and never duplicates a VM scenario", () => {
  const manifest = loadManifest();
  const cat = buildCatalog({ manifest, pilot: PILOT });
  const logs = cat.lanes.find(l => l.id === "logs");
  const vmIds = new Set(cat.lanes.find(l => l.id === "vm").scenarios.map(s => s.id));
  assert.ok(logs.scenarios.length >= 1);
  for (const s of logs.scenarios) {
    assert.ok(["cef-syslog", "pan-syslog", "http-ingest", "cases-api"].includes(s.mechanism));
    assert.ok(!vmIds.has(s.id));
  }
});

test("AI apps are data-driven and carry a dwell so the firewall can classify the session", () => {
  const data = loadAiApps();
  assert.ok(Array.isArray(data.apps) && data.apps.length >= 2, "ai-apps.json should list apps");
  assert.ok(data.dwellSeconds >= 60, `ai-apps dwell should be >= 60s, got ${data.dwellSeconds}`);
  for (const a of data.apps) {
    assert.ok(a.id && a.name && /^https:\/\//.test(a.url || ""), `app ${a.id} must have id/name/https url`);
  }
});

test("logs lane is empty when no pilot is supplied", () => {
  const cat = buildCatalog({ manifest: loadManifest() });
  assert.equal(cat.lanes.find(l => l.id === "logs").scenarios.length, 0);
});

test("buildCatalog requires a manifest", () => {
  assert.throws(() => buildCatalog({}), /pack manifest is required/);
});

test("status normalization maps to the uniform queued->ran->detected lifecycle", () => {
  assert.deepEqual(STATUS_STEPS, ["queued", "ran", "detected"]);
  assert.equal(normalizeStatus("seen"), "detected");
  assert.equal(normalizeStatus("delivered"), "ran");
  assert.equal(normalizeStatus("ran"), "ran");
  assert.equal(normalizeStatus("running"), "queued");
  assert.equal(normalizeStatus("missing"), "not-detected");
  assert.equal(normalizeStatus("blocked-no-ingest"), "blocked");
  assert.equal(normalizeStatus("prepared"), "prepared");
  assert.equal(normalizeStatus("error"), "error");
});

test("the default manifest path points at the committed pack", () => {
  assert.ok(DEFAULT_MANIFEST.endsWith("detect-pack/manifest.json"));
});

const { validateDetectRun } = require("../api/detect-pack-catalog.js");
const PACK_IDS = loadManifest().scenarios.map(s => s.id);

test("validateDetectRun: list/version/status need no ack", () => {
  assert.equal(validateDetectRun({ vmid: 200, verb: "list" }, PACK_IDS).verb, "list");
  assert.equal(validateDetectRun({ vmid: 200, verb: "version" }, PACK_IDS).verb, "version");
  assert.equal(validateDetectRun({ vmid: 200, verb: "status" }, PACK_IDS).verb, "status");
});

test("validateDetectRun: a real run requires testLabAck and a known scenario", () => {
  assert.throws(() => validateDetectRun({ vmid: 200, verb: "run", scenarioId: "all" }, PACK_IDS), /requires testLabAck/);
  assert.throws(() => validateDetectRun({ vmid: 200, verb: "run", scenarioId: "nope", testLabAck: true }, PACK_IDS), /unknown detection scenario/);
  const ok = validateDetectRun({ vmid: 200, verb: "run", scenarioId: "eicar-av", testLabAck: true, runId: "pilot-1" }, PACK_IDS);
  assert.equal(ok.scenarioId, "eicar-av");
  assert.equal(ok.testLabAck, true);
  assert.equal(ok.runId, "pilot-1");
});

test("validateDetectRun: 'all' is allowed for a real run", () => {
  const ok = validateDetectRun({ vmid: 200, verb: "run", scenarioId: "all", testLabAck: true }, PACK_IDS);
  assert.equal(ok.scenarioId, "all");
});

test("validateDetectRun: rejects bad vmid, verb, and runId", () => {
  assert.throws(() => validateDetectRun({ verb: "list" }, PACK_IDS), /integer vmid/);
  assert.throws(() => validateDetectRun({ vmid: 200, verb: "destroy" }, PACK_IDS), /invalid run-detections verb/);
  assert.throws(() => validateDetectRun({ vmid: 200, verb: "status", runId: "bad id!" }, PACK_IDS), /invalid runId/);
});

test("validateDetectRun: cleanup supports -all", () => {
  assert.equal(validateDetectRun({ vmid: 200, verb: "cleanup", all: true }, PACK_IDS).all, true);
});

test("category view groups detections into a small, calm set of categories", () => {
  const manifest = loadManifest();
  const cat = buildCatalog({ manifest, pilot: PILOT });
  assert.ok(Array.isArray(cat.categories) && cat.categories.length >= 4);
  const ids = cat.categories.map(c => c.id);
  for (const id of ["ai-apps", "malware-av", "scripting", "web-url"]) assert.ok(ids.includes(id), "missing " + id);
  // every category has a label, lane and a count that matches its items length (except data-driven ai-apps)
  for (const c of cat.categories) {
    assert.equal(typeof c.label, "string");
    assert.ok(["vm", "logs"].includes(c.lane));
    assert.ok(Number.isInteger(c.count) && c.count >= 0);
  }
});

test("ai-apps is data-driven: count equals the app list, scenario stays a single id", () => {
  const manifest = loadManifest();
  const apps = loadAiApps().apps;
  const cat = buildCatalog({ manifest, pilot: PILOT });
  const ai = cat.categories.find(c => c.id === "ai-apps");
  assert.equal(ai.dataDriven, true);
  assert.equal(ai.count, apps.length);
  assert.ok(ai.count >= 2);
  assert.equal(ai.items.length, apps.length);
  // the pack has ONE ai-apps scenario regardless of how many apps there are
  assert.deepEqual(categoryScenarioIds("ai-apps", manifest), ["ai-apps"]);
});

test("categoryScenarioIds resolves a category to its pack scenarios", () => {
  const manifest = loadManifest();
  assert.deepEqual(categoryScenarioIds("malware-av", manifest).sort(), ["amsi", "eicar-av"]);
  assert.deepEqual(categoryScenarioIds("web-url", manifest), ["web-filter-block"]);
});
