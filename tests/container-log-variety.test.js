"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  buildVariety, varietyCatalog, loadData, SINK, actorDistribution, isInternalLabIp,
  SITE_EGRESS, loadActors,
} = require("../api/container-log-variety.js");

const NOW = Date.UTC(2026, 11, 2, 14, 0, 0);

test("variety builds every entry including GenAI + SFOS", () => {
  const data = loadData();
  const recs = buildVariety({ nowMs: NOW });
  assert.equal(recs.length, data.entries.length);
  assert.ok(recs.length >= 50, "expected expanded variety set");
  const genai = recs.filter(r => r.category === "genai-logs");
  assert.ok(genai.length >= 40, "GenAI set present");
  assert.ok(recs.some(r => r.vendor === "sfos"), "SFOS GenAI path");
  assert.ok(recs.every(r => r.count >= 1 && r.lines.length === r.count));
});

test("SFOS GenAI lines look like Sophos Firewall content-filter records", () => {
  const line = buildVariety({ nowMs: NOW }).find(r => r.id === "genai-sfos-chatgpt").lines[0];
  assert.match(line, /device_name=/);
  assert.match(line, /chatgpt\.com|ChatGPT/i);
  assert.match(line, /Generative AI|http_category=/i);
});

test("proven sinks are marked for SFOS / M365 / Entra", () => {
  assert.equal(SINK.sfos.proven, true);
  assert.equal(SINK.m365.proven, true);
  assert.equal(SINK.entra.proven, true);
  assert.equal(SINK.fortigate.proven, false);
});

test("Entra AI OAuth sign-in names the GenAI app", () => {
  const rec = JSON.parse(buildVariety({ nowMs: NOW }).find(r => r.id === "genai-entra-signin-chatgpt").lines[0]);
  assert.match(rec.properties.appDisplayName, /ChatGPT/i);
});

test("Copilot interaction carries Workload Copilot", () => {
  const rec = JSON.parse(buildVariety({ nowMs: NOW }).find(r => r.kind === "copilot-interaction").lines[0]);
  assert.equal(rec.Workload, "Copilot");
  assert.equal(rec.Operation, "CopilotInteraction");
  assert.ok(rec.labops_simulation);
});

test("category filter for populate selects GenAI only", () => {
  const all = buildVariety({ nowMs: NOW, categories: ["genai-logs"] });
  assert.ok(all.length);
  assert.ok(all.every(r => r.category === "genai-logs"));
});

test("impossible-travel still has two countries", () => {
  const lines = buildVariety({ nowMs: NOW }).find(r => r.id === "m365-impossible-travel").lines;
  const countries = lines.map(l => JSON.parse(l).properties.location.countryOrRegion);
  assert.equal(lines.length, 2);
  assert.notEqual(countries[0], countries[1]);
});

test("catalog is data-driven", () => {
  const cat = varietyCatalog();
  assert.equal(cat.length, loadData().entries.length);
  for (const c of cat) assert.ok(c.id && c.kind && c.sophosShouldShow && c.category);
});

test("actors spread across Contoso Labs people/devices with stable per-device IPs", () => {
  const rows = buildVariety({ nowMs: NOW });
  const people = new Set(rows.map(r => r.actor.upn));
  const devices = new Set(rows.map(r => r.actor.hostname));
  const sites = new Set(rows.map(r => r.actor.siteId));
  assert.ok(people.size >= 10, "many people, got " + people.size);
  assert.ok(devices.size >= 8, "many devices, got " + devices.size);
  assert.deepEqual([...sites].sort(), ["branch-austin", "hq-dallas", "remote"]);
  const byDev = new Map();
  for (const r of rows) {
    if (!byDev.has(r.actor.deviceId)) byDev.set(r.actor.deviceId, new Set());
    byDev.get(r.actor.deviceId).add(r.actor.srcInternal);
  }
  for (const [id, ips] of byDev) assert.equal(ips.size, 1, "device " + id + " IP drift " + [...ips]);
});

test("TARGET1 uses observed_ip 10.10.20.250 and gets 20–30% share incl. GenAI + firewall", () => {
  const dist = actorDistribution();
  assert.ok(dist.target1Share >= 0.20 && dist.target1Share <= 0.35, "share " + dist.target1Share);
  const rows = buildVariety({ nowMs: NOW });
  const t1 = rows.filter(r => r.actor.hostname === "TARGET1");
  assert.ok(t1.length);
  assert.ok(t1.every(r => r.actor.srcInternal === "10.10.20.250"));
  assert.ok(t1.every(r => /@contoso-labs\.example$/.test(r.actor.upn)));
  assert.ok(t1.some(r => r.category === "genai-logs"));
  assert.ok(t1.some(r => r.category === "firewall"));
  // Heroes rotation users on the shared TARGET1 workstation (vm200-heroes), not a single hardcoded Lucy.
  const heroUpns = new Set([
    "dave.calloway@contoso-labs.example", "ronnie.calloway@contoso-labs.example", "jordan.whitcomb@contoso-labs.example",
    "cynthia.whitcomb@contoso-labs.example", "joey.brandt@contoso-labs.example",
  ]);
  assert.ok(t1.every(r => heroUpns.has(r.actor.upn)), "TARGET1 actors should be hero-rotation users");
});

test("internal lab src in FortiGate ext is rewritten; attacker IPs stay", () => {
  assert.equal(isInternalLabIp("10.30.10.21"), true);
  assert.equal(isInternalLabIp("185.220.101.44"), false);
  const rows = buildVariety({ nowMs: NOW });
  const malware = rows.find(r => r.id === "fw-malware-download");
  assert.ok(malware);
  assert.match(malware.lines[0], new RegExp("src=" + malware.actor.srcInternal.replace(/\./g, "\\.")));
  assert.match(malware.lines[0], /src=185\.220\.101\.44|dst=185\.220\.101\.44/);
  const scan = rows.find(r => r.id === "fw-port-scan");
  assert.match(scan.lines[0], /src=185\.220\.101\.44/);
});

test("Entra/M365 domestic events use site egress + geo; foreign hops kept", () => {
  const rows = buildVariety({ nowMs: NOW });
  const consent = rows.find(r => r.id === "genai-m365-consent-chatgpt");
  const audit = JSON.parse(consent.lines[0]);
  assert.equal(audit.UserId, consent.actor.upn);
  assert.equal(audit.ClientIP, consent.actor.egressIp);
  const travel = rows.find(r => r.id === "m365-impossible-travel");
  const countries = travel.lines.map(l => JSON.parse(l).properties.location.countryOrRegion);
  assert.ok(countries.includes("NG"));
});


test("no site egress IP equals any entry destination IP", () => {
  const egress = new Set(Object.values(SITE_EGRESS));
  assert.equal(SITE_EGRESS["hq-dallas"], "203.0.113.110");
  assert.equal(SITE_EGRESS["branch-austin"], "203.0.113.130");
  assert.equal(SITE_EGRESS["remote"], "203.0.113.150");
  const { idx } = loadActors();
  for (const site of idx.world.sites) {
    assert.equal(site.egress_ip, SITE_EGRESS[site.id], site.id + " world egress matches mapping");
    assert.ok(!String(site.egress_ip).startsWith("198.51.100."), site.id + " must leave TEST-NET-2 for destinations");
  }
  const dsts = new Set();
  function walk(o) {
    if (Array.isArray(o)) {
      if (o.length === 2 && o[0] === "dst" && typeof o[1] === "string") dsts.add(o[1]);
      for (const x of o) walk(x);
    } else if (o && typeof o === "object") {
      if (typeof o.dst === "string") dsts.add(o.dst);
      for (const v of Object.values(o)) walk(v);
    }
  }
  walk(loadData());
  for (const ip of egress) assert.ok(!dsts.has(ip), "egress " + ip + " collides with a dest");
  const rows = buildVariety({ nowMs: NOW });
  for (const r of rows) {
    assert.ok(!dsts.has(r.actor.egressIp), r.id + " actor egress " + r.actor.egressIp + " is a dest");
    for (const line of r.lines) {
      // rendered dst= should never equal this record's egress
      const m = String(line).match(/\bdst=([0-9.]+)/g) || [];
      for (const hit of m) {
        const ip = hit.slice(4);
        if (ip === r.actor.egressIp) assert.fail(r.id + " wire dst equals egress " + ip);
      }
    }
  }
});

test("internal device IPs are unique across devices (TARGET1 shares 10.10.20.250 among heroes)", () => {
  const rows = buildVariety({ nowMs: NOW });
  const ipToDev = new Map();
  for (const r of rows) {
    const prev = ipToDev.get(r.actor.srcInternal);
    if (prev && prev !== r.actor.deviceId) {
      assert.fail("IP " + r.actor.srcInternal + " used by both " + prev + " and " + r.actor.deviceId);
    }
    ipToDev.set(r.actor.srcInternal, r.actor.deviceId);
  }
  const { actors } = loadActors();
  const seen = new Map();
  for (const a of actors) {
    const prev = seen.get(a.srcInternal);
    if (prev && prev !== a.deviceId) assert.fail("world IP " + a.srcInternal + " on " + prev + " and " + a.deviceId);
    seen.set(a.srcInternal, a.deviceId);
  }
  assert.equal(actors.filter(a => a.deviceId === "target1").every(a => a.srcInternal === "10.10.20.250"), true);
});
