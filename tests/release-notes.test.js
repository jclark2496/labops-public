"use strict";
// What's new: curated CHANGELOG sections are what LabOps shows and what releases publish.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const version = require("../api/version.js");

const ROOT = path.join(__dirname, "..");
const VERSION = fs.readFileSync(path.join(ROOT, "VERSION"), "utf8").trim();

test("CHANGELOG.md has highlights for the version being built", () => {
  const notes = version.changelogNotes(VERSION);
  assert.ok(notes.length > 40, `CHANGELOG.md needs a '## ${VERSION}' section`);
  assert.match(notes, /^### /m);
  assert.match(notes, /^- /m);
  assert.doesNotMatch(notes, /by @[\w-]+ in https?:/);
});

test("the release workflow publishes the CHANGELOG section, not GitHub's generated list", () => {
  const wf = fs.readFileSync(path.join(ROOT, ".github/workflows/release.yml"), "utf8");
  assert.doesNotMatch(wf, /generate_release_notes:\s*true/);
  assert.match(wf, /scripts\/release-notes\.py/);
  assert.match(wf, /body_path: release-notes\.md/);
  const out = execFileSync("python3", [path.join(ROOT, "scripts/release-notes.py"), VERSION, "--image", "ghcr.io/example/labops"], { encoding: "utf8" });
  assert.ok(out.startsWith(version.changelogNotes(VERSION).split("\n")[0]));
  assert.match(out, new RegExp(`ghcr\\.io/example/labops:${VERSION.replace(/\./g, "\\.")}`));
});

test("GitHub's attribution lines are stripped from release notes", () => {
  const raw = [
    "## LabOps 0.8.0", "Container image: `ghcr.io/x/labops:0.8.0`", "Detect pack bundle: `detect-pack-0.8.0.tgz`",
    "## What's Changed", "* Library media by @someone in https://github.com/o/r/pull/12",
    "* Template versions by @someone in https://github.com/o/r/pull/14", "",
    "## New Contributors", "* @someone made their first contribution in https://github.com/o/r/pull/1", "",
    "**Full Changelog**: https://github.com/o/r/compare/v0.7.1...v0.8.0",
  ].join("\n");
  assert.equal(version.cleanNotes(raw), "* Library media\n* Template versions");
  assert.equal(version.cleanNotes("### Library\n- Add media\n\n---\nContainer image: `x`"), "### Library\n- Add media");
});

test("an unknown version has no notes", () => {
  assert.equal(version.changelogNotes("99.0.0"), "");
});
