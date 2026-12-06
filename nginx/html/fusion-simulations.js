"use strict";

function createFusionSimulationsUI(api, esc, username) {
  const el = (id) => document.getElementById("sim" + id);
  const path = "/sophos/simulations";
  function message(text) { const m = el("Message"); if (m) m.textContent = text || ""; }
  let data = null, viewOpen = false, epoch = 0;
  async function open() {
    leave();
    viewOpen = true;
    const run = epoch;
    try {
      const result = await api(path);
      if (epoch !== run) return;
      data = result;
      renderConnection();
      message("");
      pilotMount();
    } catch (e) {
      if (epoch === run) message(e.message);
    }
  }
  // Header status: Fusion connected / not connected, and HTTP Ingest ready / not set up. Details live in tooltips.
  function renderConnection() {
    const host = el("ConnectionStatus"); if (!host) return;
    const on = connected();
    const ingest = Boolean(data && data.integrationId);
    const tenant = on ? (data.tenant.name || data.tenant.id || "") : "";
    const chip = (ok, text, tip) => '<span class="sp-conn-i' + (ok ? "" : " off") + '" data-tip="' + esc(tip) + '"><i class="dot"></i>' + esc(text) + '</span>';
    host.innerHTML =
      chip(on, on ? "Fusion connected" : "Fusion not connected", on ? "Connected to " + tenant + "." : "You can browse everything here. To run or send, connect Sophos Fusion in System → Sophos Fusion.") +
      chip(ingest, ingest ? "HTTP Ingest ready" : "HTTP Ingest not set up", ingest ? "Log sims are sent through HTTP Ingest " + data.integrationId + "." : "Log sims need HTTP Ingest. Set it up in System → Sophos Fusion.");
  }
  function leave() {
    viewOpen = false;
    epoch++;
    pilotUnmount();
  }

  // ----- Detect pack (card grid + drawer + floating run bar) -----
  let pilotNode = null, pilotBusy = false;
  let dpCat = null, dpTargets = [], dpRuns = [], dpSchedules = [], dpChains = [], dpChainTimer = null;
  const dpCatSel = new Set(), dpTgtSel = new Set(), dpChainSel = new Set();
  let dpLastRun = null, dpMenuOpen = false, dpSchedOpen = false;
  let dpFilter = "all", dpSearch = "", dpDrawer = null; // { kind:"cat"|"chain", id }
  let dpDrawerQ = "";
  const dpItemSel = new Set(); // scenario/step ids selected inside the open drawer
  let dpRunView = null, dpRunTimer = null, dpRunTick = 0, dpRunSkew = 0;
  const dpRunOpen = new Map();
  let dpDefault = null, dpPopTimer = null;
  let dpPackMissingShown = null;
  const connected = () => Boolean(data && data.tenant);
  const NOT_CONNECTED = "Connect Sophos Fusion first: open System → Sophos Fusion.";
  // Local, unambiguous time for status lines (no hard-coded zone).
  function dpWhen(ms) {
    try { return new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "long" }); }
    catch { return new Date(ms).toLocaleString(); }
  }
  function dpDefaultName() {
    const d = dpDefault; if (!d) return null;
    return d.name || d.host || ("VM " + d.vmid);
  }

  // The old status line was removed with the legacy Detect pack card. Status text now goes to the
  // Simulations status line (#simDpSpStatus) when the legacy element is absent.
  let spStatusText = "";
  const dpNullStatus = { set textContent(v) { spStatusText = v || ""; const n = pilotEl("SpStatus"); if (n) n.textContent = spStatusText; }, get textContent() { return spStatusText; } };
  function pilotEl(id) {
    const n = pilotNode ? pilotNode.querySelector("#simDp" + id) : null;
    if (!n && id === "Status" && pilotNode) return dpNullStatus;
    return n;
  }
  const dpGet = (sub) => api(path + "/detect-pack/" + sub);
  const dpPost = (sub, b) => api(path + "/detect-pack/" + sub, { method: "POST", body: JSON.stringify(b || {}) });

  const PILL = { running: ["busy", "Running"], ran: ["", "Ran"], detected: ["ok", "Detected"],
    "not-detected": ["attention", "Not detected"], error: ["error", "Error"], blocked: ["error", "Blocked"],
    prepared: ["", "Prepared"], skipped: ["", "Telemetry"], queued: ["", "Queued"], interrupted: ["attention", "Interrupted"],
    done: ["ok", "Done"], "done-with-failures": ["attention", "Done · some failed"], failed: ["error", "Failed"] };
  function dpPill(raw) {
    const d = PILL[String(raw || "").toLowerCase()] || ["", raw || ""];
    return '<span class="chip dp-pill' + (d[0] ? " " + d[0] : "") + '">' + esc(d[1]) + '</span>';
  }
  function dpRisk(r) { return r ? '<span class="dp-risk dp-risk-' + esc(r) + '">' + esc(r) + '</span>' : ''; }

  // Filter chips mapped from real category ids / lanes.
  const DP_CHAINS_ID = "attack-chains";
  const DP_FILTERS = [
    { id: "all", label: "All", match: () => true },
    { id: "chains", label: "Chains", match: (c) => c.id === DP_CHAINS_ID },
    { id: "ai", label: "AI", match: (c) => c.id === "ai-apps" || c.id === "exfiltration" || c.id === "genai-logs" },
    { id: "endpoint", label: "Endpoint", match: (c) => c.id === DP_CHAINS_ID || (c.lane === "vm" && c.id !== "ai-apps" && c.id !== "exfiltration" && c.id !== "web-url") },
    { id: "network", label: "Network", match: (c) => c.id === "web-url" },
    { id: "cloud", label: "Cloud", match: (c) => c.id === "m365-logs" || c.id === "genai-logs" },
    { id: "logs", label: "Logs", match: (c) => c.lane === "logs" },
  ];
  const DP_ICON = {
    "ai-apps": "spark", exfiltration: "upload", "malware-av": "shield", scripting: "code",
    "credential-access": "key", "lateral-movement": "nodes", ransomware: "lock", "web-url": "globe",
    "firewall-logs": "list", "m365-logs": "cloud", "genai-logs": "spark", "attack-chains": "link", chain: "link",
  };
  function dpIco(kind) {
    const paths = {
      spark: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/>',
      shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/>',
      code: '<path d="M5 7l5 5-5 5M12 18h7"/>',
      key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M16 7l3 3"/>',
      nodes: '<circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.2 10.8l7.6-3.6M8.2 13.2l7.6 3.6"/>',
      lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 018 0v3"/>',
      globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>',
      list: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
      cloud: '<path d="M7 18a4.5 4.5 0 01-.5-9A6 6 0 0118 10a4 4 0 011 8H7z"/>',
      upload: '<path d="M12 16V4M7 9l5-5 5 5M5 20h14"/>',
      link: '<path d="M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1"/>',
    };
    return '<svg class="dp-i" viewBox="0 0 24 24" aria-hidden="true">' + (paths[kind] || paths.shield) + '</svg>';
  }

  function dpCats() { return (dpCat && dpCat.categories) || []; }
  function dpCatById(id) { return dpCats().find(c => c.id === id); }
  function dpChainById(id) { return dpChains.find(c => c.id === id); }
  function dpStatusDot(kind) {
    // grey = not run, ok = ran/done, hollow unused here
    const k = String(kind || "").toLowerCase();
    if (["ran", "detected", "done", "done-with-failures", "accepted"].includes(k)) return '<span class="dp-dot ok" title="Ran"></span>';
    if (["running", "queued"].includes(k)) return '<span class="dp-dot busy" title="Running"></span>';
    if (["error", "failed", "blocked", "interrupted"].includes(k)) return '<span class="dp-dot bad" title="Failed"></span>';
    return '<span class="dp-dot" title="Not run"></span>';
  }
  function dpCatStatus(id) {
    if (!dpLastRun) return "";
    const rs = (dpLastRun.results || []).filter(r => r.category === id);
    if (!rs.length) return "";
    if (rs.some(r => r.status === "detected")) return "detected";
    if (rs.some(r => ["ran", "accepted"].includes(r.status))) return "ran";
    if (rs.every(r => ["error", "blocked"].includes(r.status))) return "error";
    return rs[0].status || "";
  }
  function dpChainStatus(c) {
    const r = c && c.lastRun;
    return r ? (r.status || "") : "";
  }

  function dpChainsAggStatus() {
    const sts = dpChains.map(dpChainStatus);
    if (sts.some(st => st === "running" || st === "queued")) return "running";
    if (sts.some(st => st === "error" || st === "failed" || st === "blocked" || st === "interrupted")) return "failed";
    if (sts.some(st => st === "ran" || st === "done" || st === "detected")) return "ran";
    return sts.find(Boolean) || "";
  }
  function dpChainCat() {
    if (!dpChains.length) return null;
    return { id: DP_CHAINS_ID, label: "Attack chains", lane: "vm", virtual: true, count: dpChains.length, items: dpChains };
  }
  function dpGridCats() {
    const ch = dpChainCat();
    return (ch ? [ch] : []).concat(dpCats());
  }
  function dpAllChainsSelected() {
    return dpChains.length > 0 && dpChains.every(c => dpChainSel.has(c.id));
  }
  function dpToggleAllChains(on) {
    if (on) dpChains.forEach(c => dpChainSel.add(c.id));
    else dpChainSel.clear();
  }

  async function pilotMount() {
    if (pilotNode || !el("DetectPack")) return;
    pilotNode = document.createElement("section");
    pilotNode.className = "card dp-card dp-redesign";
    pilotNode.id = "simDpCard";
    pilotNode.innerHTML =
      '<div class="sp-layout">' +
        '<nav class="sp-rail" id="simDpRail" aria-label="Simulations by Sophos product"></nav>' +
        '<div class="sp-main" id="simDpMain"></div>' +
      '</div>' +
      '<div id="simDpRunPanel" class="dp-section sp-runpanel"></div>' +
      '<div id="simDpSchedForm" class="dp-schedform sp-schedform" hidden></div>' +
      '<div id="simDpSchedules" class="dp-section"></div>';
    el("DetectPack").appendChild(pilotNode);
    try {
      const [cat, tgt, sched, chains] = await Promise.all([
        dpGet("catalog"), dpGet("targets").catch(() => null), dpGet("schedules").catch(() => null), dpGet("chains").catch(() => null),
      ]);
      dpChains = (chains && chains.chains) || [];
      dpCat = cat; dpTargets = (tgt && tgt.targets) || [];
      dpDefault = (tgt && tgt.defaultTarget) || null;
      dpRenderDefault();
      dpSchedules = (sched && sched.schedules) || []; dpRuns = (sched && sched.runs) || [];
      dpTargets.filter(t => t.isDefault).forEach(t => dpTgtSel.add(t.vmid));
      const firstWin = dpTargets.find(t => t.os !== "linux");
      if (!dpTgtSel.size && firstWin) dpTgtSel.add(firstWin.vmid);
      dpProbePacks();
      spLoadOrg().then(() => { if (pilotNode) spRenderMain(); });
      if (spSection === "setup") spLoadSetup();
      const pack = (cat && (cat.packVersion || cat.version)) || (cat && cat.manifest && cat.manifest.packVersion);
      if (pack && pilotEl("Pack")) pilotEl("Pack").textContent = "LabOpsDetect v" + pack;
      dpRender();
      dpPollRun();
      if (connected()) dpGet("populate-fusion").then(j => { if (j && j.status === "running") dpFollowPopulate(); }).catch(() => {});
    } catch (e) { const m = pilotEl("Main"); if (m) m.innerHTML = '<section class="sp-sec"><p class="form-error">' + esc(e.message) + '</p></section>'; }
  }
  function dpRenderDefault() {
    const sel = pilotEl("Default"); if (!sel) return;
    const opts = ['<option value="">None</option>'].concat(dpTargets.map(t =>
      '<option value="' + t.vmid + '">' + esc((t.name || ("VM " + t.vmid)) + " (" + t.vmid + ")") + '</option>'));
    if (dpDefault && !dpTargets.some(t => t.vmid === dpDefault.vmid))
      opts.push('<option value="' + dpDefault.vmid + '">' + esc(dpDefaultName() + " (" + dpDefault.vmid + ", not running)") + '</option>');
    sel.innerHTML = opts.join("");
    sel.value = dpDefault ? String(dpDefault.vmid) : "";
    sel.onchange = async () => {
      const v = sel.value ? Number(sel.value) : null;
      const t = dpTargets.find(x => x.vmid === v);
      try {
        const saved = await api(path + "/settings", { method: "POST", body: JSON.stringify({ targetVmid: v,
          targetHost: v ? (t && /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/.test(t.name || "") ? t.name : (dpDefault && dpDefault.vmid === v ? dpDefault.host : null)) : null }) });
        dpDefault = saved.targetVmid ? { vmid: saved.targetVmid, host: saved.targetHost, name: t ? t.name : saved.targetHost, running: !!t } : null;
        dpTargets.forEach(x => x.isDefault = !!dpDefault && x.vmid === dpDefault.vmid);
        pilotEl("Status").textContent = dpDefault ? "Default target is now " + dpDefaultName() + "." : "No default target. Nothing runs on a VM until you pick one.";
      } catch (e) { pilotEl("Status").textContent = e.message; sel.value = dpDefault ? String(dpDefault.vmid) : ""; }
      dpRender();
    };
    const c = pilotEl("Cleanup");
    if (c) { c.disabled = !dpDefault; c.textContent = dpDefault ? "Clean up " + dpDefaultName() : "Clean up default target (none set)"; }
  }
  function dpCloseMenu() { if (dpMenuOpen) { dpMenuOpen = false; dpSyncMenu(); } }
  function dpSyncMenu() { const m = pilotEl("Menu"), b = pilotEl("More"); if (!m) return; m.hidden = !dpMenuOpen; b.setAttribute("aria-expanded", String(dpMenuOpen)); }

  function dpMmss(sec) { sec = Math.max(0, Math.round(sec || 0)); return Math.floor(sec / 60) + ":" + String(sec % 60).padStart(2, "0"); }
  function dpClock(sec) { return dpMmss(sec); }

  function dpRender() {
    spRender();
    dpRenderLatest();
    dpRenderChains();
    dpRenderCats();
    dpRenderSchedules();
    dpRenderRunBar();
    dpRenderDrawer();
    dpSyncMenu();
  }

  function dpRenderLatest() {
    const host = pilotEl("Latest"); if (!host) return;
    const chainRun = dpChains.map(c => c.lastRun).filter(Boolean).sort((a, b) => (b.endedAt || b.startedAt || 0) - (a.endedAt || a.startedAt || 0))[0];
    const catRun = dpLastRun;
    const newest = (!chainRun && !catRun) ? null
      : (!chainRun) ? { kind: "cat", at: catRun.at, name: "Category run", status: "ran" }
      : (!catRun) ? { kind: "chain", at: chainRun.endedAt || chainRun.startedAt, name: chainRun.name || chainRun.chainId, status: chainRun.status }
      : ((catRun.at || 0) > (chainRun.endedAt || chainRun.startedAt || 0)
        ? { kind: "cat", at: catRun.at, name: "Category run", status: "ran" }
        : { kind: "chain", at: chainRun.endedAt || chainRun.startedAt, name: chainRun.name || chainRun.chainId, status: chainRun.status });
    if (!newest && !(dpRunView && dpRunView.runs && dpRunView.runs.length)) { host.hidden = true; host.innerHTML = ""; return; }
    host.hidden = false;
    if (dpRunView && dpRunView.active) {
      const v = dpRunView.runs[0];
      host.innerHTML = '<span class="dp-strip-lbl">Live</span><span class="dp-strip-name">' + esc(v.name) + '</span>' +
        dpPill(v.state) + '<span class="dp-strip-meta">' + dpClock(v.elapsedSec) + ' · step ' + (v.currentStep || "—") + '</span>' +
        '<span class="dp-strip-sp"></span><button type="button" class="btn small btn-quiet" id="simDpStripExpand">Progress</button>';
      const btn = host.querySelector("#simDpStripExpand");
      if (btn) btn.onclick = () => { const p = pilotEl("RunPanel"); if (p) p.scrollIntoView({ behavior: "smooth", block: "nearest" }); };
      return;
    }
    const n = newest || { name: "Latest run", status: "", at: Date.now() };
    host.innerHTML = '<span class="dp-strip-lbl">Latest run</span><span class="dp-strip-name">' + esc(n.name) + '</span>' +
      (n.status ? dpStatusDot(n.status) + '<span class="dp-strip-st">' + esc(PILL[n.status] ? PILL[n.status][1] : n.status) + '</span>' : '') +
      '<span class="dp-strip-meta">' + dpAgo(n.at) + '</span>' +
      '<span class="dp-strip-sp"></span><button type="button" class="dp-strip-link" id="simDpActivity">View in Activity</button>';
    const ab = host.querySelector("#simDpActivity"); if (ab) ab.onclick = () => { try { location.hash = "#/activity"; } catch {} };
  }

  function dpRenderChains() {
    const host = pilotEl("Chains");
    if (host) host.innerHTML = "";
  }

  function dpFilteredCats() {
    const q = dpSearch.trim().toLowerCase();
    const filt = DP_FILTERS.find(f => f.id === dpFilter) || DP_FILTERS[0];
    return dpGridCats().filter(c => {
      if (!filt.match(c)) return false;
      if (!q) return true;
      if ((c.label || c.id).toLowerCase().includes(q) || c.id.includes(q)) return true;
      if (c.id === DP_CHAINS_ID) return dpChains.some(ch => (ch.name || ch.id).toLowerCase().includes(q));
      return false;
    });
  }

  function dpRenderCats() {
    const host = pilotEl("List"); if (!host) return;
    const cats = dpFilteredCats();
    const total = dpGridCats().length;
    host.innerHTML =
      '<div class="dp-sh"><span class="dp-lbl">Detections</span><span class="dp-sc">' + total + ' categor' + (total === 1 ? "y" : "ies") + '</span></div>' +
      '<div class="dp-bar">' +
        '<label class="dp-search"><span class="dp-search-ico" aria-hidden="true"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="7" cy="7" r="4.75"/><path d="m10.6 10.6 3.4 3.4"/></svg></span>' +
          '<input id="simDpSearch" type="search" placeholder="Search categories" value="' + esc(dpSearch) + '"></label>' +
        '<div class="dp-chips" id="simDpFilters">' + DP_FILTERS.map(f =>
          '<button type="button" class="dp-chip' + (dpFilter === f.id ? " on" : "") + '" data-filter="' + f.id + '">' + esc(f.label) + '</button>').join("") +
        '</div></div>' +
      (cats.length
        ? '<div class="dp-grid">' + cats.map(c => {
            const isChains = c.id === DP_CHAINS_ID;
            const on = isChains ? dpAllChainsSelected() : dpCatSel.has(c.id);
            const any = isChains ? dpChainSel.size > 0 : on;
            const st = isChains ? dpChainsAggStatus() : dpCatStatus(c.id);
            const n = c.count || (c.items && c.items.length) || 0;
            const unit = isChains ? ("chain" + (n === 1 ? "" : "s")) : (c.lane === "logs" ? ("log source" + (n === 1 ? "" : "s")) : ("detection" + (n === 1 ? "" : "s")));
            return '<div class="dp-cd' + (any ? " sel" : "") + '" data-cat="' + esc(c.id) + '">' +
              '<div class="dp-cd-r1"><div class="dp-ico">' + dpIco(DP_ICON[c.id] || "shield") + '</div>' +
                '<label class="dp-check' + (on ? " on" : "") + '"><input type="checkbox" ' + (on ? "checked " : "") + 'aria-label="Select ' + esc(c.label || c.id) + '"></label></div>' +
              '<div class="dp-cd-n">' + esc(c.label || c.id) + '</div>' +
              '<div class="dp-cd-r3"><span class="dp-cnt">' + n + ' ' + unit + '</span>' + dpStatusDot(st) + '</div>' +
            '</div>';
          }).join("") + '</div>'
        : '<p class="muted">No categories match.</p>');
    const search = host.querySelector("#simDpSearch");
    if (search) {
      search.oninput = () => { dpSearch = search.value; dpRenderCats(); dpRenderRunBar(); };
    }
    host.querySelectorAll("[data-filter]").forEach(btn => {
      btn.onclick = () => { dpFilter = btn.getAttribute("data-filter"); dpRender(); };
    });
    host.querySelectorAll("[data-cat]").forEach(card => {
      const id = card.getAttribute("data-cat");
      card.querySelector("input").onchange = (e) => {
        e.stopPropagation();
        if (id === DP_CHAINS_ID) dpToggleAllChains(e.target.checked);
        else if (e.target.checked) dpCatSel.add(id); else dpCatSel.delete(id);
        dpRender();
      };
      card.onclick = (e) => {
        if (e.target.closest("label,input")) return;
        dpOpenDrawer(id === DP_CHAINS_ID ? "chains" : "cat", id);
      };
    });
  }

  function dpOpenDrawer(kind, id) {
    dpDrawer = { kind, id, open: new Set() };
    dpDrawerQ = "";
    dpItemSel.clear();
    if (kind === "cat") {
      const c = dpCatById(id);
      (c && c.items || []).forEach(it => dpItemSel.add(it.id || it.scenario || it));
    } else if (kind === "chains") {
      dpChains.forEach(c => { if (dpChainSel.has(c.id)) dpItemSel.add(c.id); });
    } else {
      const c = dpChainById(id);
      (c && c.steps || []).forEach(st => dpItemSel.add(st.id));
    }
    dpRenderDrawer();
  }
  function dpCloseDrawer() { dpDrawer = null; dpItemSel.clear(); dpRenderDrawer(); }
  // Escape closes the open drawer (but leaves an open dialog to handle its own Escape).
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !dpDrawer || document.querySelector("dialog[open]")) return;
    event.preventDefault();
    dpCloseDrawer();
  });

  function dpRenderDrawer() {
    const host = pilotEl("Drawer"), scrim = pilotEl("DrawerScrim");
    if (!host || !scrim) return;
    if (!dpDrawer) { host.hidden = true; scrim.hidden = true; host.innerHTML = ""; return; }
    host.hidden = false; scrim.hidden = false;
    scrim.onclick = () => dpCloseDrawer();
    if (dpDrawer.kind === "cat") {
      const c = dpCatById(dpDrawer.id); if (!c) { dpCloseDrawer(); return; }
      const items = (c.items || []).filter(it => {
        const name = (it.title || it.name || it.label || it.id || "").toLowerCase();
        return !dpDrawerQ || name.includes(dpDrawerQ.toLowerCase());
      });
      const allIds = (c.items || []).map(it => it.id || it.scenario || it);
      const selectedN = allIds.filter(id => dpItemSel.has(id)).length;
      host.innerHTML =
        '<div class="dp-dh"><div class="dp-ico">' + dpIco(DP_ICON[c.id] || "shield") + '</div>' +
          '<div class="dp-dt"><div class="dp-dt-t">' + esc(c.label || c.id) + '</div>' +
            '<div class="dp-dt-m">' + (c.count || allIds.length) + (c.lane === "logs" ? " log sources" : " detections") + '</div></div>' +
          '<button type="button" class="dp-x" id="simDpDrawerClose" aria-label="Close">✕</button></div>' +
        '<div class="dp-dsearch"><label class="dp-search"><span class="dp-search-ico" aria-hidden="true"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="7" cy="7" r="4.75"/><path d="m10.6 10.6 3.4 3.4"/></svg></span>' +
          '<input id="simDpDrawerSearch" type="search" placeholder="Search detections" value="' + esc(dpDrawerQ) + '"></label></div>' +
        '<div class="dp-dtools"><button type="button" class="btn small btn-quiet" id="simDpDrawerAll">' +
          (selectedN === allIds.length && allIds.length ? "Clear all" : "Select all") + '</button>' +
          '<span class="dp-sc">' + selectedN + ' selected</span></div>' +
        '<div class="dp-dlist">' + items.map(it => {
          const id = it.id || it.scenario || it;
          const title = it.title || it.name || it.label || id;
          const on = dpItemSel.has(id);
          return '<label class="dp-dr"><span class="dp-check' + (on ? " on" : "") + '"><input type="checkbox" data-item="' + esc(id) + '" ' + (on ? "checked " : "") + '></span>' +
            '<span class="dp-drn">' + esc(title) + '</span>' + dpStatusDot(dpCatStatus(c.id)) + '</label>';
        }).join("") + (items.length ? "" : '<p class="muted">No matches.</p>') + '</div>' +
        '<div class="dp-dfoot">' +
          '<div class="dp-ft"><span class="dp-lbl">Run on</span>' + dpTargetChipsHtml() + '</div>' +
          '<div class="dp-fb">' +
            '<button type="button" class="btn" id="simDpDrawerSched">Schedule</button>' +
            '<button type="button" class="btn btn-primary" id="simDpDrawerRun"' + (selectedN && (c.lane === "logs" || dpTgtSel.size) ? "" : " disabled") + '>' + (c.lane === "logs" ? "Populate Fusion" : ("Run " + selectedN + " detection" + (selectedN === 1 ? "" : "s"))) + '</button>' +
          '</div></div>';
      host.querySelector("#simDpDrawerClose").onclick = () => dpCloseDrawer();
      const ds = host.querySelector("#simDpDrawerSearch");
      if (ds) ds.oninput = () => { dpDrawerQ = ds.value; dpRenderDrawer(); };
      host.querySelector("#simDpDrawerAll").onclick = () => {
        if (selectedN === allIds.length) { allIds.forEach(id => dpItemSel.delete(id)); dpCatSel.delete(c.id); }
        else { allIds.forEach(id => dpItemSel.add(id)); dpCatSel.add(c.id); }
        dpRender();
      };
      host.querySelectorAll("[data-item]").forEach(inp => {
        inp.onchange = () => {
          const id = inp.getAttribute("data-item");
          if (inp.checked) dpItemSel.add(id); else dpItemSel.delete(id);
          if (allIds.some(x => dpItemSel.has(x))) dpCatSel.add(c.id); else dpCatSel.delete(c.id);
          dpRender();
        };
      });
      host.querySelector("#simDpDrawerSched").onclick = () => { if (!dpCatSel.has(c.id)) { dpCatSel.add(c.id); allIds.forEach(id => dpItemSel.add(id)); } dpToggleSchedForm(true); };
      host.querySelector("#simDpDrawerRun").onclick = () => { dpCatSel.add(c.id); dpRun(); };
      dpBindTargetChips(host);
    } else if (dpDrawer.kind === "chains") {
      dpRenderChainsDrawer(host);
    } else {
      const c = dpChainById(dpDrawer.id); if (!c) { dpCloseDrawer(); return; }
      const steps = c.steps || [];
      const on = dpChainSel.has(c.id);
      host.innerHTML =
        '<div class="dp-dh"><div class="dp-ico">' + dpIco("link") + '</div>' +
          '<div class="dp-dt"><div class="dp-dt-t">' + esc(c.name) + '</div>' +
            '<div class="dp-dt-m">' + c.stepCount + ' steps · ~' + Math.max(1, Math.round((c.totalDelaySec || 0) / 60)) + ' min</div></div>' +
          '<button type="button" class="dp-x" id="simDpDrawerClose" aria-label="Close">✕</button></div>' +
        (c.story ? '<p class="dp-dstory">' + esc(c.story) + '</p>' : '') +
        '<div class="dp-dlist">' + steps.map(st => {
          const lr = c.lastRun || {};
          const hit = (st.lane === "container" ? (lr.logSteps || []) : (lr.steps || [])).find(x => x.stepId === st.id);
          return '<div class="dp-dr dp-dr-static"><span class="dp-dr-n">' + st.n + '</span>' +
            '<span class="dp-drn">' + esc(st.title || st.id) + (st.lane === "container" ? ' <span class="chip dp-method">log</span>' : '') + '</span>' +
            dpStatusDot(hit && hit.status) + '</div>';
        }).join("") + '</div>' +
        '<div class="dp-dfoot">' +
          '<div class="dp-ft"><span class="dp-lbl">Run on</span>' + dpTargetChipsHtml() + '</div>' +
          '<div class="dp-fb">' +
            '<button type="button" class="btn" id="simDpDrawerSched">Schedule</button>' +
            '<button type="button" class="btn btn-primary" id="simDpDrawerRun"' + (dpTgtSel.size ? "" : " disabled") + '>' + (on ? "Run chain" : "Select & run") + '</button>' +
          '</div></div>';
      host.querySelector("#simDpDrawerClose").onclick = () => dpCloseDrawer();
      host.querySelector("#simDpDrawerSched").onclick = () => { dpChainSel.add(c.id); dpToggleSchedForm(true); };
      host.querySelector("#simDpDrawerRun").onclick = () => { dpChainSel.add(c.id); dpRun(); };
      dpBindTargetChips(host);
    }
  }


  function dpRenderChainsDrawer(host) {
    const openSet = (dpDrawer && dpDrawer.open) || new Set();
    const q = dpDrawerQ.trim().toLowerCase();
    const list = dpChains.filter(c => !q || (c.name || c.id).toLowerCase().includes(q) || (c.story || "").toLowerCase().includes(q));
    const selectedN = dpChains.filter(c => dpChainSel.has(c.id)).length;
    host.innerHTML =
      '<div class="dp-dh"><div class="dp-ico">' + dpIco("link") + '</div>' +
        '<div class="dp-dt"><div class="dp-dt-t">Attack chains</div>' +
          '<div class="dp-dt-m">' + dpChains.length + ' chain' + (dpChains.length === 1 ? "" : "s") + '</div></div>' +
        '<button type="button" class="dp-x" id="simDpDrawerClose" aria-label="Close">✕</button></div>' +
      '<div class="dp-dsearch"><label class="dp-search"><span class="dp-search-ico" aria-hidden="true"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="7" cy="7" r="4.75"/><path d="m10.6 10.6 3.4 3.4"/></svg></span>' +
        '<input id="simDpDrawerSearch" type="search" placeholder="Search chains" value="' + esc(dpDrawerQ) + '"></label></div>' +
      '<div class="dp-dtools"><button type="button" class="btn small btn-quiet" id="simDpDrawerAll">' +
        (selectedN === dpChains.length && dpChains.length ? "Clear all" : "Select all") + '</button>' +
        '<span class="dp-sc">' + selectedN + ' selected</span></div>' +
      '<div class="dp-dlist">' + list.map(c => {
        const on = dpChainSel.has(c.id);
        const st = dpChainStatus(c);
        const mins = Math.max(1, Math.round((c.totalDelaySec || 0) / 60));
        const opened = openSet.has(c.id);
        const steps = c.steps || [];
        return '<details class="dp-dx" data-chain="' + esc(c.id) + '"' + (opened ? " open" : "") + '>' +
          '<summary class="dp-dx-sum">' +
            '<span class="dp-check' + (on ? " on" : "") + '" data-chain-check="' + esc(c.id) + '"><input type="checkbox" ' + (on ? "checked " : "") + 'aria-label="Select ' + esc(c.name) + '"></span>' +
            '<span class="dp-dx-main"><span class="dp-drn">' + esc(c.name) + '</span>' +
              '<span class="dp-sc">' + c.stepCount + ' steps · ~' + mins + ' min' +
                (c.lastRun ? ' · ' + (st ? esc(PILL[st] ? PILL[st][1] : st) : "Ran") + ' ' + dpAgo(c.lastRun.endedAt || c.lastRun.startedAt) : '') +
              '</span></span>' +
            dpStatusDot(st) +
          '</summary>' +
          (c.story ? '<p class="dp-dstory">' + esc(c.story) + '</p>' : '') +
          '<div class="dp-dx-steps">' + steps.map(st => {
            const lr = c.lastRun || {};
            const hit = (st.lane === "container" ? (lr.logSteps || []) : (lr.steps || [])).find(x => x.stepId === st.id);
            return '<div class="dp-dr dp-dr-static"><span class="dp-dr-n">' + st.n + '</span>' +
              '<span class="dp-drn">' + esc(st.title || st.id) + (st.lane === "container" ? ' <span class="chip dp-method">log</span>' : '') + '</span>' +
              dpStatusDot(hit && hit.status) + '</div>';
          }).join("") + '</div></details>';
      }).join("") + (list.length ? "" : '<p class="muted">No matches.</p>') + '</div>' +
      '<div class="dp-dfoot">' +
        '<div class="dp-ft"><span class="dp-lbl">Run on</span>' + dpTargetChipsHtml() + '</div>' +
        '<div class="dp-fb">' +
          '<button type="button" class="btn" id="simDpDrawerSched">Schedule</button>' +
          '<button type="button" class="btn btn-primary" id="simDpDrawerRun"' + (selectedN && dpTgtSel.size ? "" : " disabled") + '>Run ' + selectedN + ' chain' + (selectedN === 1 ? "" : "s") + '</button>' +
        '</div></div>';
    host.querySelector("#simDpDrawerClose").onclick = () => dpCloseDrawer();
    const ds = host.querySelector("#simDpDrawerSearch");
    if (ds) ds.oninput = () => { dpDrawerQ = ds.value; dpRenderDrawer(); };
    host.querySelector("#simDpDrawerAll").onclick = () => { dpToggleAllChains(selectedN !== dpChains.length); dpRender(); };
    host.querySelectorAll("details.dp-dx").forEach(d => {
      d.ontoggle = () => {
        if (!dpDrawer.open) dpDrawer.open = new Set();
        if (d.open) dpDrawer.open.add(d.getAttribute("data-chain"));
        else dpDrawer.open.delete(d.getAttribute("data-chain"));
      };
    });
    host.querySelectorAll("[data-chain-check]").forEach(box => {
      box.onclick = (e) => e.stopPropagation();
      box.querySelector("input").onchange = (e) => {
        e.stopPropagation();
        const id = box.getAttribute("data-chain-check");
        if (e.target.checked) dpChainSel.add(id); else dpChainSel.delete(id);
        dpRender();
      };
    });
    host.querySelector("#simDpDrawerSched").onclick = () => {
      if (!dpChainSel.size) dpToggleAllChains(true);
      dpToggleSchedForm(true);
    };
    host.querySelector("#simDpDrawerRun").onclick = () => {
      if (!dpChainSel.size) dpToggleAllChains(true);
      dpRun();
    };
    dpBindTargetChips(host);
  }

  function dpBindTargetChips(root) {
    if (!root) return;
    root.querySelectorAll("[data-vmid]").forEach(btn => {
      btn.onclick = (e) => {
        e.preventDefault(); e.stopPropagation();
        if (btn.disabled || btn.getAttribute("aria-disabled") === "true") return;
        const v = Number(btn.getAttribute("data-vmid"));
        if (dpTgtSel.has(v)) { if (dpTgtSel.size > 1) dpTgtSel.delete(v); }
        else dpTgtSel.add(v);
        dpRender();
      };
    });
  }
  // Detection Pack chip per target: vX (installed), Update to vX (older), Not installed, Not checked.
  function dpPackChipHtml(t) {
    if (t.os === "linux" || t.packState === "unsupported") return "";
    const busy = t.packBusy ? (t.packBusy === "install" ? "Installing…" : "Checking…") : null;
    const state = busy ? "busy" : (t.packState || "unknown");
    const label = busy || t.packLabel || "Not checked";
    const tip = state === "installed" ? "Detection Pack " + label + " is installed on this VM."
      : state === "outdated" ? "This VM has Detection Pack " + (t.packVersion ? "v" + t.packVersion : "an older version") + ". Update it to match this LabOps."
      : state === "missing" ? "The Detection Pack isn’t on this VM yet. Install it before running detections here."
      : state === "busy" ? "Working on this VM…"
      : (t.packReason || "LabOps hasn’t checked this VM for the Detection Pack yet.");
    return '<span class="dp-packchip ' + esc(state) + '" title="' + esc(tip) + '">' + esc(label) + '</span>';
  }
  function dpTargetChipsHtml() {
    return '<span class="dp-chips">' + dpTargets.map(t => {
      const linux = t.os === "linux" || t.packState === "unsupported";
      const on = !linux && dpTgtSel.has(t.vmid);
      return '<button type="button" class="dp-vm' + (on ? " on" : "") + (linux ? " linux" : "") + '" data-vmid="' + t.vmid + '"' +
        (linux ? ' aria-disabled="true" data-tip="The Detection Pack runs on Windows only."' : "") + '>' +
        '<span class="dp-dot' + (on ? " ok" : " hollow") + '"></span>' + esc(t.name || ("VM " + t.vmid)) +
        ' <span class="dp-vm-id">' + t.vmid + '</span>' + (linux ? '<span class="dp-packchip unsupported">Windows only</span>' : dpPackChipHtml(t)) + '</button>';
    }).join("") + '</span>';
  }
  function dpPackNeedsInstall(t) { return t.os !== "linux" && ["missing", "outdated"].includes(t.packState) && !t.packBusy; }
  function dpSelectedNeedingInstall() { return dpTargets.filter(t => dpTgtSel.has(t.vmid) && dpPackNeedsInstall(t)); }
  async function dpRefreshTargets() {
    const tgt = await dpGet("targets").catch(() => null);
    if (!tgt) return;
    dpTargets = tgt.targets || [];
    dpDefault = tgt.defaultTarget || null;
    dpRenderDefault();
  }
  let dpPackPoll = null;
  function dpWatchPackJobs() {
    if (dpPackPoll) return;
    dpPackPoll = setInterval(async () => {
      await dpRefreshTargets();
      dpRender();
      if (!dpTargets.some(t => t.packBusy)) { clearInterval(dpPackPoll); dpPackPoll = null; }
    }, 2500);
  }
  async function dpInstallPack(ids) {
    if (!ids.length) return;
    try {
      await dpPost("install", { targets: ids });
      ids.forEach(id => { const t = dpTargets.find(x => x.vmid === id); if (t) t.packBusy = "install"; });
      pilotEl("Status").textContent = "Installing the Detection Pack on " + ids.length + " VM" + (ids.length === 1 ? "" : "s") + "…";
      dpRender(); dpWatchPackJobs();
    } catch (e) { pilotEl("Status").textContent = e.message; }
  }
  // Run on a VM without the pack: a short inline notice in the run bar, right above Run now, with an
  // Install action. LabOps never installs on its own.
  let dpPackNotice = null; // vmid[] while the notice is shown
  function dpPackNoticeHtml() {
    const ids = (dpPackNotice || []).filter(id => { const t = dpTargets.find(x => x.vmid === id); return !t || !["installed", "outdated"].includes(t.packState); });
    dpPackNotice = ids.length ? ids : null;
    if (!dpPackNotice) return "";
    const names = ids.map(id => { const t = dpTargets.find(x => x.vmid === id); return t ? (t.name || ("VM " + id)) : ("VM " + id); });
    return '<div class="dp-packnotice" role="status"><span>The Detection Pack isn’t installed on ' + esc(names.join(", ")) + '.</span>' +
      '<button type="button" class="btn small" id="simDpInstallMissing" title="Copies the Detection Pack bundled with this LabOps to this VM. Run again once it’s installed.">Install detection pack</button></div>';
  }
  function dpShowPackMissing(ids) {
    dpPackNotice = ids.slice();
    dpRenderRunBar();
  }
  async function dpProbePacks() {
    const ids = dpTargets.filter(t => t.os !== "linux" && !t.packBusy).map(t => t.vmid);
    if (!ids.length) return;
    try { await dpPost("probe", { targets: ids }); dpWatchPackJobs(); } catch { /* probing is best effort */ }
  }

  function dpRenderRunBar() {
    const host = pilotEl("RunBar"); if (!host) return;
    const n = dpCatSel.size + dpChainSel.size;
    if (!n) { host.hidden = true; host.innerHTML = ""; return; }
    host.hidden = false;
    const parts = [];
    if (dpChainSel.size) parts.push(dpChainSel.size + " chain" + (dpChainSel.size === 1 ? "" : "s"));
    if (dpCatSel.size) parts.push(dpCatSel.size + " categor" + (dpCatSel.size === 1 ? "y" : "ies"));
    host.innerHTML =
      '<div class="dp-sum"><span class="dp-cnt-b">' + n + ' selected</span>' +
        '<span class="dp-sc">' + parts.join(" · ") + ' · <button type="button" class="dp-link" id="simDpClear">Clear</button></span></div>' +
      '<div class="dp-tg" id="simDpBarTargets">' + dpTargetChipsHtml() + '</div>' + dpPackNoticeHtml() +
      '<span class="dp-sp"></span><span class="dp-actions">' +
      (dpSelectedNeedingInstall().length ? '<button type="button" class="btn" id="simDpInstallPack" title="Copies the Detection Pack bundled with this LabOps to the selected VMs that don’t have it or have an older version.">Install on selected (' + dpSelectedNeedingInstall().length + ')</button>' : "") +
      '<button type="button" class="btn" id="simDpSchedule">Schedule</button>' +
      '<button type="button" class="btn btn-primary" id="simDpRun"' + (pilotBusy || (!(dpCatSel.size || dpChainSel.size)) || (([...dpCatSel].some(id => dpCatLane(id) !== "logs") || dpChainSel.size) && !dpTgtSel.size) ? " disabled" : "") + '>Run now</button></span>';
    host.querySelector("#simDpClear").onclick = () => { dpCatSel.clear(); dpChainSel.clear(); dpItemSel.clear(); dpRender(); };
    host.querySelector("#simDpSchedule").onclick = () => dpToggleSchedForm(true);
    host.querySelector("#simDpRun").onclick = () => dpRun();
    const ib = host.querySelector("#simDpInstallPack");
    if (ib) ib.onclick = () => dpInstallPack(dpSelectedNeedingInstall().map(t => t.vmid));
    const nb = host.querySelector("#simDpInstallMissing");
    if (nb) nb.onclick = () => { const ids = (dpPackNotice || []).slice(); dpPackNotice = null; dpInstallPack(ids); };
    dpBindTargetChips(host);
  }

  // ---- progress panel (unchanged behaviour, softer chrome) ----
  const STEP_LABEL = { pending: "Pending", running: "Running", done: "Done", failed: "Failed", blocked: "Blocked", skipped: "Skipped" };
  const RUN_PILL = { queued: ["", "Queued"], running: ["busy", "Running"], done: ["ok", "Done"], "done-with-failures": ["attention", "Done · some failed"],
    failed: ["error", "Failed"], blocked: ["error", "Blocked"], interrupted: ["attention", "Interrupted"] };
  function dpRunSummary(runs) {
    return runs.map(v => v.name + ": " + v.done + "/" + v.total + " steps done" + (v.failed ? ", " + v.failed + " failed" : "") +
      (v.state === "running" ? " (running, " + dpClock(v.elapsedSec) + ")" : "")).join(" · ");
  }
  function dpRenderRunPanel() {
    const host = pilotEl("RunPanel"); if (!host) return;
    const runs = (dpRunView && dpRunView.runs) || [];
    if (!runs.length || !(dpRunView && dpRunView.active) && !runs.some(v => v.state === "running")) {
      // Keep the latest finished batch collapsed under the strip; only show the panel while active or just finished with failures
      if (!runs.some(v => v.state === "running" || v.state === "queued" || v.state === "failed" || v.state === "done-with-failures")) {
        host.innerHTML = ""; return;
      }
    }
    host.innerHTML = '<h3 class="dp-h3">Latest attack chain run</h3>' + runs.map(v => {
      const live = v.state === "running";
      const open = dpRunOpen.has(v.runId) ? dpRunOpen.get(v.runId) : (live || v.state === "queued" || v.state === "failed" || v.state === "done-with-failures" || runs.length === 1);
      const pd = RUN_PILL[v.state] || ["", v.state];
      const pct = v.total ? Math.round(100 * (v.done + v.failed + v.blocked) / v.total) : 0;
      const sub = live && v.currentStep ? "Step " + v.currentStep + " of " + v.total + " · " + esc(v.currentTitle || "")
        : v.done + " of " + v.total + " done" + (v.failed ? " · " + v.failed + " failed" : "");
      return '<details class="dp-run" data-run="' + esc(v.runId) + '"' + (open ? " open" : "") + '>' +
        '<summary><span class="dp-run-name">' + esc(v.name) + '</span><span class="chip dp-pill ' + esc(pd[0]) + '">' + esc(pd[1]) + '</span>' +
        '<span class="dp-run-time dp-run-elapsed"' + (live ? ' data-start="' + v.startedAt + '"' : '') + '>' + dpClock(v.elapsedSec) + '</span></summary>' +
        '<div class="dp-run-bar" aria-hidden="true"><span class="' + (v.failed || v.blocked ? "has-fail" : "") + '" style="width:' + pct + '%"></span></div>' +
        '<p class="dp-run-sub">' + sub + '</p>' +
        '<ol class="dp-run-steps">' + v.steps.map(x =>
          '<li class="dp-rs dp-rs-' + esc(x.state) + '"><span class="dp-rs-n">' + x.n + '</span>' +
          '<span class="dp-rs-main"><span class="dp-rs-title">' + esc(x.title || x.id) + '</span>' +
          (x.detail ? '<span class="dp-rs-detail">' + esc(x.detail) + '</span>' : '') + '</span>' +
          '<span class="dp-rs-state">' + esc(STEP_LABEL[x.state] || x.state) + '</span></li>').join("") + '</ol></details>';
    }).join("");
    host.querySelectorAll("details.dp-run").forEach(d => { d.ontoggle = () => dpRunOpen.set(d.getAttribute("data-run"), d.open); });
  }
  async function dpPollRun() {
    const r = await dpGet("chains/status");
    dpRunView = r; dpRunSkew = (r.serverNow || Date.now()) - Date.now();
    dpRenderRunPanel(); dpRenderLatest();
    if (!r.active) {
      const miss = [...new Set((r.runs || []).filter(v => (v.steps || []).some(st => st.detail === "pack-missing")).map(v => v.vmid).filter(Boolean))];
      if (miss.length && dpPackMissingShown !== miss.join(",")) { dpPackMissingShown = miss.join(","); dpRefreshTargets().then(() => { dpRender(); dpShowPackMissing(miss); }); }
    }
    if (r.active) dpWatchRun();
    else if (dpRunTimer) { clearInterval(dpRunTimer); dpRunTimer = null; dpGet("chains").then(c => { dpChains = c.chains || []; dpRenderChains(); dpRenderCats(); if (dpDrawer && (dpDrawer.kind === "chains" || dpDrawer.kind === "chain")) dpRenderDrawer(); dpRenderLatest(); }).catch(() => {}); }
    return r;
  }
  function dpWatchRun() {
    if (dpRunTimer) return;
    dpRunTimer = setInterval(() => {
      if (!pilotNode) { clearInterval(dpRunTimer); dpRunTimer = null; return; }
      dpRunTick++;
      pilotNode.querySelectorAll(".dp-run-elapsed[data-start]").forEach(n => { n.textContent = dpClock((Date.now() + dpRunSkew - Number(n.getAttribute("data-start"))) / 1000); });
      if (dpRunTick % 3 === 0) dpPollRun().catch(() => {});
    }, 1000);
  }
  function dpWatchChains() {
    if (dpChainTimer) return;
    dpChainTimer = setInterval(async () => {
      if (!pilotNode) { clearInterval(dpChainTimer); dpChainTimer = null; return; }
      try {
        const r = await dpGet("chains"); dpChains = r.chains || []; dpRenderChains(); dpRenderCats(); if (dpDrawer && (dpDrawer.kind === "chains" || dpDrawer.kind === "chain")) dpRenderDrawer(); dpRenderLatest();
        if (!dpChains.some(c => c.lastRun && c.lastRun.status === "running")) { clearInterval(dpChainTimer); dpChainTimer = null; }
      } catch {}
    }, 15000);
  }

  function dpCatLane(id) {
    const c = (dpCat && dpCat.categories || []).find(x => x.id === id);
    return (c && c.lane) || "vm";
  }
  // Populate runs in the background on the server; this starts it and follows progress until it ends.
  async function dpPopulateFusion(categories) {
    await dpPost("populate-fusion", { categories: categories && categories.length ? categories : undefined, paceMs: 250 });
    pilotEl("Status").textContent = "Populate Fusion started…";
    return dpFollowPopulate();
  }
  function dpFollowPopulate() {
    return new Promise((resolve) => {
      const tick = async () => {
        if (!pilotNode) return resolve(null);
        let job = null; try { job = await dpGet("populate-fusion"); } catch (e) { pilotEl("Status").textContent = e.message; return resolve(null); }
        if (job.status === "running") {
          pilotEl("Status").textContent = "Populating Fusion: " + (job.sent || 0) + (job.total ? "/" + job.total : "") + " log variants sent, " + (job.accepted || 0) + " accepted…";
          dpPopTimer = setTimeout(tick, 2000); return;
        }
        if (job.status === "completed") {
          pilotEl("Status").textContent = "Populate Fusion: accepted " + (job.accepted || 0) + "/" + (job.entryCount || 0) +
            " log variants (" + (job.lineCount || 0) + " records) · finished " + dpWhen(job.endedAt || Date.now()) +
            ". Check Central Data Lake and detections in about 5–15 minutes.";
          dpLastRun = { at: job.endedAt || Date.now(), runId: "populate-" + (job.startedAt || Date.now()), results: job.results || [] };
          dpRender();
        } else if (job.status !== "idle") {
          pilotEl("Status").textContent = job.message || job.error || ("Populate Fusion ended: " + job.status);
        }
        resolve(job);
      };
      tick();
    });
  }
  async function dpRun() {
    if (pilotBusy) return;
    const cats = [...dpCatSel].filter(id => id !== DP_CHAINS_ID), tgts = [...dpTgtSel], chains = [...dpChainSel];
    const logCats = cats.filter(id => dpCatLane(id) === "logs");
    const vmCats = cats.filter(id => dpCatLane(id) !== "logs");
    if (!cats.length && !chains.length) return;
    if (!connected()) { pilotEl("Status").textContent = NOT_CONNECTED; return; }
    if ((vmCats.length || chains.length) && !tgts.length) {
      pilotEl("Status").textContent = dpTargets.length ? "Select a target VM for VM categories or attack chains."
        : "No running VMs to run on. Start a Windows VM in Lab, then come back.";
      return;
    }
    const missing = (vmCats.length || chains.length) ? dpTargets.filter(t => tgts.includes(t.vmid) && t.os !== "linux" && t.packState === "missing") : [];
    if (missing.length) {
      dpShowPackMissing(missing.map(t => t.vmid));
      return;
    }
    pilotBusy = true; dpRenderRunBar();
    try {
      if (chains.length) {
        await dpPost("chains/run", { chains, targets: tgts });
        const r = await dpGet("chains").catch(() => null); if (r) dpChains = r.chains || [];
        dpRenderChains(); dpRenderCats(); dpWatchChains(); dpPollRun();
        pilotEl("Status").textContent = "Started " + chains.length + " attack chain" + (chains.length === 1 ? "" : "s") + " — live progress below.";
      }
      if (logCats.length) {
        pilotEl("Status").textContent = "Populating Fusion with " + logCats.length + " log categor" + (logCats.length === 1 ? "y" : "ies") + "…";
        await dpPopulateFusion(logCats);
      }
      if (vmCats.length) {
        pilotEl("Status").textContent = "Running " + vmCats.length + " categor" + (vmCats.length === 1 ? "y" : "ies") + " on " + tgts.length + " target" + (tgts.length === 1 ? "" : "s") + "…";
        const res = await dpPost("run", { categories: vmCats, targets: tgts });
        const miss = [...new Set((res.results || []).filter(r => r.packMissing).map(r => r.vmid))];
        if (miss.length) { await dpRefreshTargets(); dpRender(); dpShowPackMissing(miss); return; }
        dpLastRun = { at: Date.now(), runId: res.runId, results: res.results || [] };
        dpRuns = [{ at: dpLastRun.at, scheduleId: null, categories: vmCats, targets: tgts, result: "run now" }].concat(dpRuns).slice(0, 20);
        const ran = (res.results || []).filter(r => ["ran", "detected"].includes(r.status)).length;
        pilotEl("Status").textContent = "Ran " + ran + " detection job(s) · run " + esc(res.runId || "") + ". Check results in a minute.";
      }
      dpRender();
    } catch (e) { pilotEl("Status").textContent = e.message; }
    finally { pilotBusy = false; dpRenderRunBar(); }
  }

  async function dpMenuAction(act) {
    dpMenuOpen = false; dpSyncMenu();
    if (pilotBusy) return;
    if (act !== "cleanup" && !connected()) { pilotEl("Status").textContent = NOT_CONNECTED; return; }
    if (act === "cleanup") {
      if (!dpDefault) { pilotEl("Status").textContent = "Pick a default target under Options first."; return; }
      const name = dpDefaultName();
      pilotBusy = true; pilotEl("Status").textContent = "Cleaning up the Detect pack on " + name + "…";
      try { const r = await dpPost("cleanup", { vmid: dpDefault.vmid }); dpLastRun = null; pilotEl("Status").textContent = "Cleaned up " + name + " (" + (r.status || "requested") + ")."; dpRender(); }
      catch (e) { pilotEl("Status").textContent = e.message; } finally { pilotBusy = false; dpRenderRunBar(); }
      return;
    }
    if (act === "populate") {
      pilotBusy = true; dpRenderRunBar();
      pilotEl("Status").textContent = "Populating Fusion with the full log variety set…";
      try { await dpPopulateFusion(); dpRender(); }
      catch (e) { pilotEl("Status").textContent = e.message; }
      finally { pilotBusy = false; dpRenderRunBar(); }
      return;
    }
    pilotBusy = true; dpRenderRunBar();
    pilotEl("Status").textContent = act === "preview" ? "Building preview…" : "Checking Fusion for detections…";
    try {
      const day = pilotEl("Day") ? pilotEl("Day").value || undefined : undefined;
      if (act === "preview") {
        const res = await api(path + "/pilot/preview", { method: "POST", body: JSON.stringify({ tenantId: data.tenant.id, day }) });
        pilotEl("Status").textContent = (res.scenarios || []).length + " log scenario(s) ready · HTTP Ingest " + (res.integrationId ? "configured" : "not configured") + ".";
      } else {
        const cv = await dpPollRun().catch(() => null);
        if (!dpLastRun) {
          pilotEl("Status").textContent = cv && cv.runs.length ? dpRunSummary(cv.runs) : "Run something first, then check results.";
          return;
        }
        const res = await api(path + "/pilot/poll", { method: "POST", body: JSON.stringify({ tenantId: data.tenant.id, runId: dpLastRun.runId }) });
        const sum = res.summary || {};
        (res.results || []).forEach(x => { if (x.scenario && dpLastRun) { const hit = dpLastRun.results.find(r => r.scenario === x.scenario); if (hit) hit.status = x.seenMs ? "detected" : (x.state || x.status || "not-detected"); } });
        pilotEl("Status").textContent = "Checked Fusion · " + (sum.seen || 0) + " detected / " + (sum.pending || 0) + " pending / " + (sum.missing || 0) + " not seen yet.";
        dpRender();
      }
    } catch (e) { pilotEl("Status").textContent = e.message; } finally { pilotBusy = false; dpRenderRunBar(); }
  }

  function dpToggleSchedForm(force) {
    dpSchedOpen = force === true ? true : force === false ? false : !dpSchedOpen;
    dpRenderSchedForm();
  }
  function dpRenderSchedForm() {
    const host = pilotEl("SchedForm"); if (!host) return;
    host.hidden = !dpSchedOpen;
    if (!dpSchedOpen) { host.innerHTML = ""; return; }
    host.innerHTML =
      '<div class="dp-sf-row"><label>Repeat <select id="simDpSfType"><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="interval">Every N hours</option></select></label>' +
        '<label id="simDpSfTimeW">at <input id="simDpSfTime" type="time" value="09:00"></label>' +
        '<label id="simDpSfDayW" hidden>on <select id="simDpSfDay"><option value="mon">Mon</option><option value="tue">Tue</option><option value="wed">Wed</option><option value="thu">Thu</option><option value="fri">Fri</option><option value="sat">Sat</option><option value="sun">Sun</option></select></label>' +
        '<label id="simDpSfHoursW" hidden>every <input id="simDpSfHours" type="number" min="1" max="168" value="6"> h</label></div>' +
      '<p class="dp-sf-note muted">Runs the selected categories (' + (dpCatSel.size || 0) + ') and attack chains (' + (dpChainSel.size || 0) + ') on the selected targets (' + (dpTgtSel.size || 0) + ').</p>' +
      '<div class="dp-sf-row"><button class="btn btn-primary small" id="simDpSfSave" type="button">Save schedule</button>' +
      '<button class="btn btn-quiet small" id="simDpSfCancel" type="button">Cancel</button></div>';
    const type = host.querySelector("#simDpSfType");
    const sync = () => {
      host.querySelector("#simDpSfTimeW").hidden = type.value === "interval";
      host.querySelector("#simDpSfDayW").hidden = type.value !== "weekly";
      host.querySelector("#simDpSfHoursW").hidden = type.value !== "interval";
    };
    type.onchange = sync; sync();
    host.querySelector("#simDpSfCancel").onclick = () => dpToggleSchedForm(false);
    host.querySelector("#simDpSfSave").onclick = async () => {
      if (!dpCatSel.size && !dpChainSel.size) { pilotEl("Status").textContent = "Select at least one category or chain."; return; }
      if (!dpTgtSel.size) { pilotEl("Status").textContent = "Select a target."; return; }
      const body = {
        categories: [...dpCatSel].filter(id => id !== DP_CHAINS_ID), chains: [...dpChainSel], targets: [...dpTgtSel],
        recurrence: type.value === "interval"
          ? { type: "interval", hours: Number(host.querySelector("#simDpSfHours").value) || 6 }
          : type.value === "weekly"
            ? { type: "weekly", time: host.querySelector("#simDpSfTime").value, weekday: host.querySelector("#simDpSfDay").value }
            : { type: "daily", time: host.querySelector("#simDpSfTime").value },
      };
      try {
        const s = await dpPost("schedules", body);
        dpSchedules = [s].concat(dpSchedules);
        dpToggleSchedForm(false);
        pilotEl("Status").textContent = "Saved schedule " + esc(s.id) + ".";
        dpRenderSchedules();
      } catch (e) { pilotEl("Status").textContent = e.message; }
    };
  }

  function dpRenderSchedules() {
    const host = pilotEl("Schedules"); if (!host) return;
    if (!dpSchedules.length) { host.innerHTML = ""; return; }
    host.innerHTML = '<div class="dp-sh"><span class="dp-lbl">Schedules</span></div><ul class="dp-sched-list">' +
      dpSchedules.map(s => '<li><span class="dp-sc">' + esc(s.summary || "") + '</span> · ' +
        ((s.categories || []).length + (s.chains || []).length) + ' items · ' + (s.targets || []).length + ' target(s)' +
        (s.enabled === false ? ' · <span class="muted">paused</span>' : '') +
        ' <button type="button" class="btn small btn-quiet" data-sid="' + esc(s.id) + '" data-sa="toggle">' + (s.enabled === false ? "Enable" : "Pause") + '</button>' +
        ' <button type="button" class="btn small btn-quiet" data-sid="' + esc(s.id) + '" data-sa="delete" title="Delete">✕</button></li>').join("") + '</ul>';
    host.querySelectorAll("button[data-sid]").forEach(btn => {
      btn.onclick = async () => {
        const id = btn.getAttribute("data-sid"), sa = btn.getAttribute("data-sa");
        try {
          if (sa === "delete") { await dpPost("schedules/delete", { id }); dpSchedules = dpSchedules.filter(s => s.id !== id); }
          else {
            const enabled = btn.textContent === "Enable";
            const s = await dpPost("schedules/update", { id, enabled });
            const i = dpSchedules.findIndex(x => x.id === id); if (i >= 0) dpSchedules[i] = s;
          }
          dpRenderSchedules();
        } catch (e) { pilotEl("Status").textContent = e.message; }
      };
    });
  }

  function dpAgo(ms) {
    if (!ms) return "";
    const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
    if (s < 60) return "just now";
    if (s < 3600) return Math.round(s / 60) + "m ago";
    if (s < 86400) return Math.round(s / 3600) + "h ago";
    return Math.round(s / 86400) + "d ago";
  }

  // ----- IA v2: product rail + overview -----
  let spSection = "demo";
  const SP_SECTIONS = ["demo", "live", "overview", "endpoint", "xdr", "itdr", "ai-defense", "firewall", "email", "ndr", "chains", "setup"];
  const SP_ICON = {
    demo: '<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>',
    live: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.5"/>',
    customize: '<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="9" cy="6" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="7" cy="18" r="2"/>',
    overview: '<path d="M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1"/>',
    endpoint: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
    xdr: '<circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="8"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>',
    itdr: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c1.2-3.6 3.6-5.5 7-5.5s5.8 1.9 7 5.5"/>',
    "ai-defense": '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/>',
    firewall: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>',
    email: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3.5 6.5L12 13l8.5-6.5"/>',
    ndr: '<circle cx="5" cy="12" r="2"/><circle cx="19" cy="6" r="2"/><circle cx="19" cy="18" r="2"/><path d="M7 12h10M7 11l10-4M7 13l10 4"/>',
    chains: '<path d="M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1"/>',
    setup: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
  };
  function spIco(id) { return '<span class="dp-ico sp-ico" aria-hidden="true"><svg class="dp-i" viewBox="0 0 24 24">' + (SP_ICON[id] || SP_ICON.endpoint) + '</svg></span>'; }
  function spHelp(id, label, text) { return '<button type="button" class="help-trigger" data-tip-id="sp-' + id + '" data-tip="' + esc(text) + '" aria-label="' + esc(label) + '" aria-expanded="false"><span aria-hidden="true">i</span></button>'; }
  function spProducts() { return (dpCat && dpCat.products) || []; }
  function spHref(id) { return id === "demo" ? "#/simulations" : id === "overview" ? "#/simulations/customize" : "#/simulations/" + id; }
  // Sections that belong to Customize (the product-first view).
  const SP_CUSTOMIZE = ["overview", "endpoint", "xdr", "itdr", "ai-defense", "firewall", "email", "ndr", "chains"];

  function spRenderRail() {
    const host = pilotEl("Rail"); if (!host) return;
    const prods = spProducts();
    const total = (dpCat && dpCat.total) || prods.reduce((n, p) => n + p.count, 0);
    const inCustomize = SP_CUSTOMIZE.includes(spSection);
    const item = (id, label, count, dim, on, cls) =>
      '<a href="' + spHref(id) + '" class="' + (on ? "on " : "") + (dim ? "gap " : "") + (cls || "") + '"' + (on ? ' aria-current="page"' : '') + '>' +
        spIco(id === "overview" ? "customize" : id) + '<span class="lbl">' + esc(label) + '</span><span class="n">' + esc(count) + '</span></a>';
    let h = item("demo", "Demo data", "", false, spSection === "demo") + item("live", "Live attacks", "", false, spSection === "live") + '<hr>';
    h += item("overview", "Customize", String(total), false, spSection === "overview", "top");
    if (inCustomize) {
      // The product-first view: every sim, per product. Shown under Customize while you are in it.
      h += '<div class="sp-sub">' + prods.map(p => item(p.id, p.label, p.count ? String(p.count) : "0", p.dim, spSection === p.id)).join("") +
        item("chains", "Attack chains", String(dpChains.length), false, spSection === "chains") + '</div>';
    }
    h += item("setup", "Setup", "", false, spSection === "setup");
    host.innerHTML = h;
  }

  const SP_DELIV = {
    vm: '<span class="sp-b vm" title="Runs on a Windows VM with the Detection Pack."><i></i>Runs on VM</span>',
    logs: '<span class="sp-b logs" title="LabOps sends synthetic log records to Fusion through HTTP Ingest."><i></i>Sends logs</span>',
    single: '<span class="sp-b logs" title="One synthetic Sophos Firewall record for ChatGPT, sent through HTTP Ingest."><i></i>Single event</span>',
  };
  function spDelivery(d) { return SP_DELIV[d] || ""; }
  function spLicenseStatus(p) {
    const licenses = dpCat && dpCat.licenses;
    const id = p && p.id;
    if (!licenses || !id) return "unknown";
    const st = licenses.products && licenses.products[id];
    return st === "licensed" || st === "not-licensed" ? st : "unknown";
  }
  function spLicenseChip(p) {
    const st = spLicenseStatus(p);
    if (st === "licensed") return '<span class="chip ok sp-lic" data-tip="Confirmed on the tenant licence list.">Licensed</span>';
    if (st === "not-licensed") return '<span class="chip sp-lic no" data-tip="This product is not on the tenant licence list.">Not licensed</span>';
    return "";
  }
  function spBar(vm, logs) {
    const t = vm + logs;
    if (!t) return '<div class="sp-bar"></div>';
    return '<div class="sp-bar" aria-hidden="true">' + (vm ? '<i class="vm" style="width:' + (vm / t * 100).toFixed(1) + '%"></i>' : "") +
      (logs ? '<i class="logs" style="width:' + (logs / t * 100).toFixed(1) + '%"></i>' : "") + '</div>';
  }
  function spBarLabels(vm, logs, extra) {
    const l = [];
    if (vm) l.push('<span>' + vm + ' run on VM</span>');
    if (logs) l.push('<span>' + logs + ' send logs</span>');
    if (extra) l.push('<span>' + esc(extra) + '</span>');
    return '<div class="sp-bar-lbl">' + l.join("") + '</div>';
  }
  function spCountLine(n, unit) { return '<div class="sp-count"><b>' + n + '</b><span>' + esc(unit) + '</span></div>'; }

  function spProdCard(p) {
    const unit = p.single ? "sims + " + p.single + " single event" : (p.count ? (p.logs && !p.vm ? "log sims" : "sims") : "sims · none yet");
    const extra = p.single ? p.single + " single event" : "";
    return '<a class="sp-prod' + (p.dim ? " gap" : "") + '" href="' + spHref(p.id) + '">' +
      '<div class="sp-prod-top">' + spIco(p.id) + '<span class="sp-prod-name">' + esc(p.title) + '</span><span class="lic">' + spLicenseChip(p) + '</span></div>' +
      spCountLine(p.count, unit) + spBar(p.vm, p.logs + p.single) + spBarLabels(p.vm, p.logs, extra) + '</a>';
  }
  function spChainsCard() {
    const steps = dpChains.reduce((n, c) => n + (c.stepCount || 0), 0);
    const vm = dpChains.reduce((n, c) => n + (c.hostSteps || 0), 0);
    const logs = dpChains.reduce((n, c) => n + (c.logSteps || 0), 0);
    return '<a class="sp-prod" href="' + spHref("chains") + '">' +
      '<div class="sp-prod-top">' + spIco("chains") + '<span class="sp-prod-name">Attack chains</span><span class="lic"><span class="chip sp-lic" data-tip="A chain mixes steps from several products, run in order on one VM plus log steps.">Cross-product</span></span></div>' +
      spCountLine(dpChains.length, "chain" + (dpChains.length === 1 ? "" : "s") + (steps ? " · " + steps + " steps" : "")) +
      spBar(vm, logs) + '<div class="sp-bar-lbl">' + (vm ? '<span>' + vm + ' VM steps</span>' : "") + (logs ? '<span>' + logs + ' log steps</span>' : "") + '</div></a>';
  }

  // Recent runs from the local run history (chain runs, log sends, VM runs).
  function spProductLabel(id) { const p = spProducts().find(x => x.id === id); return p ? p.label : ""; }
  function spRunRow(r) {
    const at = r.endedAt || r.startedAt || r.at;
    let product = "", name = "", delivery = "vm", result = "";
    if (r.kind === "chain") {
      const c = dpChains.find(x => x.id === r.chainId);
      const prods = [...new Set(((c && c.steps) || []).map(st => st.product).filter(Boolean))].map(spProductLabel).filter(Boolean);
      product = prods.slice(0, 2).join(" · ") || "Attack chain";
      name = (r.name || (c && c.name) || r.chainId) + " · " + (r.vmid ? "VM " + r.vmid : "");
      const st = r.status || "";
      result = '<span class="chip' + (["done", "ran"].includes(st) ? " ok" : ["failed", "error"].includes(st) ? " error" : "") + '">' + esc(PILL[st] ? PILL[st][1] : (st || "—")) + '</span>';
    } else if (r.kind === "populate-fusion") {
      const ids = (r.results || []).map(x => x.id);
      const prods = [...new Set(spProducts().flatMap(p => p.items.filter(i => ids.includes(i.id)).map(() => p.label)))];
      product = prods.length === 1 ? prods[0] : (prods.length ? prods.length + " products" : "Logs");
      name = "Log sims" + (r.entryCount ? " · " + r.entryCount + " variant" + (r.entryCount === 1 ? "" : "s") : "");
      delivery = "logs";
      result = '<span class="chip' + (r.accepted ? " ok" : "") + '" data-tip="Accepted by HTTP Ingest. Whether Fusion raised the expected detection is checked per sim.">' +
        (typeof r.accepted === "number" ? "Accepted " + r.accepted + "/" + (r.entryCount || 0) : "Sent") + '</span>';
    } else {
      const ids = r.scenarios || [];
      const prods = [...new Set(spProducts().flatMap(p => p.items.filter(i => ids.includes(i.id)).map(() => p.label)))];
      product = prods.length === 1 ? prods[0] : (prods.length ? prods.join(" · ") : "Endpoint");
      const cats = (r.categories || []).map(id => (dpCatById(id) || {}).label || id);
      name = (cats.length ? cats.join(", ") : "VM scenarios") + ((r.targets || []).length ? " · " + r.targets.map(v => "VM " + v).join(", ") : "");
      const st = r.status || "";
      result = '<span class="chip' + (st === "ran" ? " ok" : "") + '">' + esc(PILL[st] ? PILL[st][1] : (st || "—")) + '</span>';
    }
    return '<tr><td><span class="sp-prodtag">' + esc(product) + '</span></td><td>' + esc(name.replace(/ · $/, "")) + '</td><td>' + spDelivery(delivery) + '</td>' +
      '<td class="sp-when">' + esc(spWhen(at)) + '</td><td>' + result + '</td></tr>';
  }
  function spWhen(ms) {
    if (!ms) return "";
    const d = new Date(ms), now = new Date();
    const day = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((day(now) - day(d)) / 86400000);
    const t = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    if (diff === 0) return "Today " + t;
    if (diff === 1) return "Yesterday " + t;
    return d.toLocaleDateString(undefined, { month: "short", day: "numeric" }) + " " + t;
  }
  function spRecentRuns() {
    const seen = new Set();
    return (dpRuns || []).filter(r => {
      if (r.kind === "chain" && ["queued"].includes(r.status)) return false;
      const k = r.runId || (r.at + ":" + r.kind); if (seen.has(k)) return false; seen.add(k); return true;
    }).sort((a, b) => (b.endedAt || b.startedAt || b.at || 0) - (a.endedAt || a.startedAt || a.at || 0)).slice(0, 6);
  }

  function spRenderOverview() {
    const runs = spRecentRuns();
    return '<section class="sp-sec">' +
      '<div class="sp-sec-head"><h2>Coverage by Sophos product ' + spHelp("coverage", "About coverage by product", "Each sim is grouped by the Sophos product it exercises. The bar splits sims that run on a VM from sims that send logs.") + '</h2>' +
        '<div class="sp-legend"><span class="sp-b vm"><i></i>Runs on VM</span><span class="sp-b logs"><i></i>Sends logs</span></div></div>' +
      '<div class="sp-prods">' + spProducts().map(spProdCard).join("") + spChainsCard() + '</div>' +
    '</section>' +
    '<section class="sp-sec">' +
      '<div class="sp-sec-head"><h2>Recent runs</h2><a class="sp-link" href="#/activity">View all in Activity</a></div>' +
      (runs.length
        ? '<div class="sp-table-wrap"><table class="sp-table"><thead><tr><th>Product</th><th>Sim</th><th>Delivery</th><th>When</th><th>Result</th></tr></thead><tbody>' + runs.map(spRunRow).join("") + '</tbody></table></div>'
        : '<p class="sp-empty">No runs yet.</p>') +
    '</section>';
  }

  const SP_PRODUCT_HELP = {
    endpoint: "Detections raised by Sophos Endpoint (Intercept X) on a Windows VM. The Detection Pack runs each scenario on the VM.",
    xdr: "Cloud and data-movement signals that Sophos XDR correlates, such as mass SharePoint downloads and anonymous sharing links.",
    itdr: "Identity threats in Entra ID and Microsoft 365. LabOps sends synthetic sign-in and audit records through HTTP Ingest, using the people in Organization.",
    "ai-defense": "GenAI usage seen by Sophos AI Defense: firewall visits and uploads to AI apps, Copilot interactions and Purview DLP.",
    firewall: "Firewall detections from Sophos Firewall, FortiGate and Palo Alto logs sent through HTTP Ingest.",
    email: "Microsoft 365 email and collaboration signals: mailbox forwarding rules and Teams messages with external people.",
    ndr: "Network detection and response. LabOps has no NDR sims yet.",
  };
  function spNeeds(i) {
    if (i.delivery === "vm") return '<span class="chip" data-tip="The Detection Pack must be installed on the target Windows VM.">Detection Pack</span>';
    return '<span class="chip" data-tip="Log sims are sent through HTTP Ingest, using the people and devices in Organization.">HTTP Ingest</span>';
  }
  // Selection on product pages: sim ids (log variants, pack scenarios, or the AI single event).
  const spSel = new Set();
  let spOrgName = null, spPreview = null;
  async function spLoadOrg() {
    if (spOrgName !== null) return;
    try { const o = await api("/sophos/organization"); spOrgName = (o && o.company && o.company.name) || ""; }
    catch { spOrgName = ""; }
  }
  function spProductTargetsHtml() {
    return '<span class="sp-tgts"><span class="sp-tgt-lbl">Run on</span>' + dpTargets.map(t => {
      const linux = t.os === "linux" || t.packState === "unsupported";
      const on = !linux && dpTgtSel.has(t.vmid);
      return '<button type="button" class="dp-vm' + (on ? " on" : "") + (linux ? " linux" : "") + '" data-sp-vmid="' + t.vmid + '"' +
        (linux ? ' aria-disabled="true" data-tip="The Detection Pack runs on Windows only."' : "") + '>' +
        '<span class="dp-dot' + (on ? " ok" : " hollow") + '"></span>' + esc(t.name || ("VM " + t.vmid)) + ' <span class="dp-vm-id">' + t.vmid + '</span>' +
        (linux ? '<span class="dp-packchip unsupported">Windows only</span>' : dpPackChipHtml(t)) + '</button>';
    }).join("") + '</span>';
  }
  function spSelItems(p) { return p.items.filter(i => spSel.has(i.id)); }
  function spProductPage(p) {
    if (!p) return spPlaceholder("Simulations", "overview", "Unknown product.");
    const sel = spSelItems(p);
    const rows = p.items.map(i => {
      const on = spSel.has(i.id);
      const single = i.delivery === "single";
      return '<tr class="' + (on ? "sel" : "") + '">' +
        '<td class="sp-chk-cell"><input type="checkbox" class="sp-chk" data-sp-sim="' + esc(i.id) + '" ' + (on ? "checked " : "") + 'aria-label="Select ' + esc(i.name) + '"></td>' +
        '<td class="name"><b>' + esc(i.name) + '</b>' + (i.source ? '<small>' + esc(i.source) + '</small>' : "") + '</td>' +
        '<td>' + spDelivery(i.delivery) + '</td><td class="sp-expect">' + esc(i.expectedDetection || "—") + '</td>' +
        '<td><span class="sp-needs">' + (single
          ? '<button type="button" class="btn small" data-sp-single="preview" title="Preview the synthetic ChatGPT firewall record and send it or check AI Defense activity.">Preview &amp; send</button>'
          : spNeeds(i)) + '</span></td>' +
        '<td class="sp-fusion-cell">' + spFusionChip(i) + '</td></tr>';
    }).join("");
    const hasVm = sel.some(i => i.delivery === "vm"), hasLogs = sel.some(i => i.delivery === "logs"), hasSingle = sel.some(i => i.delivery === "single");
    const vmReady = dpTargets.some(t => dpTgtSel.has(t.vmid) && t.os !== "linux");
    const foot = sel.length ? '<div class="sp-actionbar" id="simDpActionBar">' +
      '<div class="sp-ab-sum"><b>' + sel.length + ' selected</b>' + (spOrgName ? '<span class="sp-when">company: ' + esc(spOrgName) + '</span>' : "") +
        '<button type="button" class="sp-link sp-linkbtn" id="simDpSelClear">Clear</button></div>' +
      (hasVm ? spProductTargetsHtml() : "") +
      '<span class="sp-sp"></span><div class="sp-ab-actions">' +
        '<button type="button" class="btn" id="simDpPreviewSel"' + (hasSingle && sel.length === 1 ? "" : "") + '>Preview</button>' +
        (hasVm ? '<button type="button" class="btn' + (hasLogs ? "" : " btn-primary") + '" id="simDpRunSel"' + (vmReady && !spBusy ? "" : " disabled") + '>Run on VM</button>' : "") +
        (hasLogs ? '<button type="button" class="btn btn-primary" id="simDpSendSel"' + (!connected() || spBusy ? " disabled" : "") + ' title="' + (connected() ? "Sends the selected synthetic log records to Fusion through HTTP Ingest." : esc(NOT_CONNECTED)) + '">Send to Fusion</button>' : "") +
        (hasSingle && !hasLogs && !hasVm ? '<button type="button" class="btn btn-primary" data-sp-single="preview">Open single event</button>' : "") +
      '</div></div>' : "";
    return '<p class="sp-status" id="simDpSpStatus" role="status">' + esc(spStatusText) + '</p><section class="sp-sec sp-prodpage">' +
      '<div class="sp-sec-head"><h2>' + spIco(p.id) + esc(p.title) + ' ' + spHelp("prod-" + p.id, "About " + p.title, SP_PRODUCT_HELP[p.id] || "") + '</h2>' +
        '<div class="sp-head-right">' + spFusionCheckButton() + spLicenseChip(p) + '</div></div>' +
      (p.items.length
        ? '<div class="sp-table-wrap"><table class="sp-table sp-sims"><thead><tr><th class="sp-chk-cell"><input type="checkbox" class="sp-chk" id="simDpSelAll" ' +
            (sel.length && sel.length === p.items.filter(i => i.delivery !== "single").length ? "checked " : "") + 'aria-label="Select all"></th><th>Sim</th><th>Delivery</th><th>Expected in Fusion</th><th>Needs</th><th>Result in Fusion</th></tr></thead><tbody>' + rows + '</tbody></table></div>'
        : '<p class="sp-empty">No simulations for this product yet.</p>') +
      foot +
      (p.id === "itdr" ? spItdrGaps() : "") +
    '</section>' + (spPreview ? spPreviewHtml() : "");
  }
  function spItdrGaps() {
    return '<div class="sp-gapbox"><h3>Not covered yet ' + spHelp("itdr-gaps", "About ITDR gaps", "ITDR also checks identity posture. Those findings come from scanning the directory, not from logs, so LabOps cannot simulate them by sending logs.") + '</h3>' +
      '<div class="sp-gaprow"><span>Kerberoasting (on-premises Active Directory)</span><span class="chip">Gap</span></div>' +
      '<div class="sp-gaprow"><span>Privilege escalation, risky admin roles</span><span class="chip">Gap</span></div>' +
      '<div class="sp-gaprow"><span>Posture findings: password policy, MFA gaps, dormant accounts, leaked credentials</span><span class="chip" data-tip="Posture checks read directory configuration; they are not triggered by log events.">Not simulatable with logs</span></div></div>';
  }
  let spBusy = false;
  function spPreviewHtml() {
    const items = spPreview.items || [];
    return '<dialog class="modal sp-preview" id="simDpPreviewDialog" aria-labelledby="simDpPreviewTitle"><div class="sp-pv-body">' +
      '<header class="sp-pv-head"><h2 id="simDpPreviewTitle">Preview</h2><button type="button" class="modal-close" id="simDpPreviewClose" aria-label="Close">×</button></header>' +
      (spPreview.loading ? '<p class="sp-empty">Building preview…</p>' : items.map(it =>
        '<section class="sp-pv-item"><div class="sp-pv-t"><b>' + esc(it.name) + '</b>' + spDelivery(it.delivery) + '</div>' +
        '<p class="sp-pv-exp"><span class="sp-tgt-lbl">Expected in Fusion</span> ' + esc(it.expectedDetection || "—") + '</p>' +
        (it.lines && it.lines.length ? '<details class="explain"><summary>' + it.lines.length + ' log record' + (it.lines.length === 1 ? "" : "s") + (it.actor ? ' · ' + esc(it.actor) : "") + '</summary><pre class="script sp-pv-raw">' + esc(it.lines.join("\n")) + '</pre></details>'
          : '<p class="sp-pv-note">' + esc(it.note || "") + '</p>') + '</section>').join("")) +
      '<div class="actions end"><button type="button" class="btn" id="simDpPreviewDone">Done</button></div></div></dialog>';
  }
  function spShowPreview() {
    const d = pilotEl("PreviewDialog");
    if (d && !d.open) {
      d.showModal();
      const close = () => { spPreview = null; spRenderMain(); };
      d.querySelector("#simDpPreviewClose").onclick = close;
      d.querySelector("#simDpPreviewDone").onclick = close;
      d.oncancel = (e) => { e.preventDefault(); close(); };
    }
  }
  async function spOpenPreview(items) {
    spPreview = { loading: true, items: [] };
    spRenderMain();
    let logs = [];
    if (items.some(i => i.delivery === "logs")) {
      try { logs = ((await dpGet("log-variety")) || {}).entries || []; } catch { logs = []; }
    }
    const out = items.map(i => {
      if (i.delivery === "logs") {
        const e = logs.find(x => x.id === i.id);
        const actor = e && e.actor ? [e.actor.name, e.actor.hostname].filter(Boolean).join(" · ") : "";
        return { name: i.name, delivery: "logs", expectedDetection: i.expectedDetection, lines: (e && e.lines) || [], actor };
      }
      if (i.delivery === "single") return { name: i.name, delivery: "single", expectedDetection: i.expectedDetection, note: "One synthetic Sophos Firewall record for ChatGPT. Use “Preview & send” on its row to review and send it." };
      return { name: i.name, delivery: "vm", expectedDetection: i.expectedDetection, note: "Runs on the selected Windows VM through the Detection Pack. Nothing is sent from LabOps." };
    });
    spPreview = { loading: false, items: out };
    spRenderMain();
  }
  function spBindProduct(host) {
    const p = spProducts().find(x => x.id === spSection); if (!p) return;
    host.querySelectorAll("[data-sp-sim]").forEach(box => {
      box.onchange = () => { const id = box.getAttribute("data-sp-sim"); if (box.checked) spSel.add(id); else spSel.delete(id); spRenderMain(); };
    });
    const all = host.querySelector("#simDpSelAll");
    if (all) all.onchange = () => {
      const ids = p.items.filter(i => i.delivery !== "single").map(i => i.id);
      if (all.checked) ids.forEach(id => spSel.add(id)); else ids.forEach(id => spSel.delete(id));
      spRenderMain();
    };
    const clear = host.querySelector("#simDpSelClear");
    if (clear) clear.onclick = () => { p.items.forEach(i => spSel.delete(i.id)); spRenderMain(); };
    host.querySelectorAll("[data-sp-vmid]").forEach(btn => {
      btn.onclick = () => {
        if (btn.getAttribute("aria-disabled") === "true") return;
        const v = Number(btn.getAttribute("data-sp-vmid"));
        if (dpTgtSel.has(v)) { if (dpTgtSel.size > 1) dpTgtSel.delete(v); } else dpTgtSel.add(v);
        spRenderMain();
      };
    });
    host.querySelectorAll("[data-sp-single]").forEach(b => { b.onclick = () => { if (typeof previewChatGptEvent === "function") previewChatGptEvent(); }; });
    const pv = host.querySelector("#simDpPreviewSel");
    if (pv) pv.onclick = () => spOpenPreview(spSelItems(p));
    const send = host.querySelector("#simDpSendSel");
    if (send) send.onclick = () => spSendLogs(spSelItems(p).filter(i => i.delivery === "logs").map(i => i.id));
    const run = host.querySelector("#simDpRunSel");
    if (run) run.onclick = () => spRunVm(spSelItems(p).filter(i => i.delivery === "vm").map(i => i.id));
  }
  async function spSendLogs(ids) {
    if (!ids.length || spBusy) return;
    if (!connected()) { spStatus(NOT_CONNECTED); return; }
    spBusy = true; spRenderMain();
    try {
      await dpPost("populate-fusion", { entries: ids, paceMs: 250 });
      spStatus("Sending " + ids.length + " log sim" + (ids.length === 1 ? "" : "s") + " to Fusion…");
      await dpFollowPopulate();
      const sched = await dpGet("schedules").catch(() => null); if (sched) dpRuns = sched.runs || [];
    } catch (e) { spStatus(e.message); }
    finally { spBusy = false; spRenderMain(); }
  }
  async function spRunVm(ids) {
    if (!ids.length || spBusy) return;
    const tgts = [...dpTgtSel];
    if (!tgts.length) { spStatus("Choose a Windows VM to run on."); return; }
    const missing = dpTargets.filter(t => tgts.includes(t.vmid) && t.os !== "linux" && t.packState === "missing");
    if (missing.length) { spStatus("The Detection Pack isn’t installed on " + missing.map(t => t.name || ("VM " + t.vmid)).join(", ") + ". Install it in Setup."); return; }
    spBusy = true; spRenderMain();
    try {
      const res = await dpPost("run", { scenarios: ids, targets: tgts });
      const ran = (res.results || []).filter(r => ["ran", "detected"].includes(r.status)).length;
      spStatus("Ran " + ran + " of " + (res.results || []).length + " detection job" + ((res.results || []).length === 1 ? "" : "s") + ".");
      const sched = await dpGet("schedules").catch(() => null); if (sched) dpRuns = sched.runs || [];
    } catch (e) { spStatus(e.message); }
    finally { spBusy = false; spRenderMain(); }
  }
  function spStatus(t) { spStatusText = t || ""; const n = pilotEl("SpStatus"); if (n) n.textContent = spStatusText; }

  // ----- Attack chains page -----
  const SP_PRODUCT_SHORT = { endpoint: "Endpoint", xdr: "XDR", itdr: "ITDR", "ai-defense": "AI Defense", firewall: "Firewall", email: "Email & cloud", ndr: "NDR" };
  function spProductTags(list) {
    return '<span class="sp-ptags">' + (list || []).map(id => '<span class="sp-ptag">' + esc(SP_PRODUCT_SHORT[id] || id) + '</span>').join("") + '</span>';
  }
  function spStepTitle(st) {
    // Step titles in the chain files are short narratives; fall back to the scenario title.
    return st.title || st.id;
  }
  function spChainCard(c) {
    const st = dpChainStatus(c);
    const mins = Math.max(1, Math.round((c.totalDelaySec || 0) / 60));
    const expect = c.sophosShouldShow && c.sophosShouldShow.case ? c.sophosShouldShow.case : "";
    const lr = c.lastRun;
    const vmReady = dpTargets.some(t => dpTgtSel.has(t.vmid) && t.os !== "linux");
    return '<section class="sp-chain">' +
      '<div class="sp-chain-h">' + spIco("chains") + '<div class="sp-chain-t"><div class="t">' + esc(c.name) + '</div>' +
        '<small>' + c.stepCount + ' steps · ~' + mins + ' min' + (lr ? ' · ' + esc(PILL[st] ? PILL[st][1] : st) + ' ' + dpAgo(lr.endedAt || lr.startedAt) : '') + '</small></div>' +
        (expect ? '<span class="chip sp-expect-chip" data-tip="' + esc(expect) + '">Expects one XDR case on the host</span>' : "") + '</div>' +
      '<ol class="sp-steps">' + (c.steps || []).map(s => {
        const hit = lr ? ((s.lane === "container" ? (lr.logSteps || []) : (lr.steps || [])).find(x => x.stepId === s.id || x.step === s.n)) : null;
        return '<li><span class="n">' + s.n + '</span><span class="sp-step-t">' + esc(spStepTitle(s)) + '</span>' +
          spProductTags(s.products) + spDelivery(s.lane === "container" ? "logs" : "vm") +
          (hit ? dpStatusDot(hit.status) : "") + '</li>';
      }).join("") + '</ol>' +
      '<div class="sp-chain-f">' + spProductTargetsHtml() + '<span class="sp-sp"></span>' +
        ((c.logSteps || 0) ? '<span class="sp-when" data-tip="The log steps in this chain are sent by LabOps through HTTP Ingest.">Log steps need HTTP Ingest</span>' : "") +
        '<button type="button" class="btn" data-sp-chain-sched="' + esc(c.id) + '">Schedule</button>' +
        '<button type="button" class="btn btn-primary" data-sp-chain-run="' + esc(c.id) + '"' + (vmReady && !spBusy ? "" : " disabled") + '>Run chain</button>' +
      '</div></section>';
  }
  function spChainsPage() {
    return '<p class="sp-status" id="simDpSpStatus" role="status">' + esc(spStatusText) + '</p>' +
      '<div class="sp-page-head"><h2>' + spIco("chains") + 'Attack chains ' + spHelp("chains", "About attack chains", "A chain runs its steps in order on one VM, with short delays, so Sophos can correlate them into one case. Log steps are sent by LabOps through HTTP Ingest.") + '</h2></div>' +
      (dpChains.length ? dpChains.map(spChainCard).join("") : '<section class="sp-sec"><p class="sp-empty">No attack chains.</p></section>');
  }
  function spBindChains(host) {
    host.querySelectorAll("[data-sp-vmid]").forEach(btn => {
      btn.onclick = () => {
        if (btn.getAttribute("aria-disabled") === "true") return;
        const v = Number(btn.getAttribute("data-sp-vmid"));
        if (dpTgtSel.has(v)) { if (dpTgtSel.size > 1) dpTgtSel.delete(v); } else dpTgtSel.add(v);
        spRenderMain();
      };
    });
    host.querySelectorAll("[data-sp-chain-run]").forEach(b => {
      b.onclick = async () => {
        const id = b.getAttribute("data-sp-chain-run");
        if (!connected()) { spStatus(NOT_CONNECTED); return; }
        spBusy = true; spRenderMain();
        try {
          await dpPost("chains/run", { chains: [id], targets: [...dpTgtSel] });
          spStatus("Chain started. Progress shows on the chain as it runs.");
          dpWatchChains();
        } catch (e) { spStatus(e.message); }
        finally { spBusy = false; const r = await dpGet("chains").catch(() => null); if (r) { dpChains = r.chains || []; dpRuns = r.runs || dpRuns; } spRender(); }
      };
    });
    host.querySelectorAll("[data-sp-chain-sched]").forEach(b => {
      b.onclick = () => {
        const id = b.getAttribute("data-sp-chain-sched");
        dpChainSel.clear(); dpChainSel.add(id);
        dpToggleSchedForm(true);
        const f = pilotEl("SchedForm"); if (f) f.scrollIntoView({ behavior: "smooth", block: "nearest" });
      };
    });
  }

  function spPlaceholder(title, icon, text, p) {
    return '<section class="sp-sec"><div class="sp-sec-head"><h2>' + spIco(icon) + esc(title) + '</h2>' + (p ? spLicenseChip(p) : "") + '</div>' +
      (p ? spCountLine(p.count, p.count === 1 ? "sim" : "sims") : "") + '<p class="sp-empty">' + esc(text) + '</p></section>';
  }
  let spHomeShown = null;
  function spRenderMain() {
    const host = pilotEl("Main"); if (!host) return;
    if (pilotNode) pilotNode.classList.toggle("hm-home", spSection === "demo" || spSection === "live"); // those pages have their own run view
    if (spSection === "demo" || spSection === "live") {
      if (spHomeShown !== spSection) { spHomeShown = spSection; home.mount(spSection); } else home.repaint(spSection);
      return;
    }
    if (spHomeShown) { spHomeShown = null; home.dispose(); }
    if (spSection === "overview") { host.innerHTML = spRenderOverview(); return; }
    if (spSection === "setup") { host.innerHTML = spSetupPage(); spBindSetup(host); return; }
    if (spSection === "chains") { host.innerHTML = spChainsPage(); spBindChains(host); spShowPreview(); return; }
    host.innerHTML = spProductPage(spProducts().find(x => x.id === spSection));
    spBindProduct(host);
    spBindFusion(host);
    spShowPreview();
  }
  // ----- Setup page (IA v2 phase 3) -----
  let spOrg = null, spSophos = null, spSetupStatus = "", spSetupBusy = new Set();
  async function spLoadSetup() {
    const [org, soph, tgt] = await Promise.all([
      api("/sophos/organization").catch(() => null),
      api("/sophos").catch(() => null),
      dpGet("targets").catch(() => null),
    ]);
    if (org) { spOrg = org; spOrgName = (org.company && org.company.name) || ""; }
    if (soph) spSophos = soph;
    if (tgt) dpTargets = tgt.targets || [];
    if (spSection === "setup" && pilotNode) spRenderMain();
  }
  function spOrgDeviceFor(vmid) {
    const d = ((spOrg && spOrg.devices) || []).find(x => Number(x.vmid) === Number(vmid));
    return d ? (d.hostname || d.id) : "";
  }
  function spPackRow(t) {
    const linux = t.os === "linux" || t.packState === "unsupported";
    const busy = spSetupBusy.has(t.vmid) || t.packBusy;
    const os = linux ? "Linux" : t.os === "windows" ? "Windows" : "Unknown";
    const pack = linux ? '<span class="dp-packchip unsupported" data-tip="The Detection Pack runs on Windows only.">Windows only</span>'
      : busy ? '<span class="dp-packchip busy">' + (t.packBusy === "install" ? "Installing…" : t.packBusy === "probe" ? "Checking…" : "Working…") + '</span>'
      : dpPackChipHtml(t);
    const dev = spOrgDeviceFor(t.vmid);
    let actions = "";
    if (!linux) {
      const dis = busy ? " disabled" : "";
      const installed = ["installed", "outdated"].includes(t.packState);
      actions = (!installed || t.packState === "outdated"
          ? '<button type="button" class="btn small' + (installed ? "" : " btn-primary") + '" data-sp-pack="install" data-vmid="' + t.vmid + '"' + dis +
            ' title="Copies the Detection Pack bundled with this LabOps to the VM.">' + (t.packState === "outdated" ? "Update" : "Install") + '</button> '
          : "") +
        '<button type="button" class="btn small" data-sp-pack="probe" data-vmid="' + t.vmid + '"' + dis +
          ' title="Reads which Detection Pack version is on the VM. Changes nothing.">Check</button>' +
        (installed ? ' <button type="button" class="btn small btn-quiet" data-sp-pack="cleanup" data-vmid="' + t.vmid + '"' + dis +
          ' title="Removes the Detection Pack\'s scheduled tasks and ledger files from the VM. The pack files stay.">Clean up</button>' : "");
    }
    return '<tr><td class="name"><b>' + esc(t.name || ("VM " + t.vmid)) + '</b> <span class="dp-vm-id">' + t.vmid + '</span></td>' +
      '<td>' + os + '</td><td>' + pack + '</td>' +
      '<td>' + (dev ? esc(dev) : '<span class="muted">Not mapped</span>') + '</td>' +
      '<td class="sp-row-actions">' + actions + '</td></tr>';
  }
  function spSetupPage() {
    const org = spOrg || {};
    const company = org.company || {};
    const soph = spSophos || {};
    const tenant = soph.tenant || (data && data.tenant) || null;
    const ingest = Boolean(data && data.integrationId) || Boolean(soph.httpIngestConfigured);
    const win = dpTargets.filter(t => t.os !== "linux" && t.packState !== "unsupported");
    const rows = dpTargets.map(spPackRow).join("");
    return '<p class="sp-status" id="simDpSpStatus" role="status">' + esc(spSetupStatus || spStatusText) + '</p>' +
      '<section class="sp-sec">' +
        '<div class="sp-sec-head"><h2>' + spIco("setup") + 'Detection Pack on your VMs ' +
          spHelp("setup-pack", "About the Detection Pack", "The Detection Pack is the set of safe test scenarios LabOps runs on a Windows VM. Install copies it to the VM, Check reads its version, and Clean up removes its scheduled tasks and ledger files.") + '</h2>' +
          (win.length ? '<button type="button" class="btn small" id="simDpSetupCheckAll" title="Reads the Detection Pack version on every running Windows VM.">Check all</button>' : "") + '</div>' +
        (dpTargets.length
          ? '<div class="sp-table-wrap"><table class="sp-table sp-setup-vms"><thead><tr><th>VM</th><th>OS</th><th>Pack</th><th>Organization device</th><th></th></tr></thead><tbody>' + rows + '</tbody></table></div>'
          : '<p class="sp-empty">No running VMs. Start a Windows VM in Lab to install the Detection Pack.</p>') +
      '</section>' +
      '<div class="sp-setup-grid">' +
        '<section class="sp-sec">' +
          '<div class="sp-sec-head"><h2>Organization ' + spHelp("setup-org", "About Organization", "Log sims use the company, people and devices in Organization, so the records look like your lab.") + '</h2>' +
            (org.source === "default" ? '<span class="chip" data-tip="LabOps is using the bundled example organization. Edit it in System → Sophos Fusion.">Default world</span>' : "") + '</div>' +
          '<dl class="sp-kv"><dt>Company</dt><dd>' + esc(company.name || "—") + '</dd>' +
            '<dt>Domain</dt><dd>' + esc(company.domain || "—") + '</dd>' +
            '<dt>Sites · people · devices</dt><dd>' + [(org.sites || []).length, (org.people || []).length, (org.devices || []).length].join(" · ") + '</dd></dl>' +
          '<a class="btn small" href="#/system/sophos">Edit Organization</a>' +
        '</section>' +
        '<section class="sp-sec">' +
          '<div class="sp-sec-head"><h2>Fusion delivery ' + spHelp("setup-fusion", "About Fusion delivery", "Where LabOps sends log sims. LabOps only reads this status here; it never changes settings on the Sophos tenant.") + '</h2></div>' +
          '<dl class="sp-kv"><dt>Tenant</dt><dd>' + (tenant ? esc(tenant.name || tenant.id) : '<span class="muted">Not connected</span>') + '</dd>' +
            '<dt>HTTP Ingest</dt><dd>' + (ingest ? '<span class="chip ok">Ready</span>' : '<span class="chip">Not set up</span>') + '</dd>' +
            '<dt>Licensed products</dt><dd class="sp-lic-list">' + spSetupLicenseList() + '</dd></dl>' +
          '<a class="sp-link" href="#/system/sophos">Fusion connection in System →</a>' +
        '</section>' +
      '</div>';
  }
  function spSetupLicenseList() {
    const chips = spProducts().map(p => {
      const chip = spLicenseChip(p);
      return chip ? '<span class="sp-lic-item">' + esc(p.label) + " " + chip + "</span>" : "";
    }).filter(Boolean).join(" ");
    return chips || '<span class="muted" data-tip="The tenant licence list is not available, so LabOps is not guessing.">Not available</span>';
  }
  function spBindSetup(host) {
    const checkAll = host.querySelector("#simDpSetupCheckAll");
    if (checkAll) checkAll.onclick = () => spPackAction("probe", dpTargets.filter(t => t.os !== "linux" && t.packState !== "unsupported").map(t => t.vmid));
    host.querySelectorAll("[data-sp-pack]").forEach(b => {
      b.onclick = () => spPackAction(b.getAttribute("data-sp-pack"), [Number(b.getAttribute("data-vmid"))]);
    });
  }
  async function spPackAction(kind, ids) {
    ids = ids.filter(Boolean);
    if (!ids.length) return;
    const names = ids.map(v => (dpTargets.find(t => t.vmid === v) || {}).name || ("VM " + v)).join(", ");
    if (kind === "cleanup" && !window.confirm("Clean up the Detection Pack's tasks and ledger files on " + names + "?")) return;
    ids.forEach(v => spSetupBusy.add(v));
    spSetupStatus = (kind === "install" ? "Installing the Detection Pack on " : kind === "cleanup" ? "Cleaning up the Detection Pack on " : "Checking the Detection Pack on ") + names + "…";
    spRenderMain();
    try {
      if (kind === "cleanup") await dpPost("cleanup", { vmid: ids[0] });
      else await dpPost(kind, { targets: ids });
      // Install and Check run in the background; poll targets until the VM is no longer busy.
      const started = Date.now();
      for (;;) {
        await new Promise(r => setTimeout(r, 1500));
        const t = await dpGet("targets").catch(() => null);
        if (t) dpTargets = t.targets || [];
        if (!dpTargets.some(x => ids.includes(x.vmid) && x.packBusy) || Date.now() - started > 10 * 60000) break;
        if (spSection !== "setup" || !pilotNode) break;
        spRenderMain();
      }
      spSetupStatus = kind === "cleanup" ? "Clean-up finished on " + names + "." : "";
    } catch (e) { spSetupStatus = e.message; }
    finally { ids.forEach(v => spSetupBusy.delete(v)); if (pilotNode) spRenderMain(); }
  }

  // ----- Result in Fusion per sim (IA v2 phase 3) -----
  // The readback endpoint is a GET that runs one read-only Sophos detection search. It is only called when
  // the owner presses "Check results in Fusion", never on page load.
  let spFusion = null, spFusionBusy = false, spFusionError = "", spFusionAll = null;
  const SP_FUSION_LABEL = { detected: "Detected", waiting: "Waiting", "not-seen": "Not seen", "not-run": "Not run", unavailable: "Unavailable", "traffic-only": "Traffic only" };
  function spFusionCheckButton() {
    const at = spFusion && spFusion.checkedAt ? new Date(spFusion.checkedAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : "";
    return '<div class="sp-toolbar"><button type="button" class="btn small" id="simDpFusionCheck"' + (spFusionBusy ? " disabled" : "") +
      ' title="Reads the detections Fusion has raised since these sims were run or sent, and compares them with each sim\'s expected detection. Read-only: nothing is changed on the tenant.">' +
      (spFusionBusy ? "Checking…" : "Check results in Fusion") + '</button>' +
      (at && !spFusionBusy ? '<span class="sp-when" data-tip="Last time LabOps read detections from Fusion.">Checked ' + esc(at) + '</span>' : "") +
      '</div>' + spFusionProblem() + spFusionAllHtml();
  }
  // Every detection Fusion raised in the window, attributed to the sim that caused it or to another (real)
  // device, so nothing is hidden by the per-sim keyword check.
  const SP_GROUP_LABEL = { lab: "LabOps sim", "lab-unattributed": "Lab host, no sim", "other-device": "Other device", unattributed: "Unattributed" };
  function spFusionAllHtml() {
    if (spFusionBusy || !spFusionAll || !spFusionAll.queried) return "";
    const rows = spFusionAll.detections || [], g = spFusionAll.groups || {};
    const fmt = v => v ? new Date(v).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit" }) : "";
    const lab = (g.lab || 0) + (g["lab-unattributed"] || 0), other = (g["other-device"] || 0) + (g.unattributed || 0);
    return '<details class="sp-fusion-all"><summary>All detections in the window: ' + rows.length + ' (' + lab + ' from LabOps sims, ' + other + ' from other devices)</summary>' +
      '<table class="sp-table"><thead><tr><th>Time</th><th>Detection</th><th>Host</th><th>Score</th><th>Case</th><th>Attributed to</th></tr></thead><tbody>' +
      rows.map(r => '<tr><td>' + esc(fmt(r.createdAt)) + '</td><td>' + esc(r.title) + (r.occurrences > 1 ? ' <span class="sp-when">×' + esc(r.occurrences) + '</span>' : "") + '</td><td>' +
        esc(r.host || "—") + '</td><td>' + esc(r.threatScore ?? "") + '</td><td>' + ((r.caseIds || []).length ? "Yes" : "") + '</td><td>' +
        esc(r.sim ? r.sim + (r.how === "logs" ? " (logs)" : "") + (r.confidence && r.confidence !== "high" ? " · " + r.confidence : "") : (SP_GROUP_LABEL[r.group] || r.group)) +
        '</td></tr>').join("") + '</tbody></table></details>';
  }
  // When Sophos refused or failed the read, say so once, with what Sophos said (code and message; never secrets).
  function spFusionProblem() {
    if (spFusionBusy || !spFusion || spFusion.queried !== false || !spFusion.error || spFusion.connected === false) return "";
    return '<p class="sp-fusion-err" role="alert"><b>LabOps could not read detections from Fusion.</b> ' + esc(spFusion.error) +
      (spFusion.errorCode && !String(spFusion.error).includes(spFusion.errorCode) ? ' <span class="sp-fusion-code">' + esc(spFusion.errorCode) + '</span>' : "") + '</p>';
  }
  function spFusionChip(i) {
    if (!spFusion) return '<span class="sp-fusion none" data-tip="Not checked yet. Use Check results in Fusion.">—</span>';
    const r = (spFusion.sims || []).find(x => x.id === i.id);
    if (!r) return '<span class="sp-fusion none">—</span>';
    const label = (SP_FUSION_LABEL[r.result] || r.result) + (r.runStatus === "ran-blocked" ? " · ran, blocked" : "");
    const verb = r.lastRunKind === "logs" ? "sent" : "run";
    const when = r.lastRunAt ? spWhen(Date.parse(r.lastRunAt)) : "";
    let tip = "";
    if (r.result === "detected") tip = "Fusion raised: " + r.matches.map(m => m.title + (m.createdAt ? " (" + spWhen(Date.parse(m.createdAt)) + ")" : "")).join("; ");
    if (r.runStatus === "ran-blocked") tip += ". The run reported a lost guest connection because Sophos stopped the script mid-run: ran, blocked.";
    else if (r.runStatus === "transport-lost") tip += " The guest connection dropped during the run.";
    else if (r.result === "waiting") tip = "Last " + verb + " " + when + ". Fusion can take a while to raise detections, so check again later.";
    else if (r.result === "traffic-only") tip = "Last " + verb + " " + when + ". Traffic only: this sim makes web traffic but no Fusion detection is expected.";
    else if (r.result === "not-seen") tip = "Last " + verb + " " + when + ". No Fusion detection matched the expected detection in the time window after it.";
    else if (r.result === "not-run") tip = "This sim has not been run or sent from LabOps yet.";
    else if (r.result === "unavailable") tip = spFusion.connected === false ? "Sophos Fusion is not connected." : (spFusion.error || "LabOps could not read detections from Fusion.");
    return '<span class="sp-fusion ' + esc(r.result) + '" data-tip="' + esc(tip) + '">' + esc(label) + '</span>';
  }
  async function spCheckFusion() {
    if (spFusionBusy) return;
    spFusionBusy = true; spFusionError = ""; spRenderMain();
    try {
      spFusion = await dpGet("fusion-results"); spStatusText = "";
      try { spFusionAll = await dpGet("fusion-detections"); } catch { spFusionAll = null; }
    }
    catch (e) { spStatusText = e.message; }
    finally { spFusionBusy = false; if (pilotNode) spRenderMain(); }
  }
  function spBindFusion(host) {
    const b = host.querySelector("#simDpFusionCheck");
    if (b) b.onclick = () => spCheckFusion();
  }

  function spRender() { spRenderRail(); spRenderMain(); }
  function setSection(section) {
    const next = section === "customize" ? "overview" : SP_SECTIONS.includes(section) ? section : "demo";
    if (next !== spSection) { spSel.clear(); spStatusText = ""; }
    spSection = next;
    if (pilotNode) spRender();
    if (next === "setup") spLoadSetup();
  }

  function pilotUnmount() {
    document.removeEventListener("click", dpCloseMenu);
    spHomeShown = null; home.dispose();
    if (pilotNode && pilotNode.parentNode) pilotNode.parentNode.removeChild(pilotNode);
    if (dpChainTimer) { clearInterval(dpChainTimer); dpChainTimer = null; }
    if (dpRunTimer) { clearInterval(dpRunTimer); dpRunTimer = null; }
    if (dpPopTimer) { clearTimeout(dpPopTimer); dpPopTimer = null; }
    dpRunView = null; dpDrawer = null;
    pilotNode = null; pilotBusy = false; dpLastRun = null; dpMenuOpen = false; dpSchedOpen = false;
    dpCatSel.clear(); dpTgtSel.clear(); dpChainSel.clear(); dpItemSel.clear();
  }

  // Demo data and Live attacks (fusion-sim-home.js is loaded before this file).
  const home = createSimHomeUI({
    api, esc, spHelp, connected, host: () => pilotEl("Main"),
    getCat: () => dpCat, getChains: () => dpChains, setChains: v => { dpChains = v || []; },
    getFusion: () => spFusion, fusionButtonHtml: spFusionCheckButton, bindFusion: spBindFusion,
  });
  return { open, leave, setSection };
}
