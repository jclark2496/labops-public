"use strict";
/* ---------- Library media: the built-in catalog and how each entry is resolved ----------
   Every catalog entry says, as data, how to find its current version, the exact file URL and the
   checksum Proxmox should verify. Nothing here downloads the file itself except a trust-on-first-use
   fingerprint for sources that publish no checksum. All lookups are https only, follow at most a few
   redirects, stay on the hosts the entry names, and read at most a small text file.

   The catalog is deliberately short: it holds only the images the owner picked. Anything else goes
   through "Add from a URL", which needs a pasted checksum. */
const https = require("https"), crypto = require("crypto");

const ALGORITHMS = { md5: 32, sha1: 40, sha224: 56, sha256: 64, sha384: 96, sha512: 128 };
const ISO_COMPRESSION = ["gz", "lzo", "zst", "bz2"];
const IMPORT_EXTENSIONS = ["ova", "qcow2", "raw", "vmdk"];
const MAX_TEXT_BYTES = 1024 * 1024;
const MAX_IMAGE_BYTES = 32 * 1024 ** 3;
const MAX_REDIRECTS = 5;
// fedorapeople.org challenges browser-looking clients, so the resolver says plainly what it is.
const USER_AGENT = "LabOps-media-resolver/1 (+catalog lookup)";
const MICROSOFT_HOSTS = ["go.microsoft.com", "software-static.download.prss.microsoft.com", "software-download.microsoft.com"];
const fwlink = (id) => `https://go.microsoft.com/fwlink/p/?LinkID=${id}&clcid=0x409&culture=en-us&country=US`;

function windowsEvaluation(id, name, linkId, days, extra = {}) {
  return {
    id, name, group: "windows", os: "windows", content: "iso",
    description: `${name} evaluation, English (United States), 64-bit.`,
    homepage: "https://www.microsoft.com/en-us/evalcenter",
    evaluation: {
      days,
      note: `Microsoft evaluation media. It runs for ${days} days after installation, is for testing only and can't be activated as a full license.`,
      termsUrl: "https://www.microsoft.com/en-us/evalcenter",
    },
    resolve: { version: { from: "redirect", url: fwlink(linkId), hosts: MICROSOFT_HOSTS }, checksum: { from: "trust-on-first-use" } },
    ...extra,
  };
}
function ubuntu(series, flavour, sizeHint) {
  const label = flavour === "live-server" ? "Server" : "Desktop";
  return {
    id: `ubuntu-${series.replace(".", "")}-${flavour === "live-server" ? "server" : "desktop"}`,
    name: `Ubuntu ${series} LTS ${label}`, group: "linux", os: "linux", content: "iso", sizeHint,
    description: `The current ${series} point release of the Ubuntu ${label.toLowerCase()} installer, 64-bit.`,
    homepage: "https://ubuntu.com/download",
    resolve: {
      version: { from: "sums", url: `https://releases.ubuntu.com/${series}/SHA256SUMS`,
        match: `^ubuntu-(${series.replace(".", "\\.")}(?:\\.\\d+)*)-${flavour}-amd64\\.iso$`, hosts: ["releases.ubuntu.com"] },
      file: `https://releases.ubuntu.com/${series}/{file}`,
      checksum: { from: "sums", algorithm: "sha256" },
    },
  };
}

const CATALOG = Object.freeze([
  {
    id: "kali-installer", name: "Kali Linux installer", group: "security", os: "linux", content: "iso", sizeHint: "about 4.8 GB",
    description: "The current Kali Linux release, installer image, 64-bit.",
    homepage: "https://www.kali.org/get-kali/",
    resolve: {
      version: { from: "index", url: "https://cdimage.kali.org/current/", match: "kali-linux-(\\d{4}\\.\\d+[a-z]?)-installer-amd64\\.iso", hosts: ["cdimage.kali.org"] },
      file: "https://cdimage.kali.org/kali-{version}/kali-linux-{version}-installer-amd64.iso",
      // The Kali download redirector answers ?sha256 itself, so the checksum comes from Kali, not a mirror.
      checksum: { from: "mirrorbits", algorithm: "sha256", hosts: ["cdimage.kali.org"] },
    },
  },
  windowsEvaluation("windows-server-2022", "Windows Server 2022", 2195280, 180, { sizeHint: "about 4.8 GB" }),
  windowsEvaluation("windows-server-2019", "Windows Server 2019", 2195167, 180, { sizeHint: "about 5.4 GB" }),
  windowsEvaluation("windows-server-2016", "Windows Server 2016", 2195174, 180, { sizeHint: "about 7.0 GB" }),
  windowsEvaluation("windows-11-enterprise", "Windows 11 Enterprise", 2289031, 90, { sizeHint: "about 5.1 GB" }),
  windowsEvaluation("windows-11-ltsc-2024", "Windows 11 Enterprise LTSC 2024", 2289029, 90, { sizeHint: "about 4.9 GB" }),
  windowsEvaluation("windows-10-enterprise", "Windows 10 Enterprise 22H2", 2208844, 90, { sizeHint: "about 5.3 GB",
    caveat: "Windows 10 is out of support. Microsoft may stop offering this evaluation at any time." }),
  {
    id: "virtio-win", name: "VirtIO drivers for Windows", group: "drivers", os: "windows", content: "iso", sizeHint: "about 840 MB",
    description: "Fedora's stable virtio-win driver ISO. Attach it while installing Windows on VirtIO disks and networking.",
    homepage: "https://github.com/virtio-win/virtio-win-pkg-scripts",
    resolve: {
      // The "stable" link moves; LabOps reads where it points and downloads that exact archived release.
      version: { from: "redirect-version", url: "https://fedorapeople.org/groups/virt/virtio-win/direct-downloads/stable-virtio/virtio-win.iso",
        match: "/archive-virtio/virtio-win-(\\d+\\.\\d+\\.\\d+-\\d+)/", fallback: "0.1.302-1", hosts: ["fedorapeople.org"] },
      file: "https://fedorapeople.org/groups/virt/virtio-win/direct-downloads/archive-virtio/virtio-win-{version}/virtio-win-{release}.iso",
      // The archive's CHECKSUM file lists only the packages, not the ISO.
      checksum: { from: "trust-on-first-use" },
    },
  },
  ubuntu("24.04", "live-server", "about 4.1 GB"),
  ubuntu("24.04", "desktop", "about 6.0 GB"),
  ubuntu("26.04", "live-server", "about 2.8 GB"),
  ubuntu("26.04", "desktop", "about 6.2 GB"),
].map(Object.freeze));

/* ---------- Small parsers ---------- */
// SHA256SUMS / CHECKSUM style: "<hex>  name" or "<hex> *name".
function parseSums(text, algorithm) {
  const length = ALGORITHMS[algorithm], found = new Map();
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^([0-9a-fA-F]+)\s+\*?(\S+)\s*$/.exec(line.trim());
    if (m && m[1].length === length) found.set(m[2], m[1].toLowerCase());
  }
  return found;
}
function compareVersions(a, b) {
  const pa = String(a).split(/[.-]/), pb = String(b).split(/[.-]/);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? "", y = pb[i] ?? "";
    if (x === y) continue;
    if (x === "") return -1;
    if (y === "") return 1;
    const nx = Number.parseInt(x, 10), ny = Number.parseInt(y, 10);
    if (nx !== ny && Number.isFinite(nx) && Number.isFinite(ny)) return nx - ny;
    return x < y ? -1 : 1;
  }
  return 0;
}
function basename(url) {
  try { return decodeURIComponent(new URL(url).pathname.split("/").pop() || ""); } catch { return ""; }
}
// Proxmox only stores names made of safe characters; ISO content must end in .iso or .img.
function safeFilename(name, content) {
  let clean = String(name || "").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._-]+/, "").slice(0, 160);
  if (content === "iso") clean = clean.replace(/\.(iso|img)$/i, (ext) => ext.toLowerCase());
  return clean;
}
function validFilename(name, content) {
  if (typeof name !== "string" || name.length < 5 || name.length > 160 || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) return false;
  if (content === "iso") return /\.(iso|img)$/i.test(name);
  if (content === "import") return new RegExp(`\\.(${IMPORT_EXTENSIONS.join("|")})$`).test(name);
  return false;
}

/* ---------- https-only lookups ---------- */
function mediaError(message, status = 502) {
  const error = new Error(message);
  error.status = status;
  error.publicMessage = message;
  return error;
}
function checkHttps(raw, hosts) {
  let url;
  try { url = new URL(raw); } catch { throw mediaError("The source gave an address LabOps can't read"); }
  if (url.protocol !== "https:") throw mediaError(`The source redirected to a non-https address (${url.protocol.replace(":", "")}), so LabOps stopped`);
  if (url.username || url.password) throw mediaError("The source address includes a sign-in, which LabOps doesn't send");
  if (hosts && !hosts.includes(url.hostname)) throw mediaError(`The source redirected to ${url.hostname}, which this catalog entry doesn't trust`);
  return url;
}
/* One request. A fetcher can be swapped in for tests; it answers { status, headers, body }. */
function httpsRequest(url, { method = "GET", maxBytes = MAX_TEXT_BYTES, timeoutMs = 15000, onData } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method, headers: { "User-Agent": USER_AGENT, Accept: "*/*" }, timeout: timeoutMs }, (res) => {
      const status = res.statusCode, headers = res.headers;
      if (status >= 300 && status < 400 || method === "HEAD") { res.resume(); return resolve({ status, headers, body: "" }); }
      const chunks = []; let size = 0;
      res.on("data", (chunk) => {
        size += chunk.length;
        if (size > maxBytes) { req.destroy(mediaError("The source sent more than LabOps expected, so it stopped")); return; }
        if (onData) onData(chunk); else chunks.push(chunk);
      });
      res.on("end", () => resolve({ status, headers, body: onData ? "" : Buffer.concat(chunks).toString("utf8"), bytes: size }));
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(mediaError("The source stopped answering")));
    req.on("error", (error) => reject(error.publicMessage ? error : mediaError(`LabOps couldn't reach ${new URL(url).hostname} (${error.code || "network error"})`)));
    req.end();
  });
}
/* Follows redirects itself so every hop is checked. Returns the final URL and response. */
async function follow(raw, { hosts, fetcher = httpsRequest, method = "GET", ...options } = {}) {
  let url = checkHttps(raw, hosts);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetcher(url.href, { method, ...options });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers?.location;
      if (!location) throw mediaError("The source redirected without saying where");
      url = checkHttps(new URL(location, url).href, hosts);
      continue;
    }
    if (res.status !== 200) throw mediaError(`${url.hostname} answered ${res.status} for ${url.pathname}`);
    return { url: url.href, res };
  }
  throw mediaError("The source redirected too many times");
}
/* The first redirect target only, without following it: used where the Location names the release. */
async function firstLocation(raw, { hosts, fetcher = httpsRequest } = {}) {
  const url = checkHttps(raw, hosts);
  const res = await fetcher(url.href, { method: "HEAD" });
  if (res.status < 300 || res.status >= 400 || !res.headers?.location) throw mediaError(`${url.hostname} didn't point to a release`);
  return new URL(res.headers.location, url);
}

/* ---------- Resolving a catalog entry ---------- */
const fill = (template, values) => template.replace(/\{(\w+)\}/g, (_, key) => values[key] ?? "");
async function resolveEntry(entry, { fetcher = httpsRequest } = {}) {
  const { version: step, checksum: sum } = entry.resolve;
  let version = null, file = null, url = null, sums = null;
  if (step.from === "index") {
    const { res } = await follow(step.url, { hosts: step.hosts, fetcher });
    const versions = [...res.body.matchAll(new RegExp(step.match, "g"))].map((m) => m[1]);
    if (!versions.length) throw mediaError(`${entry.name}: the release index didn't list an installer LabOps recognises`);
    version = versions.sort(compareVersions).pop();
    url = fill(entry.resolve.file, { version });
  } else if (step.from === "sums") {
    const { res } = await follow(step.url, { hosts: step.hosts, fetcher });
    sums = parseSums(res.body, sum.algorithm || "sha256");
    const pattern = new RegExp(step.match), candidates = [...sums.keys()].map((name) => [name, pattern.exec(name)]).filter(([, m]) => m);
    if (!candidates.length) throw mediaError(`${entry.name}: the checksum list didn't include an installer LabOps recognises`);
    candidates.sort((a, b) => compareVersions(a[1][1], b[1][1]));
    [file, [, version]] = candidates.pop();
    url = fill(entry.resolve.file, { file, version });
  } else if (step.from === "redirect-version") {
    let release = step.fallback;
    try {
      const location = await firstLocation(step.url, { hosts: null, fetcher });
      // fedorapeople still redirects over http; only the path is used, on the https host below.
      if (!step.hosts.includes(location.hostname)) throw mediaError("unexpected host");
      const m = new RegExp(step.match).exec(location.pathname);
      if (m) release = m[1];
    } catch { /* The pinned release below still works when the stable pointer can't be read. */ }
    version = release;
    url = fill(entry.resolve.file, { version: release, release: release.replace(/-\d+$/, "") });
  } else if (step.from === "redirect") {
    const location = await firstLocation(step.url, { hosts: step.hosts, fetcher });
    const final = checkHttps(location.href, step.hosts);
    url = final.href;
    version = basename(url).replace(/\.(iso|img)$/i, "");
  } else throw mediaError(`${entry.name}: unknown resolver`, 500);

  checkHttps(url, null);
  const filename = safeFilename(file || basename(url), entry.content);
  if (!validFilename(filename, entry.content)) throw mediaError(`${entry.name}: the source file name isn't one Proxmox accepts`);
  let checksum = null;
  if (sum.from === "sums") {
    const value = sums?.get(file || basename(url));
    if (!value) throw mediaError(`${entry.name}: the checksum list didn't include ${filename}`);
    checksum = { algorithm: sum.algorithm, value, source: "published" };
  } else if (sum.from === "mirrorbits") {
    const { res } = await follow(`${url}?${sum.algorithm}`, { hosts: sum.hosts, fetcher });
    const value = parseSums(res.body, sum.algorithm).get(basename(url));
    if (!value) throw mediaError(`${entry.name}: the publisher didn't return a checksum for ${filename}`);
    checksum = { algorithm: sum.algorithm, value, source: "published" };
  } else if (sum.from !== "trust-on-first-use") throw mediaError(`${entry.name}: unknown checksum source`, 500);
  return { entryId: entry.id, version, url, filename, content: entry.content, checksum, trustOnFirstUse: sum.from === "trust-on-first-use" };
}

/* Streams the file once to fingerprint it. Used only for sources without a published checksum. */
async function fingerprint(url, { hosts, fetcher = httpsRequest, onProgress } = {}) {
  const hash = crypto.createHash("sha256");
  let bytes = 0, last = 0;
  const { url: final } = await follow(url, { hosts, fetcher, maxBytes: MAX_IMAGE_BYTES, timeoutMs: 120000, onData: (chunk) => {
    hash.update(chunk); bytes += chunk.length;
    if (onProgress && bytes - last >= 256 * 1024 ** 2) { last = bytes; onProgress(bytes); }
  } });
  if (!bytes) throw mediaError("The source sent an empty file");
  return { sha256: hash.digest("hex"), bytes, url: final };
}

/* ---------- Custom URL requests ---------- */
function validateCustom(source) {
  const allowed = ["url", "filename", "content", "checksum", "algorithm", "compression"];
  if (!source || typeof source !== "object" || Array.isArray(source) || Object.keys(source).some((key) => !allowed.includes(key)))
    throw mediaError("A URL download accepts url, filename, content, checksum, algorithm and compression", 400);
  if (typeof source.url !== "string" || source.url.length > 2048 || /[\s\0]/.test(source.url)) throw mediaError("Enter the full https address of the file", 400);
  let url;
  try { url = checkHttps(source.url, null); }
  catch (error) { throw mediaError(/sign-in/.test(error.publicMessage) ? "Remove the sign-in from the address; LabOps doesn't send one" : "Use an https address. LabOps doesn't download over plain http.", 400); }
  const content = source.content === undefined ? "iso" : source.content;
  if (!["iso", "import"].includes(content)) throw mediaError("Choose installer media (ISO) or a disk image", 400);
  const algorithm = String(source.algorithm || "sha256").toLowerCase();
  if (!ALGORITHMS[algorithm]) throw mediaError(`Checksum type must be one of ${Object.keys(ALGORITHMS).join(", ")}`, 400);
  const checksum = String(source.checksum || "").trim().toLowerCase();
  if (!new RegExp(`^[0-9a-f]{${ALGORITHMS[algorithm]}}$`).test(checksum))
    throw mediaError(`Paste the file's ${algorithm} checksum (${ALGORITHMS[algorithm]} hexadecimal characters). LabOps doesn't download from a URL without one.`, 400);
  let compression = source.compression === undefined || source.compression === "" ? null : String(source.compression);
  if (compression && (content !== "iso" || !ISO_COMPRESSION.includes(compression)))
    throw mediaError(`Compressed downloads work for ISOs only, as ${ISO_COMPRESSION.join(", ")}`, 400);
  let filename = source.filename === undefined || source.filename === "" ? safeFilename(basename(url.href).replace(compression ? new RegExp(`\\.${compression}$`) : /$^/, ""), content) : source.filename;
  if (!validFilename(filename, content))
    throw mediaError(content === "iso" ? "The file name must end in .iso or .img and use only letters, numbers, dots, dashes and underscores"
      : `A disk image name must end in ${IMPORT_EXTENSIONS.map((ext) => "." + ext).join(", ")} and use only letters, numbers, dots, dashes and underscores`, 400);
  return { url: url.href, filename, content, checksum: { algorithm, value: checksum, source: "pasted" }, compression };
}

function catalogView(entry) {
  return {
    id: entry.id, name: entry.name, group: entry.group, os: entry.os, content: entry.content, description: entry.description,
    homepage: entry.homepage, sizeHint: entry.sizeHint || null, caveat: entry.caveat || null,
    evaluation: entry.evaluation || null,
    checksum: entry.resolve.checksum.from === "trust-on-first-use" ? "trust-on-first-use" : "published",
  };
}
const catalogEntry = (id) => CATALOG.find((entry) => entry.id === id) || null;

module.exports = { CATALOG, ALGORITHMS, ISO_COMPRESSION, IMPORT_EXTENSIONS, parseSums, compareVersions, safeFilename, validFilename,
  checkHttps, follow, resolveEntry, fingerprint, validateCustom, catalogView, catalogEntry, mediaError, MICROSOFT_HOSTS };
