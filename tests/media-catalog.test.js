"use strict";
const test = require("node:test");
const assert = require("node:assert");
const media = require("../api/media.js");

const fetcherFrom = (rows) => async (url, { method = "GET", onData } = {}) => {
  const row = rows[url];
  if (!row) return { status: 404, headers: {}, body: "" };
  if (onData && (row.status || 200) === 200) { onData(Buffer.from(row.body || "")); return { status: 200, headers: {}, body: "" }; }
  return { status: row.status || 200, headers: row.headers || {}, body: method === "HEAD" ? "" : row.body || "" };
};

test("the catalog holds exactly the owner's picks", () => {
  assert.deepStrictEqual(media.CATALOG.map((e) => e.id), [
    "kali-installer", "windows-server-2022", "windows-server-2019", "windows-server-2016", "windows-11-enterprise",
    "windows-11-ltsc-2024", "windows-10-enterprise", "virtio-win", "ubuntu-2404-server", "ubuntu-2404-desktop",
    "ubuntu-2604-server", "ubuntu-2604-desktop"]);
  for (const entry of media.CATALOG) {
    for (const url of [entry.resolve.version.url, entry.resolve.file].filter(Boolean)) assert.match(url, /^https:\/\//, entry.id);
    if (entry.group === "windows") assert.ok(entry.evaluation && entry.evaluation.days && entry.evaluation.note.includes("days"), entry.id);
  }
});

test("checksum lists and versions parse the publishers' formats", () => {
  const sums = media.parseSums(`${"a".repeat(64)}  kali.iso\n${"b".repeat(64)} *ubuntu.iso\nnot a line\n${"c".repeat(32)}  short.iso`, "sha256");
  assert.deepStrictEqual([...sums], [["kali.iso", "a".repeat(64)], ["ubuntu.iso", "b".repeat(64)]]);
  assert.ok(media.compareVersions("24.04.5.1", "24.04.5") > 0);
  assert.ok(media.compareVersions("24.04.10", "24.04.9") > 0);
  assert.ok(media.compareVersions("2026.3", "2026.10") < 0);
});

test("VirtIO follows the stable pointer to a pinned archive release over https", async () => {
  const entry = media.catalogEntry("virtio-win");
  const resolved = await media.resolveEntry(entry, { fetcher: fetcherFrom({
    [entry.resolve.version.url]: { status: 301, headers: { location: "http://fedorapeople.org/groups/virt/virtio-win/direct-downloads/archive-virtio/virtio-win-0.1.310-1/virtio-win.iso" } },
  }) });
  assert.strictEqual(resolved.url, "https://fedorapeople.org/groups/virt/virtio-win/direct-downloads/archive-virtio/virtio-win-0.1.310-1/virtio-win-0.1.310.iso");
  assert.strictEqual(resolved.checksum, null);
  assert.ok(resolved.trustOnFirstUse);
  // When the pointer can't be read, the pinned release still resolves.
  const fallback = await media.resolveEntry(entry, { fetcher: fetcherFrom({}) });
  assert.match(fallback.url, /virtio-win-0\.1\.302-1\/virtio-win-0\.1\.302\.iso$/);
});

test("Windows redirects must stay on Microsoft hosts and on https", async () => {
  const entry = media.catalogEntry("windows-server-2016");
  const ok = await media.resolveEntry(entry, { fetcher: fetcherFrom({ [entry.resolve.version.url]: { status: 302,
    headers: { location: "https://software-static.download.prss.microsoft.com/pr/download/Windows_Server_2016_Datacenter_EVAL_en-us_14393_refresh.ISO" } } }) });
  assert.strictEqual(ok.filename, "Windows_Server_2016_Datacenter_EVAL_en-us_14393_refresh.iso");
  for (const location of ["https://downloads.example.com/x.iso", "http://software-static.download.prss.microsoft.com/x.iso"])
    await assert.rejects(media.resolveEntry(entry, { fetcher: fetcherFrom({ [entry.resolve.version.url]: { status: 302, headers: { location } } }) }));
});

test("custom URLs need https, a well-formed checksum and a name Proxmox accepts", () => {
  const ok = media.validateCustom({ url: "https://x.example/a/disk.qcow2", content: "import", checksum: "A".repeat(64) });
  assert.deepStrictEqual([ok.filename, ok.checksum.value], ["disk.qcow2", "a".repeat(64)]);
  assert.strictEqual(media.validateCustom({ url: "https://x.example/a.iso.gz", checksum: "1".repeat(32), algorithm: "md5", compression: "gz" }).filename, "a.iso");
  for (const bad of [
    { url: "ftp://x.example/a.iso", checksum: "1".repeat(64) },
    { url: "https://user:pw@x.example/a.iso", checksum: "1".repeat(64) },
    { url: "https://x.example/a.iso", checksum: "1".repeat(63) },
    { url: "https://x.example/a.iso", checksum: "1".repeat(64), algorithm: "crc32" },
    { url: "https://x.example/a.vdi", checksum: "1".repeat(64), content: "import" },
    { url: "https://x.example/a.qcow2", checksum: "1".repeat(64), content: "import", compression: "gz" },
    { url: "https://x.example/a.iso", checksum: "1".repeat(64), extra: true },
  ]) assert.throws(() => media.validateCustom(bad), (error) => error.status === 400, JSON.stringify(bad));
});

test("fingerprinting hashes the stream once", async () => {
  const print = await media.fingerprint("https://fedorapeople.org/f.iso", { hosts: ["fedorapeople.org"], fetcher: fetcherFrom({ "https://fedorapeople.org/f.iso": { body: "abc" } }) });
  assert.strictEqual(print.sha256, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.strictEqual(print.bytes, 3);
});
