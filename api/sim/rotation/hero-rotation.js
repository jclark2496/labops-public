"use strict";
// Multi-user rotation on one shared Windows 11 VM (VM 200 / TARGET1). Windows 11 allows one interactive session at
// a time, so members sign in one after another: RDP logon -> "At log on" scheduled task starts the launcher for that
// user -> launcher runs that member's catalog actions -> logoff. Each logon is a real 4624 type 10 on the endpoint,
// and every action is seen by the real Sophos Firewall and Sophos Endpoint with the member's own Windows account.
const { instant, weekday, minutes } = require("../engine/calendar");

function shuffle(arr, rng) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = rng.int(0, i); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

function planRotation({ day, rotationId, rotation, idx, rng }) {
  const zone = idx.world.timezone;
  const startMs = instant(day, rotation.window.start, zone), endMs = instant(day, rotation.window.end, zone);
  const present = rotation.members.filter(id => !(idx.people.get(id).remote_days || []).includes(weekday(day)));
  const allowed = new Set(rotation.launcher_apps || []);
  const sessions = [];
  let cursor = startMs + rng.int(0, 15) * 60000;
  for (let cycle = 0; cycle < (rotation.cycles_per_day || 1); cycle++) {
    for (const member of shuffle(present, rng.fork("cycle", cycle))) {
      const dur = rng.int(rotation.session_minutes[0], rotation.session_minutes[1]) * 60000;
      if (cursor + dur > endMs) break;
      const person = idx.people.get(member), role = idx.world.roles[person.role];
      const pool = [...role.ai.daily, ...role.ai.daily, ...role.ai.weekly].filter(a => !allowed.size || allowed.has(a));
      const actions = [];
      const count = Math.max(1, Math.round(dur / 60000 / 10));
      for (let k = 0; k < count && pool.length; k++) {
        const at = cursor + 120000 + Math.floor(rng.float() * (dur - 240000));
        actions.push({ kind: "ai.visit", app: rng.pick(pool), atMs: at });
      }
      actions.sort((a, b) => a.atMs - b.atMs);
      sessions.push({ id: `${rotationId}:${day}:${cycle}:${member}`, rotation: rotationId, member, login: person.windows_login,
        vmid: rotation.proxmox_vmid, logonMs: cursor, logoffMs: cursor + dur, actions });
      cursor += dur + rng.int(rotation.gap_minutes[0], rotation.gap_minutes[1]) * 60000;
    }
  }
  return sessions;
}
module.exports = { planRotation, shuffle, minutes };
