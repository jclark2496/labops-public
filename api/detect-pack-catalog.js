"use strict";
// Single source of truth for the Simulations page's detections catalog. The "On the VM (Detection Pack)"
// lane is driven ENTIRELY by detect-pack/manifest.json (the pack is the deployable unit; LabOps only
// launches it). The "Firewall & M365 log data" lane lists the simulation scenarios that are delivered as
// log telemetry (collector/HTTP-Ingest/M365), never run on the VM. Keeping both lanes here makes the two
// paths HER-19 identified explicit and keeps the UI catalog in lockstep with the pack.
const fs = require("fs");
const path = require("path");

// Where the pack manifest lives relative to this file (repo-root/detect-pack/manifest.json).
const DEFAULT_MANIFEST = path.join(__dirname, "..", "detect-pack", "manifest.json");
const DEFAULT_AI_APPS = path.join(__dirname, "..", "detect-pack", "LabOpsDetect", "ai-apps.json");

// Categories are the UI unit. VM-lane categories come from the pack manifest; the log lane groups the
// pilot telemetry scenarios by mechanism. One ai-apps category can hold dozens of apps without clutter.
const LOG_CATEGORY = { "cef-syslog": "firewall-logs", "pan-syslog": "firewall-logs", "http-ingest": "m365-logs", "cases-api": "m365-logs" };
const CATEGORY_META = {
  "ai-apps": { label: "AI apps / GenAI", lane: "vm" }, "malware-av": { label: "Malware & AMSI", lane: "vm" },
  "scripting": { label: "Scripting / PowerShell", lane: "vm" }, "web-url": { label: "Web / URL", lane: "vm" },
  "credential-access": { label: "Credential access", lane: "vm" }, "lateral-movement": { label: "Lateral movement & discovery", lane: "vm" },
  "ransomware": { label: "Ransomware behaviour", lane: "vm" },
  "firewall-logs": { label: "Firewall logs", lane: "logs" }, "m365-logs": { label: "M365 & identity logs", lane: "logs" },
  "genai-logs": { label: "GenAI activity (logs)", lane: "logs" },
};
const CATEGORY_ORDER = ["ai-apps", "malware-av", "scripting", "credential-access", "lateral-movement", "ransomware", "web-url", "genai-logs", "firewall-logs", "m365-logs"];

// Pilot mechanisms that are LOG telemetry (not VM-executed): these form the second lane.
const LOG_MECHANISMS = new Set(["cef-syslog", "pan-syslog", "http-ingest", "cases-api"]);

const LANES = {
  vm: { id: "vm", label: "On the VM (Detection Pack)",
    help: "Run for real on the target VM by the deployed Detection Pack, then confirmed in Fusion." },
  logs: { id: "logs", label: "Firewall & M365 log data",
    help: "Delivered to Fusion as firewall/M365 log telemetry (collector or HTTP Ingest); nothing runs on the VM." },
};

// Normalize any receipt/guest status into the uniform lifecycle the page shows per scenario.
// queued  : selected/dispatched, not yet confirmed to have run
// ran     : executed on the VM / delivered as telemetry, awaiting a Fusion detection
// detected: a matching detection was seen in Fusion
// not-detected / error / blocked / prepared : terminal or inert states
const STATUS_STEPS = ["queued", "ran", "detected"];
function normalizeStatus(raw) {
  const s = String(raw || "").toLowerCase();
  if (["detected", "seen", "present"].includes(s)) return "detected";
  if (["ran", "delivered", "accepted", "ok", "finished", "installed"].includes(s)) return "ran";
  if (["queued", "submitting", "running", "uncertain"].includes(s)) return "queued";
  if (["not-detected", "missing", "absent"].includes(s)) return "not-detected";
  if (["blocked", "blocked-by-sophos", "blocked-no-ingest", "skipped"].includes(s)) return "blocked";
  if (["prepared", "preview"].includes(s)) return "prepared";
  if (s === "error") return "error";
  return s || "unknown";
}

function loadManifest(file = DEFAULT_MANIFEST) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

// ---- Presentation helpers: plain-English name, a one-line "what Sophos should show", and a short
// method label, all derived from the manifest so the UI stays catalog-driven (no hard-coded copy there).
const METHOD_LABELS = {
  "browser": "Web", "onaccess-av": "On-access AV", "amsi": "Script engine",
  "powershell-lolbin": "PowerShell", "firewall-ai": "Firewall AI",
  "cef-syslog": "CEF syslog", "pan-syslog": "Palo Alto syslog", "http-ingest": "HTTP Ingest", "cases-api": "Cases API",
};
const RULE_PHRASE = { "DET-010": "Unsanctioned AI app flagged", "DET-011": "First-seen AI app for the tenant", "DET-900": "High-risk AI activity flagged" };
function methodLabel(m) { return METHOD_LABELS[m] || (m ? String(m).replace(/-/g, " ") : ""); }
function cleanName(t) {
  let n = String(t || "")
    .replace(/\([^)]*\)/g, " ")           // drop parentheticals
    .replace(/\bDET-\d+\b/gi, " ")         // drop rule codes
    .replace(/^\s*AI Defense activity \+\s*/i, "") // drop the long lead-in
    .replace(/\s*\+\s*/g, " \u2014 ")       // any remaining + becomes a separator
    .replace(/\s{2,}/g, " ").replace(/\s+\u2014\s*$/, "").trim();
  return n ? n.charAt(0).toUpperCase() + n.slice(1) : String(t || "");
}
function showsText(e) {
  e = e || {};
  return e.detection || RULE_PHRASE[e.rule] || (e.case ? "A linked case in Fusion" : e.central) || "A matching Fusion detection";
}

function vmScenario(s) {
  return {
    id: s.id, title: s.title, name: cleanName(s.title), shows: showsText(s.expect), method: methodLabel(s.mechanism),
    lane: "vm", packLane: s.lane, phase: s.phase, mechanism: s.mechanism,
    confidence: s.confidence, requiresInteractive: !!s.requiresInteractive, cleanup: !!s.cleanup,
    dwellSeconds: s.dwellSeconds || 0, needs: s.needs, expect: s.expect || null,
  };
}

function logScenario(s) {
  return {
    id: s.id, title: s.title, name: cleanName(s.title), shows: showsText(s.expect), method: methodLabel(s.mechanism),
    lane: "logs", phase: s.phase, mechanism: s.mechanism,
    confidence: s.confidence, needs: s.needs, expect: s.expect || null,
  };
}

function loadAiApps(file = DEFAULT_AI_APPS) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return { apps: [] }; }
}

// The pack scenario ids that make up a category (ai-apps is a single data-driven scenario).
function categoryScenarioIds(categoryId, manifest) {
  if (!manifest || !Array.isArray(manifest.scenarios)) return [];
  return manifest.scenarios.filter(s => s.category === categoryId).map(s => s.id);
}

function aiAppRow(a) {
  return { id: a.id, name: a.name, risk: a.risk || null, method: "Web",
    shows: a.risk === "high" ? "High-risk AI app flagged" : "AI app activity recorded" };
}

// Group the catalog into categories — the unit the UI shows. Each category carries a count and the
// individual detections (revealed only when a row is expanded), so the page stays calm as apps grow.
function varietyItem(e) {
  return {
    id: e.id, title: e.title, name: e.title, shows: e.sophosShouldShow, method: e.vendor,
    lane: "logs", packLane: e.category === "genai-logs" ? "ai" : (e.category === "m365" || e.category === "m365-logs" ? "cloud" : "logs"),
    phase: "C", mechanism: e.sink === "http-ingest" ? "http-ingest" : (e.vendor === "paloalto" ? "pan-syslog" : "cef-syslog"),
    confidence: e.confidence || (e.proven ? "proven" : "assumed"),
    needs: e.fusion || "HTTP Ingest / collector", expect: { surface: "datalake" },
    mitre: e.mitre || [], logVariant: true,
  };
}

function buildCategories({ manifest, pilot = [], aiApps, logVariety = [] } = {}) {
  const apps = (aiApps || loadAiApps()).apps || [];
  const declared = Array.isArray(manifest.categories) ? manifest.categories : [];
  const labelFor = id => (declared.find(c => c.id === id) || CATEGORY_META[id] || {}).label || id;
  const laneFor = id => (CATEGORY_META[id] || {}).lane || "vm";
  const byId = new Map();
  const ensure = id => { if (!byId.has(id)) byId.set(id, { id, label: labelFor(id), lane: laneFor(id), count: 0, items: [], dataDriven: false }); return byId.get(id); };

  for (const s of manifest.scenarios || []) {
    const cat = ensure(s.category || "web-url");
    if (s.id === "ai-apps") {
      cat.dataDriven = true;
      cat.items = apps.map(aiAppRow);
      cat.count = apps.length;
    } else {
      cat.items.push(vmScenario(s));
      cat.count = cat.items.length;
    }
  }
  const vmIds = new Set((manifest.scenarios || []).map(s => s.id));
  for (const s of pilot) {
    if (!LOG_MECHANISMS.has(s.mechanism) || vmIds.has(s.id)) continue;
    const cat = ensure(LOG_CATEGORY[s.mechanism] || "firewall-logs");
    cat.items.push(logScenario(s));
    cat.count = cat.items.length;
  }
  // Data-driven container log variety (Use case 1: populate Fusion — no VM).
  const VARIETY_UI = { firewall: "firewall-logs", m365: "m365-logs", "genai-logs": "genai-logs", "firewall-logs": "firewall-logs", "m365-logs": "m365-logs" };
  for (const e of logVariety) {
    const ui = VARIETY_UI[e.category] || e.category || "firewall-logs";
    const cat = ensure(ui);
    cat.dataDriven = true;
    cat.items.push(varietyItem(e));
    cat.count = cat.items.length;
  }
  return CATEGORY_ORDER.filter(id => byId.has(id)).map(id => byId.get(id))
    .concat([...byId.keys()].filter(id => !CATEGORY_ORDER.includes(id)).map(id => byId.get(id)));
}

// Build the two-lane catalog. `manifest` is the pack manifest object; `pilot` is the PILOT array from
// sim/scenarios/detections-pilot (optional — when omitted the logs lane is empty).
function buildCatalog({ manifest, pilot = [], logVariety = [] } = {}) {
  if (!manifest || !Array.isArray(manifest.scenarios)) throw new Error("a pack manifest is required");
  const vm = manifest.scenarios.map(vmScenario);
  const vmIds = new Set(vm.map(s => s.id));
  const logs = pilot
    .filter(s => LOG_MECHANISMS.has(s.mechanism) && !vmIds.has(s.id))
    .map(logScenario)
    .concat((logVariety || []).map(varietyItem));
  return {
    packName: manifest.packName || "LabOpsDetect",
    packVersion: manifest.packVersion || null,
    schemaVersion: manifest.schemaVersion || null,
    statusSteps: STATUS_STEPS,
    lanes: [
      { ...LANES.vm, scenarios: vm },
      { ...LANES.logs, scenarios: logs },
    ],
    categories: buildCategories({ manifest, pilot, logVariety }),
    ...buildProducts({ manifest, logVariety }),
  };
}


// ---- Sophos products (IA v2) ----
// Every sim belongs to the Sophos product (or detection area) it exercises, independent of how it is
// delivered. The product comes from the data: `product` on each pack scenario (detect-pack/manifest.json)
// and each log variant (api/sim/logvariety/container-log-variety.json). The product list itself lives in
// the manifest (`products`), so adding or renaming a product is a data edit.
const DEFAULT_PRODUCTS = [
  { id: "endpoint", label: "Endpoint", title: "Endpoint (Intercept X)", license: "probably" },
  { id: "xdr", label: "XDR", title: "XDR", license: "probably" },
  { id: "itdr", label: "ITDR", title: "ITDR", license: "licensed" },
  { id: "ai-defense", label: "AI Defense", title: "AI Defense", license: "licensed" },
  { id: "firewall", label: "Firewall", title: "Firewall", license: "probably" },
  { id: "email", label: "Email & cloud", title: "Email & cloud (M365)", license: "unchecked" },
  { id: "ndr", label: "NDR", title: "NDR", license: "unchecked" },
];
const LICENSE_LABEL = { licensed: "Licensed", probably: "Probably licensed", unchecked: "Not checked" };
// Shown dimmed in the rail and overview while they have few or no sims (Jason's decision).
const DIM_WHEN_FEW = { email: 3, ndr: 3 };
// The AI Defense single event (one synthetic Sophos Firewall ChatGPT record) is a sim of its own.
const AI_SINGLE_EVENT = {
  id: "ai-single-event", name: "ChatGPT firewall event (single event)", title: "ChatGPT firewall event (single event)",
  delivery: "single", product: "ai-defense", expectedDetection: "AI Defense activity for ChatGPT",
  source: "Sophos Firewall · HTTP Ingest",
};
function productsList(manifest) {
  const list = Array.isArray(manifest && manifest.products) && manifest.products.length ? manifest.products : DEFAULT_PRODUCTS;
  return list.filter(p => p && typeof p.id === "string").map(p => ({
    id: p.id, label: p.label || p.id, title: p.title || p.label || p.id,
    license: LICENSE_LABEL[p.license] ? p.license : "unchecked",
  }));
}
function expectedOf(obj) {
  if (!obj) return "";
  if (typeof obj.expectedDetection === "string" && obj.expectedDetection) return obj.expectedDetection;
  if (typeof obj.sophosShouldShow === "string" && obj.sophosShouldShow) return obj.sophosShouldShow;
  const e = obj.expect || {};
  return e.detection || e.sophosShouldShow || RULE_PHRASE[e.rule] || "";
}
function vendorLabel(v) {
  return { sfos: "Sophos Firewall", fortigate: "FortiGate", paloalto: "Palo Alto", entra: "Entra ID", m365: "Microsoft 365" }[v] || (v || "");
}
// The product-first view: one entry per product with its sims, each tagged with how it is delivered.
function buildProducts({ manifest, logVariety = [], includeSingleEvent = true } = {}) {
  const known = new Set(productsList(manifest).map(p => p.id));
  const items = [];
  for (const s of (manifest && manifest.scenarios) || []) {
    items.push({
      id: s.id, name: cleanName(s.title), title: s.title, delivery: "vm",
      product: known.has(s.product) ? s.product : "endpoint", expectedDetection: expectedOf(s),
      source: "Detection Pack", category: s.category || null,
    });
  }
  for (const e of logVariety || []) {
    items.push({
      id: e.id, name: e.title, title: e.title, delivery: "logs",
      product: known.has(e.product) ? e.product : (e.category === "firewall" ? "firewall" : e.category === "m365" ? "xdr" : "ai-defense"),
      expectedDetection: expectedOf(e), source: vendorLabel(e.vendor), category: e.category || null,
    });
  }
  if (includeSingleEvent) items.push({ ...AI_SINGLE_EVENT });
  const products = productsList(manifest).map(p => {
    const mine = items.filter(i => i.product === p.id);
    const vm = mine.filter(i => i.delivery === "vm").length;
    const logs = mine.filter(i => i.delivery === "logs").length;
    const single = mine.filter(i => i.delivery === "single").length;
    const dim = p.id in DIM_WHEN_FEW && mine.length < DIM_WHEN_FEW[p.id];
    return { ...p, licenseLabel: LICENSE_LABEL[p.license], count: mine.length, vm, logs, single, dim, items: mine };
  });
  return { products, total: items.length };
}

// ---- Attack chains (data: detect-pack/LabOpsDetect/chains/*.json) ----
// A chain is an ordered list of steps; each step names a pack scenario (runs on the VM) OR a
// container-lane log variant (sent by LabOps). Adding chain 2..N is a data-only change: drop a JSON file.
const DEFAULT_CHAINS_DIR = path.join(__dirname, "..", "detect-pack", "LabOpsDetect", "chains");
const CHAIN_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const CHAIN_MAX_STEP_DELAY = 120, CHAIN_MAX_TOTAL_DELAY = 480;

function chainsDirFor(manifestFile) {
  if (!manifestFile || manifestFile === DEFAULT_MANIFEST) return DEFAULT_CHAINS_DIR;
  try { const m = loadManifest(manifestFile); return path.join(path.dirname(manifestFile), m.chainsDir || "LabOpsDetect/chains"); }
  catch { return path.join(path.dirname(manifestFile), "LabOpsDetect", "chains"); }
}

function loadChains(dir = DEFAULT_CHAINS_DIR) {
  let files = [];
  try { files = fs.readdirSync(dir).filter(f => f.endsWith(".json")).sort(); } catch { return []; }
  return files.map(f => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")));
}

// Returns a list of problems (empty = valid). logVariantIds is optional (skip that check when absent).
function validateChain(c, { scenarioIds, logVariantIds } = {}) {
  const errs = [], id = (c && c.id) || "?";
  if (!c || typeof c !== "object") return ["chain is not an object"];
  if (!CHAIN_ID.test(String(c.id || ""))) errs.push(`${id}: bad or missing id`);
  for (const k of ["name", "story", "steps", "sophosShouldShow", "mitre"]) if (!(k in c)) errs.push(`${id}: missing '${k}'`);
  const steps = Array.isArray(c.steps) ? c.steps : [];
  if (!steps.length) errs.push(`${id}: steps[] is empty`);
  const seen = new Set(); let total = 0;
  steps.forEach((s, i) => {
    const sid = (s && s.id) || `#${i + 1}`;
    if (!s || !s.id) errs.push(`${id}: step ${i + 1} has no id`);
    if (seen.has(s.id)) errs.push(`${id}: duplicate step id ${s.id}`); seen.add(s.id);
    if (!s.phase) errs.push(`${id}/${sid}: missing phase`);
    const hasSc = typeof s.scenario === "string", hasLog = typeof s.logVariant === "string";
    if (hasSc === hasLog) errs.push(`${id}/${sid}: needs exactly one of scenario | logVariant`);
    if (hasSc && scenarioIds && !scenarioIds.includes(s.scenario)) errs.push(`${id}/${sid}: unknown scenario '${s.scenario}'`);
    if (hasLog && logVariantIds && !logVariantIds.includes(s.logVariant)) errs.push(`${id}/${sid}: unknown log variant '${s.logVariant}'`);
    const d = s.delaySec === undefined ? 0 : s.delaySec;
    if (!Number.isInteger(d) || d < 0 || d > CHAIN_MAX_STEP_DELAY) errs.push(`${id}/${sid}: delaySec must be 0..${CHAIN_MAX_STEP_DELAY}`);
    else total += d;
    if (s.mitre !== undefined && !Array.isArray(s.mitre)) errs.push(`${id}/${sid}: mitre must be an array`);
  });
  if (total > CHAIN_MAX_TOTAL_DELAY) errs.push(`${id}: total delay ${total}s exceeds ${CHAIN_MAX_TOTAL_DELAY}s`);
  return errs;
}

// UI/API view of the chains, enriched with each step's scenario title + expected detection.
function buildChains({ manifest = loadManifest(), dir = DEFAULT_CHAINS_DIR, logVariants = [] } = {}) {
  const byId = new Map((manifest.scenarios || []).map(s => [s.id, s]));
  const logById = new Map((logVariants || []).map(v => [v.id, v]));
  return loadChains(dir).map(c => {
    let offset = 0;
    const steps = (c.steps || []).map((s, i) => {
      offset += s.delaySec || 0;
      const sc = s.scenario ? byId.get(s.scenario) : null, lv = s.logVariant ? logById.get(s.logVariant) : null;
      return { n: i + 1, id: s.id, phase: s.phase, lane: s.scenario ? "endpoint" : "container",
        scenario: s.scenario || null, logVariant: s.logVariant || null,
        title: sc ? sc.title : lv ? lv.title : (s.scenario || s.logVariant),
        delaySec: s.delaySec || 0, offsetSec: offset, mitre: s.mitre || [], narrative: s.narrative || "",
        sophosShouldShow: s.sophosShouldShow || (sc && sc.expect && (sc.expect.sophosShouldShow || sc.expect.detection)) || (lv && lv.sophosShouldShow) || "",
        // Sophos products this step exercises: the step's own tags, else the product of its scenario / log variant.
        products: Array.isArray(s.products) && s.products.length ? s.products.slice()
          : [(sc && sc.product) || (lv && lv.product) || (s.scenario ? "endpoint" : "firewall")] };
    });
    return { id: c.id, name: c.name, version: c.version || 1, story: c.story, description: c.description || "",
      mitre: c.mitre || [], sophosShouldShow: c.sophosShouldShow, stepCount: steps.length,
      hostSteps: steps.filter(s => s.lane === "endpoint").length, logSteps: steps.filter(s => s.lane === "container").length,
      totalDelaySec: offset, steps };
  });
}

function chainIds(dir = DEFAULT_CHAINS_DIR) { try { return loadChains(dir).map(c => c.id); } catch { return []; } }

// ---- chain run progress (pure; shared by the server status endpoint and tests) ----
// Maps one recorded chain run + its chain definition to what the UI renders: an overall state and a
// per-step state. Step states: pending | running | done | failed | blocked | skipped.
const STEP_DONE = new Set(["ran", "accepted", "sent", "detected"]);
const STEP_BLOCKED = new Set(["blocked", "blocked-by-sophos", "blocked-no-ingest", "prepared"]);
function stepState(status) {
  const s = String(status || "").toLowerCase();
  if (STEP_DONE.has(s)) return "done";
  if (STEP_BLOCKED.has(s)) return "blocked";
  return "failed";
}
function buildChainRunView(chain, run, { nowMs = Date.now(), active = false } = {}) {
  const rec = new Map();
  for (const r of (run.steps || [])) rec.set(r.step, r);
  for (const r of (run.logSteps || [])) rec.set(r.step, r);
  // A run left "running"/"queued" that this server is no longer executing (api restart) is interrupted.
  const live = run.status === "running" || run.status === "queued";
  const interrupted = live && !active;
  const finished = !live || interrupted;
  const steps = (chain.steps || []).map(st => {
    const r = rec.get(st.n);
    let state = "pending", detail = "";
    if (r) { state = stepState(r.status); detail = r.error || r.diagnostic || (r.status === "blocked-no-ingest" ? "no HTTP Ingest saved" : ""); }
    else if (run.status === "running" && !interrupted && run.currentStep === st.n) state = "running";
    else if (finished) state = "skipped";
    return { n: st.n, id: st.id, phase: st.phase, title: st.title, lane: st.lane, state, detail, at: r ? r.at : null };
  });
  const count = k => steps.filter(x => x.state === k).length;
  const done = count("done"), failed = count("failed"), blocked = count("blocked");
  let state;
  if (interrupted) state = "interrupted";
  else if (run.status === "queued") state = "queued";
  else if (run.status === "running") state = "running";
  else if (run.status === "prepared") state = "blocked";
  else if (run.status === "error" || (failed + blocked > 0 && done === 0)) state = "failed";
  else state = failed ? "done-with-failures" : "done";
  const end = run.endedAt ?? (finished ? run.at : nowMs);
  const startedAt = run.startedAt ?? run.at;
  const current = steps.find(x => x.state === "running") || null;
  return { runId: run.runId, chainId: run.chainId, name: run.name || chain.name, vmid: run.vmid, state,
    startedAt, endedAt: run.endedAt || null, elapsedSec: Math.max(0, Math.round(((state === "running" ? nowMs : end) - startedAt) / 1000)),
    total: steps.length, done, failed, blocked, currentStep: current ? current.n : null, currentTitle: current ? current.title : null,
    error: run.error || run.note || null, steps };
}


// ---- run-detections guest job parameters (shared by the server dispatcher and the guest runner) ----
// A run-detections job invokes the deployed pack CLI on the VM. It is the ONLY job allowed to run
// scenarios, and only with an explicit test-lab acknowledgement. Validation is deliberately strict and
// allowlist-driven so a malformed or over-broad request never reaches the guest.
const DETECT_VERBS = new Set(["list", "run", "status", "cleanup", "version"]);
const SCENARIO_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function validateDetectRun(input, scenarioIds, chainIdList) {
  const allow = new Set(scenarioIds || []);
  const chainAllow = new Set(chainIdList || []);
  const out = { vmid: input && input.vmid, verb: (input && input.verb) || "list" };
  if (!Number.isInteger(out.vmid)) throw new Error("run-detections needs an integer vmid");
  if (!DETECT_VERBS.has(out.verb)) throw new Error("invalid run-detections verb");
  if (out.verb === "run") {
    if (input && input.chainId !== undefined) {
      // A chain run executes the pack's ordered steps in ONE guest job (same host/user/window).
      if (typeof input.chainId !== "string" || !CHAIN_ID.test(input.chainId) || !chainAllow.has(input.chainId))
        throw new Error("unknown attack chain");
      if (input.scenarioId !== undefined && input.scenarioId !== "all") throw new Error("a chain run takes no scenarioId");
      out.chainId = input.chainId;
      for (const k of ["step", "fromStep"]) {
        if (input[k] !== undefined) {
          const n = input[k];
          if (!Number.isInteger(n) || n < 0 || n > 64) throw new Error(`invalid ${k}`);
          if (n) out[k] = n;
        }
      }
    }
    out.scenarioId = (input && input.scenarioId) || "all";
    if (out.scenarioId !== "all" && !(SCENARIO_ID.test(out.scenarioId) && allow.has(out.scenarioId)))
      throw new Error("unknown detection scenario");
    out.testLabAck = input && input.testLabAck === true;
    if (!out.testLabAck) throw new Error("a real detections run requires testLabAck");
    if (input && input.runId !== undefined) {
      if (typeof input.runId !== "string" || !RUN_ID.test(input.runId)) throw new Error("invalid runId");
      out.runId = input.runId;
    }
  } else if (out.verb === "status") {
    if (input && input.runId !== undefined) {
      if (typeof input.runId !== "string" || !RUN_ID.test(input.runId)) throw new Error("invalid runId");
      out.runId = input.runId;
    }
  } else if (out.verb === "cleanup") {
    out.all = input && input.all === true;
    if (!out.all && input && input.runId !== undefined) {
      if (typeof input.runId !== "string" || !RUN_ID.test(input.runId)) throw new Error("invalid runId");
      out.runId = input.runId;
    }
  }
  return out;
}

// ---- Detection Pack presence on a VM: the guest evidence the runner forwards as a detect-report line ----
// Both detect playbooks print one debug line holding a base64 JSON report (LABOPS_RUN_DETECTIONS_<b64> for
// run-detections, LABOPS_SOFTWARE_LABOPS_DETECT_<b64> for the install role). A failed run-detections task
// prints "Detection Pack status=<status>" instead (the pack helper reports module-missing when the pack
// is not on the VM, even after its self-heal backup). Normalize all of that into one small record.
const DETECT_MARKERS = { "run-detections": "LABOPS_RUN_DETECTIONS_", "software-labops-detect": "LABOPS_SOFTWARE_LABOPS_DETECT_" };
function parseDetectEvidence(output, jobType) {
  const text = String(output || "");
  const markers = jobType && DETECT_MARKERS[jobType] ? [DETECT_MARKERS[jobType]] : Object.values(DETECT_MARKERS);
  for (const marker of markers) {
    const m = new RegExp(marker + "([A-Za-z0-9+/=]{4,12000})").exec(text);
    if (!m) continue;
    try {
      const report = JSON.parse(Buffer.from(m[1], "base64").toString("utf8"));
      if (report && typeof report === "object" && !Array.isArray(report)) return report;
    } catch { /* fall through to the status text */ }
  }
  const st = /Detection Pack status=([a-z-]+)/i.exec(text);
  return st ? { status: st[1].toLowerCase() } : null;
}
// Reduce a guest report to { installed: true|false|null, packVersion }. null = the report says nothing about presence.
function summarizePackReport(report, jobType) {
  if (!report || typeof report !== "object") return { installed: null, packVersion: null };
  const status = String(report.status || "").toLowerCase();
  if (status === "module-missing" || status === "missing") return { installed: false, packVersion: null };
  let inner = report.result;
  if (typeof inner === "string") { try { inner = JSON.parse(inner); } catch { inner = null; } }
  const version = [report.packVersion, inner && inner.packVersion].find(v => typeof v === "string" && /^\d+\.\d+(\.\d+)?$/.test(v)) || null;
  if (jobType === "software-labops-detect") return { installed: status === "installed" ? true : null, packVersion: version };
  if (status === "ok" || status === "installed") return { installed: true, packVersion: version };
  return { installed: null, packVersion: version };
}
// Compare dotted versions: -1, 0, 1.
function comparePackVersions(a, b) {
  const pa = String(a || "").split(".").map(n => Number(n) || 0), pb = String(b || "").split(".").map(n => Number(n) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) { const d = (pa[i] || 0) - (pb[i] || 0); if (d) return d < 0 ? -1 : 1; }
  return 0;
}

module.exports = { buildProducts, productsList, AI_SINGLE_EVENT, DEFAULT_PRODUCTS, buildChainRunView, stepState, buildCatalog, buildCategories, varietyItem, loadManifest, loadAiApps, categoryScenarioIds, normalizeStatus, validateDetectRun,
  loadChains, validateChain, buildChains, chainIds, chainsDirFor, DEFAULT_CHAINS_DIR, CHAIN_MAX_STEP_DELAY, CHAIN_MAX_TOTAL_DELAY,
  parseDetectEvidence, summarizePackReport, comparePackVersions,
  DETECT_VERBS, LANES, CATEGORY_META, CATEGORY_ORDER, LOG_MECHANISMS, STATUS_STEPS, DEFAULT_MANIFEST, DEFAULT_AI_APPS };
