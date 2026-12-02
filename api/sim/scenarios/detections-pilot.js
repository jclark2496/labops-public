"use strict";
// Detections-first pilot pack (Nov 30, 2026 steering: detections before the 25-user build).
// Everything here runs with ONLY: VM 200 (TARGET1, enrolled) and its existing single user, the real Sophos
// Firewall (AI telemetry on), HTTP Ingest, and a future Sophos data collector VM.
//
// Each scenario declares a mechanism, the expected detection/case, a confidence level, and what it needs.
// Mechanisms:
//   vm-endpoint   a real, safe action the existing TARGET1 user runs on the VM -> Sophos Endpoint detection
//   firewall-ai   a real AI-app visit from TARGET1 through the real firewall -> AI Defense activity + detection
//   cef-syslog    a FortiGate CEF record sent to the collector (needs the collector VM)
//   pan-syslog    a Palo Alto JSON record sent to the collector (needs the collector VM)
//   http-ingest   a record sent through HTTP Ingest (+ a custom detection rule where noted)
//   cases-api     a Cases GraphQL step that links the detections above into one case
//
// Confidence: proven (seen on this tenant/VM), likely (seen in a peer tenant or standard product behaviour),
// unknown (untested here). The evidence tags map to files under /workspace/fusion-sim/src/outputs.
const { instant } = require("../engine/calendar");

// A benign MITRE-style command set, modelled on the Sophos "Endpoint" detections in the Clearstone export
// (Taegis Watchlist / Sophos Endpoint Watchlist). None of these are harmful; they are test strings and LOLBin
// patterns that Sophos flags behaviourally. They run as the existing interactive user, then clean up.
const EICAR = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";
const AMSI = "AMSI Test Sample: 7e72c3ce-861b-4339-8740-0ac1484c1386";

const PILOT = [
  // ----- Phase A: proven on TARGET1 today, zero new infrastructure -----
  {
    id: "web-filter-block", order: 10, phase: "A", mechanism: "vm-endpoint",
    title: "Endpoint web control block (phishing-and-fraud test URL)",
    confidence: "proven", evidence: ["VM200"],
    needs: "TARGET1 online with Sophos Endpoint web control on (default).",
    expect: { detection: "Mal/HTMLGen-A: URL activity blocked", central: "Event::Endpoint::WebFilteringBlocked", sensor: "ENDPOINT_SOPHOS", slaMin: 30 },
    action: { kind: "browse", url: "https://www.sophostest.com/web/phishing-and-fraud/index.html",
      note: "Sophos's own URL-filter test site. Loads a 403 block page; nothing is downloaded." },
  },
  {
    id: "ai-unsanctioned", order: 20, phase: "A", mechanism: "firewall-ai",
    title: "AI Defense activity + DET-010 unsanctioned AI service in use",
    confidence: "proven", evidence: ["VM200", "AI10"],
    needs: "Firewall AI telemetry on (it is). Visit an unsanctioned AI app from TARGET1.",
    apps: ["poe", "deepseek", "kimi"],
    expect: { rule: "DET-010", surface: "ai-activity", sensor: "FIREWALL", slaMin: 60,
      note: "Fires roughly hourly per app, not per visit." },
  },
  {
    id: "ai-first-seen", order: 30, phase: "A", mechanism: "firewall-ai",
    title: "DET-011 first-seen AI application for the tenant",
    confidence: "proven", evidence: ["VM200", "AI10"],
    needs: "Visit an AI app the tenant has never seen (pick one not in recent activity).",
    apps: ["character-ai"],
    expect: { rule: "DET-011", surface: "detection", expect: "new", slaMin: 60,
      note: "Fires once per app per tenant. Choose a genuinely new app each pilot pass." },
  },
  {
    id: "ai-high-risk", order: 40, phase: "A", mechanism: "firewall-ai",
    title: "DET-900 high-risk AI activity",
    confidence: "proven", evidence: ["VM200", "CS-AI"],
    needs: "Visit a high-risk-scored app (Midjourney, Poe, Kimi, Character.AI) from TARGET1.",
    apps: ["midjourney", "poe", "kimi", "character-ai"],
    expect: { rule: "DET-900", surface: "detection", slaMin: 60 },
  },
  {
    id: "eicar-av", order: 50, phase: "A", mechanism: "vm-endpoint",
    title: "Endpoint on-access antivirus: EICAR test file",
    confidence: "likely", evidence: ["CS-DET"],
    needs: "TARGET1 with Sophos Endpoint on-access scanning on (default).",
    expect: { detection: "EICAR-AV-Test / malware detected and cleaned", central: "Event::Endpoint::Threat::Detected", sensor: "ENDPOINT_SOPHOS", slaMin: 30 },
    action: { kind: "powershell", cleanup: true,
      command: "Set-Content -Path \"$env:TEMP\\eicar.com\" -Value '" + EICAR + "' -Encoding Ascii",
      note: "Writes the standard EICAR string to a temp file; on-access scan quarantines it. Benign by design." },
  },
  // ----- Phase B: still VM-only, less certain -----
  {
    id: "amsi", order: 60, phase: "B", mechanism: "vm-endpoint",
    title: "AMSI script-scanning detection (test string)",
    confidence: "likely", evidence: ["CS-DET"],
    needs: "TARGET1 with Sophos Endpoint AMSI integration on.",
    expect: { detection: "AMSI test sample detected", sensor: "ENDPOINT_SOPHOS", slaMin: 30 },
    action: { kind: "powershell", cleanup: false,
      command: "'" + AMSI + "' | Out-Null",
      note: "Microsoft's documented AMSI test string. Triggers script scanning; does nothing else." },
  },
  {
    id: "ps-hidden-encoded", order: 70, phase: "B", mechanism: "vm-endpoint",
    title: "Suspicious PowerShell: hidden encoded command (LOLBin)",
    confidence: "likely", evidence: ["CS-DET"],
    needs: "TARGET1; Sophos behavioural / Taegis watchlist coverage.",
    expect: { detection: "PowerShell Hidden Encoded Command", sensor: "ENDPOINT_SOPHOS", watchlist: "Taegis Watchlist", slaMin: 45 },
    action: { kind: "powershell", cleanup: false,
      command: "powershell.exe -nologo -noninteractive -windowstyle hidden -exec bypass -EncodedCommand VwByAGkAdABlAC0ASABvAHMAdAAgACcAbABhAGIAbwBwAHMALQB0AGUAcwB0ACcA",
      note: "Encoded payload is just Write-Host 'labops-test'. The flags (hidden/bypass/-enc) are what the watchlist matches." },
  },
  {
    id: "ps-streamreader", order: 80, phase: "B", mechanism: "vm-endpoint",
    title: "Suspicious PowerShell: remote StreamReader download pattern",
    confidence: "likely", evidence: ["CS-DET"],
    needs: "TARGET1; Taegis watchlist coverage. Uses a LabOps-controlled URL, not a live payload.",
    expect: { detection: "PowerShell StreamReader Command", sensor: "ENDPOINT_SOPHOS", watchlist: "Taegis Watchlist", slaMin: 45 },
    action: { kind: "powershell", cleanup: false,
      command: "powershell.exe -c \"$sr=New-Object IO.StreamReader([Net.HttpWebRequest]::Create('https://www.sophostest.com/web/general-business/index.html').GetResponse().GetResponseStream());$null=$sr.ReadToEnd();$sr.Close()\"",
      note: "Matches the StreamReader download signature; the URL is Sophos's benign test site." },
  },
  // ----- Phase C: needs the Sophos data collector VM (FortiGate + Palo Alto over syslog) -----
  {
    id: "gateway-av-cef", order: 90, phase: "C", mechanism: "cef-syslog",
    title: "Gateway antivirus block (FortiGate CEF)",
    confidence: "likely", evidence: ["SIX", "VAL"],
    needs: "Collector VM up; FortiGate integration added. Accepted previously via HTTP Ingest (gateway-antivirus).",
    expect: { detection: "VIRUS: File is infected.", watchlist: "Antivirus Watchlist", slaMin: 45 },
    emit: { emitter: "fortigate", app: "chatgpt", virus: true },
  },
  {
    id: "fw-ai-fortigate", order: 100, phase: "C", mechanism: "cef-syslog",
    title: "AI Defense activity from a FortiGate-reported visit",
    confidence: "likely", evidence: ["CS-AI"],
    needs: "Collector VM up; FortiGate integration. Clearstone has 316 FortiGate AI detections.",
    expect: { rule: "DET-010", surface: "ai-activity", sensor: "FORTIGATE_FW", slaMin: 60 },
    emit: { emitter: "fortigate", app: "perplexity" },
  },
  {
    id: "fw-ai-paloalto", order: 110, phase: "C", mechanism: "pan-syslog",
    title: "AI Defense activity from a Palo Alto-reported visit",
    confidence: "likely", evidence: ["CS-AI"],
    needs: "Collector VM up; PAN-OS integration. Clearstone has 493 Palo Alto AI detections.",
    expect: { rule: "DET-010", surface: "ai-activity", sensor: "PALOALTO_FIREWALL", slaMin: 60 },
    emit: { emitter: "paloalto", app: "midjourney" },
  },
  // ----- Phase D: correlate into a case -----
  {
    id: "pilot-case", order: 120, phase: "D", mechanism: "cases-api",
    title: "Create a case linking the pilot detections",
    confidence: "likely", evidence: ["FIND"],
    needs: "At least one detection from phase A/B exists. createCase is proven (F-10947); addEvidenceToCase links detections.",
    expect: { case: "LabOps pilot: TARGET1 endpoint and AI findings", links: ["web-filter-block", "eicar-av", "ai-high-risk"], slaMin: 15 },
  },
];

// Build SimEvents for the emittable scenarios (firewall-ai, cef/pan syslog, vm-endpoint actions). cases-api is a
// post-run step, surfaced in steps[], not an event. All actions are attributed to the single existing TARGET1 user.
function planPilot({ idx, day, nowMs = Infinity, user, which = null }) {
  const zone = idx.world.timezone;
  const device = idx.devices.get(user.device);
  const events = [], steps = [];
  let slot = instant(day, "09:05", zone);
  const step = m => { const t = slot; slot += m * 60000; return t; };
  for (const sc of PILOT) {
    if (which && !which.includes(sc.id)) continue;
    const base = { day, actor: user.id, device: device.id, site: device.site, scenario: sc.id, phase: sc.phase };
    if (sc.mechanism === "cases-api") { steps.push({ ...sc }); continue; }
    if (sc.mechanism === "vm-endpoint") {
      events.push({ ...base, atMs: step(6), kind: "pilot.vm-action", attrs: { action: sc.action, expect: sc.expect },
        route: { emitter: null, sink: "vm-action", observedBy: ["sophos-endpoint"] } });
    } else if (sc.mechanism === "firewall-ai") {
      for (const app of sc.apps) events.push({ ...base, atMs: step(4), kind: "ai.visit", attrs: { app, pilot: sc.id },
        route: { emitter: null, sink: "launcher", observedBy: ["sophos-firewall-real", "sophos-endpoint"] } });
    } else if (sc.mechanism === "cef-syslog" || sc.mechanism === "pan-syslog") {
      // These represent OTHER firewalls feeding the collector, not TARGET1. Attribute each to the matching
      // firewall site so the emitter renders correct device fields; the acting user stays the pilot user.
      const fwSite = sc.emit.emitter === "fortigate" ? "branch-austin" : "remote";
      events.push({ ...base, site: idx.sites.has(fwSite) ? fwSite : device.site, atMs: step(4), kind: "ai.visit",
        attrs: { app: sc.emit.app, pilot: sc.id, virus: !!sc.emit.virus }, route: { emitter: sc.emit.emitter, sink: "syslog" } });
    }
  }
  for (const ev of events) {
    ev.id = "pilot:" + idx.world.id + ":" + day + ":" + ev.scenario + ":" + (ev.attrs.app || "act") + ":" + ev.atMs;
    ev.at = new Date(ev.atMs).toISOString();
  }
  events.sort((a, b) => a.atMs - b.atMs);
  const expectations = [];
  for (const ev of events) {
    if (ev.atMs > nowMs) continue;
    const sc = PILOT.find(s => s.id === ev.scenario), e = sc.expect;
    expectations.push({ eventId: ev.id, scenario: sc.id, surface: e.surface || (e.detection ? "detection" : "ai-activity"),
      rule: e.rule || null, slaMin: e.slaMin || 60, confidence: sc.confidence, expect: e.expect || "present" });
  }
  return { events, expectations, steps };
}

module.exports = { PILOT, planPilot, EICAR, AMSI };
