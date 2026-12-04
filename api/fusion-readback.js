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
  "amsi": [["amsi"], ["eicar"]],
  "ps-hidden-encoded": [["powershell"], ["hidden", "encoded"]],
  "ps-streamreader": [["streamreader"]],
  "cred-dump-signature": [["mimikatz", "credential dump"]],
  "cred-lsass-dump": [["lsass", "credential theft"]],
  "lm-recon": [["discovery", "reconnaissance", "recon"]],
  "lm-remote-service": [["service creation", "psexec", "wmi", "lateral"]],
  "ransom-canary": [["cryptoguard", "ransomware"]],
  "ransom-vss-delete": [["shadow cop", "vssadmin", "inhibit recovery"]],
  "exfil-collect": [["collection", "bulk access"]],
  "exfil-stage": [["staged", "staging", "archive"]],
  "exfil-cloud-web": [["file-sharing", "file sharing", "cloud storage", "online storage"]],
  // AI Defense
  "ai-apps": [["ai defense", "generative ai", "unsanctioned", "ai app"]],
  "exfil-ai-web": [["generative ai", "generative-ai", "ai defense"]],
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
  "m365-forwarding-rule": [["forward"], ["rule", "inbox"]],
  "m365-teams-external": [["teams"], ["external"]],
  "genai-m365-copilot-m365app": [["copilot"]],
  "genai-m365-copilot-teams": [["copilot"], ["teams"]],
  "genai-m365-copilot-word": [["copilot"], ["word"]],
  "genai-m365-copilot-excel": [["copilot"], ["excel"]],
  "genai-m365-purview-dlp": [["dlp", "purview"], ["ai", "generative", "copilot"]],
};

// Short keywords that must match a whole word in the title ("c2" should not match "ec2...").
const WHOLE_WORD = new Set(["c2", "c&c", "poe", "grok", "ai", "smb", "rdp", "vpn", "dns", "mfa", "wmi", "dlp"]);
const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function keywordIn(title, k) {
  if (!WHOLE_WORD.has(k)) return title.includes(k);
  return new RegExp("(^|[^a-z0-9])" + escRe(k) + "($|[^a-z0-9])").test(title);
}

const GENAI_APPS = ["chatgpt", "claude", "gemini", "copilot", "perplexity", "deepseek", "grok", "poe"];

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
const OK_LOG = new Set(["accepted", "uncertain"]);

// Map sim id -> { at, how: "vm"|"logs"|"single", target } for the most recent time it was run or sent.
function lastActivityBySim(runs, { aiRun = null, chainStepSim = () => null } = {}) {
  const out = new Map();
  const put = (id, at, how, target) => {
    if (!id || !Number.isFinite(at)) return;
    const prev = out.get(id);
    if (!prev || prev.at < at) out.set(id, { at, how, target: target || null });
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
      for (const x of r.results || []) if (x.scenario && OK_VM.has(x.status)) put(x.scenario, at, "vm", x.vmid);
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

// sims: [{ id, product, name, expectedDetection, slaMin }]
// detections: [{ id, title, createdAt, host, severity }] from sophos.detectionSearch
function buildReadback({ sims, runs, detections, checkedAt, window = null, aiRun = null, chainStepSim, nowMs = Date.now() }) {
  const last = lastActivityBySim(runs, { aiRun, chainStepSim });
  const items = sims.map(sim => {
    const groups = matchGroupsFor(sim);
    const act = last.get(sim.id) || null;
    const base = { id: sim.id, product: sim.product || null, expectedDetection: sim.expectedDetection || null,
      lastRunAt: act ? new Date(act.at).toISOString() : null, lastRunKind: act ? act.how : null, target: act ? act.target : null };
    if (!act) return { ...base, result: "not-run", matches: [] };
    if (!window) return { ...base, result: "unavailable", matches: [] };
    const windowMin = Number(sim.slaMin) > 0 ? Math.max(Number(sim.slaMin), 30) : DEFAULT_WINDOW_MIN;
    const from = act.at - BEFORE_MS, to = act.at + windowMin * 60000;
    const hits = (detections || []).filter(d => {
      const t = Date.parse(d.createdAt || "");
      if (Number.isFinite(t) && (t < from || t > to)) return false;
      return titleMatches(d.title, groups);
    }).map(d => ({ id: d.id || null, title: d.title || "", createdAt: d.createdAt || null, host: d.host || null }));
    if (hits.length) return { ...base, result: "detected", matches: hits.slice(0, 5) };
    if (nowMs < to) return { ...base, result: "waiting", matches: [], checkUntil: new Date(to).toISOString() };
    return { ...base, result: "not-seen", matches: [] };
  });
  const summary = {};
  for (const i of items) summary[i.result] = (summary[i.result] || 0) + 1;
  return { checkedAt, window, summary, sims: items };
}

module.exports = { FUSION_MATCH, matchGroupsFor, titleMatches, lastActivityBySim, buildReadback };
