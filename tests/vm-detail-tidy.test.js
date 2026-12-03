"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const js = fs.readFileSync(path.join(__dirname, "../nginx/html/shared.js"), "utf8");
const css = fs.readFileSync(path.join(__dirname, "../nginx/html/shared.css"), "utf8");

test("address row shows the primary IPv4 and hides the rest behind a +n chip", () => {
  assert.match(js, /function addressLabel\(/);
  assert.match(js, /function copyAddressButton\(/);
  assert.match(js, /details class="address-more"/);
  assert.match(js, /summary aria-label="\$\{extra\.length\} more/);
  assert.match(js, /data-copy-text="\$\{esc\(ip\)\}"/);
  assert.doesNotMatch(js, /Reported by QEMU guest agent; reachability not tested/);
  assert.doesNotMatch(js, /address-note/);
  assert.doesNotMatch(js, /id="extraAddresses"/);
});

test("access rows are a compact line with details in the shared tooltip", () => {
  assert.match(js, /function consoleDestination\(/);
  assert.match(js, /function consoleDetails\(/);
  assert.match(js, /function consoleCell\(/);
  assert.match(js, /function protectionOverview\(/);
  assert.match(js, /\$\{target\.protocol\.toUpperCase\(\)\} · \$\{dest\}/);
  assert.match(js, /helpButton\("console-access-" \+ v\.vmid/);
  assert.match(js, /helpButton\("protection-access-" \+ vmid/);
  assert.match(js, /Certificate is not checked\./);
  assert.match(js, /Uses its own sign-in\./);
  assert.match(js, /Temporary desktop access issued/);
  assert.match(js, /Online · Healthy/);
  assert.doesNotMatch(js, /RDP to \$\{esc\(target\.hostname\)\}, port/);
  assert.doesNotMatch(js, /certificate not checked/);
});

test("address popover and access tips are keyboard-accessible and avoid the Popover API", () => {
  assert.match(js, /const addressMore/);
  assert.match(js, /event\.key !== "Escape"/);
  assert.match(js, /event\.stopPropagation\(\)/);
  assert.match(js, /open\.querySelector\("summary"\)\?\.focus/);
  assert.match(css, /\.address-more > summary:is\(:hover,:focus-visible\)/);
  assert.match(css, /\.address-popover/);
  assert.match(css, /position:\s*fixed/);
  assert.match(css, /\.access-line/);
  assert.doesNotMatch(js, /popovertarget=/);
  assert.doesNotMatch(js, /popover="auto"/);
  assert.doesNotMatch(js, /showPopover/);
  assert.doesNotMatch(css, /anchor\(/);
});
