"use strict";
// Emitter registry: which wire format and delivery path each source uses, and which Fusion parser it needs.
const registry = {
  sfos: { mod: require("./sfos"), wire: "text", sink: "http-ingest", contentType: "text/plain", fusion: "HTTP (Sophos SFOS)", proven: true },
  fortigate: { mod: require("./fortigate-cef"), wire: "text", sink: "syslog", fusion: "Fortinet FortiGate integration on the data collector", proven: false },
  paloalto: { mod: require("./paloalto-json"), wire: "text", sink: "syslog", fusion: "Palo Alto PAN-OS integration on the data collector", proven: false },
  entra: { mod: require("./entra-signin"), wire: "json", sink: "http-ingest", contentType: "application/json", fusion: "Authentication via scoped Entra parser", proven: true },
  m365: { mod: require("./m365-audit"), wire: "json", sink: "http-ingest", contentType: "application/json", fusion: "Cloud Audit", proven: true },
};
const vendorEmitter = { "sophos-sfos": "sfos", fortigate: "fortigate", paloalto: "paloalto" };
module.exports = { registry, vendorEmitter };
