"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { validateWorld } = require("./schema");

function indexWorld(w) {
  const people = new Map(w.people.map(p => [p.id, p]));
  const sites = new Map(w.sites.map(s => [s.id, s]));
  const devices = new Map(w.devices.map(d => [d.id, d]));
  const apps = new Map(w.apps.ai.map(a => [a.id, a]));
  // Stable per-person IP inside their site LAN (synthetic people) or the bound VM's IP (heroes).
  const ipOf = new Map();
  const counters = new Map();
  for (const p of w.people) {
    const dev = devices.get(p.device);
    if (dev.binding?.observed_ip) { ipOf.set(p.id, dev.binding.observed_ip); continue; }
    const site = sites.get(p.site), base = site.lan.split("/")[0].split(".").map(Number);
    const n = (counters.get(site.id) || 20) + 1; counters.set(site.id, n);
    ipOf.set(p.id, `${base[0]}.${base[1]}.${base[2]}.${n}`);
  }
  // The existing single TARGET1 user (detections-first pilot, before the 25 Entra users exist).
  let singleUser = null;
  if (w.single_user) {
    const dev = devices.get(w.single_user.device);
    singleUser = { ...w.single_user, site: dev.site, ip: dev.binding?.observed_ip || null };
    if (singleUser.ip) ipOf.set(singleUser.id, singleUser.ip);
    if (!people.has(singleUser.id)) {
      // Give render() a person-like record for the demo user (no UPN until Entra sync).
      people.set(singleUser.id, { id: singleUser.id, name: singleUser.display || singleUser.id,
        upn: singleUser.upn || (singleUser.id + "@" + w.domain), role: null, site: dev.site, device: dev.id,
        windows_login: singleUser.windows_login, synthetic_user: true });
    }
  }
  return { world: w, people, sites, devices, apps, ipOf, singleUser };
}
function worldHash(w) { return createHash("sha256").update(JSON.stringify(w)).digest("hex").slice(0, 12); }
// The bundled world uses a neutral placeholder tenant domain. A deployment whose Entra/M365 tenant
// uses a real domain can set LABOPS_WORLD_DOMAIN so generated UPNs and tenant IDs match it.
const PLACEHOLDER_DOMAIN = "contoso-labs.example";
const LEGACY_PLACEHOLDER_DOMAINS = ["fig" + "ops.example"];
function worldDomainOverride(env = process.env) {
  const d = String(env.LABOPS_WORLD_DOMAIN || "").trim().toLowerCase();
  if (!d) return null;
  if (!/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(d)) {
    throw new Error("LABOPS_WORLD_DOMAIN must be a plain DNS domain such as contoso.com");
  }
  // Earlier releases bundled the world under a different placeholder domain; that value means "no override" too.
  return d === PLACEHOLDER_DOMAIN || LEGACY_PLACEHOLDER_DOMAINS.includes(d) ? null : d;
}
// The bound lab VM's address in the bundled world is a placeholder. A deployment can set
// LABOPS_SIM_TARGET_IP to the address its firewall really sees for that VM, so generated logs line up.
const PLACEHOLDER_TARGET_IP = "10.10.20.250";
function targetIpOverride(env = process.env) {
  const ip = String(env.LABOPS_SIM_TARGET_IP || "").trim();
  if (!ip) return null;
  const parts = ip.split(".");
  if (parts.length !== 4 || !parts.every(p => /^\d{1,3}$/.test(p) && Number(p) <= 255))
    throw new Error("LABOPS_SIM_TARGET_IP must be an IPv4 address such as 10.0.0.25");
  return ip === PLACEHOLDER_TARGET_IP ? null : ip;
}
// Fusion Organization overlay (api/sim/world/organization.js). When set, the default world is the overlay the
// owner saved in System → Sophos Fusion → Organization, with env as a fallback for the domain and target IP.
let organizationProvider = null;
function setOrganizationProvider(provider) { organizationProvider = provider; }
function loadWorld(file) {
  const resolved = resolveWorldFile(file);
  if (organizationProvider && resolved === defaultWorldFile) {
    const overlay = organizationProvider.effectiveWorldForLoader();
    if (overlay) {
      const w = JSON.parse(JSON.stringify(overlay));
      const errors = validateWorld(w);
      if (!errors.length) return { ...indexWorld(w), hash: worldHash(w) };
    }
  }
  let text = fs.readFileSync(resolved, "utf8");
  const override = worldDomainOverride();
  if (override) text = text.split(PLACEHOLDER_DOMAIN).join(override);
  const ipOverride = targetIpOverride();
  if (ipOverride) text = text.split(`"observed_ip": "${PLACEHOLDER_TARGET_IP}"`).join(`"observed_ip": "${ipOverride}"`);
  const w = JSON.parse(text);
  const errors = validateWorld(w);
  if (errors.length) throw Object.assign(new Error("Invalid world: " + errors.join("; ")), { errors });
  return { ...indexWorld(w), hash: worldHash(w) };
}
const defaultWorldFile = path.join(__dirname, "worlds", "contoso-labs.json");
// A world file path saved by an earlier release (the bundled world was renamed) resolves to the current one.
function resolveWorldFile(file) {
  if (!file) return defaultWorldFile;
  if (!fs.existsSync(file) && path.basename(file) === "fig" + "-operations.json") return defaultWorldFile;
  return file;
}
module.exports = { setOrganizationProvider, worldDomainOverride, PLACEHOLDER_DOMAIN, LEGACY_PLACEHOLDER_DOMAINS, resolveWorldFile, targetIpOverride, PLACEHOLDER_TARGET_IP, loadWorld, indexWorld, worldHash, defaultWorldFile };
