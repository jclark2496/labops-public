"use strict";
// Sophos Firewall (SFOS) content-filtering record, ported from nginx/html/ai-event.js buildFirewallEvent()
// (proven: AI Defense Activity + DET-010/011/900 for 9+ apps). Fixes: con_id comes from the event id instead of
// the clock second, destination IP and source port vary per app/session, header host comes from the world.
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function buildSfosWeb(i) {
  for (const k of ["at", "deviceName", "serial", "user", "src", "sport", "dst", "domain", "path", "app", "conId"])
    if (i[k] === undefined || i[k] === null) throw new Error(`sfos: missing ${k}`);
  const d = new Date(i.at), ts = d.toISOString().replace(/\.\d{3}Z$/, "Z");
  const syslogTime = `${MONTHS[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2, " ")} ${ts.slice(11, 19)}`;
  return [
    `${syslogTime} ${i.gateway || "192.0.2.1"} device_name="${i.deviceName}" timestamp="${ts.replace("Z", "+0000")}"`,
    `device_model="SFVUNL" device_serial_id="${i.serial}" log_id="050901616001"`,
    `log_type="Content Filtering" log_component="HTTP" log_subtype="Allowed" log_version=1 severity="Information"`,
    `fw_rule_id=7 fw_rule_name="${i.ruleName || "Internet access"}" fw_rule_section="Local rule" web_policy_id=1`,
    `user_name="${i.user}" user_group="${i.userGroup || "Domain Users"}" http_category="${i.category || "Information Technology"}" http_category_type="Acceptable"`,
    `app_name="${i.app}" url="https://${i.domain}${i.path}" http_referer=""`,
    `src_ip="${i.src}" dst_ip="${i.dst}" protocol="TCP" src_port=${i.sport} dst_port=443`,
    `bytes_sent=${i.bytesOut || 426} bytes_received=${i.bytesIn || 1840} domain="${i.domain}" http_status="200" content_type="text/html; charset=utf-8"`,
    `http_user_agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"`,
    `con_id=${i.conId} activity_name="AI application access" used_quota=0 app_is_cloud="TRUE"`,
    `src_zone_type="LAN" src_zone="LAN" dst_zone_type="WAN" dst_zone="WAN"`,
  ].join(" ");
}
function fromEvent(ev, ctx) {
  const { site, person, app, ip } = ctx;
  return buildSfosWeb({ at: ev.atMs, deviceName: site.firewall.name, serial: site.firewall.serial, user: person.upn, src: ip,
    sport: ev.sport, dst: app.dst_ip, domain: app.domain, path: ev.path || app.path, app: app.name, conId: ev.sessionId,
    userGroup: person.department, bytesOut: ev.bytesOut });
}
module.exports = { buildSfosWeb, fromEvent };
