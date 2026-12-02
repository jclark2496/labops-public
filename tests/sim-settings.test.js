"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createSimSettings } = require("../api/sim-settings.js");

function store(t, env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "simset-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "simulation-settings.json");
  const atomicWriteJson = (f, v) => fs.writeFileSync(f, JSON.stringify(v));
  return { file, s: createSimSettings({ file, atomicWriteJson, env }) };
}

test("a fresh install has no default simulation target", (t) => {
  const { s } = store(t);
  assert.deepEqual(s.target(), { vmid: null, host: null });
  assert.equal(s.get().source, "unset");
});

test("environment supplies the default until the owner saves one", (t) => {
  const { s } = store(t, { LABOPS_SIM_TARGET_VMID: "200", LABOPS_SIM_TARGET_HOST: "TARGET1" });
  assert.deepEqual(s.target(), { vmid: 200, host: "TARGET1" });
  assert.equal(s.get().source, "environment");
  s.set({ targetVmid: 301, targetHost: "WIN-LAB" });
  assert.deepEqual(s.target(), { vmid: 301, host: "WIN-LAB" });
  s.set({ targetVmid: null });
  assert.deepEqual(s.target(), { vmid: null, host: null }, "saving none clears it even with env set");
  assert.equal(s.get().source, "settings");
});

test("invalid values are refused and bad env values ignored", (t) => {
  const { s } = store(t, { LABOPS_SIM_TARGET_VMID: "abc", LABOPS_SIM_TARGET_HOST: "bad host;" });
  assert.deepEqual(s.target(), { vmid: null, host: null });
  assert.throws(() => s.set({ targetVmid: 5 }), /100 or more/);
  assert.throws(() => s.set({ targetVmid: 200, targetHost: "x'; drop" }), /host name/);
});
