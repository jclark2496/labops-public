"use strict";
// Version + update metadata for LabOps. Pure/testable: no network side effects except checkReleases,
// which takes an injectable fetcher. The app version comes from the VERSION file (semver), baked into
// the image at build time; the Detect pack version comes from detect-pack/manifest.json.
const fs = require("fs");
const path = require("path");
const https = require("https");

const REPO = "jclark2496/labops-public";
const GHCR_IMAGE = "ghcr.io/jclark2496/labops";
const RELEASES_API = `https://api.github.com/repos/${REPO}/releases`;
const CHANNELS = new Set(["stable", "beta"]);

// Candidate locations: repo layout (api/../VERSION) and image layout (/app/VERSION, /detect-pack/...).
const VERSION_CANDIDATES = [
  path.join(__dirname, "..", "VERSION"),
  path.join(__dirname, "VERSION"),
  "/app/VERSION",
];
const CHANGELOG_CANDIDATES = [
  path.join(__dirname, "..", "CHANGELOG.md"),
  "/app/CHANGELOG.md",
];
const MANIFEST_CANDIDATES = [
  path.join(__dirname, "..", "detect-pack", "manifest.json"),
  "/detect-pack/manifest.json",
];
function firstReadable(candidates, override) {
  if (override) return override;
  for (const f of candidates) { try { if (fs.existsSync(f)) return f; } catch {} }
  return candidates[0];
}
const DEFAULT_VERSION_FILE = firstReadable(VERSION_CANDIDATES);
const DEFAULT_MANIFEST = firstReadable(MANIFEST_CANDIDATES);

function readAppVersion(file = DEFAULT_VERSION_FILE) {
  // Image build may also inject LABOPS_VERSION; env wins so a rebuilt image is honest even if the file lags.
  const env = (process.env.LABOPS_VERSION || "").trim();
  if (env) return env;
  try { return fs.readFileSync(file, "utf8").trim() || "0.0.0"; } catch { return "0.0.0"; }
}

function readPackVersion(file = DEFAULT_MANIFEST) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")).packVersion || null; } catch { return null; }
}

// Strict-enough semver parse: MAJOR.MINOR.PATCH with optional -prerelease and +build (build ignored).
function parseSemver(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(v || "").trim());
  if (!m) return null;
  return { major: +m[1], minor: +m[2], patch: +m[3], prerelease: m[4] || null };
}

// -1 if a<b, 0 if equal, 1 if a>b. A release (no prerelease) outranks a prerelease of the same core.
function compareSemver(a, b) {
  const pa = parseSemver(a), pb = parseSemver(b);
  if (!pa || !pb) return 0;
  for (const k of ["major", "minor", "patch"]) if (pa[k] !== pb[k]) return pa[k] < pb[k] ? -1 : 1;
  if (pa.prerelease === pb.prerelease) return 0;
  if (!pa.prerelease) return 1;
  if (!pb.prerelease) return -1;
  // Compare prerelease identifiers dot-wise (numeric < by value, else lexically); shorter set is lower.
  const ai = pa.prerelease.split("."), bi = pb.prerelease.split(".");
  for (let i = 0; i < Math.max(ai.length, bi.length); i++) {
    if (ai[i] === undefined) return -1;
    if (bi[i] === undefined) return 1;
    const an = /^\d+$/.test(ai[i]), bn = /^\d+$/.test(bi[i]);
    if (an && bn) { if (+ai[i] !== +bi[i]) return +ai[i] < +bi[i] ? -1 : 1; }
    else if (ai[i] !== bi[i]) return ai[i] < bi[i] ? -1 : 1;
  }
  return 0;
}

function isPrerelease(v) {
  const p = parseSemver(v);
  return !!(p && p.prerelease);
}

function normalizeChannel(c) {
  const s = String(c || "").toLowerCase().trim();
  return CHANNELS.has(s) ? s : "stable";
}

// Pick the newest release the channel allows. Stable ignores prereleases/drafts; beta allows prereleases.
// `releases` is the GitHub Releases API array (tag_name, prerelease, draft, html_url, body, published_at).
function selectLatest(releases, channel = "stable") {
  const ch = normalizeChannel(channel);
  const usable = (Array.isArray(releases) ? releases : [])
    .filter(r => r && !r.draft && parseSemver(r.tag_name))
    .filter(r => ch === "beta" ? true : !r.prerelease && !isPrerelease(r.tag_name));
  usable.sort((a, b) => compareSemver(b.tag_name, a.tag_name));
  return usable[0] || null;
}

function summary({ versionFile, manifestFile, channel } = {}) {
  const current = readAppVersion(versionFile);
  return {
    name: "LabOps",
    version: current,
    packVersion: readPackVersion(manifestFile),
    channel: normalizeChannel(channel),
    image: GHCR_IMAGE,
    repo: REPO,
    commit: (process.env.LABOPS_COMMIT || "").trim() || null,
    builtAt: (process.env.LABOPS_BUILT_AT || "").trim() || null,
  };
}

// GET the releases list with a small injectable fetcher (default: Node https, 8s timeout, no token needed
// for a public repo). Returns { ok, status, releases } and never throws for network/HTTP errors.
function defaultFetch(url) {
  return new Promise((resolve) => {
    const req = https.get(url, {
      headers: { "User-Agent": "LabOps-Updater", "Accept": "application/vnd.github+json" },
      signal: AbortSignal.timeout(8000),
    }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => { body += c; if (body.length > 2_000_000) req.destroy(); });
      res.on("end", () => resolve({ status: res.statusCode, body }));
    });
    req.on("error", () => resolve({ status: 0, body: "" }));
  });
}

async function checkReleases({ channel = "stable", versionFile, manifestFile, fetcher = defaultFetch } = {}) {
  const current = readAppVersion(versionFile);
  const ch = normalizeChannel(channel);
  let releases = [];
  let reachable = false;
  try {
    const r = await fetcher(RELEASES_API);
    if (r && r.status === 200) {
      releases = JSON.parse(r.body);
      reachable = true;
    }
  } catch { reachable = false; }
  const latest = selectLatest(releases, ch);
  const updateAvailable = !!(latest && compareSemver(latest.tag_name, current) > 0);
  return {
    checkedAt: new Date().toISOString(),
    reachable,
    channel: ch,
    current,
    latest: latest ? {
      version: String(latest.tag_name).replace(/^v/, ""),
      tag: latest.tag_name,
      prerelease: !!latest.prerelease,
      url: latest.html_url || null,
      notes: typeof latest.body === "string" ? cleanNotes(latest.body).slice(0, 8000) : "",
      publishedAt: latest.published_at || null,
      image: `${GHCR_IMAGE}:${String(latest.tag_name).replace(/^v/, "")}`,
    } : null,
    updateAvailable,
  };
}

// Release notes meant for people, not maintainers: drop GitHub's generated PR list bits
// ("* Title by @user in https://...", "## What's Changed", "Full Changelog", "New Contributors")
// and the trailing image/bundle footer.
function cleanNotes(text) {
  const out = [];
  let skipping = false;
  for (const raw of String(text || "").replace(/\r\n/g, "\n").split("\n")) {
    const line = raw.replace(/\s+by @[\w-]+ in https?:\/\/\S+\s*$/, "");
    if (/^#+\s*New Contributors\s*$/i.test(line)) { skipping = true; continue; }
    if (/^#+\s/.test(line)) skipping = false;
    if (skipping) continue;
    if (/^\*\*Full Changelog\*\*/i.test(line)) continue;
    if (/^#+\s*What'?s Changed\s*$/i.test(line)) continue;
    if (/^##\s*LabOps\s+v?\d/i.test(line)) continue;
    if (/^(Container image|Detect pack bundle):/i.test(line)) continue;
    if (/^---\s*$/.test(line)) continue;
    if (/^[-*]\s*@[\w-]+ made their first contribution/i.test(line)) continue;
    out.push(line.replace(/\s+$/, ""));
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

// The curated "## <version>" section from the CHANGELOG baked into the image ("" when absent).
function changelogNotes(version, file = firstReadable(CHANGELOG_CANDIDATES)) {
  let text = "";
  try { text = fs.readFileSync(file, "utf8"); } catch { return ""; }
  const want = String(version || "").replace(/^v/, "");
  const out = [];
  let on = false;
  for (const line of text.split(/\r?\n/)) {
    const m = /^##\s+v?(\S+)\s*$/.exec(line);
    if (m) { if (on) break; on = m[1] === want; continue; }
    if (on) out.push(line);
  }
  return out.join("\n").trim().slice(0, 8000);
}

module.exports = {
  REPO, GHCR_IMAGE, RELEASES_API, CHANNELS,
  readAppVersion, readPackVersion, parseSemver, compareSemver, isPrerelease,
  normalizeChannel, selectLatest, summary, checkReleases, cleanNotes, changelogNotes,
};
