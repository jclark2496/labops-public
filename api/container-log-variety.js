"use strict";
// Container-lane firewall + M365 log variety, rendered from a single data file so adding a realistic variant
// is a data edit (api/sim/logvariety/container-log-variety.json). Each entry is turned into one or more wire
// records via the existing sim emitters (SFOS, FortiGate CEF, Palo Alto JSON, M365 audit JSON, Entra sign-in JSON).
// Actors (person/device/site IP/egress/geo/firewall identity) come from the Contoso Labs world so Populate
// Fusion spreads across the org instead of one hardcoded user. TARGET1 (its observed_ip; see LABOPS_SIM_TARGET_IP) is biased
// into ~20–30% of events — especially GenAI/SFOS/firewall — so Fusion can correlate with the enrolled endpoint.
// Delivery is NOT done here: inject via HTTP Ingest / Populate Fusion. Benign simulation only.
const path = require("path");
const fgt = require("./sim/emitters/fortigate-cef");
const pan = require("./sim/emitters/paloalto-json");
const m365 = require("./sim/emitters/m365-audit");
const entra = require("./sim/emitters/entra-signin");
const sfos = require("./sim/emitters/sfos");
const { loadWorld, defaultWorldFile } = require("./sim/world/load");

const DEFAULT_DATA = path.join(__dirname, "sim", "logvariety", "container-log-variety.json");

// Fallback only when world load fails — still lab-safe, not used in normal runs.
const DEFAULT_CTX = {
  domain: "contoso-labs.example",
  upn: "dave.calloway@contoso-labs.example",
  userName: "Dave Calloway",
  personId: "dcalloway",
  srcInternal: "10.10.20.250",
  egressIp: "203.0.113.110",
  hostname: "TARGET1",
  deviceId: "target1",
  siteId: "hq-dallas",
  city: "Dallas", state: "Texas", country: "US",
  fgtHost: "CTL-FGT-AUS", fgtZone: "America/Chicago", fgtSerial: "FGT60FTK26000417",
  panSerial: "no-serial", panDeviceName: "GPcloudservice",
  sfosDeviceName: "CTL-XGS-DAL", sfosSerial: "LABSIM000000001",
  organizationId: "d7c1b9a2-0000-4a1a-9b22-labopsorg01",
  directoryId: "d7c1b9a2-0000-4a1a-9b22-labopsdir01",
};

const SINK = {
  sfos: { sink: "http-ingest", contentType: "text/plain", fusion: "HTTP (Sophos SFOS) via HTTP Ingest", proven: true },
  fortigate: { sink: "syslog", contentType: "text/plain", fusion: "Fortinet FortiGate integration (collector) or HTTP Ingest fallback", proven: false },
  paloalto: { sink: "syslog", contentType: "text/plain", fusion: "Palo Alto PAN-OS integration (collector) or HTTP Ingest fallback", proven: false },
  m365: { sink: "http-ingest", contentType: "application/json", fusion: "Cloud Audit via HTTP Ingest", proven: true },
  entra: { sink: "http-ingest", contentType: "application/json", fusion: "Authentication via scoped Entra parser / HTTP Ingest", proven: true },
};

const SITE_GEO = {
  "hq-dallas": { city: "Dallas", state: "Texas", country: "US" },
  "branch-austin": { city: "Austin", state: "Texas", country: "US" },
};
const REMOTE_GEO = [
  { city: "Denver", state: "Colorado", country: "US" },
  { city: "Chicago", state: "Illinois", country: "US" },
  { city: "Seattle", state: "Washington", country: "US" },
  { city: "Phoenix", state: "Arizona", country: "US" },
  { city: "Atlanta", state: "Georgia", country: "US" },
];

// Lab-internal RFC1918 / known TARGET1 — rewritten to the actor's srcInternal. Attacker/external IPs stay.
function isInternalLabIp(ip) {
  const s = String(ip || "");
  return s === "10.30.10.21" || s === "10.10.20.250"
    || /^10\.(10|30|255)\./.test(s) || /^192\.168\./.test(s);
}
// Site egress (TEST-NET-3, high octets) must not overlap AI/app destinations (198.51.100.10–17
// in log variety, 203.0.113.10–60 in the world app catalog). Only exact known egress/placeholders
// are rewritten onto the actor's site egress.
const SITE_EGRESS = {
  "hq-dallas": "203.0.113.110",
  "branch-austin": "203.0.113.130",
  "remote": "203.0.113.150",
};
const LEGACY_EGRESS = new Set(["198.51.100.10", "198.51.100.30", "198.51.100.50", "203.0.113.32", ...Object.values(SITE_EGRESS)]);
function isLabEgressPlaceholder(ip) {
  return LEGACY_EGRESS.has(String(ip || ""));
}

function loadData(file = DEFAULT_DATA) {
  return require(path.resolve(file));
}

function hash(s) {
  let h = 0;
  for (let i = 0; i < String(s).length; i++) h = (h * 31 + String(s).charCodeAt(i)) | 0;
  return Math.abs(h);
}

function loadActors(worldFile = defaultWorldFile) {
  const idx = loadWorld(worldFile);
  const w = idx.world;
  const heroIds = new Set((w.rotations && w.rotations["vm200-heroes"] && w.rotations["vm200-heroes"].members) || []);
  const actors = [];
  for (const p of w.people) {
    const dev = idx.devices.get(p.device);
    const site = idx.sites.get(p.site);
    if (!dev || !site) continue;
    const geo = site.id === "remote"
      ? REMOTE_GEO[hash(p.id) % REMOTE_GEO.length]
      : (SITE_GEO[site.id] || { city: "Dallas", state: "Texas", country: "US" });
    const fw = site.firewall || {};
    actors.push({
      personId: p.id,
      upn: p.upn,
      userName: p.name,
      deviceId: dev.id,
      hostname: dev.hostname,
      siteId: site.id,
      srcInternal: idx.ipOf.get(p.id),
      egressIp: SITE_EGRESS[site.id] || site.egress_ip,
      city: geo.city, state: geo.state, country: geo.country,
      isTarget1: dev.id === "target1" || !!dev.binding?.observed_ip,
      isHero: heroIds.has(p.id),
      sfosDeviceName: fw.vendor === "sophos-sfos" ? fw.name : "CTL-XGS-DAL",
      sfosSerial: fw.vendor === "sophos-sfos" ? fw.serial : "LABSIM000000001",
      fgtHost: fw.vendor === "fortigate" ? fw.name : "CTL-FGT-AUS",
      fgtSerial: fw.vendor === "fortigate" ? fw.serial : "FGT60FTK26000417",
      fgtZone: (fw.header_zone || site.timezone || "America/Chicago"),
      panDeviceName: fw.vendor === "paloalto" ? fw.name : "GPcloudservice",
      panSerial: fw.vendor === "paloalto" ? (fw.serial || "no-serial") : "no-serial",
      domain: w.domain,
      organizationId: DEFAULT_CTX.organizationId,
      directoryId: DEFAULT_CTX.directoryId,
    });
  }
  return { actors, world: w, idx };
}

function preferredSiteForVendor(vendor) {
  if (vendor === "sfos") return "hq-dallas";
  if (vendor === "fortigate") return "branch-austin";
  if (vendor === "paloalto") return "remote";
  return null;
}

function target1Affinity(entry) {
  let s = 1;
  if (entry.vendor === "sfos") s += 3;
  if (entry.category === "genai-logs") s += 2;
  if (entry.category === "firewall" || entry.vendor === "fortigate" || entry.vendor === "paloalto") s += 1;
  if (/genai|c2|exfil|malware|port-scan|upload/i.test(entry.id || "")) s += 1;
  return s;
}

// Deterministic actor per entry: ~25% TARGET1 (heroes), rest varied with vendor/site preference.
function assignActors(entries, actors) {
  const heroes = actors.filter(a => a.isTarget1 && a.isHero);
  const target1Pool = heroes.length ? heroes : actors.filter(a => a.isTarget1);
  if (!target1Pool.length) throw new Error("container-log-variety: no TARGET1 actors in world");
  const bySite = new Map();
  for (const a of actors) {
    if (!bySite.has(a.siteId)) bySite.set(a.siteId, []);
    bySite.get(a.siteId).push(a);
  }
  const nonTarget = actors.filter(a => !a.isTarget1);
  const quota = Math.max(1, Math.round(entries.length * 0.25));
  // Reserve a meaningful slice of TARGET1 slots for firewall (and other non-GenAI) so Fusion sees
  // the enrolled endpoint across both GenAI and classic firewall stories, not only SFOS GenAI.
  const fwQuota = Math.max(2, Math.round(quota * 0.3));
  const fwRanked = entries
    .filter(e => e.category === "firewall" || (e.vendor === "fortigate" || e.vendor === "paloalto") && e.category !== "genai-logs")
    .map((e, i) => ({ e, i, aff: target1Affinity(e), h: hash(e.id) }))
    .sort((a, b) => b.aff - a.aff || a.h - b.h || a.i - b.i);
  const target1Ids = new Set(fwRanked.slice(0, fwQuota).map(x => x.e.id));
  const ranked = entries
    .map((e, i) => ({ e, i, aff: target1Affinity(e), h: hash(e.id) }))
    .sort((a, b) => b.aff - a.aff || a.h - b.h || a.i - b.i);
  for (const x of ranked) {
    if (target1Ids.size >= quota) break;
    target1Ids.add(x.e.id);
  }

  const map = new Map();
  for (const entry of entries) {
    let pool;
    if (target1Ids.has(entry.id)) {
      pool = target1Pool;
    } else {
      const pref = preferredSiteForVendor(entry.vendor);
      const sitePool = pref && bySite.get(pref) ? bySite.get(pref).filter(a => !a.isTarget1 || entry.vendor === "sfos") : null;
      pool = (sitePool && sitePool.length) ? sitePool : (nonTarget.length ? nonTarget : actors);
      // For m365/entra, use full non-target + some heroes already reserved; allow all non-target1
      if (entry.vendor === "m365" || entry.vendor === "entra") {
        pool = nonTarget.length ? nonTarget : actors;
      }
    }
    const actor = pool[hash(entry.id + ":" + entry.vendor) % pool.length];
    map.set(entry.id, actor);
  }
  return map;
}

function ctxFromActor(actor, overrides = {}) {
  return {
    ...DEFAULT_CTX,
    ...actor,
    ...overrides,
  };
}

function rewriteExtSrc(ext, ctx) {
  if (!Array.isArray(ext)) return ext;
  const out = [];
  for (let i = 0; i < ext.length; i++) {
    const pair = ext[i];
    if (!Array.isArray(pair) || pair.length < 2) { out.push(pair); continue; }
    const [k, v] = pair;
    if (k === "src" && isInternalLabIp(v)) out.push([k, ctx.srcInternal]);
    else if (k === "suser" && /lucy\.brandt|@contoso-labs\.example/i.test(String(v)) && !/admin/i.test(String(v))) out.push([k, ctx.upn]);
    else out.push(pair);
  }
  return out;
}

function buildFortigate(entry, ctx, nowMs) {
  const b = entry.build || {};
  const common = { headerZone: ctx.fgtZone, headerHost: ctx.fgtHost, serial: ctx.fgtSerial };
  if (b.webfilter) {
    return [fgt.buildFortigateWebfilter({
      at: nowMs, ...common, sessionId: 90000 + hash(entry.id) % 9999, user: ctx.upn, src: ctx.srcInternal,
      sport: 49000 + hash(entry.id) % 1500, dst: b.dst, dhost: b.dhost, path: b.path || "/", bytesOut: b.bytesOut || 128,
      act: b.act || "blocked", categoryId: b.categoryId, categoryName: b.categoryName,
      signatureId: b.signatureId, name: b.name, severity: b.severity, crlevel: b.crlevel, msg: b.msg,
    })];
  }
  const n = Math.max(1, b.repeat || 1);
  const lines = [];
  const ext = rewriteExtSrc(b.ext, ctx);
  for (let i = 0; i < n; i++) {
    lines.push(fgt.buildFortigateCEF({
      at: nowMs + i * 1000, ...common, version: b.version || "v6.0.3",
      signatureId: b.signatureId, name: b.name, severity: b.severity, ext,
    }));
  }
  return lines;
}

function buildPaloalto(entry, ctx, nowMs) {
  const b = entry.build || {};
  return [pan.buildPanThreatUrl({
    at: nowMs, receivedLagMs: 10000, serial: ctx.panSerial, deviceName: ctx.panDeviceName,
    src: ctx.srcInternal, dst: b.dst, user: ctx.upn, sessionId: 80000 + hash(entry.id) % 9999,
    sport: 50000 + hash(entry.id) % 1500, url: b.url, urlCategory: b.urlCategory, action: b.action || "deny",
    sequenceNo: b.sequenceNo, ruleUuid: b.ruleUuid,
  })];
}

function buildSfos(entry, ctx, nowMs) {
  const b = entry.build || {};
  const n = Math.max(1, b.repeat || 1);
  const lines = [];
  for (let i = 0; i < n; i++) {
    lines.push(sfos.buildSfosWeb({
      at: nowMs + i * 1000, deviceName: ctx.sfosDeviceName, serial: ctx.sfosSerial, user: ctx.upn,
      src: ctx.srcInternal, sport: 51000 + hash(entry.id + i) % 1400, dst: b.dst || "198.51.100.10",
      domain: b.domain, path: b.path || "/", app: b.app || "AI app", category: b.category || "Generative AI",
      conId: 700000 + hash(entry.id) % 90000 + i, bytesOut: b.bytesOut || 426, bytesIn: b.bytesIn || 1840,
      gateway: ctx.egressIp,
    }));
  }
  return lines;
}

function buildEntra(entry, ctx, nowMs) {
  const b = entry.build || {};
  const specs = b.signins
    ? b.signins
    : Array.from({ length: Math.max(1, b.repeat || 1) }, (_, i) => ({ ...b, delayMin: (b.intervalMin || 0) * i }));
  return specs.map((sp, i) => {
    const ip = sp.ip && !isLabEgressPlaceholder(sp.ip) ? sp.ip : ctx.egressIp;
    const city = sp.city && sp.country && sp.country !== ctx.country ? sp.city : (sp.city && !isLabEgressPlaceholder(sp.ip) ? sp.city : ctx.city);
    const state = sp.city && sp.country && sp.country !== ctx.country ? sp.state : (sp.state && !isLabEgressPlaceholder(sp.ip) ? sp.state : ctx.state);
    const country = sp.country && (sp.country !== ctx.country || !isLabEgressPlaceholder(sp.ip)) ? sp.country : ctx.country;
    // Impossible-travel / foreign hop: keep explicit foreign geo; domestic defaults follow actor.
    const useForeign = sp.country && sp.country !== "US";
    return JSON.stringify(entra.buildEntraSignIn({
      at: nowMs + (sp.delayMin || 0) * 60000, directoryId: ctx.directoryId,
      ip: useForeign ? sp.ip : ip,
      correlationId: `${entry.id}-corr-${i}`, id: `${entry.id}-signin-${i}`,
      userId: `${ctx.personId}-user`, upn: ctx.upn, name: ctx.userName,
      appId: sp.appId || b.appId || "contoso-portal",
      appName: sp.appName || b.appName || "Office 365 Exchange Online",
      hostname: ctx.hostname,
      result: sp.result, resultType: sp.resultType, failureReason: sp.failureReason, authRequirement: sp.authRequirement,
      city: useForeign ? sp.city : city,
      state: useForeign ? sp.state : state,
      country: useForeign ? sp.country : country,
    }));
  });
}

function buildM365(entry, ctx, nowMs) {
  const b = entry.build || {};
  const n = Math.max(1, b.repeat || 1);
  const site = (b.site || "finance").toLowerCase();
  const tenant = ctx.domain.split(".")[0];
  const lines = [];
  for (let i = 0; i < n; i++) {
    const file = n > 1 ? (b.file || "file.xlsx").replace(/(\.[^.]+)?$/, m => `-${i + 1}${m || ""}`) : (b.file || "file.xlsx");
    lines.push(JSON.stringify(m365.buildM365({
      at: nowMs + i * (b.intervalMin || 0) * 60000, id: `${entry.id}-${i}`, operation: b.operation,
      recordType: b.recordType, organizationId: ctx.organizationId, upn: ctx.upn, workload: b.workload,
      ip: ctx.egressIp, domain: ctx.domain, ruleName: b.ruleName, forwardTo: b.forwardTo,
      appName: b.appName, appId: b.appId, adminConsent: b.adminConsent, scopes: b.scopes,
      appHost: b.appHost, policy: b.policy,
      objectId: `https://${tenant}.sharepoint.com/sites/${site}/Shared Documents/${file}`,
      siteUrl: `https://${tenant}.sharepoint.com/sites/${site}/`, file,
    })));
  }
  return lines;
}

const BUILDERS = { fortigate: buildFortigate, paloalto: buildPaloalto, entra: buildEntra, m365: buildM365, sfos: buildSfos };

function buildVariety({ nowMs = Date.now(), ctx = {}, file, worldFile, categories, ids } = {}) {
  const data = loadData(file);
  const { actors } = loadActors(worldFile);
  const idSet = ids && ids.length ? new Set(ids.map(String)) : null;
  const catSet = categories && categories.length ? new Set(categories.map(String)) : null;
  const filtered = (data.entries || []).filter(entry => {
    if (idSet && !idSet.has(entry.id)) return false;
    if (catSet && !catSet.has(entry.category) && !(entry.category === "firewall" && catSet.has("firewall-logs"))
      && !(entry.category === "m365" && catSet.has("m365-logs"))
      && !(entry.category === "genai-logs" && catSet.has("genai-logs"))) return false;
    return true;
  });
  const assigned = assignActors(filtered, actors);
  return filtered.map(entry => {
    const builder = BUILDERS[entry.vendor];
    if (!builder) throw new Error(`container-log-variety: unknown vendor '${entry.vendor}' for ${entry.id}`);
    const actor = assigned.get(entry.id);
    const c = ctxFromActor(actor, ctx);
    // Site-appropriate firewall identity for this vendor (not only the actor's home firewall).
    if (entry.vendor === "fortigate") {
      const aus = actors.find(a => a.siteId === "branch-austin");
      if (aus) { c.fgtHost = aus.fgtHost; c.fgtSerial = aus.fgtSerial; c.fgtZone = aus.fgtZone; }
    } else if (entry.vendor === "paloalto") {
      const rem = actors.find(a => a.siteId === "remote");
      if (rem) { c.panDeviceName = rem.panDeviceName; c.panSerial = rem.panSerial; }
    } else if (entry.vendor === "sfos") {
      const dal = actors.find(a => a.siteId === "hq-dallas");
      if (dal) { c.sfosDeviceName = dal.sfosDeviceName; c.sfosSerial = dal.sfosSerial; }
      // Rotate the user and host for each GenAI SFOS record. Fusion's AI Defense findings and the threat-score
      // engine treat the same user + same app as a repeat; Jason's proven ai-defense-batch rotated actors.
      if (/^genai-sfos-/.test(entry.id)) {
        const pool = actors.filter(a => a.siteId === "hq-dallas" && a.upn);
        if (pool.length) {
          const a = pool[hash(entry.id + ":sfos-actor") % pool.length];
          c.upn = a.upn; c.userName = a.userName || a.upn; c.hostname = a.hostname; c.srcInternal = a.srcInternal;
          c.personId = a.personId; c.deviceId = a.deviceId; c.isTarget1 = !!a.isTarget1;
        }
      }
    }
    const lines = builder(entry, c, nowMs);
    const s = SINK[entry.vendor] || {};
    return {
      id: entry.id, category: entry.category, vendor: entry.vendor, kind: entry.kind,
      title: entry.title, sophosShouldShow: entry.sophosShouldShow, mitre: entry.mitre || [],
      product: entry.product || null, expectedDetection: entry.expectedDetection || null,
      confidence: entry.confidence || null, sink: s.sink, contentType: s.contentType,
      fusion: s.fusion, proven: !!s.proven, count: lines.length, lines,
      actor: {
        personId: c.personId, upn: c.upn, name: c.userName, hostname: c.hostname,
        deviceId: c.deviceId, siteId: c.siteId, srcInternal: c.srcInternal, egressIp: c.egressIp,
        city: c.city, state: c.state, country: c.country, isTarget1: !!actor.isTarget1,
      },
    };
  });
}

function varietyCatalog({ file, worldFile } = {}) {
  // Catalog stays payload-free; still resolve actors so UI/tests can show distribution metadata if needed.
  const built = buildVariety({ file, worldFile, nowMs: Date.UTC(2026, 0, 1) });
  return built.map(e => ({
    id: e.id, category: e.category, vendor: e.vendor, kind: e.kind,
    title: e.title, sophosShouldShow: e.sophosShouldShow, mitre: e.mitre || [], confidence: e.confidence || null,
    product: e.product || null, expectedDetection: e.expectedDetection || e.sophosShouldShow || null,
    sink: e.sink, proven: e.proven, actor: e.actor,
  }));
}

// The AI Defense batch: every GenAI log variant that reaches AI Defense through the Firewall sensor (SFOS, FortiGate,
// Palo Alto), including the long-tail apps (Adobe Firefly, ElevenLabs, GitHub Copilot, Midjourney, Notion AI, OpenClaw).
function aiDefenseBatchIds(file) {
  const { variantApp } = require("./ai-defense-findings");
  return varietyCatalog({ file }).filter(e => e.category === "genai-logs" && variantApp(e.id)).map(e => e.id);
}

function varietyByUiCategory(file) {
  const map = { firewall: "firewall-logs", m365: "m365-logs", "genai-logs": "genai-logs" };
  const groups = new Map();
  for (const e of varietyCatalog({ file })) {
    const ui = map[e.category] || e.category;
    if (!groups.has(ui)) groups.set(ui, []);
    groups.get(ui).push(e);
  }
  return groups;
}

function actorDistribution(file, worldFile) {
  const rows = buildVariety({ file, worldFile, nowMs: Date.UTC(2026, 0, 1) });
  const people = new Map(), devices = new Map(), sites = new Map();
  let target1 = 0;
  for (const r of rows) {
    const a = r.actor;
    people.set(a.upn, (people.get(a.upn) || 0) + 1);
    devices.set(a.hostname, (devices.get(a.hostname) || 0) + 1);
    sites.set(a.siteId, (sites.get(a.siteId) || 0) + 1);
    if (a.isTarget1 || a.hostname === "TARGET1") target1++;
  }
  return {
    entryCount: rows.length,
    target1Count: target1,
    target1Share: rows.length ? target1 / rows.length : 0,
    people: Object.fromEntries([...people.entries()].sort((a, b) => b[1] - a[1])),
    devices: Object.fromEntries([...devices.entries()].sort((a, b) => b[1] - a[1])),
    sites: Object.fromEntries([...sites.entries()].sort((a, b) => b[1] - a[1])),
    sample: rows.filter(r => r.actor.isTarget1).slice(0, 8).map(r => ({
      id: r.id, category: r.category, vendor: r.vendor, upn: r.actor.upn, ip: r.actor.srcInternal, host: r.actor.hostname,
    })),
  };
}

module.exports = {
  buildVariety, varietyCatalog, varietyByUiCategory, aiDefenseBatchIds, actorDistribution, loadActors, assignActors,
  loadData, DEFAULT_DATA, DEFAULT_CTX, SINK, isInternalLabIp, SITE_EGRESS,
};
