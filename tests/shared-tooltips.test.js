"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

test("helpButton emits a trigger for the shared JS tip (no CSS popover/anchor)", () => {
  const js = fs.readFileSync(path.join(__dirname, "../nginx/html/shared.js"), "utf8");
  assert.match(js, /function helpButton\(/);
  assert.match(js, /data-tip=/);
  assert.match(js, /const labopsTip/);
  assert.match(js, /HOVER_MS = 150/);
  assert.doesNotMatch(js, /popovertarget=/);
  assert.doesNotMatch(js, /popover="auto"/);
  assert.doesNotMatch(js, /showPopover/);
  assert.doesNotMatch(js, /anchor\(bottom\)/);
  // All tip call sites go through helpButton
  const calls = [...js.matchAll(/helpButton\(/g)];
  assert.ok(calls.length >= 5, "expected several helpButton call sites, got " + calls.length);
});

test("shared tip CSS is a fixed floating panel with place-aware arrow", () => {
  const css = fs.readFileSync(path.join(__dirname, "../nginx/html/shared.css"), "utf8");
  assert.match(css, /\.labops-tip\s*\{/);
  assert.match(css, /position:\s*fixed/);
  assert.match(css, /data-place="above"/);
  assert.doesNotMatch(css, /\.help-popover/);
  assert.doesNotMatch(css, /anchor\(/);
});
