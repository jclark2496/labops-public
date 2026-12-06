"use strict";
// Simulations → Demo data and Live attacks (the two landing pages). Loaded before fusion-simulations.js,
// which mounts these inside the Simulations rail layout. Demo data only sends logs (HTTP Ingest); nothing on
// this page touches a VM. Live attacks runs the existing Detection Pack on a lab VM you pick.
function createSimHomeUI(ctx) {
  const { api, esc } = ctx;
  const base = "/sophos/simulations";
  const ICON = {
    bolt: '<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>',
    target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.5"/>',
    sliders: '<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="9" cy="6" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="7" cy="18" r="2"/>',
    setup: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    people: '<circle cx="9" cy="8" r="3"/><path d="M3 20c.8-3.3 3-5 6-5s5.2 1.7 6 5"/><circle cx="17" cy="9" r="2.5"/><path d="M16 14.5c2.6 0 4.3 1.6 5 4.5"/>',
    send: '<path d="M4 12l16-8-6 16-2.5-6.5z"/><path d="M11.5 13.5L20 4"/>',
    vm: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/><path d="M7 8h4M7 11h6"/>',
    shield: '<path d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6z"/>',
    lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 018 0v3"/>',
    proc: '<path d="M4 6l6 6-6 6M12 18h8"/>',
    play: '<path d="M8 5v14l11-7z"/>',
    ext: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 01-1 1H5a1 1 0 01-1-1V7a1 1 0 011-1h5"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    grid: '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>',
    chains: '<path d="M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1"/>',
    endpoint: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
    xdr: '<circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="8"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>',
    itdr: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c1.2-3.6 3.6-5.5 7-5.5s5.8 1.9 7 5.5"/>',
    "ai-defense": '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/>',
    firewall: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>',
  };
  const svg = (k, cls) => '<svg class="hm-i' + (cls ? " " + cls : "") + '" viewBox="0 0 24 24" aria-hidden="true">' + (ICON[k] || "") + '</svg>';
  const ico = k => '<span class="dp-ico sp-ico" aria-hidden="true"><svg class="dp-i" viewBox="0 0 24 24">' + (ICON[k] || "") + '</svg></span>';
  const help = (id, label, text) => ctx.spHelp(id, label, text);
  const tip = (text, html) => '<span data-tip="' + esc(text) + '">' + html + '</span>';
  const when = ms => { try { return new Date(ms).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }); } catch { return String(ms); } };
  const clock = ms => { try { return new Date(ms).toLocaleTimeString(undefined, { hour12: false }); } catch { return ""; } };
  const dur = ms => { const s = Math.max(0, Math.round((ms || 0) / 1000)); return s < 60 ? s + " s" : Math.floor(s / 60) + " m " + String(s % 60).padStart(2, "0") + " s"; };
  const num = n => Number(n || 0).toLocaleString();
  let active = null, timer = null;
  const host = () => ctx.host();
  function stop() { if (timer) { clearTimeout(timer); timer = null; } }
  function dispose() { stop(); active = null; }

  // ===================== Demo data =====================
  const dm = { view: null, error: "", msg: "", draft: null, starting: false, saving: false, wasRunning: false, finished: null };
  const RESULT = { succeeded: ["ok", "Succeeded"], partial: ["attention", "Partial"], failed: ["failed", "Failed"], blocked: ["failed", "Blocked"] };
  const MODES = [["off", "Off"], ["every6h", "Every 6h"], ["daily", "Daily at"], ["oneoff", "One time"]];
  const pad = n => String(n).padStart(2, "0");
  const localInput = ms => { const d = new Date(ms); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + "T" + pad(d.getHours()) + ":" + pad(d.getMinutes()); };

  async function loadDemo(quiet) {
    try { dm.view = await api(base + "/demo-data"); dm.error = ""; }
    catch (e) { dm.error = e.message; }
    const nowRunning = Boolean(dm.view && dm.view.job && dm.view.job.status === "running");
    if (dm.wasRunning && !nowRunning) dm.finished = Date.now(); // the chips show how this run went
    if (nowRunning) dm.finished = null;
    dm.wasRunning = nowRunning;
    if (active !== "demo") return;
    if (!dm.draft && dm.view) dm.draft = { mode: dm.view.schedule.mode, time: dm.view.schedule.time || "07:30", at: dm.view.schedule.at || Date.now() + 3600000 };
    paintDemo(quiet);
    stop();
    if (dm.view && dm.view.job && dm.view.job.status === "running") timer = setTimeout(() => loadDemo(true), 1500);
  }
  function demoRunning() { return Boolean(dm.starting || (dm.view && dm.view.job && dm.view.job.status === "running")); }
  const spin = '<span class="hm-spin" aria-hidden="true"></span>';
  // One step chip: its number (or a check / spinner), name, detail and a small state pill. tone: idle, muted, run, done, skip, bad.
  function stepHtml({ n, icon, name, detail, pill, tone, tipText, pct }) {
    const mark = tone === "done" ? '<span class="n ok">' + svg("check") + '</span>' : tone === "run" ? '<span class="n">' + spin + '</span>' : '<span class="n">' + n + '</span>';
    return '<span class="hm-step is-' + tone + '"' + (pct != null ? ' style="--p:' + pct + '%"' : "") + ' data-tip="' + esc(tipText) + '" data-tip-place="below">' +
      mark + svg(icon) + '<b>' + name + '</b><span class="d">' + detail + '</span>' + (pill ? '<span class="hm-st">' + esc(pill) + '</span>' : "") + '</span>';
  }
  function heroHtml() {
    const v = dm.view;
    if (!v) return '<section class="sp-sec hm-hero"><p class="sp-empty">' + esc(dm.error || "Loading…") + '</p></section>';
    const running = demoRunning(), job = (v.job && v.job.status === "running") ? v.job : {};
    const blocked = !ctx.connected() ? "Connect Sophos Fusion first (System → Sophos Fusion)." : !v.ingestReady ? "HTTP Ingest isn’t set up. Add it in System → Sophos Fusion." : "";
    const orgNote = v.org.reason === "never" ? "First time: this seeds your people and devices"
      : v.org.reason === "changed" ? "Organization changed since the last run: updating it first"
      : v.org.reason === "unchanged" ? "Up to date: skipped this time" : "No identity sims in your licensed products";
    const total = job.total || v.totals.sims, sent = job.sent || 0;
    const pct = total ? Math.min(100, Math.round(100 * sent / total)) : 0;
    const ingesting = running && job.phase === "ingest";
    // Just finished on this page: the chips show how the run went until the page is opened again.
    const fin = !running && dm.finished && v.lastRun ? v.lastRun : null;
    let org;
    if (running) org = !ingesting ? (v.org.due ? { tone: "run", pill: "Updating" } : { tone: "skip", pill: "Skipped · up to date" })
      : v.org.due ? { tone: "done", pill: "Done" } : { tone: "skip", pill: "Skipped · up to date" };
    else if (fin) org = ({ applied: { tone: "done", pill: "Updated" }, failed: { tone: "bad", pill: "Failed" } })[(fin.org || {}).state] || { tone: "skip", pill: "Skipped · up to date" };
    else org = v.org.due ? { tone: "idle", pill: v.org.reason === "never" ? "New" : "Changed" } : { tone: "muted", pill: "Up to date" };
    let logs;
    if (ingesting) logs = { tone: "run", pill: num(sent) + "/" + num(total), pct };
    else if (running) logs = { tone: "idle", pill: "Next" };
    else if (fin) logs = fin.result === "failed" || fin.result === "blocked" ? { tone: "bad", pill: "Not sent" } : { tone: "done", pill: num(fin.accepted) + "/" + num(fin.sims) };
    else logs = { tone: "idle", pill: "" };
    const phaseLabel = !running ? "Light up Fusion" : job.phase === "organization" ? "Updating Organization…" : ingesting ? "Sending… " + num(sent) + "/" + num(total) : "Starting…";
    const side = running ? '<small class="hm-running">Running · you can leave this page</small>' : blocked ? '<small class="warn">' + esc(blocked) + '</small>' : '<small>Safe to repeat</small>';
    return '<section class="sp-sec hm-hero' + (running ? " is-running" : "") + '"><div>' +
      '<h2>Make Fusion look busy ' + help("dm-hero", "About Light up Fusion", "One click fills Fusion with realistic people, devices and detections from every log-based sim your licence covers. It only sends logs. Nothing runs on a VM.") + '</h2>' +
      '<p>Updates Organization first when it has changed, then sends every log sim for your licensed products.</p>' +
      '<div class="hm-flow">' +
        stepHtml({ n: 1, icon: "people", name: "Organization", detail: num(v.org.people) + ' people · ' + num(v.org.devices) + ' devices', tipText: orgNote, ...org }) +
        '<span class="hm-arrow" aria-hidden="true">→</span>' +
        stepHtml({ n: 2, icon: "send", name: "Log sims", detail: num(v.totals.sims) + ' sims · ' + v.totals.products + ' products', tipText: "Every licensed product with log sims. Unknown licence status counts as licensed.", ...logs }) +
      '</div></div>' +
      '<div class="side">' + (running
        ? '<button class="btn btn-primary hm-big is-running" type="button" id="simHomeLight" aria-disabled="true">' + spin + '<span>' + esc(phaseLabel) + '</span></button>'
        : '<button class="btn btn-primary hm-big" type="button" id="simHomeLight"' + (blocked || !v.totals.sims ? " disabled" : "") + '>' + svg("bolt") + esc(phaseLabel) + '</button>') +
        side + '</div>' +
      (dm.msg ? '<p class="hm-msg" role="status">' + esc(dm.msg) + '</p>' : "") +
    '</section>';
  }
  function schedHtml() {
    const v = dm.view; if (!v) return "";
    const d = dm.draft || { mode: "off", time: "07:30", at: Date.now() + 3600000 };
    const saved = v.schedule;
    const dirty = d.mode !== saved.mode || (d.mode === "daily" && d.time !== saved.time) || (d.mode === "oneoff" && Math.abs(d.at - (saved.at || 0)) > 30000);
    const seg = '<div class="hm-seg" role="radiogroup" aria-label="Schedule">' + MODES.map(([m, l]) =>
      '<button type="button" role="radio" aria-checked="' + (d.mode === m) + '" class="' + (d.mode === m ? "on" : "") + '" data-hm-mode="' + m + '">' + l + '</button>').join("") + '</div>';
    const input = d.mode === "daily" ? '<input type="time" class="hm-time" id="simHomeTime" value="' + esc(d.time) + '" aria-label="Time of day">'
      : d.mode === "oneoff" ? '<input type="datetime-local" class="hm-time" id="simHomeAt" value="' + esc(localInput(d.at)) + '" aria-label="Date and time">' : "";
    const next = saved.nextRunAt ? '<b>' + esc(when(saved.nextRunAt)) + '</b>' : "<b>Not scheduled</b>";
    return '<div class="sp-sec-head"><h2>Schedule ' + help("dm-sched", "About the schedule", "Re-sends demo data automatically so detections stay fresh. One time runs once at the date and time you pick, for example just before a demo. If LabOps was off at the scheduled time, that run is skipped.") + '</h2></div>' +
      '<div class="hm-schedrow">' + seg + input + (dirty ? '<button type="button" class="btn small btn-primary" id="simHomeSaveSched"' + (dm.saving ? " disabled" : "") + '>' + (dm.saving ? "Saving…" : "Save") + '</button>' : "") + '</div>' +
      '<div class="hm-next">' + svg("clock") + 'Next run ' + next + (v.lastMissedAt ? ' <span class="hm-faint">· last run was skipped (LabOps was off)</span>' : "") + '</div>';
  }
  const activityLink = r => '<a class="sp-link" href="#/activity' + (r && r.runId ? "/task/" + encodeURIComponent(r.runId) : "") + '">View in Activity</a>';
  function lastHtml() {
    const v = dm.view; if (!v) return "";
    if (demoRunning()) {
      // The run in progress, live: when it started, what has been sent, and what is being sent now.
      const job = (v.job && v.job.status === "running") ? v.job : { startedAt: Date.now(), sent: 0, total: v.totals.sims };
      const started = job.startedAt || Date.now(), elapsed = Math.max(0, (v.serverNow || Date.now()) - started);
      const now = job.phase === "organization" ? "Organization" : job.product || (job.phase === "ingest" ? "Log sims" : "Getting ready");
      return '<div class="sp-sec-head"><h2>Last run <span class="chip busy hm-livechip">' + spin + 'Running</span></h2></div>' +
        '<dl class="hm-kv"><div><dt>Started</dt><dd>' + esc(clock(started)) + '<small>' + (job.trigger === "schedule" ? "Scheduled" : "Manual") + ' · ' + esc(dur(elapsed)) + ' ago</small></dd></div>' +
        '<div><dt>Sent</dt><dd>' + num(job.sent) + ' of ' + num(job.total || v.totals.sims) + '<small>' + num(job.accepted) + ' accepted' + (job.failed ? ' · <span class="hm-bad">' + num(job.failed) + ' not accepted</span>' : "") + '</small></dd></div>' +
        '<div><dt>Now</dt><dd>' + esc(now) + '<small>' + (job.phase === "organization" ? "people and devices" : "sending logs") + '</small></dd></div></dl>';
    }
    const r = v.lastRun;
    if (!r) return '<div class="sp-sec-head"><h2>Last run</h2></div><p class="sp-empty">Nothing sent yet. Press Light up Fusion.</p>';
    const res = RESULT[r.result] || ["", r.result || ""];
    const orgText = { applied: "Organization updated", unchanged: "Organization unchanged", failed: "Organization step failed", skipped: "Organization skipped" }[(r.org || {}).state] || "";
    const notes = (r.notes || []).concat(r.message ? [r.message] : []);
    return '<div class="sp-sec-head"><h2>Last run</h2>' + activityLink(r) + '</div>' +
      '<dl class="hm-kv"><div><dt>When</dt><dd>' + esc(when(r.startedAt)) + '<small>' + (r.trigger === "schedule" ? "Scheduled" : "Manual") + '</small></dd></div>' +
      '<div><dt>Events sent</dt><dd>' + num(r.events) + '<small>' + num(r.accepted) + ' of ' + num(r.sims) + ' sims accepted</small></dd></div>' +
      '<div><dt>Result</dt><dd><span class="chip ' + esc(res[0]) + '">' + esc(res[1]) + '</span><small>' + esc(dur(r.durationMs)) + '</small></dd></div></dl>' +
      (orgText || notes.length ? '<p class="hm-note' + ((r.org || {}).state === "failed" || notes.length ? " warn" : "") + '">' + esc([orgText].concat(notes).filter(Boolean).join(" · ")) + '</p>' : "");
  }
  function covHtml() {
    const v = dm.view; if (!v) return "";
    const last = (v.lastRun && v.lastRun.products) || {};
    const tile = t => {
      const off = t.state === "not-licensed";
      const chip = t.state === "licensed" ? '<span class="chip ok sp-lic" data-tip="Confirmed on the tenant licence list.">Licensed</span>'
        : off ? '<span class="chip sp-lic no" data-tip="This product is not on the tenant licence list, so Light up Fusion skips it.">Not licensed</span>' : "";
      const sent = last[t.id] && last[t.id].sims;
      const foot = off ? "skipped" : !t.simCount ? '<a class="sp-link" href="#/simulations/live">' + t.vmCount + ' on VM →</a>'
        : sent ? '<span class="hm-ok">' + svg("check") + 'sent</span>' : "ready";
      const vmTip = t.vmCount ? help("dm-vm-" + t.id, "About " + t.label + " VM sims", t.simCount
        ? t.vmCount + " more " + t.label + " sims run on a lab VM. Find them in Live attacks."
        : "Endpoint detections need the Sophos agent, so all " + t.vmCount + " Endpoint sims run on a lab VM. Find them in Live attacks.") : "";
      const itdrTip = t.id === "itdr" ? help("dm-itdr", "About ITDR sims", "ITDR log sims land in the Fusion data lake. Some appear as searchable events rather than firing an ITDR detection.") : "";
      return '<div class="hm-cov' + (off ? " off" : "") + '"><div class="hm-ctop">' + ico(t.id) + '<span class="nm">' + esc(t.label) + vmTip + itdrTip + '</span></div>' +
        '<div class="num"><b>' + t.simCount + '</b><span>' + (t.simCount ? "sims" : "ingest sims") + '</span></div><div class="foot">' + chip + '<span>' + foot + '</span></div></div>';
    };
    return '<div class="sp-sec-head"><h2>Coverage <small>what Light up Fusion sends</small></h2><a class="sp-link" href="#/simulations/customize">Customize →</a></div>' +
      '<div class="hm-strip">' + v.tiles.map(tile).join("") + '</div>';
  }
  function demoHtml() {
    return '<div id="simHomeHero">' + heroHtml() + '</div>' +
      '<div class="hm-two"><section class="sp-sec" id="simHomeSched">' + schedHtml() + '</section><section class="sp-sec" id="simHomeLast">' + lastHtml() + '</section></div>' +
      '<section class="sp-sec" id="simHomeCov">' + covHtml() + '</section>';
  }
  function paintDemo(quiet) {
    const h = host(); if (!h || active !== "demo") return;
    const hero = h.querySelector("#simHomeHero");
    if (!hero) { h.innerHTML = demoHtml(); bindDemo(h); return; }
    hero.innerHTML = heroHtml();
    if (!quiet || !h.querySelector("#simHomeSched input:focus")) h.querySelector("#simHomeSched").innerHTML = schedHtml();
    h.querySelector("#simHomeLast").innerHTML = lastHtml();
    h.querySelector("#simHomeCov").innerHTML = covHtml();
    bindDemo(h);
  }
  function bindDemo(h) {
    const light = h.querySelector("#simHomeLight");
    if (light) light.onclick = async () => {
      if (demoRunning()) return; // the running button stays full colour, so it is not disabled: ignore clicks
      dm.starting = true; dm.finished = null; dm.msg = ""; paintDemo();
      try { await api(base + "/demo-data/run", { method: "POST", body: "{}" }); }
      catch (e) { dm.msg = e.message; }
      dm.starting = false; loadDemo();
    };
    h.querySelectorAll("[data-hm-mode]").forEach(b => b.onclick = async () => {
      const m = b.getAttribute("data-hm-mode"); dm.draft = { ...dm.draft, mode: m };
      if (m === "off" || m === "every6h") await saveSchedule(); else paintSched();
    });
    const t = h.querySelector("#simHomeTime"); if (t) t.oninput = () => { dm.draft.time = t.value || dm.draft.time; paintSchedButton(); };
    const a = h.querySelector("#simHomeAt"); if (a) a.oninput = () => { const ms = Date.parse(a.value); if (Number.isFinite(ms)) { dm.draft.at = ms; paintSchedButton(); } };
    const s = h.querySelector("#simHomeSaveSched"); if (s) s.onclick = () => saveSchedule();
  }
  function paintSched() { const h = host(); if (!h) return; const n = h.querySelector("#simHomeSched"); if (n) { n.innerHTML = schedHtml(); bindDemo(h); } }
  function paintSchedButton() {
    // Typing in the time box must not rebuild it: only add or remove the Save button.
    const h = host(); if (!h) return;
    const row = h.querySelector("#simHomeSched .hm-schedrow"); if (!row) return;
    const saved = dm.view.schedule, d = dm.draft;
    const dirty = d.mode !== saved.mode || (d.mode === "daily" && d.time !== saved.time) || (d.mode === "oneoff" && Math.abs(d.at - (saved.at || 0)) > 30000);
    let b = row.querySelector("#simHomeSaveSched");
    if (dirty && !b) { b = document.createElement("button"); b.type = "button"; b.id = "simHomeSaveSched"; b.className = "btn small btn-primary"; b.textContent = "Save"; b.onclick = () => saveSchedule(); row.appendChild(b); }
    if (!dirty && b) b.remove();
  }
  async function saveSchedule() {
    dm.saving = true; dm.msg = "";
    const d = dm.draft;
    const body = d.mode === "daily" ? { mode: "daily", time: d.time } : d.mode === "oneoff" ? { mode: "oneoff", at: d.at } : { mode: d.mode };
    try {
      const saved = await api(base + "/demo-data/schedule", { method: "POST", body: JSON.stringify(body) });
      dm.view.schedule = saved; dm.draft = { mode: saved.mode, time: saved.time || d.time, at: saved.at || d.at };
    } catch (e) { dm.msg = e.message; }
    dm.saving = false; paintDemo(); 
  }

  // ===================== Live attacks =====================
  const lv = { targets: null, sel: null, runView: null, singles: {}, msg: "", starting: new Set(), error: "", checking: new Set(), sessionMsg: "" };
  // Single techniques, grouped. Anything the catalog has that is not listed here lands in "Other VM sims", so all are reachable.
  const GROUPS = [
    { id: "edr", title: "EDR & process", icon: "proc", ids: ["amsi", "ps-hidden-encoded", "ps-streamreader", "cred-dump-signature", "cred-lsass-dump", "lm-recon", "lm-remote-service"],
      tip: "Process, script and credential behaviours that Sophos Endpoint (EDR) should flag." },
    { id: "ransom", title: "Ransomware", icon: "lock", ids: ["ransom-canary", "ransom-vss-delete"], tip: "CryptoGuard on a dummy folder, and a shadow-copy deletion attempt." },
    { id: "other", title: "Other VM sims", icon: "grid", ids: null, tip: "Web control, on-access antivirus, data exfiltration and AI-app activity." },
  ];
  const SHORT = { "web-filter-block": "Web control block", "eicar-av": "On-access antivirus (EICAR)", amsi: "AMSI script scan", "ps-hidden-encoded": "Hidden encoded PowerShell",
    "ps-streamreader": "StreamReader download", "cred-dump-signature": "Mimikatz-style command line", "cred-lsass-dump": "LSASS dump attempt", "lm-recon": "Host & domain discovery",
    "lm-remote-service": "Service creation & WMI", "ransom-canary": "CryptoGuard canary encrypt", "ransom-vss-delete": "Shadow-copy deletion", "exfil-collect": "Collect fake confidential files",
    "exfil-stage": "Stage an archive", "exfil-cloud-web": "Personal-cloud upload", "exfil-ai-web": "Paste into AI tools", "ai-apps": "AI app activity" };
  const BLURB = { "ransomware-intrusion": "Web drop, PowerShell stager, C2, credential theft, lateral movement, CryptoGuard.",
    "ai-data-exfil": "Fake confidential files staged, pasted into AI tools and personal cloud, plus exfil logs." };
  const STEP_CLASS = { done: "done", running: "run", failed: "bad", blocked: "bad", pending: "pend", skipped: "pend" };
  const vmItems = () => { const out = []; for (const p of ((ctx.getCat() || {}).products || [])) for (const i of p.items || []) if (i.delivery === "vm") out.push(i); return out; };
  function reason(t) {
    if (t.os === "linux" || t.packState === "unsupported") return "The Detection Pack runs on Windows only.";
    if (t.agent === "missing") return "The Sophos agent isn’t on this VM yet. Install it from Setup, then it can run attacks.";
    if (t.packState === "missing") return "The Detection Pack isn’t on this VM. Install it from Setup.";
    return "";
  }
  const usable = t => Boolean(t) && !reason(t);
  const selVm = () => (lv.targets || []).find(t => t.vmid === lv.sel) || null;
  function pickDefault() {
    const ts = lv.targets || [];
    if (lv.sel && usable(ts.find(t => t.vmid === lv.sel))) return;
    const d = ts.find(t => usable(t) && t.isDefault) || ts.find(usable) || null;
    lv.sel = d ? d.vmid : null;
  }
  async function loadLive() {
    try {
      const [t, r] = await Promise.all([api(base + "/live"), api(base + "/detect-pack/chains/status" + (lv.sel ? "?vmid=" + lv.sel : "")).catch(() => null)]);
      lv.targets = t.targets || []; lv.runView = r; lv.error = "";
      pickDefault();
      if (lv.sel && (!r || (r.runs || []).length === 0 || r.runs[0].vmid !== lv.sel)) lv.runView = await api(base + "/detect-pack/chains/status?vmid=" + lv.sel).catch(() => r);
      const c = await api(base + "/detect-pack/chains").catch(() => null); if (c) ctx.setChains(c.chains || []);
    } catch (e) { lv.error = e.message; }
    if (active !== "live") return;
    paintLive();
    stop();
    const anyBusy = (lv.targets || []).some(t => t.busy) || (lv.runView && lv.runView.active) || lv.starting.size;
    if (anyBusy) timer = setTimeout(loadLive, 3000);
  }
  function chainRunning(c) { const r = lv.runView && (lv.runView.runs || []).find(x => x.chainId === c.id && (x.state === "running" || x.state === "queued")); return r || null; }
  function chainCard(c) {
    const run = chainRunning(c), sv = selVm();
    const mins = Math.max(1, Math.round((c.totalDelaySec || 0) / 60));
    const prods = [...new Set((c.steps || []).flatMap(s => s.products || []))].map(id => ({ endpoint: "Endpoint", xdr: "XDR", itdr: "ITDR", "ai-defense": "AI Defense", firewall: "Firewall", email: "Email & cloud" }[id] || id));
    const lr = c.lastRun;
    const ok = usable(sv) && !sv.busy && ctx.connected() && !lv.starting.has(c.id);
    const why = !sv ? "Pick a ready VM first." : !usable(sv) ? reason(sv) : sv.busy ? "This VM is busy." : !ctx.connected() ? "Connect Sophos Fusion first." : "";
    const phases = (c.steps || []).map(s => '<i class="' + (s.lane === "container" ? "log" : "") + '"></i>').join("");
    const status = run ? '<span class="chip busy">Running · ' + Math.max(0, (run.done || 0) + (run.failed || 0) + (run.blocked || 0)) + ' of ' + run.total + '</span>'
      : lr ? '<span class="hm-faint">Last run ' + esc(when(lr.endedAt || lr.startedAt).replace(/, \d{4}/, "")) + '</span>' : '<span class="hm-faint">Not run yet</span>';
    return '<div class="hm-chain' + (run ? " sel" : "") + '"><div class="hd"><h3>' + ico("chains") + esc(c.name) + '</h3>' + status +
        tip(why, '<button class="btn small' + (run ? "" : " btn-primary") + '" type="button" data-hm-chain="' + esc(c.id) + '"' + (ok ? "" : " disabled") + '>' + svg("play") + 'Run chain</button>') + '</div>' +
      '<p>' + esc(BLURB[c.id] || (c.story || "").slice(0, 110)) + '</p>' +
      '<div class="hm-phases" aria-hidden="true">' + phases + '</div>' +
      '<div class="hm-meta"><span class="chip">' + c.stepCount + ' steps</span><span class="chip">~' + mins + ' min</span>' +
        prods.map(p => '<span class="chip ok sp-lic">' + esc(p) + '</span>').join("") + '</div></div>';
  }
  function techRow(i, sv) {
    const st = lv.singles[i.id] || {};
    const busyHere = lv.starting.has(i.id);
    const ok = usable(sv) && !sv.busy && !busyHere;
    const why = !sv ? "Pick a ready VM first." : !usable(sv) ? reason(sv) : sv.busy ? "This VM is busy." : (i.expectedDetection ? "Expected in Fusion: " + i.expectedDetection : "");
    const chip = busyHere ? '<span class="chip busy">Running</span>'
      : st.state === "ran" ? '<span class="chip ok" data-tip="' + esc("Ran on " + (st.vm || "the VM") + " at " + clock(st.at)) + '">Ran</span>'
      : st.state ? '<span class="chip failed" data-tip="' + esc(st.msg || "") + '">' + esc(st.state === "blocked" ? "Blocked" : "Error") + '</span>' : "";
    return '<li><span class="t" data-tip="' + esc(i.name || i.id) + '">' + esc(SHORT[i.id] || i.name || i.id) + '</span>' + chip +
      tip(why || "Run on " + (sv ? sv.name || "VM " + sv.vmid : "the selected VM"), '<button type="button" class="btn small hm-run" data-hm-run="' + esc(i.id) + '" aria-label="Run ' + esc(SHORT[i.id] || i.name) + '"' + (ok ? "" : " disabled") + '>' + svg("play") + '</button>') + '</li>';
  }
  function techGroups() {
    const items = vmItems(), sv = selVm(), claimed = new Set(GROUPS.flatMap(g => g.ids || []));
    return GROUPS.map(g => {
      const list = g.ids ? g.ids.map(id => items.find(x => x.id === id)).filter(Boolean) : items.filter(x => !claimed.has(x.id));
      if (!list.length) return "";
      return '<div class="hm-tg"><h4>' + ico(g.icon) + esc(g.title) + help("hm-g-" + g.id, "About " + g.title, g.tip) + '<span class="ct">' + list.length + '</span></h4><ul>' + list.map(i => techRow(i, sv)).join("") + '</ul></div>';
    }).join("");
  }
  function vmPicker() {
    const ts = lv.targets;
    if (!ts) return '<p class="sp-empty">' + esc(lv.error || "Loading…") + '</p>';
    if (!ts.length) return '<p class="sp-empty">No running VMs. Start a Windows VM in Lab, then pick it here.</p>';
    return '<div class="hm-vms" role="radiogroup" aria-label="Target VM">' + ts.map(t => {
      const why = reason(t), on = t.vmid === lv.sel, busy = t.busy;
      const chip = busy ? '<span class="chip busy" data-tip="' + esc("Running " + (busy.kind === "chain" ? "an attack chain" : busy.kind === "pack" ? "a Detection Pack job" : "a technique") + ". One run per VM at a time.") + '">Busy</span>'
        : why ? '<span class="chip attention" data-tip="' + esc(why) + '">' + (t.os === "linux" ? "Windows only" : t.agent === "missing" ? "No agent" : "No pack") + '</span>'
        : t.agent === "enrolled" ? '<span class="chip ok" data-tip="Sophos agent is enrolled on this VM.">Ready</span>' : '<span class="chip" data-tip="LabOps can’t confirm the Sophos agent yet. It will try anyway.">Unverified</span>';
      return '<button type="button" role="radio" aria-checked="' + on + '" class="hm-vm' + (on ? " on" : "") + (why ? " dis" : "") + '" data-hm-vm="' + t.vmid + '"' + (why ? ' aria-disabled="true" data-tip="' + esc(why) + '"' : "") + '>' +
        '<span class="hm-radio"></span><span class="t"><b>' + esc(t.name || ("VM " + t.vmid)) + '</b><span>VM ' + t.vmid + (t.packLabel && !why ? " · " + esc(t.packLabel) : "") + '</span></span>' + chip + '</button>';
    }).join("") + '</div>';
  }
  // Console session of the selected VM: is someone signed in, is the screen locked. Read-only, owner-run.
  function sessionPanel() {
    const sv = selVm();
    if (!sv || sv.os === "linux") return "";
    const s = sv.session || { state: "unknown", label: "Not checked", tone: "", tip: "LabOps has not checked this VM’s console session yet." };
    const busy = lv.checking.has(sv.vmid);
    const who = s.user ? ' <span class="who">' + esc(s.user) + '</span>' : "";
    const when = s.checkedAt ? '<small>Checked ' + esc(clock(Date.parse(s.checkedAt))) + '</small>' : "<small>Not checked yet</small>";
    return '<section class="sp-sec hm-session" id="simHomeSession"><div class="sp-sec-head"><h2>Console session ' + help("hm-session", "About the console session",
      "Detection Pack scenarios run in the VM’s signed-in desktop, so someone needs to be signed in and the screen unlocked. This reads the VM’s console state over the same connection LabOps already uses. It only looks: it never signs anyone in, unlocks, or changes the VM.") + '</h2></div>' +
      '<div class="hm-sess"><span class="chip ' + esc(s.tone || "") + '" data-tip="' + esc(s.tip || "") + '" data-session-state="' + esc(s.state) + '">' + esc(s.label) + '</span>' + who + when +
      '<button type="button" class="btn small" data-hm-session="' + sv.vmid + '"' + (busy ? ' disabled aria-busy="true"' : "") + '>' + (busy ? "Checking…" : "Check session") + '</button></div>' +
      (lv.sessionMsg ? '<p class="hm-msg" role="status">' + esc(lv.sessionMsg) + '</p>' : "") + '</section>';
  }
  function timeline() {
    const runs = (lv.runView && lv.runView.runs) || [], sv = selVm();
    const r = runs.find(x => x.state === "running" || x.state === "queued") || runs[0];
    const head = '<div class="sp-sec-head"><h2>Run timeline' + (r ? ' <small>· ' + esc(r.name) + '</small>' : '') + '</h2></div>';
    if (!r) return head + '<p class="sp-empty">' + (sv ? "Nothing has run on " + esc(sv.name || ("VM " + sv.vmid)) + " yet." : "Pick a VM to see its runs.") + '</p>' + fusionFoot("");
    const done = (r.done || 0) + (r.failed || 0) + (r.blocked || 0), pct = r.total ? Math.round(100 * done / r.total) : 0;
    const vm = (lv.targets || []).find(t => t.vmid === r.vmid);
    return head + '<div class="hm-progress" aria-hidden="true"><i style="width:' + pct + '%"></i></div>' +
      '<ol class="hm-tl">' + (r.steps || []).map(s => {
        const c = STEP_CLASS[s.state] || "pend";
        const detail = s.detail ? esc(s.detail) : esc(s.lane === "container" ? "Log step · sent by LabOps" : (s.phase || ""));
        return '<li class="' + c + '"><span class="st">' + (c === "done" ? svg("check") : c === "bad" ? "!" : "") + '</span><span class="nm" data-tip="' + esc(s.title || s.id) + '">' + esc(String(s.title || s.id).replace(/\s*\([^)]*\)\s*$/, "")) + '<small>' + detail + '</small></span><span class="tm">' + (s.at ? esc(clock(s.at)) : "") + '</span></li>';
      }).join("") + '</ol>' + fusionFoot(r.startedAt ? "Started " + clock(r.startedAt) + (vm ? " · " + esc(vm.name || "") : "") : "");
  }
  function fusionFoot(left) {
    const f = ctx.getFusion(), s = f && f.summary;
    const sum = s ? Object.entries({ detected: "detected", waiting: "waiting", "not-seen": "not seen", "traffic-only": "traffic only" }).filter(([k]) => s[k]).map(([k, l]) => s[k] + " " + l).join(" · ") : "";
    return '<div class="hm-rpfoot"><small>' + (sum ? esc("Fusion: " + sum) : left || "") + '</small>' + ctx.fusionButtonHtml() + '</div>';
  }
  function liveHtml() {
    const order = id => (id === "ransomware-intrusion" ? 0 : 1);
    const chains = ctx.getChains().slice().sort((a, b) => order(a.id) - order(b.id));
    return '<div class="hm-banner">' + svg("vm") + '<span>These attacks run <b>on a lab VM with the Sophos agent</b> and raise real Endpoint and XDR detections. Inert test payloads only.</span>' +
      help("hm-live", "How live attacks are delivered", "Delivered by the LabOps Detection Pack over WinRM. Pick a protected Windows VM on the right. Nothing touches the machine running LabOps.") + '</div>' +
      (lv.msg ? '<p class="hm-msg" role="status">' + esc(lv.msg) + '</p>' : "") +
      '<div class="hm-live"><div>' +
        '<section class="sp-sec"><div class="sp-sec-head"><h2>Attack chains ' + help("hm-chains", "About chains", "A chain runs every stage on one VM in a tight window so Sophos XDR can correlate it into one case. Green segments are log steps that LabOps sends alongside.") + '</h2>' +
          '<div class="sp-legend"><span class="sp-b vm"><i></i>On VM</span><span class="sp-b logs"><i></i>Log step</span></div></div>' +
          '<div class="hm-chains">' + (chains.length ? chains.map(chainCard).join("") : '<p class="sp-empty">No attack chains.</p>') + '</div></section>' +
        '<section class="sp-sec"><div class="sp-sec-head"><h2>Single techniques ' + help("hm-single", "About single techniques", "One technique at a time, to show a specific detection. Each runs on the selected VM and needs the Sophos agent there.") + '</h2>' +
          '<a class="sp-link" href="#/simulations/customize">Details in Customize →</a></div><div class="hm-tech">' + techGroups() + '</div></section>' +
      '</div><aside>' +
        '<section class="sp-sec"><div class="sp-sec-head"><h2>Target VM ' + help("hm-vm", "About target VMs", "Runs happen on one lab VM at a time. VMs without the Sophos agent or the Detection Pack are greyed out. Different VMs can run in parallel.") + '</h2><a class="sp-link" href="#/simulations/setup">Setup</a></div>' + vmPicker() + '</section>' + sessionPanel() +
        '<section class="sp-sec" id="simHomeTimeline">' + timeline() + '</section>' +
      '</aside></div>';
  }
  function paintLive() {
    const h = host(); if (!h || active !== "live") return;
    h.innerHTML = liveHtml(); bindLive(h); ctx.bindFusion(h);
  }
  // The pre-run console check's warnings, as one sentence to append to the run message.
  const sessionNote = res => (res && Array.isArray(res.sessionWarnings) && res.sessionWarnings.length) ? " Heads-up: " + res.sessionWarnings.join(" ") : "";
  function bindLive(h) {
    h.querySelectorAll("[data-hm-session]").forEach(b => b.onclick = async () => {
      const vmid = Number(b.getAttribute("data-hm-session")); if (!vmid || lv.checking.has(vmid)) return;
      lv.checking.add(vmid); lv.sessionMsg = ""; paintLive();
      try {
        const res = await api(base + "/live/session", { method: "POST", body: JSON.stringify({ vmid }) });
        const t = (lv.targets || []).find(x => x.vmid === vmid); if (t) t.session = res.session;
        if (res.session && res.session.state === "unknown") lv.sessionMsg = res.session.reason || "";
      } catch (e) { lv.sessionMsg = e.message; }
      lv.checking.delete(vmid); paintLive();
    });
    h.querySelectorAll("[data-hm-vm]").forEach(b => b.onclick = () => {
      if (b.getAttribute("aria-disabled") === "true") return;
      lv.sel = Number(b.getAttribute("data-hm-vm")); lv.msg = ""; lv.sessionMsg = ""; loadLive();
    });
    h.querySelectorAll("[data-hm-chain]").forEach(b => b.onclick = async () => {
      const id = b.getAttribute("data-hm-chain"), sv = selVm(); if (!sv) return;
      lv.starting.add(id); lv.msg = ""; paintLive();
      try { const res = await api(base + "/detect-pack/chains/run", { method: "POST", body: JSON.stringify({ chains: [id], targets: [sv.vmid] }) }); lv.msg = "Chain started on " + (sv.name || "VM " + sv.vmid) + "." + sessionNote(res); }
      catch (e) { lv.msg = e.message; }
      lv.starting.delete(id); loadLive();
    });
    h.querySelectorAll("[data-hm-run]").forEach(b => b.onclick = async () => {
      const id = b.getAttribute("data-hm-run"), sv = selVm(); if (!sv) return;
      lv.starting.add(id); lv.msg = ""; paintLive(); stop(); timer = setTimeout(loadLive, 3000);
      try {
        // Run in the background and poll, so a long sim (ai-apps dwells for minutes) never hits a proxy timeout.
        const job = await api(base + "/detect-pack/run", { method: "POST", body: JSON.stringify({ scenarios: [id], targets: [sv.vmid], wait: false }) });
        let res = job && job.results ? job : null;
        for (let i = 0; !res && i < 450; i++) {
          await new Promise(ok => setTimeout(ok, 4000));
          const st = await api(base + "/detect-pack/run-status?job=" + encodeURIComponent(job.jobId));
          if (st.status === "done") res = st.run || {};
          else if (st.status === "error") throw new Error(st.error || "The run failed.");
        }
        if (!res) throw new Error("Still running after 30 minutes. Check the VM, then refresh.");
        const r = (res.results || [])[0] || {};
        const note = sessionNote(res); if (note) lv.msg = note.trim();
        lv.singles[id] = { state: ["ran", "detected"].includes(r.status) ? "ran" : (r.status === "blocked" ? "blocked" : "error"), at: Date.now(), vm: sv.name, msg: r.message || r.error || r.diagnostic || r.status || "" };
      } catch (e) { lv.singles[id] = { state: "error", at: Date.now(), msg: e.message }; lv.msg = e.message; }
      lv.starting.delete(id); loadLive();
    });
  }

  // ===================== entry points =====================
  function render(section) { return section === "live" ? liveHtml() : demoHtml(); }
  function mount(section) {
    stop(); active = section;
    const h = host(); if (!h) return;
    h.innerHTML = render(section);
    if (section === "demo") { bindDemo(h); loadDemo(); }
    else { bindLive(h); ctx.bindFusion(h); loadLive(); }
  }
  // Called when the page is repainted from outside (for example after Check results in Fusion).
  function repaint(section) { const h = host(); if (!h) return; if (section === "live") paintLive(); else paintDemo(); }
  return { mount, repaint, dispose };
}
if (typeof module !== "undefined") module.exports = { createSimHomeUI };
