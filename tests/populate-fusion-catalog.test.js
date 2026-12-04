"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const catalog = require("../api/detect-pack-catalog.js");
const variety = require("../api/container-log-variety.js");
const { PILOT } = require("../api/sim/scenarios/detections-pilot.js");

test("catalog exposes genai-logs / firewall-logs / m365-logs from variety", () => {
  const cat = catalog.buildCatalog({
    manifest: catalog.loadManifest(),
    pilot: PILOT,
    logVariety: variety.varietyCatalog(),
  });
  const byId = Object.fromEntries(cat.categories.map(c => [c.id, c]));
  assert.ok(byId["genai-logs"]);
  assert.ok(byId["genai-logs"].count >= 40);
  assert.equal(byId["genai-logs"].lane, "logs");
  assert.ok(byId["firewall-logs"].count >= 10);
  assert.ok(byId["m365-logs"].count >= 5);
  assert.ok(cat.lanes.find(l => l.id === "logs").scenarios.length >= 50);
});

test("UI script exposes the Send to Fusion action on product pages", () => {
  const fs = require("fs");
  const js = fs.readFileSync(require("path").join(__dirname, "../nginx/html/fusion-simulations.js"), "utf8");
  assert.match(js, /id="simDpSendSel"/);
  assert.match(js, />Send to Fusion</);
  assert.match(js, /populate-fusion/);
  assert.match(js, /dpPopulateFusion/);
});
