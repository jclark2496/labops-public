"use strict";
// PR 6 polish: small UI behaviours that are easy to lose in a refactor.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

test("the docked instance switcher never shows desktop messages or action notes", () => {
  assert.match(read("nginx/html/shared.css"), /\.rail-list :is\(\.desktop-feedback,\.vm-action-note\)\s*\{\s*display:none/);
});

test("simulations search uses a drawn icon, and Escape closes the drawer", () => {
  const js = read("nginx/html/fusion-simulations.js");
  assert.ok(!js.includes("\u2315"), "the tiny ⌕ glyph is gone");
  assert.match(js, /dp-search-ico" aria-hidden="true"><svg/);
  assert.match(js, /event\.key !== "Escape" \|\| !dpDrawer/);
});

test("server timestamps are shown in the viewer's time zone", () => {
  const js = read("nginx/html/shared.js");
  assert.match(js, /function localStamp\(/);
  assert.ok(!js.includes('.replace("Z", " UTC")'), "no raw UTC strings");
  assert.match(js, /Last checked \$\{esc\(localStamp\(check\.checkedAt\)\)\}/);
});

test("the build form suggests a free template ID and keeps support ISOs out of the installer list", () => {
  const js = read("nginx/html/shared.js"), server = read("api/server.js");
  assert.match(server, /templateIdRanges: TEMPLATE_IDS/);
  assert.match(js, /value="\$\{suggestBuildVmid\(\)\}"/);
  assert.match(js, /options\.filter\(o => o\.group !== "support"\)/);
  assert.match(js, /virtio\(\?:-win\|-drivers\)\?/);
});

test("deploying a duplicate name warns without blocking", () => {
  const js = read("nginx/html/shared.js");
  assert.match(js, /id="deployNameWarning"/);
  assert.match(js, /already uses this name\. You can still deploy/);
});

test("a signed-out session check is an answer, not a 401", () => {
  const server = read("api/server.js"), js = read("nginx/html/shared.js");
  assert.match(server, /if \(!auth\) return send\(res, 200, \{ ok: true, signedIn: false \}\)/);
  assert.match(js, /result\.signedIn !== false && result\.username/);
});

test("no date format combines dateStyle with timeZoneName (Chromium throws)", () => {
  for (const f of ["nginx/html/shared.js", "nginx/html/fusion-simulations.js"])
    assert.ok(!/dateStyle[^}]*timeZoneName/.test(read(f)), f);
});
