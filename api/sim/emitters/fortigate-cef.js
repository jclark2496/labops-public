"use strict";
// FortiGate web-filter log in CEF, byte-compatible with the peer sample in fixtures/fortinet-cef-samples.log.
// Sample anatomy: "<RFC3164 header time> <host> CEF: 0|Fortinet|Fortigate|<ver>|<id>|<name>|<sev>|<extension>"
// The sample's header time is device-local (Dec 27 11:23:49 = 19:23:49 UTC, i.e. US Pacific) and its
// FTNTFGTeventtime (1545938629) is the same instant as UTC epoch seconds, from 2018. We emit live times:
// header = event instant in the firewall's zone, eventtime = the same instant in epoch seconds (v6.0.x)
// or nanoseconds (FortiOS 6.2+), so the two always agree.
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function headerTime(ms, zone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: zone, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return `${MONTHS[Number(p.month) - 1]} ${String(Number(p.day)).padStart(2, " ")} ${p.hour}:${p.minute}:${p.second}`;
}
// CEF escaping: header fields escape \ and |; extension values escape \ and = and newlines.
const escHeader = v => String(v).replace(/\\/g, "\\\\").replace(/\|/g, "\\|");
const escExt = v => String(v).replace(/\\/g, "\\\\").replace(/=/g, "\\=").replace(/\r?\n/g, "\\n");

const WEBFILTER_DEFAULTS = {
  version: "v6.0.3", signatureId: "13056", name: "utm:webfilter ftgd_allow passthrough", severity: 1,
  logid: "0316013056", cat: "utm:webfilter", subtype: "webfilter", eventtype: "ftgd_allow", level: "notice",
  vdom: "vdom1", policyId: 1, inInterface: "port12", outInterface: "port11", srcIntfRole: "undefined",
  dstIntfRole: "undefined", proto: 6, appProto: "HTTP", dport: 80, profile: "g-default", act: "passthrough",
  reqtype: "direct", direction: 1, msg: "URL belongs to a category in policy", method: "domain",
  categoryId: 26, categoryName: "Information Technology", crscore: 5, crlevel: "low", bytesIn: 0,
  eventtimeUnit: "s",
};

function buildFortigateWebfilter(input) {
  const f = { ...WEBFILTER_DEFAULTS, ...input };
  for (const k of ["at", "headerZone", "headerHost", "serial", "sessionId", "user", "src", "sport", "dst", "dhost", "path", "bytesOut"])
    if (f[k] === undefined || f[k] === null) throw new Error(`fortigate: missing ${k}`);
  const eventtime = f.eventtimeUnit === "ns" ? (BigInt(f.at) * 1000000n).toString() : String(Math.floor(f.at / 1000));
  const header = [0, "Fortinet", "Fortigate", f.version, f.signatureId, f.name, f.severity].map(escHeader).join("|");
  const ext = [
    ["deviceExternalId", f.serial], ["FTNTFGTlogid", f.logid], ["cat", f.cat], ["FTNTFGTsubtype", f.subtype],
    ["FTNTFGTeventtype", f.eventtype], ["FTNTFGTlevel", f.level], ["FTNTFGTvd", f.vdom], ["FTNTFGTeventtime", eventtime],
    ["FTNTFGTpolicyid", f.policyId], ["externalId", f.sessionId], ["suser", f.user], ["src", f.src], ["spt", f.sport],
    ["deviceInboundInterface", f.inInterface], ["FTNTFGTsrcintfrole", f.srcIntfRole], ["dst", f.dst], ["dpt", f.dport],
    ["deviceOutboundInterface", f.outInterface], ["FTNTFGTdstintfrole", f.dstIntfRole], ["proto", f.proto], ["app", f.appProto],
    ["dhost", f.dhost], ["FTNTFGTprofile", f.profile], ["act", f.act], ["FTNTFGTreqtype", f.reqtype], ["request", f.path],
    ["out", f.bytesOut], ["in", f.bytesIn], ["deviceDirection", f.direction], ["msg", f.msg], ["FTNTFGTmethod", f.method],
    ["FTNTFGTcat", f.categoryId], ["requestContext", f.categoryName], ["FTNTFGTcrscore", f.crscore], ["FTNTFGTcrlevel", f.crlevel],
  ].map(([k, v]) => `${k}=${escExt(v)}`).join(" ");
  return `${headerTime(f.at, f.headerZone)} ${f.headerHost} CEF: ${header}|${ext}`;
}

// World adapter: SimEvent(ai.visit at a FortiGate site) -> wire line.
function fromEvent(ev, ctx) {
  const { site, person, app, ip } = ctx;
  const fw = site.firewall;
  return buildFortigateWebfilter({
    at: ev.atMs, headerZone: fw.header_zone || site.timezone, headerHost: fw.name, serial: fw.serial,
    version: fw.version, vdom: fw.vdom, policyId: fw.policy_id, inInterface: fw.in_interface, outInterface: fw.out_interface,
    profile: fw.profile, sessionId: ev.sessionId, user: person.upn, src: ip, sport: ev.sport, dst: app.dst_ip,
    dhost: app.domain, path: ev.path || app.path, bytesOut: ev.bytesOut,
    categoryId: app.fortiguard?.category_id ?? 26, categoryName: app.fortiguard?.category_name || "Information Technology",
  });
}

// Generic FortiGate CEF record for NON-webfilter subtypes (IPS/anomaly, virus, VPN, traffic). Reuses the
// same header + escaping + live-time convention as buildFortigateWebfilter, but takes the extension fields
// as a data-driven ordered array so a new variant is a data edit (see api/sim/data/container-log-variety.json).
function buildFortigateCEF(i) {
  for (const k of ["at", "headerZone", "headerHost", "serial", "signatureId", "name", "severity", "ext"])
    if (i[k] === undefined || i[k] === null) throw new Error(`fortigate-cef: missing ${k}`);
  if (!Array.isArray(i.ext)) throw new Error("fortigate-cef: ext must be an array of [key,value]");
  const eventtime = i.eventtimeUnit === "ns" ? (BigInt(i.at) * 1000000n).toString() : String(Math.floor(i.at / 1000));
  const header = [0, "Fortinet", "Fortigate", i.version || "v6.0.3", i.signatureId, i.name, i.severity].map(escHeader).join("|");
  const ext = [["deviceExternalId", i.serial], ["FTNTFGTeventtime", eventtime], ...i.ext]
    .map(([k, v]) => `${k}=${escExt(v)}`).join(" ");
  return `${headerTime(i.at, i.headerZone)} ${i.headerHost} CEF: ${header}|${ext}`;
}

module.exports = { buildFortigateWebfilter, buildFortigateCEF, fromEvent, headerTime, escExt, escHeader, WEBFILTER_DEFAULTS };
