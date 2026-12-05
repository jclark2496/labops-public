"use strict";
// Simulations IA v2, phase 2: product pages with Send to Fusion / Run on VM, chain steps tagged by product,
// and removal of the old ⋯ menu, Options and pilot leftovers.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const catalog = require("../api/detect-pack-catalog.js");

const read = f => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const ui = read("nginx/html/fusion-simulations.js");
const html = read("nginx/html/index.html");
const shared = read("nginx/html/shared.js");

test("chain steps carry Sophos product tags", () => {
  const chains = catalog.buildChains({ manifest: catalog.loadManifest() });
  assert.equal(chains.length, 2);
  const known = new Set(catalog.buildProducts ? ["endpoint", "xdr", "itdr", "ai-defense", "firewall", "email", "ndr"] : []);
  for (const c of chains) for (const s of c.steps) {
    assert.ok(Array.isArray(s.products) && s.products.length, c.id + "/" + s.id + " has products");
    for (const p of s.products) assert.ok(known.has(p), "known product " + p);
  }
  const ai = chains.find(c => c.id === "ai-data-exfil");
  assert.deepEqual(ai.steps.map(s => s.products), [
    ["endpoint", "xdr"], ["endpoint"], ["ai-defense", "endpoint"], ["endpoint"], ["firewall"], ["xdr"],
  ]);
  const rw = chains.find(c => c.id === "ransomware-intrusion");
  assert.deepEqual(rw.steps.find(s => /c2|beacon/i.test(s.id)).products, ["firewall"]);
});

test("the AI Defense single event is listed under AI Defense", () => {
  const products = catalog.buildCatalog({ manifest: catalog.loadManifest() }).products;
  const ai = products.find(p => p.id === "ai-defense");
  const single = ai.items.filter(i => i.delivery === "single");
  assert.equal(single.length, 1);
  assert.equal(single[0].id, "ai-single-event");
  assert.ok(!html.includes('id="aiPilotCard"'), "System AI Defense event card removed");
});

test("old ⋯ menu, Options and dead dialogs are gone from the page", () => {
  for (const id of ["simDpMore", "simDpMenu", "simDpOptions", "simApps", "simReviewDialog", "aiPilotCard"]) {
    assert.ok(!html.includes('id="' + id + '"'), id + " removed from index.html");
    assert.ok(!ui.includes('"' + id + '"') && !ui.includes("'#" + id + "'"), id + " not referenced in UI script");
  }
  assert.ok(!html.includes("Open scenarios"));
  assert.match(html, /data-goto="simulations">Open simulations</);
});

test("product pages offer Send to Fusion for log sims and Run on VM for VM sims", () => {
  assert.match(ui, /id="simDpSendSel"/);
  assert.match(ui, /id="simDpRunSel"/);
  assert.match(ui, /dpPost\("populate-fusion", \{ entries: ids/);
  assert.match(ui, /dpPost\("run", \{ scenarios: ids/);
});

test("run endpoint accepts individual pack scenario ids", () => {
  const server = read("api/server.js");
  assert.match(server, /async function runDetectCategories\(\{ categories, targets, owner, scenarios \}\)/);
  assert.match(server, /owner: owner\.username, scenarios: input\.scenarios \}/);
  assert.match(server, /Unknown detection scenario/);
});

test("setup checklist points to Simulations → Setup", () => {
  assert.match(shared, /label: "Check simulation setup \(optional\)", done: simSetupSeen\(\), href: "#\/simulations\/setup"/);
  assert.ok(!shared.includes("Choose a default simulation target"));
});

test("simulation setup seen is saved on the server, with a one-time move of the old browser flag", () => {
  const server = read("api/server.js");
  // Read from the server's onboarding preferences, never from localStorage.
  assert.match(shared, /function simSetupSeen\(\) \{ return simSetupMarked \|\| state\.onboardingPrefs\?\.simSetupSeen === true; \}/);
  assert.match(shared, /if \(simSection === "setup"\) markSimSetupSeen\(\);/);
  assert.match(shared, /saveOnboarding\(\{ simSetupSeen: true \}\)/);
  assert.ok(!shared.includes('localStorage.setItem("labops.simSetupSeen"'), "the flag is no longer written per browser");
  // Migration: an old browser flag is pushed to the server once, then removed from the browser.
  assert.match(shared, /async function migrateSimSetupSeen\(\)/);
  assert.match(shared, /localStorage\.removeItem\(SIM_SETUP_SEEN_KEY\)/);
  assert.match(shared, /migrateSimSetupSeen\(\)\.then\(\(changed\) => \{ if \(changed\) renderGettingStarted\(\); \}\)/);
  // The server keeps it with the other onboarding preferences (onboarding.json beside the state).
  assert.match(server, /for \(const key of \["wizardDone", "checklistDismissed", "simSetupSeen"\]\)/);
  assert.match(server, /simSetupSeen: v\.simSetupSeen === true/);
});
