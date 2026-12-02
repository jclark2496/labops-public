"use strict";
// SimEvent -> wire record via the emitter registry.
const { registry } = require("../emitters");
const { uuid } = require("./ids");

function render(ev, idx) {
  if (!ev.route.emitter) return null; // launcher actions are executed on the VM, not rendered
  const reg = registry[ev.route.emitter];
  const person = idx.people.get(ev.actor), site = idx.sites.get(ev.site), device = idx.devices.get(ev.device);
  const app = ev.attrs?.app ? idx.apps.get(ev.attrs.app) : null;
  const remote = site.id !== person.site;
  const ip = remote ? remoteIp(site, person) : idx.ipOf.get(person.id);
  const line = reg.mod.fromEvent(ev, { world: idx.world, person, site, device, app, ip, egressIp: site.egress_ip, uuid });
  return { eventId: ev.id, emitter: ev.route.emitter, sink: reg.sink, contentType: reg.contentType, line };
}
function remoteIp(site, person) {
  const base = site.lan.split("/")[0].split(".").map(Number);
  let h = 0; for (const c of person.id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return `${base[0]}.${base[1]}.${base[2]}.${10 + (h % 200)}`;
}
module.exports = { render };
