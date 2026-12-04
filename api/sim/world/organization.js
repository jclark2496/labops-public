"use strict";
// Fusion Organization: an owner-edited overlay of the bundled Contoso Labs world (labops.world/v1).
// The overlay is a full, validated world saved next to the state file. No overlay = the bundled world.
// Precedence for the company domain and the bound VM's observed IP:
//   Organization (overlay) > LABOPS_WORLD_DOMAIN / LABOPS_SIM_TARGET_IP > bundled placeholder.
// Reset deletes the overlay, so the bundled world (plus any env fallback) is used again.
const fs = require("node:fs");
const {
  indexWorld, worldHash, defaultWorldFile,
  worldDomainOverride, targetIpOverride, PLACEHOLDER_DOMAIN, LEGACY_PLACEHOLDER_DOMAINS, PLACEHOLDER_TARGET_IP,
} = require("./load.js");
const { validateWorld } = require("./schema.js");

const DOMAIN = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const CIDR = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d|[12]\d|3[0-2])$/;
const ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
const SAM = /^[a-z0-9][a-z0-9._-]{0,19}$/;

const bad = (message, errors) => Object.assign(new Error(message), { status: 400, ...(errors ? { errors } : {}) });
const clone = v => JSON.parse(JSON.stringify(v));
const str = (v, max = 120) => String(v ?? "").trim().slice(0, max);
function isIpv4(v) { const m = IPV4.exec(String(v || "")); return Boolean(m) && m.slice(1).every(p => Number(p) <= 255 && (p === "0" || !p.startsWith("0"))); }
function validTimezone(tz) { try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return Boolean(tz); } catch { return false; } }
function isPlaceholderDomain(d) { return d === PLACEHOLDER_DOMAIN || LEGACY_PLACEHOLDER_DOMAINS.includes(d); }

// Replace the world's domain everywhere it appears as a value (domain, UPNs, tenant_domain).
function replaceDomain(world, from, to) {
  if (!from || from === to) return world;
  const walk = v => {
    if (typeof v === "string") return v.split(from).join(to);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") { for (const k of Object.keys(v)) v[k] = walk(v[k]); return v; }
    return v;
  };
  return walk(world);
}

function createOrganizationStore({ file, atomicWriteJson, env = process.env }) {
  function readOverlay() {
    try {
      const s = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!s || s.schemaVersion !== 1 || !s.world || typeof s.world !== "object") return null;
      return s;
    } catch { return null; }
  }
  function bundledWorld() {
    return JSON.parse(fs.readFileSync(defaultWorldFile, "utf8"));
  }
  // The base (before env fallbacks): overlay if present and valid, else bundled.
  function base() {
    const o = readOverlay();
    if (o && validateWorld(o.world).length === 0) return { world: clone(o.world), source: "organization", updatedAt: o.updatedAt || null };
    return { world: bundledWorld(), source: "default", updatedAt: null };
  }
  // Effective world: base plus env fallbacks where the base still has the bundled placeholders.
  function effective() {
    const b = base();
    const w = b.world;
    let domainSource = isPlaceholderDomain(w.domain) ? "default" : "organization";
    const envDomain = worldDomainOverride(env);
    if (envDomain && isPlaceholderDomain(w.domain)) { replaceDomain(w, w.domain, envDomain); domainSource = "environment"; }
    let targetIpSource = null;
    const envIp = targetIpOverride(env);
    for (const d of w.devices || []) {
      if (!d.binding) continue;
      if (d.binding.observed_ip && d.binding.observed_ip !== PLACEHOLDER_TARGET_IP) { targetIpSource = targetIpSource || "organization"; continue; }
      if (envIp) { d.binding.observed_ip = envIp; targetIpSource = "environment"; }
      else targetIpSource = targetIpSource || "default";
    }
    return { world: w, source: b.source, updatedAt: b.updatedAt, domainSource, targetIpSource };
  }

  // ---- editable view ----
  function view() {
    const e = effective();
    const w = e.world;
    const bundled = bundledWorld();
    const deviceUsers = new Map();
    for (const p of w.people || []) { if (!deviceUsers.has(p.device)) deviceUsers.set(p.device, []); deviceUsers.get(p.device).push(p.id); }
    return {
      source: e.source, updatedAt: e.updatedAt,
      company: { name: w.name || "", domain: w.domain, timezone: w.timezone, domainSource: e.domainSource },
      sites: (w.sites || []).map(s => ({ id: s.id, name: s.name || s.id, lan: s.lan, timezone: s.timezone || w.timezone,
        firewall: s.firewall ? { vendor: s.firewall.vendor, name: s.firewall.name || "" } : null,
        people: (w.people || []).filter(p => p.site === s.id).length, devices: (w.devices || []).filter(d => d.site === s.id).length })),
      people: (w.people || []).map(p => ({ id: p.id, first: p.first || "", last: p.last || "", name: p.name || "", upn: p.upn,
        department: p.department || "", title: p.title || "", role: p.role, site: p.site, device: p.device, hero: Boolean(p.hero) })),
      devices: (w.devices || []).map(d => ({ id: d.id, hostname: d.hostname || d.id, os: d.os || "", kind: d.kind || "", site: d.site, owner: d.owner || null,
        vmid: d.binding?.proxmox_vmid ?? null, observedIp: d.binding?.observed_ip || null,
        bound: Boolean(d.binding), users: deviceUsers.get(d.id) || [] })),
      roles: Object.keys(w.roles || {}),
      targetIpSource: e.targetIpSource,
      bundled: { name: bundled.name, domain: bundled.domain },
      worldHash: worldHash(w),
    };
  }

  // ---- apply edits to a base world ----
  function applyEdits(input) {
    const w = base().world;
    const problems = [];
    const company = input.company || {};
    if (company.name !== undefined) {
      const name = str(company.name, 80);
      if (!name) problems.push("Company name is required.");
      w.name = name;
    }
    if (company.timezone !== undefined) {
      const tz = str(company.timezone, 64);
      if (!validTimezone(tz)) problems.push("Choose a valid timezone, such as America/Chicago.");
      else w.timezone = tz;
    }
    if (company.domain !== undefined) {
      const domain = str(company.domain, 253).toLowerCase();
      if (!DOMAIN.test(domain)) problems.push("Domain must be a plain DNS domain such as contoso.com.");
      else replaceDomain(w, w.domain, domain);
    }

    if (Array.isArray(input.sites)) {
      const existing = new Map((w.sites || []).map(s => [s.id, s]));
      const next = [];
      const seen = new Set();
      for (const s of input.sites) {
        const id = str(s.id, 63).toLowerCase();
        if (!ID.test(id)) { problems.push(`Site id "${id}" must be lowercase letters, numbers and dashes.`); continue; }
        if (seen.has(id)) { problems.push(`Duplicate site ${id}.`); continue; }
        seen.add(id);
        const prev = existing.get(id);
        let site;
        if (prev) site = prev;
        else {
          // New site: copy the firewall identity of an existing site with the same vendor when given, else the first site.
          const template = (w.sites || []).find(x => s.firewallVendor && x.firewall?.vendor === s.firewallVendor) || (w.sites || [])[0];
          site = clone(template);
          site.id = id;
          delete site.note;
        }
        site.name = str(s.name, 80) || site.name || id;
        if (s.lan !== undefined) {
          const lan = str(s.lan, 18);
          if (!CIDR.test(lan)) problems.push(`Site ${id}: LAN must be a CIDR such as 10.10.20.0/24.`);
          else site.lan = lan;
        }
        if (s.timezone !== undefined) {
          const tz = str(s.timezone, 64);
          if (!validTimezone(tz)) problems.push(`Site ${id}: invalid timezone.`);
          else site.timezone = tz;
        }
        next.push(site);
      }
      w.sites = next;
    }

    if (Array.isArray(input.devices)) {
      const existing = new Map((w.devices || []).map(d => [d.id, d]));
      const next = [];
      const seen = new Set();
      for (const d of input.devices) {
        const id = str(d.id, 63).toLowerCase();
        if (!ID.test(id)) { problems.push(`Device id "${id}" must be lowercase letters, numbers and dashes.`); continue; }
        if (seen.has(id)) { problems.push(`Duplicate device ${id}.`); continue; }
        seen.add(id);
        const prev = existing.get(id);
        const dev = prev || { id, hostname: id.toUpperCase(), os: "windows11", kind: "laptop", site: (w.sites || [])[0]?.id };
        if (d.hostname !== undefined) dev.hostname = str(d.hostname, 63) || dev.hostname;
        if (d.site !== undefined) dev.site = str(d.site, 63);
        if (d.owner !== undefined) { const o = str(d.owner, 63); if (o) dev.owner = o; else delete dev.owner; }
        if (d.os !== undefined && !prev) dev.os = str(d.os, 32) || dev.os;
        // Map to VM: vmid null removes the mapping; a number binds it. The bound VM's observed IP is stored on the binding.
        if (d.vmid !== undefined || d.observedIp !== undefined) {
          const vmid = d.vmid === undefined ? dev.binding?.proxmox_vmid ?? null : (d.vmid === null || d.vmid === "" ? null : Number(d.vmid));
          if (vmid !== null && !(Number.isInteger(vmid) && vmid >= 100)) problems.push(`Device ${id}: VM ID must be 100 or more.`);
          const ip = d.observedIp === undefined ? dev.binding?.observed_ip ?? null : (str(d.observedIp, 15) || null);
          if (ip !== null && !isIpv4(ip)) problems.push(`Device ${id}: observed IP must be an IPv4 address.`);
          if (vmid === null) {
            if (dev.binding) {
              const rotations = Object.entries(w.rotations || {}).filter(([, r]) => r.device === id).map(([rid]) => rid);
              if (rotations.length) problems.push(`Device ${id} is used by the hero rotation (${rotations.join(", ")}). Map it to a VM instead of removing the mapping.`);
              else delete dev.binding;
            }
          } else {
            dev.binding = { ...(dev.binding || { central_endpoint_id: "auto" }), proxmox_vmid: vmid };
            if (ip !== null) dev.binding.observed_ip = ip;
            for (const r of Object.values(w.rotations || {})) if (r.device === id) r.proxmox_vmid = vmid;
          }
        }
        next.push(dev);
      }
      w.devices = next;
    }

    if (Array.isArray(input.people)) {
      const existing = new Map((w.people || []).map(p => [p.id, p]));
      const next = [];
      const seen = new Set();
      for (const p of input.people) {
        const id = str(p.id, 63).toLowerCase();
        if (!SAM.test(id)) { problems.push(`Person id "${id}" must be lowercase letters, numbers, dots, dashes or underscores.`); continue; }
        if (seen.has(id)) { problems.push(`Duplicate person ${id}.`); continue; }
        seen.add(id);
        const prev = existing.get(id);
        const person = prev || { id, sam: id };
        const first = p.first !== undefined ? str(p.first, 60) : person.first || "";
        const last = p.last !== undefined ? str(p.last, 60) : person.last || "";
        person.first = first; person.last = last;
        person.name = [first, last].filter(Boolean).join(" ") || person.name || id;
        if (p.department !== undefined) person.department = str(p.department, 60);
        if (p.title !== undefined) person.title = str(p.title, 80);
        if (p.role !== undefined) person.role = str(p.role, 40);
        if (p.site !== undefined) person.site = str(p.site, 63);
        if (p.device !== undefined) person.device = str(p.device, 63);
        if (!prev) {
          person.department = person.department || "";
          person.title = person.title || "";
          person.manager = null;
        }
        person.upn = `${person.sam || id}@${w.domain}`;
        if (!person.manager) delete person.manager;
        next.push(person);
      }
      // Managers and storyline references to removed people.
      const ids = new Set(next.map(p => p.id));
      for (const p of next) if (p.manager && !ids.has(p.manager)) delete p.manager;
      w.people = next;
      for (const [rid, r] of Object.entries(w.rotations || {})) {
        const before = (r.members || []).length;
        r.members = (r.members || []).filter(m => ids.has(m));
        if (before && !r.members.length) problems.push(`Removing these people would leave the hero rotation ${rid} with no members.`);
      }
      for (const s of Object.values(w.storylines || {})) {
        for (const k of ["victim", "delegate", "actor"]) if (s[k] && !ids.has(s[k])) delete s[k];
      }
      const ps = w.identity?.posture_story;
      if (ps) for (const k of Object.keys(ps)) if (ps[k] && !ids.has(ps[k])) delete ps[k];
      for (const p of next) if (p.mailbox_delegate_for && !ids.has(p.mailbox_delegate_for)) delete p.mailbox_delegate_for;
    }

    // Referential problems phrased for people, not validators.
    const siteIds = new Set((w.sites || []).map(s => s.id));
    const deviceIds = new Set((w.devices || []).map(d => d.id));
    for (const p of w.people || []) {
      if (!siteIds.has(p.site)) problems.push(`${p.name || p.id} is at a site that no longer exists (${p.site}). Move them to another site first.`);
      if (!deviceIds.has(p.device)) problems.push(`${p.name || p.id} uses a device that no longer exists (${p.device}). Give them another device first.`);
    }
    for (const d of w.devices || []) if (!siteIds.has(d.site)) problems.push(`Device ${d.hostname || d.id} is at a site that no longer exists (${d.site}).`);
    if (problems.length) throw bad(problems[0], problems);
    const errors = validateWorld(w);
    if (errors.length) throw bad("The organization isn’t valid: " + errors[0], errors);
    return w;
  }

  function save(input, owner) {
    const w = applyEdits(input || {});
    atomicWriteJson(file, { schemaVersion: 1, updatedAt: new Date().toISOString(), updatedBy: owner || null, world: w });
    return view();
  }
  function reset() {
    try { fs.rmSync(file, { force: true }); } catch {}
    return view();
  }
  // For loadWorld(): returns the effective world object (overlay + env fallbacks), or null when no overlay and no env.
  function effectiveWorldForLoader() {
    const e = effective();
    if (e.source === "default" && e.domainSource !== "environment" && e.targetIpSource !== "environment") return null;
    return e.world;
  }
  return { view, save, reset, effective, effectiveWorldForLoader, file };
}

module.exports = { createOrganizationStore, replaceDomain, isIpv4 };
