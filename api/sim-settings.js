"use strict";
// Default simulation target: the VM the Detection Pack, pilot batch and cleanup use when a request does not
// name one. Nothing is hard-wired: a fresh install has no default until the owner picks one in Simulations
// (saved next to the state file) or the deployment sets LABOPS_SIM_TARGET_VMID / LABOPS_SIM_TARGET_HOST.
// A value saved in the app wins over the environment; saving "none" clears it.
const fs = require("node:fs");

const HOST = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
function validVmid(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 100 && n <= 999999999 ? n : undefined;
}
function validHost(v) {
  if (v === null || v === undefined || v === "") return null;
  const s = String(v).trim();
  return HOST.test(s) ? s : undefined;
}
function fromEnv(env) {
  return { vmid: validVmid(env.LABOPS_SIM_TARGET_VMID) ?? null, host: validHost(env.LABOPS_SIM_TARGET_HOST) ?? null };
}

function createSimSettings({ file, atomicWriteJson, env = process.env }) {
  function saved() {
    try {
      const s = JSON.parse(fs.readFileSync(file, "utf8"));
      return s && typeof s === "object" ? s : null;
    } catch { return null; }
  }
  function get() {
    const s = saved(), e = fromEnv(env);
    if (s && Object.prototype.hasOwnProperty.call(s, "targetVmid")) {
      return { targetVmid: validVmid(s.targetVmid) ?? null, targetHost: validHost(s.targetHost) ?? null,
        source: "settings", updatedAt: s.updatedAt || null };
    }
    return { targetVmid: e.vmid, targetHost: e.host, source: e.vmid !== null || e.host !== null ? "environment" : "unset", updatedAt: null };
  }
  function set(input = {}) {
    const vmid = validVmid(input.targetVmid);
    if (vmid === undefined) throw Object.assign(new Error("Choose a VM ID of 100 or more, or none."), { status: 400 });
    const host = validHost(input.targetHost);
    if (host === undefined) throw Object.assign(new Error("Use letters, numbers, dots, dashes or underscores for the host name."), { status: 400 });
    atomicWriteJson(file, { targetVmid: vmid, targetHost: host, updatedAt: new Date().toISOString() });
    return get();
  }
  return { get, set, target: () => { const g = get(); return { vmid: g.targetVmid, host: g.targetHost }; } };
}
module.exports = { createSimSettings, validVmid, validHost };
