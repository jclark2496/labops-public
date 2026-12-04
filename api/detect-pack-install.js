"use strict";
// Detection Pack presence per VM. Remembers the last probe or install result for each VM (next to the state
// file) so the Simulations target picker and each VM's Software list can show a version chip without
// signing in to the guest on every page load. Holds no secrets: VM id, installed yes/no, pack version, time.
const fs = require("node:fs");

const PACK_STATES = ["installed", "outdated", "missing", "unknown", "unsupported"];

function createPackStatusStore({ file, atomicWriteJson }) {
  function read() {
    try {
      const s = JSON.parse(fs.readFileSync(file, "utf8"));
      return s && typeof s === "object" && s.targets && typeof s.targets === "object" ? s : { schemaVersion: 1, targets: {} };
    } catch { return { schemaVersion: 1, targets: {} }; }
  }
  function get(vmid) {
    const row = read().targets[String(vmid)];
    return row && typeof row === "object" ? row : null;
  }
  function set(vmid, patch) {
    const s = read();
    const key = String(vmid);
    s.targets[key] = { ...(s.targets[key] || {}), ...patch };
    atomicWriteJson(file, { schemaVersion: 1, targets: s.targets });
    return s.targets[key];
  }
  return { get, set, all: () => read().targets };
}

// The chip the UI shows for one VM.
//   unsupported : Linux (the pack is Windows-only)
//   installed   : pack present, same version as the one bundled with this LabOps (or newer)
//   outdated    : pack present, older than the bundled version
//   missing     : the guest reported the pack is not there
//   unknown     : never checked, or the last check could not reach the guest
function packStateFor({ os, record, bundledVersion, compare }) {
  if (os === "linux") return { state: "unsupported", installedVersion: null };
  if (!record || typeof record.installed !== "boolean") return { state: "unknown", installedVersion: null };
  if (!record.installed) return { state: "missing", installedVersion: null };
  const installedVersion = record.packVersion || null;
  if (installedVersion && bundledVersion && compare(installedVersion, bundledVersion) < 0)
    return { state: "outdated", installedVersion };
  return { state: "installed", installedVersion };
}

function packChipLabel(state, installedVersion, bundledVersion) {
  if (state === "installed") return "v" + (installedVersion || bundledVersion || "");
  if (state === "outdated") return "Update to v" + (bundledVersion || "");
  if (state === "missing") return "Not installed";
  if (state === "unsupported") return "Windows only";
  return "Not checked";
}

module.exports = { createPackStatusStore, packStateFor, packChipLabel, PACK_STATES };
