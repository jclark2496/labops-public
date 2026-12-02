"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { loadWorld, defaultWorldFile } = require("../../api/sim/world/load");
const { validateWorld } = require("../../api/sim/world/schema");

test("FIG Operations world validates", () => {
  const idx = loadWorld(defaultWorldFile);
  assert.equal(idx.world.name, "FIG Operations");
  assert.equal(idx.world.people.length, 25);
  for (const p of idx.world.people) assert.match(p.upn, /@figops\.example$/);
});

test("Couples Retreat cast: heroes on VM 200, Marcel CEO, Sctanley privileged IT", () => {
  const idx = loadWorld(defaultWorldFile);
  const heroes = idx.world.people.filter(p => p.hero).map(p => p.first).sort();
  assert.deepEqual(heroes, ["Cynthia", "Dave", "Jason", "Joey", "Ronnie"]);
  for (const first of ["Lucy", "Shane", "Trudy"]) assert.ok(idx.world.people.some(p => p.first === first));
  const marcel = idx.world.people.find(p => p.first === "Marcel");
  assert.equal(marcel.title, "Chief Executive Officer");
  const sctanley = idx.world.people.find(p => p.first === "Sctanley");
  assert.equal(sctanley.department, "IT"); assert.equal(sctanley.privileged, true);
  for (const p of idx.world.people.filter(x => x.hero)) assert.equal(p.device, "target1");
  assert.equal(idx.devices.get("target1").hostname, "TARGET1");
});

test("no leftover Initech or Lumbergh content", () => {
  const text = fs.readFileSync(defaultWorldFile, "utf8");
  assert.doesNotMatch(text, /initech|lumbergh|clearstone/i);
});

test("validator catches common mistakes", () => {
  const w = JSON.parse(fs.readFileSync(defaultWorldFile, "utf8"));
  w.people[0].upn = "dave@example.com";
  w.rotations["vm200-heroes"].members.push("pnair");
  const errs = validateWorld(w);
  assert.ok(errs.some(e => /upn must be/.test(e)));
  assert.ok(errs.some(e => /members must be heroes/.test(e)));
});

test("LABOPS_WORLD_DOMAIN rewrites the placeholder tenant domain consistently", () => {
  const { loadWorld, defaultWorldFile } = require("../../api/sim/world/load");
  const prev = process.env.LABOPS_WORLD_DOMAIN;
  try {
    delete process.env.LABOPS_WORLD_DOMAIN;
    const base = loadWorld(defaultWorldFile);
    assert.equal(base.world.domain, "figops.example");
    process.env.LABOPS_WORLD_DOMAIN = "Contoso.Example.org";
    const w = loadWorld(defaultWorldFile);
    assert.equal(w.world.domain, "contoso.example.org");
    assert.equal(w.world.people.length, base.world.people.length);
    assert.equal(w.world.devices.length, base.world.devices.length);
    assert.ok(w.world.people.every(p => p.upn.endsWith("@contoso.example.org")));
    assert.ok(!JSON.stringify(w.world).includes("figops.example"));
    process.env.LABOPS_WORLD_DOMAIN = "not a domain";
    assert.throws(() => loadWorld(defaultWorldFile), /LABOPS_WORLD_DOMAIN/);
  } finally {
    if (prev === undefined) delete process.env.LABOPS_WORLD_DOMAIN; else process.env.LABOPS_WORLD_DOMAIN = prev;
  }
});

test("LABOPS_SIM_TARGET_IP replaces the bound VM's placeholder address", () => {
  const { loadWorld, defaultWorldFile, PLACEHOLDER_TARGET_IP } = require("../../api/sim/world/load");
  const prev = process.env.LABOPS_SIM_TARGET_IP;
  try {
    delete process.env.LABOPS_SIM_TARGET_IP;
    const base = loadWorld(defaultWorldFile);
    assert.equal(base.devices.get("target1").binding.observed_ip, PLACEHOLDER_TARGET_IP);
    process.env.LABOPS_SIM_TARGET_IP = "10.0.0.25";
    const w = loadWorld(defaultWorldFile);
    assert.equal(w.devices.get("target1").binding.observed_ip, "10.0.0.25");
    process.env.LABOPS_SIM_TARGET_IP = "999.1.1.1";
    assert.throws(() => loadWorld(defaultWorldFile), /LABOPS_SIM_TARGET_IP/);
  } finally {
    if (prev === undefined) delete process.env.LABOPS_SIM_TARGET_IP; else process.env.LABOPS_SIM_TARGET_IP = prev;
  }
});
