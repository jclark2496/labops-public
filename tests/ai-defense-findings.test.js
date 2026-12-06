"use strict";
// AI Defense receipts: which apps already have an open finding, and whether sent logs landed / appended / made a new finding.
const test = require("node:test");
const assert = require("node:assert/strict");
const adf = require("../api/ai-defense-findings.js");
const variety = require("../api/container-log-variety.js");
const rb = require("../api/fusion-readback.js");
const { listAiActivities } = require("../api/ai-activity.js");

const NOW = Date.parse("2026-12-06T04:30:00Z");
const day = n => new Date(NOW - n * 86400000).toISOString();
const finding = (title, createdAt, lastEventAt, occurrences = 1) => ({ title, createdAt, lastEventAt, occurrences });

test("the AI Defense batch includes the six long-tail apps and maps every id to the name AI Defense uses", () => {
  const ids = variety.aiDefenseBatchIds();
  for (const id of ["genai-sfos-firefly", "genai-sfos-eleven", "genai-sfos-github", "genai-sfos-midjourney", "genai-sfos-notion", "genai-sfos-openclaw"])
    assert.ok(ids.includes(id), id + " is in the AI Defense batch");
  assert.ok(ids.length >= 38, "SFOS (22) + FortiGate (12) + PAN (4)");
  assert.ok(!ids.some(id => /m365|entra/.test(id)), "M365/Entra logs do not reach AI Defense's Firewall sensor");
  assert.deepEqual(adf.variantApp("genai-sfos-midjourney"), { vendor: "sfos", app: "Midjourney" });
  assert.deepEqual(adf.variantApp("genai-fgt-upload-copilot"), { vendor: "fortigate", app: "Microsoft Copilot" });
  assert.equal(adf.variantApp("genai-sfos-github").app, "GitHub Copilot");
  assert.equal(adf.variantApp("genai-m365-copilot-word"), null);
});

test("openFindingApps counts only AI Defense findings created inside the 8-day window", () => {
  const open = adf.openFindingApps([
    finding("Unsanctioned AI service in use: ChatGPT", day(5), day(0)),
    finding("New AI service first seen: Adobe Firefly", day(6), day(6)),
    finding("Unsanctioned AI service in use: Midjourney", day(9), day(9)),
    finding("Creating a Scheduled Task with a Command and Scripting Interpreter", day(1), day(0)),
  ], { nowMs: NOW });
  assert.deepEqual([...open.keys()].sort(), ["adobe firefly", "chatgpt"]);
  assert.equal(open.get("adobe firefly").expiresAt, new Date(NOW - 6 * 86400000 + 8 * 86400000).toISOString());
});

test("selectFreshEntries sends one log per app that has no open finding and explains every skip", () => {
  const open = adf.openFindingApps([finding("Unsanctioned AI service in use: ChatGPT", day(2), day(0)),
    finding("Unsanctioned AI service in use: Adobe Firefly", day(3), day(3))], { nowMs: NOW });
  const built = variety.buildVariety({ nowMs: NOW, ids: ["genai-sfos-chatgpt", "genai-fgt-chatgpt", "genai-sfos-firefly", "genai-sfos-midjourney",
    "genai-pan-claude", "genai-fgt-claude", "genai-m365-copilot-word"] });
  const { send, skipped } = adf.selectFreshEntries(built, open);
  assert.deepEqual(send.map(e => e.id).sort(), ["genai-fgt-claude", "genai-sfos-midjourney"]);
  const why = Object.fromEntries(skipped.map(s => [s.id, s.reason]));
  assert.equal(why["genai-sfos-chatgpt"], "open-finding");
  assert.equal(why["genai-sfos-firefly"], "open-finding");
  assert.equal(why["genai-pan-claude"], "app-already-in-this-batch");
  assert.equal(why["genai-m365-copilot-word"], "not-an-ai-defense-firewall-source");
});

const T0 = Date.parse("2026-12-06T04:32:20Z");
const act = (app, user, at) => ({ id: "a-" + app + user, timestamp: { startTime: new Date(at).toISOString() }, application: { name: app }, actor: { name: user, type: "USER" }, sensors: [{ type: "FIREWALL" }], aggregationCount: 1 });
const sent = [
  { id: "genai-sfos-midjourney", app: "Midjourney", user: "dave.calloway@sandalsrocks.com" },
  { id: "genai-sfos-firefly", app: "Adobe Firefly", user: "ronnie.calloway@sandalsrocks.com" },
  { id: "genai-sfos-openclaw", app: "OpenClaw", user: "tyler.brooks@sandalsrocks.com" },
  { id: "genai-sfos-eleven", app: "ElevenLabs", user: "tyler.brooks@sandalsrocks.com" },
];

test("aiDefenseReceipts separates new finding, appended to an open finding, received only, and not received", () => {
  const out = adf.aiDefenseReceipts({
    sent, batch: { startMs: T0 - 900, endMs: T0 + 1200 },
    activities: [act("Midjourney", "dave.calloway@sandalsrocks.com", T0), act("Adobe Firefly", "ronnie.calloway@sandalsrocks.com", T0),
      act("OpenClaw", "tyler.brooks@sandalsrocks.com", T0), act("Gemini", "someone@sandalsrocks.com", T0)],
    detections: [
      finding("Unsanctioned AI service in use: Midjourney", new Date(T0 + 40000).toISOString(), new Date(T0).toISOString()),
      finding("Unsanctioned AI service in use: Adobe Firefly", "2026-11-29T05:16:51Z", new Date(T0).toISOString(), 3),
    ],
  });
  const by = Object.fromEntries(out.items.map(i => [i.id, i]));
  assert.equal(by["genai-sfos-midjourney"].status, "new-finding");
  assert.equal(by["genai-sfos-firefly"].status, "appended");
  assert.equal(by["genai-sfos-firefly"].lastSeenMatchesSend, true);
  assert.equal(by["genai-sfos-openclaw"].status, "received");
  assert.equal(by["genai-sfos-eleven"].status, "not-received");
  assert.deepEqual(out.summary, { sent: 4, received: 3, appended: 1, newFinding: 1, notReceived: 1 });
});

test("an activity outside the send window or for another user is not credited", () => {
  const out = adf.aiDefenseReceipts({ sent: [sent[0]], batch: { startMs: T0, endMs: T0 + 500 },
    activities: [act("Midjourney", "dave.calloway@sandalsrocks.com", T0 + 60000), act("Midjourney", "other@sandalsrocks.com", T0)], detections: [] });
  assert.equal(out.items[0].status, "not-received");
});

test("listAiActivities pages through AI Defense activity read-only and reports when it could not finish", async () => {
  const pages = [
    { activities: { totalCount: 3, pageInfo: { hasNextPage: true, endCursor: "c1" }, activities: [{ id: "1" }, { id: "2" }] } },
    { activities: { totalCount: 3, pageInfo: { hasNextPage: false, endCursor: null }, activities: [{ id: "3" }] } },
  ];
  const calls = [];
  const ok = await listAiActivities(async (q, v) => { calls.push(v); assert.doesNotMatch(q, /mutation/); return pages[calls.length - 1]; },
    { startTime: "2026-12-06T04:30:00Z", endTime: "2026-12-06T04:35:00Z" });
  assert.equal(ok.rows.length, 3); assert.equal(ok.complete, true);
  assert.deepEqual(calls[0].filter.sensorTypes, ["FIREWALL"]); assert.equal(calls[1].after, "c1");
  const bad = await listAiActivities(async () => ({ activities: null }), { startTime: "2026-12-06T04:30:00Z", endTime: "2026-12-06T04:35:00Z" });
  assert.equal(bad.complete, false);
  assert.equal((await listAiActivities(async () => { throw new Error("no call"); }, { startTime: "x", endTime: "y" })).complete, false);
});

test("buildReadback attaches the AI Defense receipt to the sim row and summarises it", () => {
  const sims = [{ id: "genai-sfos-midjourney", product: "ai-defense", expectedDetection: "Unsanctioned AI service in use: Midjourney" }];
  const runs = [{ kind: "populate-fusion", endedAt: T0, results: [{ id: "genai-sfos-midjourney", status: "accepted" }] }];
  const aiDefense = { queried: true, runId: "r1", sentAt: new Date(T0).toISOString(), activitiesComplete: true,
    summary: { sent: 1, received: 1, appended: 1, newFinding: 0, notReceived: 0 },
    items: [{ id: "genai-sfos-midjourney", status: "appended", activityAt: new Date(T0).toISOString(), lastSeenMatchesSend: true,
      finding: { title: "Unsanctioned AI service in use: Midjourney" } }] };
  const out = rb.buildReadback({ sims, runs, detections: [], checkedAt: new Date(T0 + 60000).toISOString(), nowMs: T0 + 60000,
    window: { since: new Date(T0 - 600000).toISOString(), until: new Date(T0 + 60000).toISOString() }, aiDefense });
  assert.equal(out.aiDefense.summary.appended, 1);
  assert.equal(out.sims[0].aiDefense.status, "appended");
  const none = rb.buildReadback({ sims, runs, detections: [], checkedAt: new Date(T0).toISOString(), nowMs: T0 });
  assert.equal(none.aiDefense, null);
  assert.equal(none.sims[0].aiDefense, undefined);
});
