// Library proposal (HER-27): static markup for the four categories, with synthetic data only.
// Injected into the real app shell by shoot.py so the mock uses the live design tokens, light and dark.
(() => {
  const icons = {
    os: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="2.5"/></svg>',
    templates: '<svg viewBox="0 0 24 24"><path d="M12 3 3.5 7.5 12 12l8.5-4.5L12 3Z"/><path d="M3.5 7.5v9L12 21l8.5-4.5v-9"/><path d="M12 12v9"/></svg>',
    software: '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><path d="M16.5 13v7M13 16.5h7"/></svg>',
    signins: '<svg viewBox="0 0 24 24"><circle cx="8.5" cy="12" r="3.5"/><path d="M12 12h8.5M17 12v3M20.5 12v2"/></svg>',
  };
  const cats = [
    ["os", "Operating systems", "Installer files for Windows, Linux and drivers. Where every machine starts."],
    ["templates", "Machine templates", "Ready-made machines you deploy copies of. Build one, then reuse it."],
    ["software", "Software", "Programs LabOps can install on your machines."],
    ["signins", "Sign-ins", "Usernames and passwords LabOps uses to set machines up."],
  ];
  const header = (selected, counts) => `
    <header class="libx-head"><h1 id="libraryTitle">Library</h1>
      <p>Everything you build and deploy machines from. Start with an operating system, make it a template, then deploy copies.</p></header>
    <div class="libx-cats" role="tablist" aria-label="Library">
      ${cats.map(([k, name, line]) => `<button class="libx-cat" role="tab" aria-selected="${k === selected}" type="button">
        <span class="ico-tile">${icons[k]}</span><strong>${name}</strong><small>${line}</small><span class="count">${counts[k] ?? ""}</span></button>`).join("")}
    </div>`;
  const used = (...tags) => `<div class="libx-used">Used when you ${tags.map((t) => `<span class="tag">${t}</span>`).join(" ")}</div>`;
  const item = ({ tile = "", cls = "", title, pill = "", meta = "", acts = "", extra = "" }) => `
    <article class="libx-item"><span class="tile ${cls}">${tile}</span>
      <div><h4>${title} ${pill}</h4><span class="meta">${meta}</span></div><div class="acts">${acts}</div>${extra}</article>`;
  const pill = (tone, text) => `<span class="pill ${tone}">${text}</span>`;
  const btn = (text, kind = "") => `<button class="btn small ${kind}" type="button">${text}</button>`;

  const panes = {
    templates: () => header("templates", { os: 4, templates: 3, software: 4, signins: 2 }) + `
      <section class="libx-section"><header><div><h2>Machine templates</h2>
        <p>Ready-made machines. Deploying one makes a fresh copy, so the template itself never changes.</p>
        ${used("deploy a machine", "build a new machine")}</div>
        <div class="libx-add"><button class="btn btn-primary" type="button">New template ▾</button></div></header>
        <div class="libx-group"><h3>Being built</h3><div class="libx-list">${item({
          tile: "W", cls: "win", title: "Windows Server 2022 base", pill: pill("busy", "Step 2 of 4"),
          meta: "Started today · 4 CPU, 8 GB memory", acts: btn("Open console", "btn-primary") + btn("Cancel build", "btn-quiet"),
          extra: `<div class="libx-progress"><div class="libx-steps"><span class="done">✓ Create machine</span><span class="now">● Install Windows in the console</span><span>○ Prepare for copying</span><span>○ Make template</span></div><div class="libx-bar"><i style="width:40%"></i></div></div>` })}</div></div>
        <div class="libx-group"><h3>Ready to deploy</h3><div class="libx-list">
          ${item({ tile: "W", cls: "win", title: "Windows 11 Enterprise", pill: pill("ok", "Ready") + '<span class="chip">Version 1.2</span>',
            meta: "4 CPU, 8 GB memory · Full copy · 3 machines deployed from it", acts: btn("Sign-in") + btn("Deploy", "btn-primary") })}
          ${item({ tile: "U", cls: "lin", title: "Ubuntu 24.04 Server", pill: pill("ok", "Ready") + '<span class="chip">Version 1.0</span>',
            meta: "2 CPU, 4 GB memory · Linked copy · No machines yet", acts: btn("Sign-in") + btn("Deploy", "btn-primary") })}
          ${item({ tile: "?", title: "windows-2025-template", pill: pill("warn", "Not saved in LabOps"),
            meta: "Found in Proxmox (ID 9001) · Name it and set default sizes to make it easy to find", acts: btn("Set up") + btn("Deploy", "btn-primary") })}
        </div></div>
        <p class="libx-note">Templates stay in Proxmox. Removing one here only forgets LabOps' record.</p></section>`,

    os: () => header("os", { os: 4, templates: 3, software: 4, signins: 2 }) + `
      <section class="libx-section"><header><div><h2>Operating systems</h2>
        <p>Installer files for Windows and Linux, plus the drivers they need. LabOps downloads them straight into your Proxmox storage and checks them.</p>
        ${used("build a new machine")}</div>
        <div class="libx-add"><button class="btn btn-primary" type="button" aria-expanded="true">Add operating system ▾</button>
          <div class="libx-menu" role="menu">
            <button type="button" role="menuitem"><strong>Choose from the catalog</strong><small>Windows evaluations, Ubuntu, Kali and drivers. We download and check them for you.</small></button>
            <button type="button" role="menuitem"><strong>Use a web address</strong><small>Paste an https link and its SHA-256 checksum.</small></button>
            <button type="button" role="menuitem"><strong>Use a file already in Proxmox</strong><small>Upload it in Proxmox under ISO Images, then check storage. It appears here.</small></button>
          </div></div></header>
        <div class="libx-group"><h3>Downloads</h3><div class="libx-list">${item({
          tile: "W", cls: "win", title: "Windows Server 2022", pill: pill("busy", "Downloading"), meta: "1.8 GB of 4.8 GB · to iso-library on lab-a · then we check the checksum",
          acts: btn("Cancel", "btn-quiet") + btn("View in Activity"), extra: `<div class="libx-progress"><div class="libx-bar"><i style="width:38%"></i></div></div>` })}
          ${item({ tile: "K", cls: "lin", title: "Kali Linux 2025.4", pill: pill("bad", "Download failed"), meta: "The checksum didn't match, so the file was discarded. Nothing was changed in Proxmox.", acts: btn("Try again", "btn-primary") })}</div></div>
        <div class="libx-group"><h3>Ready to use</h3><div class="libx-list">
          ${item({ tile: "U", cls: "lin", title: "Ubuntu 24.04.1 Server", pill: pill("ok", "Ready") + '<span class="chip">amd64</span>', meta: "2.9 GB · iso-library on lab-a · Checksum verified", acts: btn("Build a machine", "btn-primary") })}
          ${item({ tile: "V", title: "Windows VirtIO drivers", pill: pill("ok", "Ready"), meta: "700 MB · iso-library on lab-a · Attached automatically when you build a Windows machine", acts: "" })}
        </div></div>
        <div class="libx-group"><h3>Ready-made disks</h3><div class="libx-list"><div class="libx-empty" style="padding:1.25rem"><p style="margin:0">Have a qcow2, raw, vmdk or OVA disk? Add it with <strong>Use a web address</strong> and LabOps turns it into a machine you can finish as a template.</p></div></div></div></section>`,

    software: () => header("software", { os: 4, templates: 3, software: 4, signins: 2 }) + `
      <section class="libx-section"><header><div><h2>Software</h2>
        <p>Programs LabOps installs on a running machine or one you're building. Pick a program, then choose the machine.</p>
        ${used("set up a machine", "prepare a template")}</div>
        <div class="libx-add"><button class="btn btn-primary" type="button">Add your own software</button></div></header>
        <div class="libx-group"><h3>Built in</h3><div class="libx-list">
          ${item({ tile: "C", cls: "sw", title: "Google Chrome", pill: pill("ok", "Ready"), meta: "Web browser · Windows · Official Google installer", acts: btn("Install on a machine…", "btn-primary") })}</div></div>
        <div class="libx-group"><h3>From Sophos</h3><div class="libx-list">
          ${item({ tile: "S", cls: "sw", title: "Sophos protection", pill: pill("ok", "Connected"), meta: "Your licence includes Endpoint Protection and XDR", acts: btn("Install on a machine…", "btn-primary") + btn("Refresh", "btn-quiet") })}</div></div>
        <div class="libx-group"><h3>Your own</h3><div class="libx-list">
          ${item({ tile: "A", cls: "sw", title: "Security-test agent", pill: pill("ok", "Added"), meta: "From a web address with a checksum", acts: btn("Install on a machine…", "btn-primary") + btn("Change") + btn("Remove", "btn-quiet") })}
          ${item({ tile: "E", title: "Endpoint software", pill: pill("", "Not added"), meta: "A Windows installer (MSI or EXE) you want on your machines", acts: btn("Add", "btn-primary") })}
          ${item({ tile: "B", title: "Another browser", pill: pill("", "Not added"), meta: "A browser installer other than Chrome", acts: btn("Add", "btn-primary") })}
        </div></div></section>`,

    first: () => header("templates", { os: 0, templates: 0, software: 1, signins: 0 }) + `
      <section class="libx-section"><header><div><h2>Machine templates</h2><p>Ready-made machines you deploy copies of.</p></div></header>
        <div class="libx-empty"><div><h3>Let's get your first machine ready</h3><p>A template is a machine you set up once and copy as often as you like. It takes three steps, and you can leave and come back at any time.</p></div>
          <div class="libx-start">
            <div class="libx-step next"><span class="n">1</span><strong>Get an operating system</strong><small>Pick Windows or Linux from the catalog. LabOps downloads it for you and checks it.</small>${btn("Add operating system", "btn-primary")}</div>
            <div class="libx-step"><span class="n">2</span><strong>Make it a template</strong><small>LabOps creates a machine from it. You finish the install, then save it as a template.</small></div>
            <div class="libx-step"><span class="n">3</span><strong>Deploy copies</strong><small>Deploy as many machines as you need from the template, each ready in minutes.</small></div>
          </div>
          <p class="libx-note" style="margin:0">Already have a template or disk image in Proxmox? <a href="#">Use what's already there</a></p></div></section>`,
  };
  window.LIBX = { render: (name) => panes[name]() };
})();
