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
const HEARTBEAT_FILE = path.join(UPDATE_DIR, "updater.json");
const INTENT_SCHEMA = 1;
// The sidecar writes a heartbeat every few seconds. Older than this means it is not running.
const HEARTBEAT_FRESH_MS = 2 * 60 * 1000;
const IMAGE_REPO = (process.env.LABOPS_UPDATE_IMAGE_REPO || version.GHCR_IMAGE).trim();
const UPDATER_HELP = "The LabOps updater isn’t responding. It runs alongside LabOps and checks in every few seconds; try again in a minute.";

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
    lastResult: freshResult(s.lastResult),
    // The last version whose "What's new" the owner has seen; the next newer one opens it once.
    whatsNewSeen: version.parseSemver(s.whatsNewSeen) ? String(s.whatsNewSeen) : null,
  };
}

// A saved check was made against whatever version was running then. After an upgrade the running
// version may already be the "latest" it found, so compare again before showing it.
function freshResult(result) {
  if (!result || typeof result !== "object") return null;
  const current = version.readAppVersion();
  const latest = result.latest && result.latest.version;
  return { ...result, current, updateAvailable: !!(latest && version.compareSemver(latest, current) > 0) };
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

// "What's new" after an upgrade: the first look only records the running version (a fresh install has
// nothing new to announce); once a newer version runs, show it until the owner closes it.
function whatsNew(current = version.readAppVersion()) {
  try {
    const seen = readSettings().whatsNewSeen;
    if (!seen) { writeSettings({ whatsNewSeen: current }); return { show: false, version: current }; }
    return { show: version.compareSemver(current, seen) > 0, version: current, seen };
  } catch { return { show: false, version: current }; }
}
function markWhatsNewSeen(current = version.readAppVersion()) {
  return writeSettings({ whatsNewSeen: current });
}

function readStatus() {
  // The sidecar owns this file. Absence means no upgrade has ever been attempted.
  return readJson(STATUS_FILE, { state: "idle", message: null, updatedAt: null });
}

// Is the updater sidecar installed and alive? Read from its heartbeat; never touches Docker.
function readUpdater(now = Date.now()) {
  const beat = readJson(HEARTBEAT_FILE, null);
  const seenAt = beat && Date.parse(beat.seenAt);
  const installed = !!(beat && Number.isFinite(seenAt) && now - seenAt < HEARTBEAT_FRESH_MS);
  return {
    installed,
    seenAt: beat && beat.seenAt || null,
    rollbackAvailable: installed && beat.rollbackAvailable === true,
    help: installed ? null : UPDATER_HELP,
  };
}

// The API maps error.status to the HTTP response; statusCode is kept for older callers.
function refuse(status, message) { const e = new Error(message); e.status = status; e.statusCode = status; return e; }

// Request an upgrade to a specific target version/image. Validates the target is a real semver and is
// strictly newer than the running version, then drops an intent the sidecar will execute. Returns the
// intent written (without ever touching Docker here).
function requestUpgrade({ targetVersion, image, requestedBy, requireUpdater = true }) {
  const current = version.readAppVersion();
  if (!version.parseSemver(targetVersion)) {
    throw refuse(400, "Target version is not valid semver");
  }
  if (version.compareSemver(targetVersion, current) <= 0) {
    throw refuse(400, "Target version is not newer than the installed version");
  }
  if (requireUpdater && !readUpdater().installed) throw refuse(409, UPDATER_HELP);
  const tag = String(targetVersion).replace(/^v/, "");
  // Only release images from the configured repository can be requested.
  const wanted = image ? String(image).trim() : `${IMAGE_REPO}:${tag}`;
  if (wanted !== `${IMAGE_REPO}:${tag}`) throw refuse(400, `Only ${IMAGE_REPO}:<version> images can be installed`);
  const intent = {
    schema: INTENT_SCHEMA,
    action: "upgrade",
    id: crypto.randomBytes(8).toString("hex"),
    fromVersion: current,
    targetVersion: tag,
    image: wanted,
    requestedBy: requestedBy || null,
    requestedAt: new Date().toISOString(),
  };
  atomicWriteJson(INTENT_FILE, intent);
  return intent;
}

// Request a rollback to the previously tagged image. The sidecar keeps the last good tag.
function requestRollback({ requestedBy, requireUpdater = true }) {
  if (requireUpdater) {
    const updater = readUpdater();
    if (!updater.installed) throw refuse(409, UPDATER_HELP);
    if (!updater.rollbackAvailable) throw refuse(409, "There is no earlier version to roll back to yet. Rollback becomes available after an upgrade.");
  }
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
  UPDATE_DIR, INTENT_FILE, STATUS_FILE, SETTINGS_FILE, HEARTBEAT_FILE, INTENT_SCHEMA, IMAGE_REPO, UPDATER_HELP,
  readSettings, writeSettings, setChannel, recordCheck, readStatus, readUpdater, whatsNew, markWhatsNewSeen,
  requestUpgrade, requestRollback,
};
