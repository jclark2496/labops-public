"use strict";
// Simulations IA v2, phase 1: every sim names the Sophos product it exercises and what Fusion should show.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const catalog = require("../api/detect-pack-catalog.js");
const variety = require("../api/container-log-variety.js");

const manifest = catalog.loadManifest();
const logVariety = variety.varietyCatalog();

test("pack manifest: every scenario has a known product and an expected detection", () => {
  const known = new Set(manifest.products.map(p => p.id));
  assert.deepEqual([...known], ["endpoint", "xdr", "itdr", "ai-defense", "firewall", "email", "ndr"]);
  for (const s of manifest.scenarios) {
    assert.ok(known.has(s.product), s.id + " product");
    assert.ok(typeof s.expectedDetection === "string" && s.expectedDetection.length > 3, s.id + " expectedDetection");
  }
});

test("log variety: every entry has a known product and an expected detection", () => {
  const known = new Set(manifest.products.map(p => p.id));
  for (const e of logVariety) {
    assert.ok(known.has(e.product), e.id + " product " + e.product);
    assert.ok(typeof e.expectedDetection === "string" && e.expectedDetection.length > 3, e.id + " expectedDetection");
  }
});

test("product coverage matches the approved IA v2 counts", () => {
  const { products, total } = catalog.buildProducts({ manifest, logVariety });
  const counts = Object.fromEntries(products.map(p => [p.id, p.count]));
  assert.deepEqual(counts, { endpoint: 14, xdr: 2, itdr: 14, "ai-defense": 40, firewall: 10, email: 2, ndr: 0 });
  assert.equal(total, 82);
  const ai = products.find(p => p.id === "ai-defense");
  assert.deepEqual([ai.vm, ai.logs, ai.single], [2, 37, 1]);
  assert.equal(products.find(p => p.id === "endpoint").vm, 14);
});

test("Email & cloud and NDR are dimmed while they have few or no sims; licenses follow Jason's list", () => {
  const { products } = catalog.buildProducts({ manifest, logVariety });
  const dim = Object.fromEntries(products.map(p => [p.id, p.dim]));
  assert.equal(dim.email, true);
  assert.equal(dim.ndr, true);
  assert.equal(dim.itdr, false);
  const lic = Object.fromEntries(products.map(p => [p.id, p.licenseLabel]));
  assert.equal(lic["ai-defense"], "Licensed");
  assert.equal(lic.itdr, "Licensed");
  assert.equal(lic.endpoint, "Probably licensed");
});

test("catalog response carries the product view for the Simulations page", () => {
  const cat = catalog.buildCatalog({ manifest, logVariety });
  assert.equal(cat.total, 82);
  assert.equal(cat.products.length, 7);
  const itdr = cat.products.find(p => p.id === "itdr");
  assert.ok(itdr.items.every(i => i.delivery === "logs" && i.expectedDetection));
});

test("Simulations page has the product rail and overview, and Organization loads on route changes", () => {
  const js = fs.readFileSync(path.join(__dirname, "../nginx/html/fusion-simulations.js"), "utf8");
  const html = fs.readFileSync(path.join(__dirname, "../nginx/html/index.html"), "utf8");
  const shared = fs.readFileSync(path.join(__dirname, "../nginx/html/shared.js"), "utf8");
  assert.match(js, /id="simDpRail"/);
  assert.match(js, /Coverage by Sophos product/);
  assert.match(js, /Recent runs/);
  assert.match(html, /<h1 id="simTitle">Simulations<\/h1>/);
  assert.match(shared, /simulationUI\.setSection\?\.\(simSection\)/);
  const goIdx = shared.indexOf("function go(route");
  assert.ok(shared.indexOf('if (view === "system" && state.systemTab === "sophos") window.fusionOrganization?.load();', goIdx) > goIdx,
    "go() loads the Organization card when System → Sophos Fusion opens");
});
