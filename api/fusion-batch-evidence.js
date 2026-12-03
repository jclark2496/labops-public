"use strict";

const { isIP } = require("node:net");

const scenarios = {
  "gateway-antivirus": { schema:"antivirus", eventType:"ANTIVIRUS", titles:["VIRUS: File is infected."] },
  "ids-download": { schema:"nids", eventType:"NIDS", titles:["EXPLOIT-KIT Multiple exploit kit single digit exe detection"] },
  "inbox-forward": { schema:"cloudaudit", eventType:"CLOUD_AUDIT", titles:["New Exchange Inbox Rule Creation", "Exchange Inbox Rule Forwards to Suspect Domain"] },
};
// https://developer.sophos.com/detections-graphql-search/
const alertFields = `status reason search_id alerts { total_results next_offset list {
    id metadata { title created_at { seconds } } event_ids { id }
    events_metadata { first_event_id last_event_id total_events updated_at { seconds } }
  } }`;
const DETECTIONS = `query BatchDetections($input: SearchRequestInput!) { detectionSearch(in: $input) { ${alertFields} } }`;
const DETECTION_PART = `query BatchDetectionPart($input: PollRequestInput!) { detectionPoll(in: $input) { ${alertFields} } }`;
const START = `mutation BatchStartSearch($input: CreateSearchInput!) { createSearch(input: $input) { urn status } }`;
const STATUS = `query BatchSearchStatus($urn: URN!) { search(urn: $urn) { urn status outcome { success } } }`;
const RESULTS = `query BatchSearchResults($urn: URN!, $cursor: String) {
  searchResults(urn: $urn, limit: 100, cursor: $cursor) { totals { total { value } } values nextCursor }
}`;
const EVENTS = `query BatchOriginalEvents($input: EventsInput!) {
  events(input: $input) { rn eventType values additionalData { originalData detections { id } } }
}`;
const GROUP_EVENTS = `query BatchGroupEvents($input: EventsInput!) { events(input: $input) { rn eventType values } }`;

const day = 86400000, maxDetections = 50000, maxSearchRows = 2000;
const waiting = new Set(["QUEUED", "IN_PROGRESS", "PENDING", "RUNNING"]);
const opaqueId = id => typeof id === "string" && /^[\x21-\x7e]{1,1024}$/.test(id);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const email = value => typeof value === "string" && value.length <= 254 && /^[^@\s\\]+@[^@\s\\]+$/.test(value);
const titleMatches = (actual, title) => actual === title || actual.startsWith(title + " - ");
const fail = (message, status = 502) => Object.assign(new Error(message), { status, fusionDiagnostic:message });

function integer(value) {
  if (typeof value !== "number" && (typeof value !== "string" || !/^\d+$/.test(value))) return null;
  return Number.isSafeInteger(Number(value)) && Number(value) >= 0 ? Number(value) : null;
}
function instant(value) {
  return typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(value)
    ? Date.parse(value) : NaN;
}
function field(schema, values) {
  if (schema === "antivirus") return values.source_address;
  if (schema === "nids") return values.destination_address;
  return values.user_name || values.target_user_name || values.source_user_name;
}
function validField(schema, value) {
  return schema === "cloudaudit" ? email(value) : typeof value === "string" && isIP(value) > 0;
}

async function detectionInventory(graphql) {
  const ids = new Set(), matching = [];
  let offset = 0, total, searchId, pages = 0;
  do {
    if (++pages > 256) throw fail("The 30-day detection inventory exceeded the page limit.");
    const response = searchId
      ? (await graphql(DETECTION_PART, {input:{search_id:searchId}})).detectionPoll
      : (await graphql(DETECTIONS, {input:{cql_query:"FROM alert earliest=-30d", limit:200, offset}})).detectionSearch;
    const page = response?.alerts, rows = page?.list, size = integer(page?.total_results);
    if (!Array.isArray(rows) || response.status !== "OK" ||
        size == null || size > maxDetections || (total != null && total !== size) || offset + rows.length > size)
      throw fail("Fusion returned an incomplete 30-day detection inventory." + pageSummary());
    function pageSummary() {
      const status = ["OK", "ERROR", "TIMEOUT", "PARTIAL", "FAILED"].includes(response?.status) ? response.status : "unknown";
      const reason = String(response?.reason || "");
      const category = /pars|syntax|unexpected|invalid query|unsupported|unknown.*(table|schema)/i.test(reason) ? "query refused" :
        /rate.limit|throttl/i.test(reason) ? "rate limited" : reason ? "provider supplied a reason" : "no provider reason";
      return ` Page ${pages}, offset ${offset}, status ${status}, total ${size}, previous total ${total ?? "none"}, rows ${rows?.length ?? "missing"}, continuation ${Boolean(response?.search_id)}, ${category}.`;
    }
    total = size;
    for (const item of rows) {
      const title = item?.metadata?.title;
      if (!opaqueId(item?.id) || ids.has(item.id) || typeof title !== "string")
        throw fail("Fusion returned an invalid or repeated detection." + pageSummary() + (ids.has(item?.id) ? " Duplicate ID." : " Missing ID or title."));
      ids.add(item.id);
      if (!Object.values(scenarios).some(s => s.titles.some(t => titleMatches(title, t)))) continue;
      const meta = item.events_metadata;
      if ((item.event_ids != null && !Array.isArray(item.event_ids)) || item.event_ids?.some(ref => !opaqueId(ref?.id)))
        throw fail("Fusion returned incomplete detection references.");
      const refs = [...new Set([...(item.event_ids || []).map(r => r.id), meta?.first_event_id, meta?.last_event_id].filter(v => v != null))];
      if (!refs.every(opaqueId)) throw fail("Fusion returned invalid occurrence references.");
      const count = integer(meta?.total_events), created = integer(item.metadata.created_at?.seconds);
      matching.push({id:item.id, title, refs, count, created, updated:integer(meta?.updated_at?.seconds),
        latest:meta?.last_event_id || (count === 1 ? meta?.first_event_id : null) || null});
    }
    offset += rows.length;
    const nextPart = response.search_id || null;
    if (nextPart != null && !opaqueId(nextPart)) throw fail("Fusion returned an invalid detection search ID.");
    // Fusion can return zero on every offset-based page, including intermediate pages.
    // Distinct IDs, a stable total, and the accumulated row count establish progress.
    const hint = integer(page.next_offset);
    if (offset < total && ((!rows.length && !(pages === 1 && nextPart)) || (searchId && !nextPart) ||
        (!nextPart && page.next_offset != null && hint !== 0 && hint !== offset)))
      throw fail("Fusion did not return contiguous detection pages." + pageSummary() + " Next offset " + integer(page.next_offset) + ".");
    searchId = nextPart;
  } while (offset < total);
  return {detectionIds:[...ids], matching};
}

async function eventDetails(graphql, ids, originals) {
  const byId = new Map();
  for (let i = 0; i < ids.length; i += 50) {
    const pending = new Set(ids.slice(i, i + 50));
    const { events } = await graphql(originals ? EVENTS : GROUP_EVENTS, {input:{rns:[...pending]}});
    if (!Array.isArray(events)) throw fail("Fusion did not return the linked event details.");
    for (const event of events) {
      if (!pending.delete(event?.rn) || typeof event.eventType !== "string" ||
          !event.values || typeof event.values !== "object" || Array.isArray(event.values))
        throw fail("Fusion returned unexpected linked event details.");
      byId.set(event.rn, event);
    }
    // Historical source records may have expired even while their detection groups are visible.
    if (originals && pending.size) throw fail("Fusion did not return all candidate events.");
  }
  return byId;
}

function latestSources(matching, scenario) {
  const {titles} = scenarios[scenario];
  const groups = matching.filter(d => titles.some(t => titleMatches(d.title,t)));
  if (!groups.length) return [];
  const times = groups.map(d => d.updated ?? d.created);
  if (times.includes(null)) return [];
  const last = Math.max(...times);
  const selected = groups.filter((_, i) => times[i] === last).map(d => d.latest);
  return selected.every(opaqueId) ? [...new Set(selected)] : [];
}

async function batchBaseline(graphql, tenantId, now = Date.now) {
  if (!opaqueId(tenantId)) throw fail("The batch needs a connected tenant.", 400);
  const inventory = await detectionInventory(graphql);
  const ids = latestSources(inventory.matching, "ids-download"), owners = latestSources(inventory.matching, "inbox-forward");
  const sources = await eventDetails(graphql, [...new Set([...ids, ...owners])], false);
  const result = {tenantId, capturedAt:new Date(now()).toISOString(), ...inventory};
  for (const [references, scenario, name] of [[ids,"ids-download","lastIdsDestination"], [owners,"inbox-forward","lastMailboxOwner"]]) {
    const {schema, eventType} = scenarios[scenario];
    const values = references.map(id => sources.get(id)?.eventType === eventType ? field(schema,sources.get(id).values) : null);
    if (values.length && values.every(v => validField(schema,v)) && new Set(values.map(v => v.toLowerCase())).size === 1)
      result[name] = values[0];
  }
  return result;
}

function validate(tenantId, input, end) {
  const {baseline, occurrence, submittedAt, records, searchId} = input || {};
  const at = instant(occurrence), submitted = instant(submittedAt), captured = instant(baseline?.capturedAt);
  if (baseline?.tenantId !== tenantId || !opaqueId(tenantId) || ![at,submitted,captured].every(Number.isFinite) ||
      !Array.isArray(baseline.detectionIds) || !baseline.detectionIds.every(opaqueId) || !Array.isArray(baseline.matching))
    throw fail("The batch comparison needs its tenant's complete baseline and dated submission.", 400);
  const ids = new Set(baseline.detectionIds);
  if (ids.size !== baseline.detectionIds.length || ids.size > maxDetections || baseline.matching.some(d =>
    !ids.has(d?.id) || typeof d?.title !== "string" || !Array.isArray(d.refs) || !d.refs.every(opaqueId) ||
    (d.count !== null && integer(d.count) == null)) || new Set(baseline.matching.map(d => d.id)).size !== baseline.matching.length)
    throw fail("The baseline detection inventory is incomplete.", 400);
  if (captured > submitted || at > end || submitted > end || Math.min(captured,at) < end - 30 * day)
    throw fail("The baseline, occurrence and submission fall outside the comparison window.", 409);
  if (!Array.isArray(records) || !records.length || records.length > 3 || (searchId != null && !opaqueId(searchId)))
    throw fail("The batch evidence request is incomplete.", 400);
  const seen = new Set(), traces = new Set();
  for (const record of records) {
    if (!Object.hasOwn(scenarios, record?.scenario) || seen.has(record.scenario) || traces.has(record.traceId) ||
        typeof record.traceId !== "string" || !validField(scenarios[record.scenario].schema,record.value))
      throw fail("Each batch record needs a distinct scenario, trace and reviewed source field.", 400);
    const native = record.scenario === "ids-download";
    if (native ? (!/^\d{10}\.\d{9}$/.test(record.traceId) || Number(record.traceId.slice(0,10) + record.traceId.slice(11,14)) !== at)
      : !uuid.test(record.traceId)) throw fail("The batch record trace does not match the source format.", 400);
    seen.add(record.scenario);
    traces.add(record.traceId);
  }
}

async function searchEvents(graphql, urn) {
  let cursor = null, total;
  const ids = new Set(), cursors = new Set();
  do {
    const {searchResults:page} = await graphql(RESULTS, cursor == null ? {urn} : {urn, cursor});
    const rows = page?.values, size = integer(page?.totals?.total?.value);
    if (!Array.isArray(rows) || size == null || size > maxSearchRows || (total != null && total !== size))
      throw fail("Fusion returned an incomplete or oversized event search.");
    total = size;
    for (const row of rows) {
      const id = row?.resource_id || row?.rn;
      if (!opaqueId(id) || ids.has(id)) throw fail("Fusion returned invalid or repeated event results.");
      ids.add(id);
    }
    cursor = page.nextCursor;
    if (ids.size > total || (cursor != null && (!opaqueId(cursor) || cursors.has(cursor) || !rows.length || ids.size === total)))
      throw fail("Fusion did not return contiguous event pages.");
    cursors.add(cursor);
  } while (cursor != null);
  if (ids.size !== total) throw fail("Fusion did not return every event page.");
  return eventDetails(graphql, [...ids], true);
}

function originalTrace(schema, raw) {
  if (typeof raw !== "string") return null;
  if (schema === "antivirus") return /(?:^|\s)labops_trace="([^"]+)"(?:\s|$)/.exec(raw)?.[1] ?? null;
  if (schema === "nids") return /^<\d+>1\s+(\S+)\s+/.exec(raw)?.[1] ?? null;
  try { return JSON.parse(raw)?.Id ?? null; } catch { return null; }
}

function matchedEvent(record, occurrence, events) {
  const exact = [], byField = [], schema = scenarios[record.scenario].schema;
  for (const event of events.values()) {
    if (event.eventType !== scenarios[record.scenario].eventType) continue;
    const trace = originalTrace(schema, event.additionalData?.originalData);
    if (trace != null) {
      if (trace === record.traceId) exact.push(event);
      continue;
    }
    const time = integer(event.values.event_time_usec), value = field(schema, event.values);
    if (time !== null && Math.floor(time / 1000) === occurrence &&
        typeof value === "string" && value.toLowerCase() === record.value.toLowerCase()) byField.push(event);
  }
  const candidates = exact.length ? exact : byField;
  return candidates.length === 1 ? candidates[0] : null;
}

function compare(row, event, before, known, after, submitted, observed) {
  if (!event) return {...row, reason:"No unique matching normalized source event."};
  const eventId = event.rn, normalizedLinks = event.values.alerts_resource_id;
  const links = new Set(Array.isArray(normalizedLinks) ? normalizedLinks : [normalizedLinks]);
  for (const detection of event.additionalData?.detections || []) links.add(detection.id);
  const linked = after.filter(d => titleMatches(d.title,row.title) &&
    (d.refs.includes(eventId) || links.has(d.id)));
  if (linked.length !== 1) return {...row, eventId, reason:"No unique linked detection for this detector."};
  const [d] = linked, detectionId = d.id, previous = before.get(d.id);
  const result = {...row, eventId, detectionId};
  if (previous && titleMatches(previous.title, row.title) && !previous.refs.includes(eventId)) {
    const gainedReference = (previous.refs.length > 0 || previous.count === 0) && d.refs.includes(eventId);
    const gainedOccurrence = previous.count != null && d.count != null && d.count > previous.count;
    if (gainedReference || gainedOccurrence) return {...result, outcome:"updated"};
  }
  if (!known.has(d.id) && d.created != null && d.created >= Math.floor(submitted / 1000) && d.created <= Math.floor(observed / 1000))
    return {...result, outcome:"new"};
  return {...result, reason:"The baseline and linked detection do not establish a new or updated occurrence."};
}

async function batchEvidence(graphql, tenantId, input, now = Date.now) {
  const end = now();
  validate(tenantId, input, end);
  const {records, baseline, searchId} = input;
  const occurrence = instant(input.occurrence), submitted = instant(input.submittedAt);
  const rows = records.flatMap(r => scenarios[r.scenario].titles.map(title => ({scenario:r.scenario, title, outcome:"unresolved"})));
  const pending = id => ({rows:rows.map(row => ({...row, reason:"Fusion is searching for normalized events."})), searchId:id});
  if (searchId == null) {
    const utc = ms => new Date(ms).toISOString().slice(0,19);
    const start = utc(Math.min(occurrence,submitted) - 120000), stop = utc(Math.min(end + 1000, Math.max(occurrence,submitted) + 120000));
    const text = `FROM antivirus,nids,cloudaudit earliest='${start}' latest='${stop}' | fields resource_id`;
    const {createSearch} = await graphql(START, {input:{text}});
    if (!opaqueId(createSearch?.urn) || (!waiting.has(createSearch.status) && createSearch.status !== "COMPLETE"))
      throw fail("Fusion did not confirm creation of the event search.");
    return pending(createSearch.urn);
  }
  const {search} = await graphql(STATUS, {urn:searchId});
  if (search?.urn !== searchId) throw fail("Fusion returned a different event search.");
  if (waiting.has(search.status)) return pending(searchId);
  if (search.status !== "COMPLETE" || search.outcome?.success !== "ALL") throw fail("Fusion did not search every event partition.");
  const events = await searchEvents(graphql, searchId);
  const selected = new Map(records.map(r => [r.scenario, matchedEvent(r, occurrence, events)]));
  const current = [...selected.values()].some(Boolean) ? (await detectionInventory(graphql)).matching : [];
  const before = new Map(baseline.matching.map(d => [d.id,d])), known = new Set(baseline.detectionIds);
  const observed = now();
  return {rows:rows.map(row => compare(row, selected.get(row.scenario), before, known, current, submitted, observed))};
}

module.exports = { batchBaseline, batchEvidence };
