"use strict";
// AI Defense readback helpers (pure logic, no I/O).
//
// Why this exists: Fusion keeps ONE AI Defense finding per app for a rolling window (about 8 days measured from
// the finding's creation, tenant-wide, not per user or per sensor). Later activity for the same app is folded into
// that open finding (its occurrence count and last-seen time move) instead of creating a new finding. So a batch of
// GenAI logs can be fully ingested and still produce no NEW finding. This module
//   1. finds which apps already have an open finding (so a batch can send only apps that will create new ones), and
//   2. classifies each sent log as received / appended to an open finding / new finding, by matching AI Defense
//      activities around the send time (the activity feed shows every ingested event, findings show only roll-ups).

const OPEN_WINDOW_DAYS = 8;
const FINDING_TITLE = /^(Unsanctioned AI service in use|New AI service first seen|High-risk AI activity):\s*(.+)$/;
// Time slack: SFOS records carry whole seconds and LabOps stamps them when the batch is built.
const SLACK_MS = 5000;

// Variant id token -> the name AI Defense uses for the app.
const APP_NAMES = {
  chatgpt: "ChatGPT", claude: "Claude", gemini: "Gemini", copilot: "Microsoft Copilot", perplexity: "Perplexity",
  deepseek: "DeepSeek", grok: "Grok", poe: "Poe", firefly: "Adobe Firefly", eleven: "ElevenLabs",
  github: "GitHub Copilot", midjourney: "Midjourney", notion: "Notion AI", openclaw: "OpenClaw",
};
// Variant vendors that reach AI Defense through its Firewall sensor (m365/entra do not).
const FIREWALL_VENDORS = new Set(["sfos", "fortigate", "paloalto"]);
const VENDOR_TOKEN = { sfos: "sfos", fgt: "fortigate", pan: "paloalto" };

const norm = s => String(s == null ? "" : s).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

// genai-sfos-upload-chatgpt -> { vendor: "sfos", app: "ChatGPT" }; null for non-firewall or unknown variants.
function variantApp(id) {
  const m = /^genai-(sfos|fgt|pan)-(?:upload-)?([a-z]+)$/.exec(String(id || ""));
  if (!m || !APP_NAMES[m[2]]) return null;
  return { vendor: VENDOR_TOKEN[m[1]], app: APP_NAMES[m[2]] };
}

function findingApp(title) {
  const m = FINDING_TITLE.exec(String(title || "").trim());
  return m ? { kind: m[1], app: m[2].trim() } : null;
}

// Apps that already have an AI Defense finding created inside the open window. Returns Map(normApp -> info).
function openFindingApps(detections, { nowMs = Date.now(), days = OPEN_WINDOW_DAYS } = {}) {
  const out = new Map();
  for (const d of detections || []) {
    const f = findingApp(d.title);
    if (!f) continue;
    const created = Date.parse(d.createdAt || "");
    if (!Number.isFinite(created) || nowMs - created > days * 86400000) continue;
    const key = norm(f.app), prev = out.get(key);
    if (!prev || prev.createdAtMs < created) out.set(key, { app: f.app, title: d.title, createdAt: d.createdAt,
      createdAtMs: created, lastEventAt: d.lastEventAt || null, expiresAt: new Date(created + days * 86400000).toISOString() });
  }
  return out;
}

// Split built variety entries into those worth sending (firewall GenAI whose app has no open finding) and skipped.
// An app is sent once per call even when several variants (SFOS/FortiGate/PAN, upload) name it.
function selectFreshEntries(entries, open) {
  const send = [], skipped = [], seen = new Set();
  for (const e of entries || []) {
    const v = variantApp(e.id);
    if (!v) { skipped.push({ id: e.id, reason: "not-an-ai-defense-firewall-source" }); continue; }
    const key = norm(v.app), hit = open.get(key);
    if (hit) { skipped.push({ id: e.id, app: v.app, reason: "open-finding", finding: hit.title, createdAt: hit.createdAt, expiresAt: hit.expiresAt }); continue; }
    if (seen.has(key)) { skipped.push({ id: e.id, app: v.app, reason: "app-already-in-this-batch" }); continue; }
    seen.add(key); send.push(e);
  }
  return { send, skipped };
}

// sent: [{ id, app, user, vendor }], batch: { startMs, endMs }, activities: AI Defense activity rows, detections: Fusion detections.
// Each sent log becomes:
//   not-received          no AI Defense activity for this app + user in the send window
//   received              activity landed, no finding has picked it up yet
//   appended              activity landed and the app's older open finding now shows last-seen at/after the send
//   new-finding           activity landed and the app's finding was created after the send
function aiDefenseReceipts({ sent, batch, activities, detections }) {
  const from = batch.startMs - SLACK_MS, to = batch.endMs + SLACK_MS;
  const rows = (activities || []).map(a => ({ a, t: Date.parse(a && a.timestamp && a.timestamp.startTime) }))
    .filter(x => Number.isFinite(x.t) && x.t >= from && x.t <= to);
  const used = new Set();
  const findingsByApp = new Map();
  for (const d of detections || []) {
    const f = findingApp(d.title);
    if (!f) continue;
    const key = norm(f.app);
    if (!findingsByApp.has(key)) findingsByApp.set(key, []);
    findingsByApp.get(key).push({ ...d, kind: f.kind, createdMs: Date.parse(d.createdAt || ""), lastMs: Date.parse(d.lastEventAt || "") });
  }
  const items = (sent || []).map(s => {
    const key = norm(s.app), user = String(s.user || "").toLowerCase();
    const idx = rows.findIndex((r, i) => !used.has(i) && norm(r.a.application && r.a.application.name) === key &&
      String(r.a.actor && r.a.actor.name || "").toLowerCase() === user);
    const base = { id: s.id, app: s.app, user: s.user || null };
    if (idx < 0) return { ...base, status: "not-received" };
    used.add(idx);
    const act = rows[idx];
    const found = findingsByApp.get(key) || [];
    const created = found.filter(f => Number.isFinite(f.createdMs) && f.createdMs >= from);
    if (created.length) return { ...base, status: "new-finding", activityAt: new Date(act.t).toISOString(),
      findings: created.map(f => ({ title: f.title, createdAt: f.createdAt })) };
    const open = found.filter(f => Number.isFinite(f.lastMs) && f.lastMs >= from && f.kind === "Unsanctioned AI service in use");
    if (open.length) {
      const f = open.sort((x, y) => y.lastMs - x.lastMs)[0];
      return { ...base, status: "appended", activityAt: new Date(act.t).toISOString(),
        finding: { title: f.title, createdAt: f.createdAt, lastEventAt: f.lastEventAt, occurrences: f.occurrences || null },
        lastSeenMatchesSend: Math.abs(f.lastMs - act.t) <= 2000 };
    }
    return { ...base, status: "received", activityAt: new Date(act.t).toISOString() };
  });
  const summary = { sent: items.length, received: 0, appended: 0, newFinding: 0, notReceived: 0 };
  for (const i of items) {
    if (i.status === "not-received") summary.notReceived++;
    else { summary.received++; if (i.status === "appended") summary.appended++; if (i.status === "new-finding") summary.newFinding++; }
  }
  return { summary, items };
}

module.exports = { OPEN_WINDOW_DAYS, APP_NAMES, FIREWALL_VENDORS, variantApp, findingApp, openFindingApps, selectFreshEntries, aiDefenseReceipts };
