"use strict";
// Dependency-free validator for labops.world/v1. Returns a list of problems (empty = valid).
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY = /^\d{4}-\d\d-\d\d$/;
const UPN = /^[a-z0-9._-]+@[a-z0-9.-]+\.[a-z]{2,}$/;

function validateWorld(w) {
  const errs = [];
  const need = (cond, msg) => { if (!cond) errs.push(msg); };
  need(w && w.schema === "labops.world/v1", "schema must be labops.world/v1");
  if (!w || typeof w !== "object") return errs;
  need(typeof w.id === "string" && /^[a-z0-9-]+$/.test(w.id), "id must be kebab-case");
  need(typeof w.domain === "string" && w.domain.includes("."), "domain required");
  try { new Intl.DateTimeFormat("en-US", { timeZone: w.timezone }); } catch { errs.push("timezone invalid"); }
  need(Array.isArray(w.calendar?.workdays) && w.calendar.workdays.every(d => Number.isInteger(d) && d >= 0 && d < 7), "calendar.workdays");
  need((w.calendar?.holidays || []).every(d => DAY.test(d)), "calendar.holidays must be YYYY-MM-DD");
  const sites = new Map((w.sites || []).map(s => [s.id, s]));
  need(sites.size > 0, "at least one site");
  for (const s of sites.values()) {
    need(["sophos-sfos", "fortigate", "paloalto"].includes(s.firewall?.vendor), `site ${s.id}: firewall.vendor`);
    need(/^\d+\.\d+\.\d+\.\d+\/\d+$/.test(s.lan || ""), `site ${s.id}: lan CIDR`);
  }
  for (const [name, r] of Object.entries(w.roles || {})) {
    need(TIME.test(r.hours?.start) && TIME.test(r.hours?.end), `role ${name}: hours`);
  }
  const apps = new Map((w.apps?.ai || []).map(a => [a.id, a]));
  for (const a of apps.values()) need(typeof a.domain === "string" && a.path?.startsWith("/"), `app ${a.id}: domain/path`);
  for (const [name, r] of Object.entries(w.roles || {}))
    for (const id of [...(r.ai?.daily || []), ...(r.ai?.weekly || [])]) need(apps.has(id), `role ${name}: unknown app ${id}`);
  const devices = new Map((w.devices || []).map(d => [d.id, d]));
  const ids = new Set(), upns = new Set();
  for (const p of w.people || []) {
    need(!ids.has(p.id), `duplicate person ${p.id}`); ids.add(p.id);
    need(UPN.test(p.upn || "") && p.upn.endsWith("@" + w.domain), `person ${p.id}: upn must be @${w.domain}`);
    need(!upns.has(p.upn), `duplicate upn ${p.upn}`); upns.add(p.upn);
    need(sites.has(p.site), `person ${p.id}: unknown site ${p.site}`);
    need(w.roles?.[p.role], `person ${p.id}: unknown role ${p.role}`);
    need(devices.has(p.device), `person ${p.id}: unknown device ${p.device}`);
  }
  for (const p of w.people || []) if (p.manager) need(ids.has(p.manager), `person ${p.id}: unknown manager`);
  for (const [rid, r] of Object.entries(w.rotations || {})) {
    need(devices.get(r.device)?.binding?.proxmox_vmid === r.proxmox_vmid, `rotation ${rid}: device binding`);
    need(r.members?.length > 0 && r.members.every(m => (w.people || []).find(p => p.id === m)?.hero), `rotation ${rid}: members must be heroes`);
    need(TIME.test(r.window?.start) && TIME.test(r.window?.end), `rotation ${rid}: window`);
  }
  if (w.single_user) {
    const su = w.single_user;
    need(typeof su.id === "string" && su.id.length > 0, "single_user.id required");
    need(devices.has(su.device), `single_user: unknown device ${su.device}`);
    need(typeof su.windows_login === "string" && su.windows_login.includes("\\"), "single_user.windows_login must be DOMAIN\\user");
  }
  return errs;
}
module.exports = { validateWorld };
