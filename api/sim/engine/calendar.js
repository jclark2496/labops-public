"use strict";
// Wall-clock helpers that are DST-safe. Ported from fusion-simulations.js wall()/instant().
const dayMs = 86400000;
const formatters = new Map();
function fmt(zone) {
  if (!formatters.has(zone)) formatters.set(zone, new Intl.DateTimeFormat("en-CA", {
    timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }));
  return formatters.get(zone);
}
function parts(date, zone) {
  return Object.fromEntries(fmt(zone).formatToParts(date).map(p => [p.type, p.value]));
}
// "YYYY-MM-DDTHH:MM:SS" in zone.
function wall(date, zone) {
  const p = parts(date, zone);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;
}
// Instant (ms) for a local wall time. Missing minute -> null; ambiguous -> first instant.
function instant(day, time, zone) {
  const local = `${day}T${time.length === 5 ? time + ":00" : time}`;
  const target = Date.parse(local + "Z");
  const offsets = new Set([-dayMs, dayMs].map(delta => {
    const probe = target + delta;
    return Date.parse(wall(new Date(probe), zone) + "Z") - probe;
  }));
  const matches = [...offsets].map(o => target - o).filter(ts => wall(new Date(ts), zone) === local);
  return matches.length ? Math.min(...matches) : null;
}
function localDay(date, zone) { return wall(date, zone).slice(0, 10); }
function addDays(day, n) { return new Date(Date.parse(day + "T00:00:00Z") + n * dayMs).toISOString().slice(0, 10); }
function weekday(day) { return new Date(day + "T00:00:00Z").getUTCDay(); }
function isWorkday(day, calendar) {
  return calendar.workdays.includes(weekday(day)) && !(calendar.holidays || []).includes(day);
}
function daysInWindow(startDay, endDay) {
  const out = [];
  for (let d = startDay; d <= endDay; d = addDays(d, 1)) out.push(d);
  return out;
}
// Offset string like "-0600" for an instant in a zone.
function offsetString(ms, zone) {
  const diffMin = Math.round((Date.parse(wall(new Date(ms), zone) + "Z") - Math.floor(ms / 1000) * 1000) / 60000);
  const sign = diffMin < 0 ? "-" : "+", a = Math.abs(diffMin);
  return sign + String(Math.floor(a / 60)).padStart(2, "0") + String(a % 60).padStart(2, "0");
}
// "HH:MM" -> minutes after midnight.
function minutes(hhmm) { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; }
module.exports = { dayMs, wall, instant, localDay, addDays, weekday, isWorkday, daysInWindow, offsetString, minutes };
