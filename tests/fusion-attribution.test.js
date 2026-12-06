"use strict";
// Attribution of Fusion detections to LabOps sims (and split of real devices).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const rb = require("../api/fusion-readback.js");
const catalog = require("../api/detect-pack-catalog.js");
const variety = require("../api/container-log-variety.js");

const fx = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "fusion-run-2026-12-05.json"), "utf8"));
const sims = catalog.buildProducts({ manifest: catalog.loadManifest(), logVariety: variety.varietyCatalog() }).products
  .flatMap(p => (p.items || []).map(i => ({ id: i.id, product: p.id, expectedDetection: i.expectedDetection, ...(i.trafficOnly ? { trafficOnly: true } : {}) })));
const ai = JSON.parse(fs.readFileSync(catalog.DEFAULT_AI_APPS, "utf8"));
const signatures = { "ai-apps": (ai.apps || []).map(a => { try { return new URL(a.url).hostname.replace(/^www\./, ""); } catch { return null; } }).filter(Boolean) };
const opts = { sims, runs: fx.runs, detections: fx.detections, labHosts: ["TARGET1", "managed-endpoint", "target1"], labIps: ["192.168.1.138"], signatures };

test("the Dec 5 TARGET1 run attributes every LabOps detection and splits other devices", () => {
  const all = rb.allDetections(opts);
  assert.equal(all.detections.length, 45);
  assert.equal(all.groups.lab, 39);
  assert.equal(all.groups["other-device"], 6);
  assert.ok(!all.groups["lab-unattributed"]);
  const by = {};
  for (const r of all.detections) by[r.sim || r.host] = (by[r.sim || r.host] || 0) + 1;
  assert.ok(by["lm-recon"] >= 14);
  assert.ok(by["cred-lsass-dump"] >= 5);
  assert.ok(by["ai-apps"] === 3, "Gamma/Kimi AI Defense findings from .138 go to ai-apps");
  assert.ok(by["lm-remote-service"] === 1, "Service Deleted Manually using sc.exe");
  assert.ok(by["ps-streamreader"] === 1);
  assert.ok(by["Mac mini"] === 5);
  assert.ok(by.Dev === 1);
  assert.equal(all.detections.filter(d => (d.caseIds || []).length).length, 14);
});

test("Check results credits the sims that Fusion actually raised for this run", () => {
  const out = rb.buildReadback({ ...opts, window: {}, nowMs: Date.parse("2026-12-05T23:00:00Z") });
  const by = Object.fromEntries(out.sims.map(s => [s.id, s]));
  for (const id of ["web-filter-block", "eicar-av", "ps-hidden-encoded", "ps-streamreader", "lm-recon",
    "cred-dump-signature", "cred-lsass-dump", "lm-remote-service", "ransom-vss-delete", "ai-apps", "m365-forwarding-rule"])
    assert.equal(by[id].result, "detected", id);
  assert.equal(by.amsi.result, "not-seen", "AMSI was folded into EICAR; no distinct AMSI title");
  assert.equal(by["ransom-canary"].result, "not-seen");
  assert.equal(by["exfil-cloud-web"].result, "traffic-only", "exfil-cloud-web expects no detection");
  assert.equal(out.attribution.otherDevices["Mac mini"], 5);
  assert.equal(out.attribution.inCase, 14);
});

test("activityTimeline keeps both the single-sim run and the chain re-run of the same scenario", () => {
  const tl = rb.activityTimeline(fx.runs);
  const lm = tl.filter(x => x.sim === "lm-recon");
  assert.ok(lm.length >= 2, "single-sim plus chain step");
  assert.ok(lm.some(x => x.how === "vm" && String(x.ref || "").startsWith("run-")), "single-sim run id");
  assert.ok(lm.some(x => x.ref === "ransomware-intrusion"));
});

test("a real-device endpoint detection is never credited to a VM sim", () => {
  const rows = rb.attributeDetections({
    detections: [{ id: "x", title: "PowerShell Hidden Encoded Command", createdAt: "2026-12-05T20:02:00Z",
      host: "Mac mini", sensors: ["ENDPOINT_SOPHOS"], entities: ["hostName:Mac mini"] }],
    timeline: [{ sim: "ps-hidden-encoded", at: Date.parse("2026-12-05T20:01:30Z"), how: "vm", target: 200 }],
    sims: [{ id: "ps-hidden-encoded", expectedDetection: "PowerShell Hidden Encoded Command" }],
    labHosts: ["TARGET1"],
  });
  assert.equal(rows[0].group, "other-device");
  assert.equal(rows[0].sim, null);
});
