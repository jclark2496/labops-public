"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");

function fixture(t, over = {}) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "fusion-pilot-"));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const env = {
    tenant: "00000000-0000-4000-8000-000000000001",
    integrationId: over.integrationId === undefined ? 100100 : over.integrationId,
    owner: over.owner === undefined ? true : over.owner,
    time: "2026-12-01T20:00:00Z",
    deliveries: [],
    detections: over.detections || [],
    guestJobs: [],
  };
  const service = require("../api/fusion-simulations")({
    stateDir,
    enabled: true,
    reviewKey: "fixture-only",
    sophos: {
      status: () => ({ tenant: { id: env.tenant, name: "FIG Operations" }, connectedAt: "first" }),
      refreshWatchlistIndicators: () => ({}),
      checkAiActivity: () => ({}),
      detectionSearch: async (q) => { env.lastSearch = q; return env.detections; },
      savedHttpIngest: () =>
        env.integrationId && { tenantId: env.tenant, integrationId: env.integrationId, key: "private-fixture" },
    },
    ownerEligible: () => env.owner,
    simTarget: over.simTarget || (() => ({ vmid: 200, host: "TARGET1" })),
    now: () => new Date(env.time),
    runGuest: over.runGuest === undefined
      ? async (job) => { env.guestJobs.push(job); return "prepared"; }
      : over.runGuest,
    collectorConfigured: !!over.collectorConfigured,
    atomicWriteJson: (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value)); },
    prepare: ({ raw, contentType }) => ({
      send: async () => { env.deliveries.push({ raw, contentType }); return { status: "accepted", httpStatus: 200 }; },
    }),
  });
  return { env, service, stateDir };
}

test("pilot catalog lists the ordered detections-first pack across phases", async (t) => {
  const { service } = fixture(t);
  const cat = await service.pilotCatalog();
  assert.equal(cat.length, 12);
  assert.ok(new Set(cat.map(c => c.phase)).size >= 4, "covers phases A-D");
  assert.ok(cat.some(c => c.id === "web-filter-block" && c.mechanism));
  assert.ok(cat.every(c => c.title && c.confidence));
});

test("pilot preview reports scenarios and never delivers", (t) => {
  const { env, service } = fixture(t);
  const p = service.pilotPreview({ tenantId: env.tenant, day: "2026-12-01" });
  assert.ok(p.scenarios.length === 12);
  assert.equal(p.integrationId, 100100);
  assert.ok(p.scenarios.every(s => s.expect && typeof s.expect === "object"));
  assert.deepEqual(env.deliveries, []);
});

test("pilot run delivers HTTP-ingest records, prepares guest triggers, and is owner-gated", async (t) => {
  const { env, service } = fixture(t, { owner: false });
  await assert.rejects(() => service.pilotRun({ tenantId: env.tenant }, "nobody"), { status: 403 });

  const ok = fixture(t);
  const run = await ok.service.pilotRun({ tenantId: ok.env.tenant, day: "2026-12-01" }, "owner");
  assert.ok(run.runId && run.receipts.length === 12);
  // HTTP-ingest firewall records were delivered via the shared claim/deliver path.
  assert.ok(ok.env.deliveries.length > 0, "at least one HTTP-ingest delivery");
  // Endpoint/browse triggers were handed to the guest runner (prepared), not delivered as records.
  assert.ok(ok.env.guestJobs.length > 0, "guest jobs prepared");
  assert.ok(run.receipts.some(r => r.status === "accepted"));
  assert.ok(run.receipts.some(r => r.guestJob && r.guestJob.jobType));
});

test("a self-deleting endpoint task carries only a vetted benign trigger and cleans itself up", async (t) => {
  const { env, service } = fixture(t);
  const run = await service.pilotRun({ tenantId: env.tenant, day: "2026-12-01", which: ["eicar-av"] }, "owner");
  const r = run.receipts.find(x => x.scenario === "eicar-av");
  assert.ok(r.guestJob, "eicar runs through the guest runner");
  const task = r.guestJob.task;
  assert.match(task.register, /schtasks \/Create .*ONLOGON/);
  assert.match(task.cleanup, /schtasks \/Delete/);
  // No secrets or external endpoints baked into the task.
  assert.doesNotMatch(JSON.stringify(r.guestJob), /secureworks\.com|taegis|private-fixture|password|token/i);
});

test("without HTTP Ingest the firewall records report blocked instead of sending", async (t) => {
  const { env, service } = fixture(t, { integrationId: null });
  const run = await service.pilotRun({ tenantId: env.tenant, day: "2026-12-01" }, "owner");
  assert.deepEqual(env.deliveries, []);
  assert.ok(run.receipts.some(r => r.status === "blocked-no-ingest" || r.status === "blocked-no-collector" || r.guestJob));
});

test("poll matches Fusion detections to expectations via detectionSearch", async (t) => {
  const { env, service } = fixture(t, {
    detections: [
      { id: "d1", title: "Mal/HTMLGen-A: URL activity blocked", createdAt: "2026-12-01T20:05:00Z", host: "TARGET1" },
      { id: "d2", title: "AI Defense: Unsanctioned application", createdAt: "2026-12-01T20:10:00Z", host: "TARGET1" },
    ],
  });
  const run = await service.pilotRun({ tenantId: env.tenant, day: "2026-12-01" }, "owner");
  const res = await service.pilotPoll({ tenantId: env.tenant, runId: run.runId });
  assert.equal(env.lastSearch.host, "TARGET1");
  assert.ok(res.found === 2);
  assert.ok(res.results.some(x => x.state === "seen"), "at least one expectation marked seen");
  assert.ok(res.results.find(x => x.rule === "Mal/HTMLGen-A: URL activity blocked").state === "seen");
});

test("a repeated batch at the same time does not double-deliver (claim ledger)", async (t) => {
  const { env, service } = fixture(t);
  await service.pilotRun({ tenantId: env.tenant, day: "2026-12-01" }, "owner");
  const first = env.deliveries.length;
  await service.pilotRun({ tenantId: env.tenant, day: "2026-12-01" }, "owner");
  assert.equal(env.deliveries.length, first, "second identical batch is idempotent");
});

test("poll searches every host when no default simulation target is set", async (t) => {
  const { env, service } = fixture(t, { simTarget: () => ({ vmid: null, host: null }), detections: [] });
  const run = await service.pilotRun({ tenantId: env.tenant, day: "2026-12-01" }, "owner");
  assert.ok(run.receipts.filter(r => r.guestJob).every(r => r.guestJob.vmid === null));
  await service.pilotPoll({ tenantId: env.tenant, runId: run.runId });
  assert.equal(env.lastSearch.host, "");
});
