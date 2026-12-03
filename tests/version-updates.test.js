"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const fs = require("node:fs");
const path = require("node:path");
const version = require("../api/version.js");

test("VERSION file is valid semver and surfaced in summary", () => {
  const s = version.summary();
  assert.ok(version.parseSemver(s.version), "version is semver");
  assert.equal(s.name, "LabOps");
  assert.equal(s.image, "ghcr.io/jclark2496/labops");
  assert.ok(s.packVersion, "pack version present");
});

test("compareSemver orders correctly incl. prereleases", () => {
  assert.equal(version.compareSemver("0.6.1", "0.6.0"), 1);
  assert.equal(version.compareSemver("0.6.0", "0.6.0"), 0);
  assert.equal(version.compareSemver("1.0.0", "0.9.9"), 1);
  // release outranks its own prerelease
  assert.equal(version.compareSemver("0.7.0", "0.7.0-beta.1"), 1);
  assert.equal(version.compareSemver("0.7.0-beta.2", "0.7.0-beta.1"), 1);
});

test("selectLatest respects channel (stable ignores prereleases)", () => {
  const releases = [
    { tag_name: "v0.6.0" },
    { tag_name: "v0.7.0-beta.1", prerelease: true },
    { tag_name: "v0.5.0-draft", draft: true },
  ];
  assert.equal(version.selectLatest(releases, "stable").tag_name, "v0.6.0");
  assert.equal(version.selectLatest(releases, "beta").tag_name, "v0.7.0-beta.1");
});

test("checkReleases reports an available update with injected fetcher", async () => {
  const fetcher = async () => ({ status: 200, body: JSON.stringify([
    { tag_name: "v99.0.0", html_url: "https://example/r", body: "notes", published_at: "2026-01-01T00:00:00Z" },
  ]) });
  const r = await version.checkReleases({ channel: "stable", fetcher });
  assert.equal(r.reachable, true);
  assert.equal(r.updateAvailable, true);
  assert.equal(r.latest.version, "99.0.0");
  assert.equal(r.latest.image, "ghcr.io/jclark2496/labops:99.0.0");
});

test("checkReleases handles GitHub being unreachable", async () => {
  const r = await version.checkReleases({ fetcher: async () => ({ status: 0, body: "" }) });
  assert.equal(r.reachable, false);
  assert.equal(r.updateAvailable, false);
  assert.equal(r.latest, null);
});

test("updates module: channel persist + upgrade intent validation", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "labops-upd-"));
  process.env.LABOPS_UPDATE_DIR = dir;
  // Force fresh module with the temp dir.
  delete require.cache[require.resolve("../api/updates.js")];
  const updates = require("../api/updates.js");
  assert.equal(updates.setChannel("beta").channel, "beta");
  assert.equal(updates.setChannel("garbage").channel, "stable");
  const cur = version.readAppVersion();
  // Without the updater sidecar there is a clear, actionable refusal instead of a silent no-op.
  assert.equal(updates.readUpdater().installed, false);
  const bump0 = cur.replace(/^(\d+)\./, (_, n) => `${Number(n) + 1}.`);
  assert.throws(() => updates.requestUpgrade({ targetVersion: bump0 }), /updater isn’t responding/);
  assert.throws(() => updates.requestRollback({}), /updater isn’t responding/);
  fs.writeFileSync(updates.HEARTBEAT_FILE, JSON.stringify({ seenAt: new Date().toISOString(), rollbackAvailable: false }));
  assert.equal(updates.readUpdater().installed, true);
  assert.throws(() => updates.requestRollback({}), /no earlier version/);
  assert.throws(() => updates.requestUpgrade({ targetVersion: bump0, image: "evil.example/labops:9.9.9" }), /Only/);
  assert.throws(() => updates.requestUpgrade({ targetVersion: "0.0.1" }), /not newer/);
  assert.throws(() => updates.requestUpgrade({ targetVersion: "not-semver" }), /semver/);
  const bump = cur.replace(/^(\d+)\./, (_, n) => `${Number(n) + 1}.`);
  const intent = updates.requestUpgrade({ targetVersion: bump, requestedBy: "tester" });
  assert.equal(intent.action, "upgrade");
  assert.ok(fs.existsSync(updates.INTENT_FILE));
  fs.writeFileSync(updates.HEARTBEAT_FILE, JSON.stringify({ seenAt: new Date().toISOString(), rollbackAvailable: true }));
  const rb = updates.requestRollback({ requestedBy: "tester" });
  assert.equal(rb.action, "rollback");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("What's new opens once after an upgrade, never on a fresh install", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "labops-whatsnew-"));
  const prev = process.env.LABOPS_UPDATE_DIR;
  process.env.LABOPS_UPDATE_DIR = dir;
  delete require.cache[require.resolve("../api/updates.js")];
  const u = require("../api/updates.js");
  try {
    assert.deepEqual(u.whatsNew("0.8.2"), { show: false, version: "0.8.2" });  // first look: just records it
    assert.equal(u.whatsNew("0.8.2").show, false);
    assert.equal(u.whatsNew("0.8.3").show, true);                              // upgraded: show it
    assert.equal(u.whatsNew("0.8.3").show, true);                              // until it is closed
    u.markWhatsNewSeen("0.8.3");
    assert.equal(u.whatsNew("0.8.3").show, false);
    assert.equal(u.whatsNew("0.8.2").show, false);                             // a rollback is not news
  } finally {
    if (prev === undefined) delete process.env.LABOPS_UPDATE_DIR; else process.env.LABOPS_UPDATE_DIR = prev;
    delete require.cache[require.resolve("../api/updates.js")];
  }
});
