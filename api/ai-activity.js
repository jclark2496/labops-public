"use strict";

const { isIP } = require("node:net");

// The list omits sourceAddresses. Read enrichment only for plausible candidates.
const fields = `id timestamp { startTime endTime } application { name } action
                sensors { type } actor { name type } device { name } aggregationCount`;
const listQuery = `query LabOpsAiActivities($filter: SecureAiActivityFilter!, $after: String) {
  activities(filter: $filter, sort: {field: TIMESTAMP, order: DESC}, first: 25, after: $after) {
    totalCount pageInfo { hasNextPage endCursor } activities { ${fields} }
  }
}`;
const detailQuery = `query LabOpsAiActivity($id: ID!) {
  activity(id: $id) { ${fields} additionalData }
}`;
const PAGE_LIMIT = 3, DETAIL_LIMIT = 5;
const inconclusive = () => ({ status: "inconclusive" });
const opaqueId = value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:=+/-]{0,191}$/.test(value);
const folded = value => typeof value === "string" ? value.toLowerCase() : "";
const instant = value => typeof value === "string" && /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? Date.parse(value) : NaN;

function classify(row, second, user, discover) {
  const start = instant(row?.timestamp?.startTime), end = instant(row?.timestamp?.endTime);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return "uncertain";
  if (end < second || start >= second + 1000) return "other";
  if (typeof row.application?.name !== "string" || !row.application.name.trim() || !row.action || row.action === "UNKNOWN" || !Array.isArray(row.sensors)) return "uncertain";
  if ((!discover && folded(row.application.name) !== "chatgpt") || row.action !== "ALLOWED") return "other";
  if (!row.sensors.some(sensor => sensor?.type === "FIREWALL"))
    return row.sensors.length && row.sensors.every(sensor => sensor?.type) ? "other" : "uncertain";
  const actor = folded(row.actor?.name);
  if (actor !== user && actor.includes("@")) return "other";
  // A USER may be presented as an email, short login, or directory display name.
  // LabOps has no directory mapping for an unfamiliar login or display name.
  if (row.actor?.type === "USER" && (typeof row.actor.name !== "string" ||
      (actor && actor !== user && actor !== user.split("@", 1)[0]))) return "uncertain";
  // SFOS records whole seconds. A wider interval or aggregated activity can combine several visits.
  if (start < second || end >= second + 1000 ||
      (row.aggregationCount !== 1 && row.aggregationCount !== "1")) return "uncertain";
  return "candidate";
}

function matchSource(activity, expected) {
  const data = activity.additionalData;
  if (data != null && (typeof data !== "object" || Array.isArray(data))) return "uncertain";
  const value = data?.sourceAddresses;
  const addresses = typeof value === "string" ? [value] : value ?? [];
  if (!Array.isArray(addresses) ||
      !addresses.every(address => typeof address === "string" && isIP(address))) return "uncertain";
  // SFOS can report a network entity in place of a signed-in user.
  const names = [activity.device?.name];
  if (activity.actor?.type === "NETWORK_ENTITY") names.push(activity.actor.name);
  const observed = addresses.concat(names.filter(name => typeof name === "string" && isIP(name)));
  if (!observed.length) return "uncertain";
  if (!observed.includes(expected)) return "other";
  return observed.every(address => address === expected) ? "candidate" : "uncertain";
}

async function lookupAiActivity({ timestamp, user, sourceIp, expectedApplication }, query) {
  const discover = typeof expectedApplication === "string" && !!expectedApplication.trim();
  const second = Math.floor(instant(timestamp) / 1000) * 1000, actor = folded(user);
  if (!Number.isFinite(second) || !actor || typeof sourceIp !== "string" || !isIP(sourceIp)) return inconclusive();
  // The original pilot searches by name. Batch checks omit the name filter so
  // they can discover a provider or parent application. The record identifies
  // the workstation by its source IP.
  const filter = { ...(discover ? {} : { search: "ChatGPT" }), sensorTypes: ["FIREWALL"], actions: ["ALLOWED"],
    timeRange: { startTime: new Date(second - 1000).toISOString(), endTime: new Date(second + 1000).toISOString() } };
  const cursors = new Set(), seen = new Set();
  let after = null, expectedCount, detailReads = 0, matched = null;
  for (let page = 0; page < PAGE_LIMIT; page++) {
    const { activities: result } = await query(listQuery, { filter, after });
    if (!Array.isArray(result?.activities) || typeof result.pageInfo?.hasNextPage !== "boolean") return inconclusive();
    const total = result.totalCount;
    if (!(Number.isSafeInteger(total) || (typeof total === "string" && /^\d{1,15}$/.test(total))) ||
        Number(total) < 0 || (page && Number(total) !== expectedCount)) return inconclusive();
    expectedCount = Number(total);
    for (const row of result.activities) {
      if (!opaqueId(row?.id) || seen.has(row.id)) return inconclusive();
      seen.add(row.id);
      const listed = classify(row, second, actor, discover);
      if (listed === "other") continue;
      if (++detailReads > DETAIL_LIMIT) return inconclusive();
      const { activity } = await query(detailQuery, { id: row.id });
      if (activity?.id !== row.id) return inconclusive();
      const identity = classify(activity, second, actor, discover);
      const source = matchSource(activity, sourceIp);
      if (identity === "other" || source === "other") continue;
      if (listed !== "candidate" || identity !== "candidate" || source !== "candidate" || matched) return inconclusive();
      if (discover && folded(row.application.name) !== folded(activity.application.name)) return inconclusive();
      matched = discover ? {
        status: folded(activity.application.name) === folded(expectedApplication) ? "matched" : "different-app",
        activityId: row.id, observedApplication: activity.application.name,
      } : { status: "matched", activityId: row.id };
    }
    if (!result.pageInfo.hasNextPage) {
      if (seen.size !== expectedCount) return inconclusive();
      return matched || { status: "not-found" };
    }
    after = result.pageInfo.endCursor;
    if (typeof after !== "string" || !after || after.length > 4096 || cursors.has(after)) return inconclusive();
    cursors.add(after);
  }
  return inconclusive();
}

// Every AI Defense activity in a time range (read-only, one filter, a few pages). Used to show which sent logs
// landed, independent of whether a finding was created. Rows are the list fields only.
const rangeQuery = `query LabOpsAiActivityRange($filter: SecureAiActivityFilter!, $after: String) {
  activities(filter: $filter, sort: {field: TIMESTAMP, order: DESC}, first: 100, after: $after) {
    totalCount pageInfo { hasNextPage endCursor } activities { id timestamp { startTime endTime } application { name } action
      sensors { type } actor { name type } device { name } aggregationCount }
  }
}`;
async function listAiActivities(query, { startTime, endTime, sensorTypes = ["FIREWALL"], maxPages = 5 } = {}) {
  if (!Number.isFinite(Date.parse(startTime)) || !Number.isFinite(Date.parse(endTime))) return { rows: [], complete: false };
  const filter = { sensorTypes, timeRange: { startTime: new Date(Date.parse(startTime)).toISOString(), endTime: new Date(Date.parse(endTime)).toISOString() } };
  const rows = [], cursors = new Set();
  let after = null;
  for (let page = 0; page < maxPages; page++) {
    const { activities: result } = await query(rangeQuery, { filter, after });
    if (!Array.isArray(result?.activities) || typeof result.pageInfo?.hasNextPage !== "boolean") return { rows, complete: false };
    rows.push(...result.activities.filter(r => r && typeof r === "object"));
    if (!result.pageInfo.hasNextPage) return { rows, complete: true };
    after = result.pageInfo.endCursor;
    if (typeof after !== "string" || !after || cursors.has(after)) return { rows, complete: false };
    cursors.add(after);
  }
  return { rows, complete: false };
}

module.exports = { lookupAiActivity, listAiActivities };
