"use strict";
// Expectation state machine. Readers (Data Lake, AI Activity, detections) report observations keyed by
// eventId+surface(+rule); evaluate() turns them into states without any network access, so it is fully testable.
// States: pending -> seen | late | missing; "suppressed" expectations pass when nothing new appears.
function key(x) { return [x.eventId, x.surface, x.rule || ""].join("|"); }

function evaluate({ expectations, events, observations, nowMs }) {
  const obs = new Map(observations.map(o => [key(o), o]));
  const atOf = new Map(events.map(e => [e.id, e.atMs]));
  return expectations.map(x => {
    const o = obs.get(key(x)), due = (atOf.get(x.eventId) ?? 0) + x.slaMin * 60000;
    let state;
    if (x.expect === "suppressed") state = o?.new ? "unexpected" : nowMs >= due ? "suppressed" : "pending";
    else if (x.expect === "may-fire") state = o ? "seen" : nowMs >= due ? "not-fired" : "pending";
    else if (o) state = o.seenMs <= due ? "seen" : "late";
    else state = nowMs >= due ? "missing" : "pending";
    if (state === "seen" && x.expectDevice && o?.device !== x.expectDevice) state = "seen-no-device";
    return { ...x, state, observed: o || null };
  });
}
function summarize(results) {
  const by = {};
  for (const r of results) {
    const k = r.surface + (r.rule ? ":" + r.rule : "");
    by[k] ??= {};
    by[k][r.state] = (by[k][r.state] || 0) + 1;
  }
  return by;
}
module.exports = { evaluate, summarize, key };
