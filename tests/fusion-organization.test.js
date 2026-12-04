"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const load = require("../api/sim/world/load.js");
const org = require("../api/sim/world/organization.js");

const read = f => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
function store(t, env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fusion-org-"));
  t.after(() => { fs.rmSync(dir, { recursive: true, force: true }); load.setOrganizationProvider(null); });
  const file = path.join(dir, "fusion-organization.json");
  const s = org.createOrganizationStore({ file, atomicWriteJson: (f, v) => fs.writeFileSync(f, JSON.stringify(v)), env });
  load.setOrganizationProvider(s);
  return { file, s };
}
const bound = w => w.devices.find(d => d.id === "target1").binding;

test("no overlay: the bundled Contoso Labs world, with env as the fallback", (t) => {
  const { s } = store(t, { LABOPS_WORLD_DOMAIN: "sandalsrocks.com", LABOPS_SIM_TARGET_IP: "192.168.1.138" });
  const v = s.view();
  assert.equal(v.source, "default");
  assert.equal(v.company.name, "Contoso Labs");
  assert.equal(v.company.domain, "sandalsrocks.com");
  assert.equal(v.company.domainSource, "environment");
  assert.equal(v.devices.find(d => d.id === "target1").observedIp, "192.168.1.138");
  assert.equal(v.targetIpSource, "environment");
  assert.equal(v.sites.length, 3); assert.equal(v.people.length, 25); assert.equal(v.devices.length, 21);
});

test("saving the organization writes a validated overlay next to the state file; Populate Fusion's loader uses it", (t) => {
  const { file, s } = store(t, { LABOPS_WORLD_DOMAIN: "sandalsrocks.com" });
  const v0 = s.view();
  const v = s.save({
    company: { name: "Sandals Rocks", domain: "example-corp.com", timezone: "America/Denver" },
    people: v0.people.filter(p => p.id !== "npetrova").concat([{ id: "jane.doe", first: "Jane", last: "Doe", department: "Sales", title: "AE", role: "sales", site: "branch-austin", device: "ctl-aus-lt-021" }]),
    devices: v0.devices.map(d => d.id === "target1" ? { ...d, vmid: 201, observedIp: "192.168.1.150" } : d),
  }, "owner");
  assert.equal(v.source, "organization");
  assert.ok(fs.existsSync(file));
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).schemaVersion, 1);
  assert.equal(v.company.name, "Sandals Rocks");
  assert.equal(v.company.domain, "example-corp.com", "Organization wins over LABOPS_WORLD_DOMAIN");
  assert.equal(v.company.timezone, "America/Denver");
  assert.equal(v.people.length, 25);
  assert.ok(v.people.some(p => p.id === "jane.doe" && p.upn === "jane.doe@example-corp.com"));
  assert.ok(!v.people.some(p => p.id === "npetrova"));
  assert.ok(v.people.every(p => p.upn.endsWith("@example-corp.com")), "UPNs follow the domain");
  const t1 = v.devices.find(d => d.id === "target1");
  assert.equal(t1.vmid, 201); assert.equal(t1.observedIp, "192.168.1.150");
  const idx = load.loadWorld();
  assert.equal(idx.world.name, "Sandals Rocks");
  assert.equal(idx.world.domain, "example-corp.com");
  assert.equal(bound(idx.world).observed_ip, "192.168.1.150");
  assert.equal(idx.world.rotations["vm200-heroes"].proxmox_vmid, 201, "hero rotation follows the mapped VM");
});

test("reset deletes the overlay and returns to the bundled world (env fallbacks still apply)", (t) => {
  const { file, s } = store(t, { LABOPS_WORLD_DOMAIN: "sandalsrocks.com" });
  s.save({ company: { name: "Other Co" } }, "owner");
  assert.equal(s.view().source, "organization");
  const v = s.reset();
  assert.equal(v.source, "default");
  assert.equal(v.company.name, "Contoso Labs");
  assert.equal(v.company.domain, "sandalsrocks.com");
  assert.ok(!fs.existsSync(file));
  assert.equal(load.loadWorld().world.name, "Contoso Labs");
});

test("invalid edits are rejected with a plain message and nothing is saved", (t) => {
  const { file, s } = store(t);
  const v = s.view();
  assert.throws(() => s.save({ company: { domain: "not a domain" } }), /plain DNS domain/);
  assert.throws(() => s.save({ company: { timezone: "Mars/Base" } }), /timezone/);
  assert.throws(() => s.save({ sites: v.sites.filter(x => x.id !== "remote") }), /site that no longer exists/);
  assert.throws(() => s.save({ devices: v.devices.map(d => d.id === "target1" ? { ...d, vmid: null } : d) }), /hero rotation/);
  assert.throws(() => s.save({ devices: v.devices.map(d => d.id === "target1" ? { ...d, observedIp: "999.1.1.1" } : d) }), /IPv4/);
  assert.ok(!fs.existsSync(file));
});

test("adding a site copies a firewall identity so the world stays valid", (t) => {
  const { s } = store(t);
  const v = s.view();
  const saved = s.save({ sites: v.sites.concat([{ id: "branch-denver", name: "Denver branch", lan: "10.40.10.0/24", timezone: "America/Denver", firewallVendor: "fortigate" }]) });
  assert.equal(saved.sites.length, 4);
  assert.equal(saved.sites[3].firewall.vendor, "fortigate");
});

test("a corrupt overlay is ignored and the bundled world is used", (t) => {
  const { file, s } = store(t);
  fs.writeFileSync(file, "{not json");
  assert.equal(s.view().source, "default");
  assert.equal(load.loadWorld().world.name, "Contoso Labs");
});

test("owner-only organization routes exist: GET, PUT, reset", () => {
  const server = read("api/server.js");
  assert.match(server, /path === "\/sophos\/organization" \|\| path === "\/sophos\/organization\/reset"/);
  const block = server.slice(server.indexOf('if (path === "/sophos/organization" || path === "/sophos/organization/reset")'));
  assert.match(block.slice(0, 400), /ownerSession\(req\);/);
  assert.match(server, /fusion-organization\.json/);
  assert.match(server, /setOrganizationProvider\(fusionOrganization\)/);
});

test("UI: Organization card under System → Sophos Fusion with tabs, Map to VM and Reset", () => {
  const html = read("nginx/html/index.html");
  assert.match(html, /id="fusionOrgCard"/);
  assert.match(html, /fusion-organization\.js/);
  const js = read("nginx/html/fusion-organization.js");
  assert.ok(js.includes('data-org-tab="${id}"'));
  assert.match(js, /Map to VM/);
  assert.match(js, /Reset to default/);
  assert.match(js, /CSV import comes in a later update/);
  assert.match(read("nginx/html/shared.js"), /window\.fusionOrganization\?\.load\(\)/);
});
