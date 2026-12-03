"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

test("detect pack redesign: card grid, drawer, run bar, filters present", () => {
  const js = fs.readFileSync(path.join(__dirname, "../nginx/html/fusion-simulations.js"), "utf8");
  const css = fs.readFileSync(path.join(__dirname, "../nginx/html/shared.css"), "utf8");
  for (const k of ["dp-redesign", "dpOpenDrawer", "dpRenderRunBar", "DP_FILTERS", "dp-runbar", "dp-drawer", "dp-grid", "dp-chains-grid"]) {
    assert.ok(js.includes(k) || css.includes(k), "missing " + k);
  }
  assert.match(js, /id:\s*"ai"/);
  assert.match(js, /id:\s*"endpoint"/);
  assert.match(js, /id:\s*"logs"/);
  assert.ok(!js.includes('id="simDpRun" type="button">Run now</button>') || js.includes("dp-runbar"), "top Run now should live in run bar");
  assert.match(css, /\.dp-drawer\s*\{/);
  assert.match(css, /\.dp-runbar\s*\{/);
  assert.match(css, /--dp-ink:var\(--text\)/);
  assert.doesNotMatch(css, /#2B2D33/);
});

test("attack chains appear as a first grid category card, not a wide-card section", () => {
  const js = fs.readFileSync(path.join(__dirname, "../nginx/html/fusion-simulations.js"), "utf8");
  assert.match(js, /DP_CHAINS_ID/);
  assert.match(js, /id: "chains"/);
  assert.match(js, /dpRenderChainsDrawer/);
  assert.match(js, /dpToggleAllChains/);
  assert.doesNotMatch(js, /class="dp-chains-grid"/);
  assert.match(js, /kind === "chains"/);
});
