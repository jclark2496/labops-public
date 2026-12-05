"use strict";
/* Console session of a Windows VM: whether someone is signed in at the console and whether that session is
   locked. The guest job (session-check) is read-only and reports session ids, station names, user names and
   states; this module turns that report into one small, safe view. Pure functions, no I/O. */

const STATES = {
  active: { label: "Signed in", tone: "ok", tip: "A person is signed in and the desktop is unlocked, so Detection Pack scenarios can use it." },
  locked: { label: "Locked", tone: "attention", tip: "Someone is signed in but the screen is locked. Scenarios that need the desktop may not run. Unlock it at the VM console." },
  disconnected: { label: "Disconnected", tone: "attention", tip: "A user is signed in but the session is disconnected (for example a closed Remote Desktop window). Reconnect at the console so scenarios have a desktop." },
  "signed-out": { label: "Signed out", tone: "attention", tip: "No one is signed in at the console. Scenarios that need a desktop may not run. Sign in at the VM console." },
  unknown: { label: "Not checked", tone: "", tip: "LabOps has not checked this VM's console session yet." },
};
const USER = /^[\w .\-$@\\]{1,64}$/;
const cleanName = (v) => typeof v === "string" && USER.test(v.trim()) ? v.trim() : null;
const ID = (v) => Number.isInteger(v) && v >= 0 && v < 100000;

/* The guest report: { status: "ok", sessions: [{ id, station, user, domain, state }], lockScreenSessions: [id] }.
   Returns { state, user, domain, locked, sessionCount } or null when the report is not one we recognise. */
function classifySessionReport(report) {
  if (!report || typeof report !== "object" || report.status !== "ok" || !Array.isArray(report.sessions) || report.sessions.length > 64) return null;
  const lockIds = new Set((Array.isArray(report.lockScreenSessions) ? report.lockScreenSessions : []).filter(ID));
  const rows = [];
  for (const s of report.sessions) {
    if (!s || typeof s !== "object" || !ID(s.id)) return null;
    const user = cleanName(s.user);
    if (!user) continue; // a session with no user is the sign-in screen or a service session
    const state = typeof s.state === "string" ? s.state : "unknown";
    const station = typeof s.station === "string" ? s.station.slice(0, 32) : "";
    rows.push({ id: s.id, user, domain: cleanName(s.domain) || "", state, station, console: /^console$/i.test(station), locked: lockIds.has(s.id) });
  }
  if (!rows.length) return { state: "signed-out", user: null, domain: "", locked: false, sessionCount: 0 };
  // The console session is the one the Detection Pack acts in. Otherwise prefer an active session.
  const pick = rows.find(r => r.console) || rows.find(r => r.state === "active") || rows[0];
  const state = pick.state === "disconnected" ? "disconnected" : pick.locked ? "locked" : pick.state === "active" ? "active" : "disconnected";
  return { state, user: pick.user, domain: pick.domain, locked: pick.locked, sessionCount: rows.length };
}

/* The view the page shows, from a classification (or null when the check could not complete). */
function sessionView(classified, { checkedAt = null, reason = null } = {}) {
  const c = classified && STATES[classified.state] ? classified : null;
  const state = c ? c.state : "unknown";
  const meta = STATES[state];
  return { state, label: meta.label, tone: meta.tone, tip: reason || meta.tip, signedIn: c ? state !== "signed-out" : null,
    locked: c ? state === "locked" : null, user: c ? c.user : null, checkedAt, ...(reason ? { reason } : {}) };
}

/* A warning for the pre-run check, or null when the console is ready. */
function preRunWarning(name, view) {
  const who = name || "This VM";
  if (!view || view.state === "unknown") return who + "'s console session could not be checked. Scenarios that need the desktop may not run.";
  if (view.state === "active") return null;
  if (view.state === "locked") return who + " is locked" + (view.user ? " (signed in as " + view.user + ")" : "") + ". Scenarios that need the desktop may not run. Unlock it at the VM console.";
  if (view.state === "disconnected") return who + " has a disconnected session" + (view.user ? " for " + view.user : "") + ". Reconnect at the console so scenarios have a desktop.";
  return "No one is signed in on " + who + ". Scenarios that need the desktop may not run. Sign in at the VM console.";
}

module.exports = { classifySessionReport, sessionView, preRunWarning, STATES };
