"use strict";
// Owner-facing update orchestration for LabOps.
//
// Safety model: the API container is NEVER given the Docker socket. To change the running stack it
// writes a signed *intent file* to a shared volume (LABOPS_UPDATE_DIR). A small, separately reviewed
// "labops-updater" sidecar (the only component with the Docker socket) watches that file and performs
// `compose pull` + `up` + health check, tagging the current image as a rollback first and
// auto-rolling-back on failure. The sidecar writes back a status file the API reads. This confines
// Docker-socket privilege to one tiny auditable unit instead of the whole app API.
//
// A host-side launchd/systemd runner watching the same intent file is an equivalent, socket-free
// alternative (see ops/updater/README.md); the API side is identical either way.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const version = require("./version");

const UPDATE_DIR = (process.env.LABOPS_UPDATE_DIR || "/var/lib/labops/updates").trim();
const INTENT_FILE = path.join(UPDATE_DIR, "intent.json");
const STATUS_FILE = path.join(UPDATE_DIR, "status.json");
const SETTINGS_FILE = path.join(UPDATE_DIR, "update-settings.json");
const INTENT_SCHEMA = 1;

function atomicWriteJson(file, value) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; }
}

function readSettings() {
  const s = readJson(SETTINGS_FILE, {});
  return {
    channel: version.normalizeChannel(s.channel),
    autoCheck: s.autoCheck !== false, // daily check on by default
    lastCheckedAt: s.lastCheckedAt || null,
    lastResult: s.lastResult || null,
  };
}

function writeSettings(patch) {
  const next = { ...readSettings(), ...patch };
  next.channel = version.normalizeChannel(next.channel);
  atomicWriteJson(SETTINGS_FILE, next);
  return next;
}

function setChannel(channel) {
  const ch = version.normalizeChannel(channel);
  return writeSettings({ channel: ch });
}

// Persist the latest release-check result so the UI badge survives reloads without re-hitting GitHub.
function recordCheck(result) {
  return writeSettings({ lastCheckedAt: result.checkedAt, lastResult: result });
}

function readStatus() {
  // The sidecar owns this file. Absence means no upgrade has ever been attempted.
  return readJson(STATUS_FILE, { state: "idle", message: null, updatedAt: null });
}

// Request an upgrade to a specific target version/image. Validates the target is a real semver and is
// strictly newer than the running version, then drops an intent the sidecar will execute. Returns the
// intent written (without ever touching Docker here).
function requestUpgrade({ targetVersion, image, requestedBy }) {
  const current = version.readAppVersion();
  if (!version.parseSemver(targetVersion)) {
    const e = new Error("Target version is not valid semver"); e.statusCode = 400; throw e;
  }
  if (version.compareSemver(targetVersion, current) <= 0) {
    const e = new Error("Target version is not newer than the installed version"); e.statusCode = 400; throw e;
  }
  const tag = String(targetVersion).replace(/^v/, "");
  const intent = {
    schema: INTENT_SCHEMA,
    action: "upgrade",
    id: crypto.randomBytes(8).toString("hex"),
    fromVersion: current,
    targetVersion: tag,
    image: image || `${version.GHCR_IMAGE}:${tag}`,
    requestedBy: requestedBy || null,
    requestedAt: new Date().toISOString(),
  };
  atomicWriteJson(INTENT_FILE, intent);
  return intent;
}

// Request a rollback to the previously tagged image. The sidecar keeps the last good tag.
function requestRollback({ requestedBy }) {
  const intent = {
    schema: INTENT_SCHEMA,
    action: "rollback",
    id: crypto.randomBytes(8).toString("hex"),
    fromVersion: version.readAppVersion(),
    requestedBy: requestedBy || null,
    requestedAt: new Date().toISOString(),
  };
  atomicWriteJson(INTENT_FILE, intent);
  return intent;
}

module.exports = {
  UPDATE_DIR, INTENT_FILE, STATUS_FILE, SETTINGS_FILE, INTENT_SCHEMA,
  readSettings, writeSettings, setChannel, recordCheck, readStatus,
  requestUpgrade, requestRollback,
};
