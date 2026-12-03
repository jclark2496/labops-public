"use strict";
// Palo Alto THREAT/url record as one-line JSON (Cortex Data Lake field names), exactly the field set and order
// of the peer sample in fixtures/paloalto-threat-url-samples.ndjson (91 fields). SequenceNo exceeds 2^53, so
// numbers are serialized from strings/BigInt by a custom writer instead of JSON.stringify.
const FIELDS = [
  "TimeReceived", "DeviceSN", "LogType", "Subtype", "ConfigVersion", "TimeGenerated", "SourceAddress", "DestinationAddress",
  "NATSource", "NATDestination", "Rule", "SourceUser", "DestinationUser", "Application", "VirtualLocation", "FromZone", "ToZone",
  "InboundInterface", "OutboundInterface", "LogSetting", "SessionID", "RepeatCount", "SourcePort", "DestinationPort",
  "NATSourcePort", "NATDestinationPort", "Protocol", "Action", "URL", "URLCategory", "VendorSeverity", "DirectionOfAttack",
  "SequenceNo", "SourceLocation", "DestinationLocation", "ContentType", "PacketID", "URLCounter", "UserAgent", "X-Forwarded-For",
  "Referer", "DGHierarchyLevel1", "DGHierarchyLevel2", "DGHierarchyLevel3", "DGHierarchyLevel4", "VirtualSystemName", "DeviceName",
  "SourceUUID", "DestinationUUID", "HTTPMethod", "IMSI", "IMEI", "ParentSessionID", "ParentStarttime", "Tunnel", "InlineMLVerdict",
  "ContentVersion", "SigFlags", "HTTPHeaders", "URLCategoryList", "RuleUUID", "HTTP2Connection", "DynamicUserGroupName",
  "X-Forwarded-ForIP", "SourceDeviceCategory", "SourceDeviceProfile", "SourceDeviceModel", "SourceDeviceVendor",
  "SourceDeviceOSFamily", "SourceDeviceOSVersion", "SourceDeviceHost", "SourceDeviceMac", "DestinationDeviceCategory",
  "DestinationDeviceProfile", "DestinationDeviceModel", "DestinationDeviceVendor", "DestinationDeviceOSFamily",
  "DestinationDeviceOSVersion", "DestinationDeviceHost", "DestinationDeviceMac", "ContainerID", "ContainerNameSpace",
  "ContainerName", "SourceEDL", "DestinationEDL", "HostID", "EndpointSerialNumber", "SourceDynamicAddressGroup",
  "DestinationDynamicAddressGroup", "TimeGeneratedHighResolution", "NSSAINetworkSliceType",
];
const NUMERIC = new Set(["SessionID", "RepeatCount", "SourcePort", "DestinationPort", "NATSourcePort", "NATDestinationPort",
  "SequenceNo", "PacketID", "URLCounter", "DGHierarchyLevel1", "DGHierarchyLevel2", "DGHierarchyLevel3", "DGHierarchyLevel4",
  "IMSI", "ParentSessionID", "SigFlags", "HTTP2Connection"]);
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";

// "2026-09-02T19:42:10.000000Z" (microseconds, as Cortex writes them).
function micros(ms) { return new Date(Math.floor(ms)).toISOString().replace(/\.(\d{3})Z$/, ".$1000Z"); }
function secondFloor(ms) { return Math.floor(ms / 1000) * 1000; }

function writeJson(record) {
  return "{" + FIELDS.map(k => {
    const v = record[k];
    let out;
    if (v === null || v === undefined) out = "null";
    else if (NUMERIC.has(k)) {
      const s = typeof v === "bigint" ? v.toString() : String(v);
      if (!/^-?\d+$/.test(s)) throw new Error(`paloalto: ${k} must be an integer`);
      out = s;
    } else out = JSON.stringify(String(v));
    return JSON.stringify(k) + ":" + out;
  }).join(",") + "}";
}

function buildPanThreatUrl(i) {
  for (const k of ["at", "receivedLagMs", "src", "dst", "user", "sessionId", "sport", "url", "urlCategory", "sequenceNo", "ruleUuid"])
    if (i[k] === undefined || i[k] === null) throw new Error(`paloalto: missing ${k}`);
  const gen = secondFloor(i.at);
  const rec = {
    TimeReceived: micros(secondFloor(gen + i.receivedLagMs)), DeviceSN: i.serial ?? "no-serial", LogType: "THREAT", Subtype: "url",
    ConfigVersion: i.configVersion ?? "10.2", TimeGenerated: micros(gen), SourceAddress: i.src, DestinationAddress: i.dst,
    NATSource: "", NATDestination: "", Rule: i.rule ?? "outbound-web-access", SourceUser: i.user, DestinationUser: null,
    Application: i.application ?? "ssl", VirtualLocation: i.vsys ?? "vsys1", FromZone: i.fromZone ?? "trust", ToZone: i.toZone ?? "inter-fw",
    InboundInterface: i.inInterface ?? "tunnel.1", OutboundInterface: i.outInterface ?? "tunnel.2001", LogSetting: i.logSetting ?? "CortexDataLake",
    SessionID: i.sessionId, RepeatCount: 1, SourcePort: i.sport, DestinationPort: i.dport ?? 443, NATSourcePort: 0, NATDestinationPort: 0,
    Protocol: "tcp", Action: i.action ?? "alert", URL: i.url, URLCategory: i.urlCategory, VendorSeverity: "Informational",
    DirectionOfAttack: "clienttoserver", SequenceNo: i.sequenceNo, SourceLocation: i.sourceLocation ?? "10.0.0.0-10.255.255.255",
    DestinationLocation: i.destinationLocation ?? "US", ContentType: "text/html; charset=UTF-8", PacketID: 0, URLCounter: 0,
    UserAgent: i.userAgent ?? UA, "X-Forwarded-For": i.src, Referer: null, DGHierarchyLevel1: 10001, DGHierarchyLevel2: 10002,
    DGHierarchyLevel3: 10003, DGHierarchyLevel4: 10004, VirtualSystemName: "", DeviceName: i.deviceName ?? "GPcloudservice",
    SourceUUID: null, DestinationUUID: null, HTTPMethod: i.method ?? "GET", IMSI: 0, IMEI: null, ParentSessionID: 0,
    ParentStarttime: "1970-01-01T00:00:00.000000Z", Tunnel: "N/A", InlineMLVerdict: "unknown", ContentVersion: "0", SigFlags: 0,
    HTTPHeaders: null, URLCategoryList: i.urlCategoryList ?? `${i.urlCategory},low-risk`, RuleUUID: i.ruleUuid, HTTP2Connection: 0,
    DynamicUserGroupName: null, "X-Forwarded-ForIP": i.src, TimeGeneratedHighResolution: micros(i.at), NSSAINetworkSliceType: null,
  };
  return writeJson(rec);
}

function fromEvent(ev, ctx) {
  const { site, person, app, ip, uuid } = ctx;
  const fw = site.firewall;
  return buildPanThreatUrl({
    at: ev.atMs, receivedLagMs: ev.receivedLagMs, serial: fw.serial, configVersion: fw.config_version, src: ip, dst: app.dst_ip,
    user: person.upn, rule: fw.rule, vsys: fw.vsys, fromZone: fw.from_zone, toZone: fw.to_zone, inInterface: fw.in_interface,
    outInterface: fw.out_interface, logSetting: fw.log_setting, sessionId: ev.sessionId, sport: ev.sport,
    url: app.domain + (ev.path || app.path), urlCategory: app.pan?.url_category || "computer-and-internet-info",
    sequenceNo: ev.sequenceNo, deviceName: fw.name, ruleUuid: uuid(fw.rule_uuid_seed || fw.rule),
  });
}
module.exports = { buildPanThreatUrl, fromEvent, writeJson, micros, FIELDS };
