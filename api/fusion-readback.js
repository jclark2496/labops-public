"use strict";
// Simulations IA v2, phase 3: "Result in Fusion" per sim. Pure logic only (no I/O):
//   - lastActivityBySim: when each sim was last run on a VM or sent as logs, from the local run history.
//   - matchSim: compares the Sophos detections Fusion returned (read-only detection search) with the
//     keywords that stand for the sim's expected detection.
// The caller does the one read-only Sophos query; nothing here writes anywhere.

// Keywords (lower-case substrings of a Fusion detection title) that stand for each sim's expected
// detection. Groups are ANDed: every group must match, and within a group any keyword matches.
// Sims without an entry fall back to distinctive words from their expectedDetection text.
const FUSION_MATCH = {
  // Endpoint (Detection Pack on a Windows VM)
  "web-filter-block": [["mal/htmlgen"]],
  "eicar-av": [["eicar"]],
  "amsi": [["amsi", "amsi/eicar"]],
  "ps-hidden-encoded": [["powershell"], ["hidden", "encoded"]],
  "ps-streamreader": [["streamreader"]],
  "cred-dump-signature": [["mimikatz", "credential dump"]],
  "cred-lsass-dump": [["lsass", "credential theft", "minidump", "comsvcs", "procdump", "creds_", "rundll32"]],
  "lm-recon": [["discovery", "reconnaissance", "recon", "net group", "net user", "net.exe", "whoami", "arp", "infograb"]],
  "lm-remote-service": [["service creation", "service deleted", "sc.exe", "psexec", "wmi", "lateral"]],
  "ransom-canary": [["cryptoguard", "ransomware", "ransom", "mass file", "impact_6a", "t1486"]],
  "ransom-vss-delete": [["shadow cop", "vssadmin", "inhibit recovery"]],
  "exfil-collect": [["collection", "bulk access"]],
  "exfil-stage": [["staged", "staging", "archive", "extracting archive"]],
  "exfil-cloud-web": [["file-sharing", "file sharing", "cloud storage", "online storage"]],
  // AI Defense
  "ai-apps": [["ai defense", "generative ai", "unsanctioned", "ai app", "high-risk ai", "ai service first seen"]],
  "exfil-ai-web": [["generative ai", "generative-ai", "ai defense", "unsanctioned ai", "high-risk ai"]],
  "ai-single-event": [["ai defense", "chatgpt", "generative ai"]],
  // Firewall logs
  "fw-port-scan": [["port scan", "portscan", "reconnaissance", "scan"]],
  "fw-c2-beacon-fgt": [["command-and-control", "command and control", "c2", "c&c", "malicious domain"]],
  "fw-c2-beacon-pan": [["command-and-control", "command and control", "c2", "c&c"]],
  "fw-malware-download": [["gateway antivirus", "malware", "malicious file"]],
  "fw-vpn-bruteforce": [["vpn"], ["brute", "failed"]],
  "fw-data-exfil": [["exfiltration", "large outbound", "data transfer"]],
  "fw-dns-tunnel": [["dns"], ["tunnel"]],
  "fw-lateral-smb": [["smb", "east-west", "lateral"]],
  "fw-rdp-bruteforce": [["rdp"], ["brute", "blocked"]],
  "fw-pan-malware-url": [["malware url", "malicious url", "threat"]],
  // XDR
  "m365-mass-download": [["download"], ["mass", "bulk", "large number"]],
  "m365-onedrive-share-anon": [["anonymous"], ["sharing", "link"]],
  // ITDR
  "m365-impossible-travel": [["impossible travel", "impossible-travel"]],
  "m365-mfa-fatigue": [["mfa fatigue", "mfa", "push"]],
  "m365-oauth-consent": [["consent"], ["oauth", "application"]],
  "m365-mailbox-login-fail": [["password spray", "brute", "failed"], ["mailbox", "sign-in", "login", "authentication"]],
  // Email & cloud
  "m365-forwarding-rule": [["forward", "inbox rule"], ["rule", "inbox"]],
  "m365-teams-external": [["teams"], ["external"]],
  "genai-m365-copilot-m365app": [["copilot"]],
  "genai-m365-copilot-teams": [["copilot"], ["teams"]],
  "genai-m365-copilot-word": [["copilot"], ["word"]],
  "genai-m365-copilot-excel": [["copilot"], ["excel"]],
  "genai-m365-purview-dlp": [["dlp", "purview"], ["ai", "generative", "copilot"]],
};

// Short keywords that must match a whole word in the title ("c2" should not match "ec2...").
const WHOLE_WORD = new Set(["c2", "c&c", "poe", "grok", "ai", "smb", "rdp", "vpn", "dns", "mfa", "wmi", "dlp", "arp"]);
const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function keywordIn(title, k) {
  if (!WHOLE_WORD.has(k)) return title.includes(k);
  return new RegExp("(^|[^a-z0-9])" + escRe(k) + "($|[^a-z0-9])").test(title);
}

const GENAI_APPS = ["chatgpt", "claude", "gemini", "copilot", "perplexity", "deepseek", "grok", "poe", "firefly", "eleven", "github", "midjourney", "notion", "openclaw"];

// GenAI log variants: genai-<vendor>-<kind>-<app>. Match the app plus the kind of activity.
function genaiMatch(id) {
  const m = /^genai-/.test(id) ? id : null;
  if (!m) return null;
  const app = GENAI_APPS.find(a => id.endsWith("-" + a));
  const groups = [];
  if (app) groups.push([app === "copilot" ? "copilot" : app]);
  if (/upload/.test(id)) groups.push(["upload", "outbound", "exfiltration", "large"]);
  else if (/entra-signin/.test(id)) groups.push(["sign-in", "signin", "authentication", "login"]);
  else if (/m365-consent/.test(id)) groups.push(["consent"]);
  else if (/purview-dlp/.test(id)) groups.push(["dlp", "purview"]);
  else groups.push(["generative", "ai defense", "genai", "ai"]);
  return groups.length ? groups : null;
}

const STOP = new Set(["a", "an", "the", "of", "to", "in", "on", "for", "from", "and", "or", "with", "by", "at", "within",
  "minutes", "one", "each", "activity", "detection", "detected", "possible", "attempt", "category", "web", "control"]);
function fallbackMatch(expected) {
  const words = String(expected || "").toLowerCase().replace(/[()/,:;]/g, " ").split(/\s+/)
    .filter(w => w.length >= 4 && !STOP.has(w));
  return words.length ? [words.slice(0, 4)] : [];
}

function matchGroupsFor(sim) {
  return FUSION_MATCH[sim.id] || genaiMatch(sim.id) || fallbackMatch(sim.expectedDetection);
}

function titleMatches(title, groups) {
  const t = String(title || "").toLowerCase();
  if (!groups.length) return false;
  return groups.every(g => g.some(k => keywordIn(t, k)));
}

const OK_VM = new Set(["ran", "detected", "done", "done-with-failures"]);
// A VM result that ended in "error" because the guest connection dropped mid-run. When Sophos blocks a sim it
// often kills the script's PowerShell, which the runner sees as a lost transport, so the sim did run.
const transportLost = x => x && x.status === "error" && x.diagnostic === "guest-transport";
const vmRan = x => OK_VM.has(x.status) || transportLost(x);
const OK_LOG = new Set(["accepted", "uncertain"]);

// Map sim id -> { at, how: "vm"|"logs"|"single", target } for the most recent time it was run or sent.
function lastActivityBySim(runs, { aiRun = null, chainStepSim = () => null } = {}) {
  const out = new Map();
  const put = (id, at, how, target, lost = false) => {
    if (!id || !Number.isFinite(at)) return;
    const prev = out.get(id);
    if (!prev || prev.at < at) out.set(id, { at, how, target: target || null, ...(lost ? { transportLost: true } : {}) });
  };
  for (const r of runs || []) {
    const at = Number(r.endedAt || r.startedAt || r.at);
    if (r.kind === "populate-fusion") {
      for (const x of r.results || []) if (OK_LOG.has(x.status)) put(x.id, at, "logs");
    } else if (r.kind === "chain") {
      for (const s of r.steps || []) if (s.status === "ran" && s.scenario) put(s.scenario, Number(s.at) || at, "vm", r.vmid);
      for (const s of r.logSteps || []) {
        const id = s.logVariant || chainStepSim(r.chainId, s.stepId);
        if (OK_LOG.has(s.status) || s.status === "sent" || s.status === "ran") put(id, Number(s.at) || at, "logs");
      }
    } else if (r.kind === "vm-run" || (!r.kind && Array.isArray(r.results))) {
      for (const x of r.results || []) if (x.scenario && vmRan(x)) put(x.scenario, at, "vm", x.vmid, transportLost(x));
      if (!(r.results || []).length) for (const id of r.scenarios || []) if (OK_VM.has(r.status)) put(id, at, "vm");
    }
  }
  if (aiRun && ["accepted", "uncertain"].includes(aiRun.status)) {
    const at = Date.parse(aiRun.sentAt || aiRun.timestamp || aiRun.createdAt || "");
    put("ai-single-event", at, "single");
  }
  return out;
}

const BEFORE_MS = 5 * 60000;        // allow small clock skew before the run
const DEFAULT_WINDOW_MIN = 60;
const AI_WINDOW_MIN = 90;           // AI Defense findings arrive in hourly batches
const MATCH_LIMIT = 25;

// Process / command-line / path markers that a sim leaves in a detection's entities or title. These are
// what the Detection Pack actually runs (see detect-pack/LabOpsDetect/scenarios), so a detection whose title
// we never predicted is still credited to the right sim. "labopsdetect" marks any pack activity.
const SIGNATURES = {
  "web-filter-block": ["sophostest.com/web/phishing"],
  "eicar-av": ["eicar"],
  "amsi": ["amsi", "amsi/eicar"],
  "ps-hidden-encoded": ["-encodedcommand", "hidden encoded"],
  "ps-streamreader": ["streamreader"],
  "lm-recon": ["net.exe", "net1.exe", "whoami", "arp.exe", "arp -a", "address resolution", "nltest", "net group", "net user"],
  "cred-dump-signature": ["mimikatz", "sekurlsa"],
  "cred-lsass-dump": ["comsvcs", "minidump", "rundll32", "loads dll from suspicious"],
  "lm-remote-service": ["labopstestsvc", "sc.exe"],
  "ransom-vss-delete": ["vssadmin", "shadowcopy", "shadow copy"],
  "ransom-canary": ["ransom-canary", "labopsdetect-ransom-canary", "labopslock", "impact_6a"],
  "exfil-collect": ["exfil-lab\\docs", "confidential-customers", "findstr"],
  "exfil-stage": ["exfil-lab\\staged", "compress-archive", "certutil", "labops-stage", "tar.exe"],
  "exfil-cloud-web": ["wetransfer.com", "file.io"],
  "exfil-ai-web": ["chatgpt.com", "claude.ai", "gemini.google.com", "copilot.microsoft.com"],
};
const PACK_MARKER = "labopsdetect";
const ENDPOINT_SENSORS = new Set(["ENDPOINT_SOPHOS", "ENDPOINT_TAEGIS", "ENDPOINT"]);
const lc = v => String(v || "").toLowerCase();

// Every time each sim ran or was sent (not only the latest), so a chain re-run does not hide the single-sim run.
function activityTimeline(runs, { aiRun = null, chainStepSim = () => null } = {}) {
  const out = [];
  const put = (sim, at, how, target, ref) => { if (sim && Number.isFinite(at)) out.push({ sim, at, how, target: target ?? null, ref: ref || null }); };
  for (const r of runs || []) {
    const at = Number(r.endedAt || r.startedAt || r.at);
    const start = Number(r.startedAt || r.at || r.endedAt);
    if (r.kind === "populate-fusion") {
      for (const x of r.results || []) if (OK_LOG.has(x.status)) put(x.id, start, "logs", null, r.id);
    } else if (r.kind === "chain") {
      for (const s of r.steps || []) if (s.status === "ran" && s.scenario) put(s.scenario, Number(s.at) || at, "vm", r.vmid, r.chainId);
      for (const s of r.logSteps || []) {
        const id = s.logVariant || chainStepSim(r.chainId, s.stepId);
        if (OK_LOG.has(s.status) || s.status === "sent" || s.status === "ran") put(id, Number(s.at) || at, "logs", null, r.chainId);
      }
    } else if (r.kind === "vm-run" || (!r.kind && Array.isArray(r.results))) {
      for (const x of r.results || []) if (x.scenario && vmRan(x)) put(x.scenario, start, "vm", x.vmid, r.id);
      if (!(r.results || []).length) for (const id of r.scenarios || []) if (OK_VM.has(r.status)) put(id, start, "vm", null, r.id);
    }
  }
  if (aiRun && ["accepted", "uncertain"].includes(aiRun.status)) {
    put("ai-single-event", Date.parse(aiRun.sentAt || aiRun.timestamp || aiRun.createdAt || ""), "single");
  }
  return out.sort((a, b) => a.at - b.at);
}

function windowMinFor(sim) {
  if (!sim) return DEFAULT_WINDOW_MIN;
  if (/^(ai-|genai-)|exfil-ai-web/.test(sim.id) || sim.product === "ai-defense") return Math.max(AI_WINDOW_MIN, Number(sim.slaMin) || 0);
  return Number(sim.slaMin) > 0 ? Math.max(Number(sim.slaMin), 30) : DEFAULT_WINDOW_MIN;
}

function haystack(d) {
  return lc([d.title, ...(d.entities || []), d.detector].join(" \n "));
}
function isEndpoint(d) {
  if (Array.isArray(d.sensors) && d.sensors.length) return d.sensors.some(s => ENDPOINT_SENSORS.has(String(s).toUpperCase()));
  return Boolean(d.host);
}

// Attribute each detection to the sim run that most likely caused it, or to a real (non-lab) device.
// labHosts: hostnames of LabOps targets as Fusion shows them (e.g. TARGET1, managed-endpoint).
// labIps: their LAN addresses (firewall findings carry only the source IP).
// Which log sims a non-endpoint sensor can come from (Fusion sensor type -> sim id prefix).
const SENSOR_SIMS = [
  [/MICROSOFT_OFFICE|AZURE|ENTRA/, /^(m365-|genai-m365-|genai-entra-)/],
  [/SFOS|SOPHOS_FIREWALL/, /^(genai-sfos-|fw-.*sfos|ai-)/],
  [/FORTIGATE/, /^(genai-fgt-|fw-.*fgt|fw-(port-scan|malware-download|vpn-bruteforce|dns-tunnel|lateral-smb|rdp-bruteforce|data-exfil))/],
  [/PALOALTO/, /^(genai-pan-|fw-.*pan)/],
];
function sensorFits(d, simId) {
  const sensors = (d.sensors || []).map(x => String(x).toUpperCase());
  return SENSOR_SIMS.some(([sre, ire]) => sensors.some(x => sre.test(x)) && ire.test(simId));
}

function attributeDetections({ detections, timeline, sims, labHosts = [], labIps = [], signatures = {} }) {
  const simById = new Map((sims || []).map(s => [s.id, s]));
  const hosts = new Set(labHosts.map(lc).filter(Boolean));
  const ips = labIps.map(String).filter(Boolean);
  // Learn the lab hosts' LAN addresses from their own endpoint detections, so firewall findings that only carry
  // a source IP (AI Defense via the firewall) are recognised as lab traffic too.
  for (const d of detections || []) {
    if (!d.host || !hosts.has(lc(d.host))) continue;
    for (const e of d.entities || []) {
      const m = /^(?:sourceIpAddress|ipAddress|sourceIp|localIpAddress):((?:\d{1,3}\.){3}\d{1,3})$/.exec(String(e));
      if (m && !ips.includes(m[1])) ips.push(m[1]);
    }
  }
  return (detections || []).map(d => {
    const t = Date.parse(d.createdAt || "");
    const hay = haystack(d);
    const host = lc(d.host);
    const labByHost = host && hosts.has(host);
    const labByIp = ips.some(ip => hay.includes(lc(ip)) || lc(d.sourceIp) === lc(ip));
    const packMarked = hay.includes(PACK_MARKER);
    const endpoint = isEndpoint(d);
    const lab = labByHost || labByIp || packMarked;
    const candidates = Number.isFinite(t) ? (timeline || []).filter(a => t >= a.at - 2 * 60000 && t <= a.at + windowMinFor(simById.get(a.sim)) * 60000) : [];
    let best = null;
    for (const a of candidates) {
      const sim = simById.get(a.sim) || { id: a.sim };
      let score = 0; const why = [];
      if (titleMatches(d.title, matchGroupsFor(sim))) { score += 5; why.push("title"); }
      if ([...(SIGNATURES[a.sim] || []), ...(signatures[a.sim] || [])].some(k => hay.includes(lc(k)))) { score += 5; why.push("process"); }
      if (Array.isArray(sim.mitre) && sim.mitre.length && (d.mitre || []).some(m => sim.mitre.some(x => String(m).startsWith(String(x).split(".")[0])))) { score += 1; why.push("mitre"); }
      if (a.how === "vm" && lab && endpoint) { score += 2; why.push("host"); }
      if (a.how === "vm" && labByIp && !endpoint) { score += 2; why.push("host-ip"); }
      if (a.how !== "vm" && !endpoint && !lab) { score += 1; why.push("log-sensor"); if (sensorFits(d, a.sim)) { score += 2; why.push("sensor"); } }
      if (a.how === "vm" && !lab && endpoint && host) score -= 10;   // a real device's endpoint detection is never a VM sim
      if (a.how !== "vm" && endpoint) score -= 10;                     // log sends never produce endpoint-sensor detections
      if (score <= 0) continue;
      const dist = t - a.at;
      if (!best || score > best.score || (score === best.score && Math.abs(dist) < Math.abs(best.dist))) best = { a, score, why, dist };
    }
    // A lab-host detection with no keyword or process match goes to the closest earlier VM run (time only).
    if (!best && lab && endpoint) {
      const prior = candidates.filter(a => a.how === "vm" && a.at <= t).sort((x, y) => y.at - x.at)[0];
      if (prior) best = { a: prior, score: 0, why: ["time"], dist: t - prior.at };
    }
    const base = { id: d.id || null, title: d.title || "", createdAt: d.createdAt || null, host: d.host || null,
      detector: d.detector || null, severity: d.severity ?? null, threatScore: d.threatScore ?? null,
      caseIds: d.caseIds || [], occurrences: d.occurrences ?? null, lastEventAt: d.lastEventAt || null, mitre: d.mitre || [] };
    if (best) return { ...base, group: "lab", sim: best.a.sim, how: best.a.how, runRef: best.a.ref,
      confidence: best.why.includes("process") || best.why.includes("title") ? "high" : best.score > 0 ? "medium" : "low", reason: best.why };
    if (lab) return { ...base, group: "lab-unattributed", sim: null };
    return { ...base, group: endpoint && d.host ? "other-device" : "unattributed", sim: null };
  });
}

// sims: [{ id, product, name, expectedDetection, slaMin, mitre?, trafficOnly? }]
// detections: from sophos.detectionSearch
function buildReadback({ sims, runs, detections, checkedAt, window = null, aiRun = null, chainStepSim, nowMs = Date.now(), labHosts = [], labIps = [], signatures = {}, aiDefense = null }) {
  const last = lastActivityBySim(runs, { aiRun, chainStepSim });
  const timeline = activityTimeline(runs, { aiRun, chainStepSim });
  const attributed = window ? attributeDetections({ detections, timeline, sims, labHosts, labIps, signatures }) : [];
  const bySim = new Map();
  for (const a of attributed) if (a.sim) { if (!bySim.has(a.sim)) bySim.set(a.sim, []); bySim.get(a.sim).push(a); }
  const items = sims.map(sim => {
    const groups = matchGroupsFor(sim);
    const act = last.get(sim.id) || null;
    const base = { id: sim.id, product: sim.product || null, expectedDetection: sim.expectedDetection || null,
      lastRunAt: act ? new Date(act.at).toISOString() : null, lastRunKind: act ? act.how : null, target: act ? act.target : null,
      runs: timeline.filter(x => x.sim === sim.id).length };
    if (!act) return { ...base, result: "not-run", matches: [] };
    if (!window) return { ...base, result: "unavailable", matches: [] };
    const windowMin = windowMinFor(sim);
    const to = act.at + windowMin * 60000;
    const credited = bySim.get(sim.id) || [];
    // Back-compat: a title match inside the latest run's window still counts even without host data.
    const legacy = (detections || []).filter(d => {
      const t = Date.parse(d.createdAt || "");
      if (Number.isFinite(t) && (t < act.at - BEFORE_MS || t > to)) return false;
      return titleMatches(d.title, groups) && !credited.some(c => c.id && c.id === d.id) &&
        !attributed.some(x => x.id && x.id === d.id && x.sim && x.sim !== sim.id);
    }).map(d => ({ id: d.id || null, title: d.title || "", createdAt: d.createdAt || null, host: d.host || null, reason: ["title"] }));
    const hits = [...credited.map(c => ({ id: c.id, title: c.title, createdAt: c.createdAt, host: c.host, reason: c.reason,
      confidence: c.confidence, how: c.how, caseIds: c.caseIds, threatScore: c.threatScore, occurrences: c.occurrences })), ...legacy];
    // The run "errored" only because Sophos stopped the script mid-run: with a matching detection that is a
    // successful block, so say "ran, blocked" rather than error.
    const blocked = act.transportLost ? (hits.length ? { runStatus: "ran-blocked" } : { runStatus: "transport-lost" }) : {};
    if (hits.length) return { ...base, ...blocked, result: "detected", matchCount: hits.length, matches: hits.slice(0, MATCH_LIMIT),
      inCase: hits.some(h => (h.caseIds || []).length) };
    // Traffic-only sims (for example exfil-cloud-web) have no expected Fusion detection.
    if (sim.trafficOnly) return { ...base, ...blocked, result: "traffic-only", matches: [] };
    if (nowMs < to) return { ...base, ...blocked, result: "waiting", matches: [], checkUntil: new Date(to).toISOString() };
    return { ...base, ...blocked, result: "not-seen", matches: [] };
  });
  const summary = {};
  for (const i of items) summary[i.result] = (summary[i.result] || 0) + 1;
  const otherDevices = {};
  for (const a of attributed) if (a.group === "other-device") otherDevices[a.host] = (otherDevices[a.host] || 0) + 1;
  const attribution = window ? {
    total: attributed.length,
    lab: attributed.filter(a => a.group === "lab").length,
    labUnattributed: attributed.filter(a => a.group === "lab-unattributed").length,
    otherDevices, unattributed: attributed.filter(a => a.group === "unattributed").length,
    inCase: attributed.filter(a => (a.caseIds || []).length).length,
  } : null;
  const aiReceipt = aiDefense && aiDefense.queried ? { runId: aiDefense.runId, sentAt: aiDefense.sentAt, summary: aiDefense.summary,
    activitiesComplete: aiDefense.activitiesComplete } : null;
  return { checkedAt, window, summary, attribution, aiDefense: aiReceipt, sims: withAiDefense(items, aiDefense) };
}

// Every detection in the window with its attribution, for the "All detections" view.
function allDetections({ sims, runs, detections, aiRun = null, chainStepSim, labHosts = [], labIps = [], signatures = {} }) {
  const timeline = activityTimeline(runs, { aiRun, chainStepSim });
  const rows = attributeDetections({ detections, timeline, sims, labHosts, labIps, signatures })
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  const groups = {};
  for (const r of rows) groups[r.group] = (groups[r.group] || 0) + 1;
  return { groups, detections: rows };
}

// AI Defense section of the readback: attach each sent GenAI log's receipt (received, appended to an open finding,
// or new finding) to its sim row, so "no new finding" is no longer reported as "nothing arrived".
function withAiDefense(items, aiDefense) {
  if (!aiDefense || !aiDefense.queried) return items;
  const byId = new Map((aiDefense.items || []).map(i => [i.id, i]));
  return items.map(i => {
    const r = byId.get(i.id);
    return r ? { ...i, aiDefense: { status: r.status, activityAt: r.activityAt || null, ...(r.finding ? { finding: r.finding } : {}),
      ...(r.findings ? { findings: r.findings } : {}), ...(r.lastSeenMatchesSend !== undefined ? { lastSeenMatchesSend: r.lastSeenMatchesSend } : {}) } } : i;
  });
}

module.exports = { withAiDefense, FUSION_MATCH, SIGNATURES, matchGroupsFor, titleMatches, lastActivityBySim, activityTimeline, attributeDetections, buildReadback, allDetections };
