"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadWorld, defaultWorldFile } = require("../../api/sim/world/load");
const { planRotation } = require("../../api/sim/rotation/hero-rotation");
const { createRng } = require("../../api/sim/engine/rng");
const { instant } = require("../../api/sim/engine/calendar");

const idx = loadWorld(defaultWorldFile);
const rot = idx.world.rotations["vm200-heroes"];

test("VM 200 rotation: one session at a time, inside the window, all five heroes", () => {
  const day = "2026-12-01";
  const s = planRotation({ day, rotationId: "vm200-heroes", rotation: rot, idx, rng: createRng("t", day) });
  assert.ok(s.length >= 5);
  assert.deepEqual([...new Set(s.map(x => x.member))].sort(), rot.members.slice().sort());
  for (let i = 1; i < s.length; i++) assert.ok(s[i].logonMs >= s[i - 1].logoffMs, "sessions overlap");
  const start = instant(day, rot.window.start, idx.world.timezone), end = instant(day, rot.window.end, idx.world.timezone);
  assert.ok(s.every(x => x.logonMs >= start && x.logoffMs <= end));
  assert.ok(s.every(x => x.login.startsWith("TARGET1\\") && x.vmid === 200));
  assert.ok(s.every(x => x.actions.every(a => rot.launcher_apps.includes(a.app) && a.atMs > x.logonMs && a.atMs < x.logoffMs)));
});
