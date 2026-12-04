"use strict";
// System → Sophos Fusion → Organization: edit the company (name, domain, timezone), sites, people and devices
// that Populate Fusion uses. Saved as an overlay next to the state file; "Reset to default" restores the
// bundled Contoso Labs world. CSV import is a later slice.
(() => {
  const root = () => document.getElementById("fusionOrgCard");
  let data = null;      // last saved view from the API
  let draft = null;     // working copy: { company, sites, people, devices }
  let tab = "sites";
  let loading = false, saving = false, loadError = null;
  let editor = null;    // { kind: "site"|"person"|"device", id|null }

  const clone = v => JSON.parse(JSON.stringify(v));
  function toDraft(v) {
    return {
      company: { name: v.company.name, domain: v.company.domain, timezone: v.company.timezone },
      sites: v.sites.map(s => ({ id: s.id, name: s.name, lan: s.lan, timezone: s.timezone })),
      people: v.people.map(p => ({ id: p.id, first: p.first, last: p.last, department: p.department, title: p.title, role: p.role, site: p.site, device: p.device })),
      devices: v.devices.map(d => ({ id: d.id, hostname: d.hostname, site: d.site, owner: d.owner, vmid: d.vmid, observedIp: d.observedIp })),
    };
  }
  const dirty = () => Boolean(data && draft && JSON.stringify(toDraft(data)) !== JSON.stringify(draft));
  const siteName = id => (draft.sites.find(s => s.id === id) || {}).name || id;
  const deviceName = id => (draft.devices.find(d => d.id === id) || {}).hostname || id;
  const personName = p => [p.first, p.last].filter(Boolean).join(" ") || p.id;
  const roleLabel = r => String(r || "").replace(/(^|[-_])([a-z])/g, (m, a, c) => (a ? " " : "") + c.toUpperCase()).replace(/\bIt\b/, "IT");
  const vmById = id => (data?.vms || []).find(v => v.vmid === id) || null;

  async function load(force = false) {
    const el = root(); if (!el) return;
    if (state.role !== "owner") { el.hidden = true; return; }
    if (document.getElementById("orgDialog")?.open) return; // don't redraw under an open editor
    if (loading || (data && !force)) return; // already loaded: don't redraw and drop focus while typing
    loading = true;
    try {
      data = await api("/sophos/organization");
      draft = toDraft(data);
      loadError = null;
    } catch (e) { loadError = e.message; }
    finally { loading = false; render(); }
  }

  const sourceChip = () => {
    if (!data) return "";
    return data.source === "organization"
      ? '<span class="chip" title="Saved in Organization. Reset to default returns to the bundled Contoso Labs world.">Customized</span>'
      : '<span class="chip" title="The bundled Contoso Labs world.">Default world</span>';
  };
  const domainHint = () => {
    if (!data) return "";
    if (data.company.domainSource === "environment") return "From LABOPS_WORLD_DOMAIN. Saving a domain here replaces it.";
    return "";
  };

  function companyHtml() {
    const c = draft.company;
    const hint = domainHint();
    return `<div class="org-company">
      <label>Company name<input id="orgName" value="${esc(c.name)}" maxlength="80" autocomplete="off"></label>
      <label><span>Domain ${helpButton("orgDomain", "About the domain", "Used for people’s UPNs, such as dave.calloway@contoso.com." + (hint ? " " + hint : ""))}</span><input id="orgDomainInput" value="${esc(c.domain)}" maxlength="253" autocapitalize="none" spellcheck="false" autocomplete="off"></label>
      <label>Timezone<input id="orgTimezone" value="${esc(c.timezone)}" maxlength="64" list="orgTimezones" autocomplete="off"><datalist id="orgTimezones">${timezoneOptions()}</datalist></label>
    </div>`;
  }
  function timezoneOptions() {
    let zones = [];
    try { zones = Intl.supportedValuesOf("timeZone"); } catch { zones = ["America/Chicago", "America/New_York", "America/Denver", "America/Los_Angeles", "UTC", "Europe/London"]; }
    return zones.map(z => `<option value="${esc(z)}"></option>`).join("");
  }

  function tabsHtml() {
    const t = (id, label, n) => `<button type="button" class="org-tab${tab === id ? " active" : ""}" role="tab" aria-selected="${tab === id}" data-org-tab="${id}">${label} <i>${n}</i></button>`;
    return `<div class="org-tabs" role="tablist" aria-label="Organization lists">${t("sites", "Sites", draft.sites.length)}${t("people", "People", draft.people.length)}${t("devices", "Devices", draft.devices.length)}</div>`;
  }

  function sitesHtml() {
    const rows = draft.sites.map(s => {
      const people = draft.people.filter(p => p.site === s.id).length, devices = draft.devices.filter(d => d.site === s.id).length;
      return `<tr><td><strong>${esc(s.name)}</strong> <span class="org-id">${esc(s.id)}</span></td><td><code>${esc(s.lan)}</code></td><td>${esc(s.timezone)}</td><td class="org-num">${people}</td><td class="org-num">${devices}</td>
        <td class="org-row-actions"><button type="button" class="btn small btn-quiet" data-org-edit="site:${esc(s.id)}">Edit</button><button type="button" class="btn small btn-quiet" data-org-remove="site:${esc(s.id)}" ${people || devices ? `aria-disabled="true" data-tip="Move its ${people ? people + " people" : ""}${people && devices ? " and " : ""}${devices ? devices + " devices" : ""} to another site first."` : ""}>Remove</button></td></tr>`;
    }).join("");
    return `<div class="org-table-wrap"><table class="org-table"><thead><tr><th>Site</th><th>LAN</th><th>Timezone</th><th class="org-num">People</th><th class="org-num">Devices</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
      <div class="org-list-foot"><button type="button" class="btn small" data-org-add="site">Add site</button></div>`;
  }

  function peopleHtml() {
    const rows = draft.people.map(p => `<tr><td><strong>${esc(personName(p))}</strong><small class="org-sub">${esc(p.id)}@${esc(draft.company.domain)}</small></td>
      <td>${esc(p.department || "—")}${p.title ? `<small class="org-sub">${esc(p.title)}</small>` : ""}</td><td>${esc(siteName(p.site))}</td><td>${esc(deviceName(p.device))}</td>
      <td class="org-row-actions"><button type="button" class="btn small btn-quiet" data-org-edit="person:${esc(p.id)}">Edit</button><button type="button" class="btn small btn-quiet" data-org-remove="person:${esc(p.id)}">Remove</button></td></tr>`).join("");
    return `<div class="org-table-wrap"><table class="org-table"><thead><tr><th>Person</th><th>Department</th><th>Site</th><th>Device</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
      <div class="org-list-foot"><button type="button" class="btn small" data-org-add="person">Add person</button></div>`;
  }

  function mappingHtml(d) {
    if (!d.vmid) return '<span class="chip org-unmapped">Not mapped</span>';
    const vm = vmById(d.vmid);
    const name = vm ? `${esc(vm.name)} <span class="org-id">${d.vmid}</span>` : `VM ${d.vmid}`;
    return `<span class="chip ok" title="Mapped to a lab VM${d.observedIp ? ". Observed IP " + esc(d.observedIp) : ""}">${name}</span>${d.observedIp ? ` <code class="org-ip">${esc(d.observedIp)}</code>` : ""}`;
  }
  function devicesHtml() {
    const rows = draft.devices.map(d => {
      const users = draft.people.filter(p => p.device === d.id).length;
      return `<tr><td><strong>${esc(d.hostname)}</strong> <span class="org-id">${esc(d.id)}</span></td><td>${esc(siteName(d.site))}</td><td class="org-num">${users}</td><td>${mappingHtml(d)}</td>
        <td class="org-row-actions"><button type="button" class="btn small" data-org-map="${esc(d.id)}">${d.vmid ? "Change VM" : "Map to VM"}</button><button type="button" class="btn small btn-quiet" data-org-edit="device:${esc(d.id)}">Edit</button><button type="button" class="btn small btn-quiet" data-org-remove="device:${esc(d.id)}" ${users ? `aria-disabled="true" data-tip="${users} ${users === 1 ? "person uses" : "people use"} this device. Give them another device first."` : ""}>Remove</button></td></tr>`;
    }).join("");
    return `<div class="org-table-wrap"><table class="org-table"><thead><tr><th>Device</th><th>Site</th><th class="org-num">Users</th><th>Mapped VM</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
      <div class="org-list-foot"><button type="button" class="btn small" data-org-add="device">Add device</button></div>`;
  }

  function render() {
    const el = root(); if (!el) return;
    if (state.role !== "owner") { el.hidden = true; return; }
    el.hidden = false;
    if (!data) {
      el.innerHTML = `<div class="card-head"><h2 id="fusionOrgHeading">Organization</h2></div><p class="muted">${loadError ? esc(loadError) : "Loading…"}</p>`;
      return;
    }
    const changed = dirty();
    el.innerHTML = `<div class="card-head"><h2 id="fusionOrgHeading">Organization ${helpButton("orgAbout", "About Organization", "The company, sites, people and devices Populate Fusion uses to generate logs. Changes are saved as an overlay; Reset to default returns to the bundled Contoso Labs world. CSV import comes in a later update.")}</h2>${sourceChip()}</div>
      ${companyHtml()}
      ${tabsHtml()}
      <div class="org-panel" role="tabpanel">${tab === "sites" ? sitesHtml() : tab === "people" ? peopleHtml() : devicesHtml()}</div>
      <div class="org-foot">
        <button type="button" class="btn btn-quiet" id="orgReset" ${data.source === "organization" ? "" : 'disabled title="Already using the default world"'}>Reset to default</button>
        <span class="org-spacer"></span>
        ${changed ? '<span class="org-dirty" role="status">Unsaved changes</span>' : ""}
        <button type="button" class="btn" id="orgDiscard" ${changed ? "" : "disabled"}>Discard</button>
        <button type="button" class="btn btn-primary" id="orgSave" ${changed && !saving ? "" : "disabled"}>${saving ? "Saving…" : "Save"}</button>
      </div>`;
    bindCompanyInputs(el);
  }

  function bindCompanyInputs(el) {
    const bind = (id, key) => {
      const input = el.querySelector("#" + id); if (!input) return;
      input.oninput = () => { draft.company[key] = input.value; updateFoot(el); };
    };
    bind("orgName", "name"); bind("orgDomainInput", "domain"); bind("orgTimezone", "timezone");
  }
  // Update only the footer so typing in the company fields doesn't lose focus.
  function updateFoot(el) {
    const changed = dirty();
    const d = el.querySelector(".org-dirty");
    if (changed && !d) el.querySelector(".org-foot .org-spacer").insertAdjacentHTML("afterend", '<span class="org-dirty" role="status">Unsaved changes</span>');
    if (!changed && d) d.remove();
    el.querySelector("#orgDiscard").disabled = !changed;
    el.querySelector("#orgSave").disabled = !changed || saving;
  }

  // ---- editor dialog (add/edit site, person, device; map device to VM) ----
  function dialog() {
    let d = document.getElementById("orgDialog");
    if (d) return d;
    d = document.createElement("dialog");
    d.id = "orgDialog"; d.className = "modal org-dialog"; d.setAttribute("aria-labelledby", "orgDialogTitle");
    document.body.appendChild(d);
    return d;
  }
  const options = (items, selected, empty) => (empty !== undefined ? `<option value="">${esc(empty)}</option>` : "") +
    items.map(([v, label]) => `<option value="${esc(v)}"${String(v) === String(selected ?? "") ? " selected" : ""}>${esc(label)}</option>`).join("");

  function openEditor(kind, id, { mapOnly = false } = {}) {
    editor = { kind, id, mapOnly };
    const d = dialog();
    let title = "", fields = "";
    if (kind === "site") {
      const s = id ? draft.sites.find(x => x.id === id) : { id: "", name: "", lan: "", timezone: draft.company.timezone };
      title = id ? "Edit site" : "Add site";
      fields = `${id ? "" : `<label>Site ID<input name="id" value="" placeholder="branch-denver" autocapitalize="none" spellcheck="false"></label>`}
        <label>Name<input name="name" value="${esc(s.name)}"></label>
        <label>LAN<input name="lan" value="${esc(s.lan)}" placeholder="10.40.10.0/24" autocapitalize="none" spellcheck="false"></label>
        <label>Timezone<input name="timezone" value="${esc(s.timezone)}" list="orgTimezones"></label>`;
    } else if (kind === "person") {
      const p = id ? draft.people.find(x => x.id === id) : { id: "", first: "", last: "", department: "", title: "", role: data.roles[0], site: draft.sites[0]?.id, device: "" };
      title = id ? "Edit person" : "Add person";
      fields = `<div class="org-two"><label>First name<input name="first" value="${esc(p.first)}"></label><label>Last name<input name="last" value="${esc(p.last)}"></label></div>
        ${id ? "" : `<label>Username<input name="id" placeholder="jane.doe" autocapitalize="none" spellcheck="false"><small>UPN: <span data-org-upn-preview>username</span>@${esc(draft.company.domain)}</small></label>`}
        <div class="org-two"><label>Department<input name="department" value="${esc(p.department)}"></label><label>Title<input name="title" value="${esc(p.title)}"></label></div>
        <label>Role<select name="role">${options(data.roles.map(r => [r, roleLabel(r)]), p.role)}</select></label>
        <div class="org-two"><label>Site<select name="site">${options(draft.sites.map(s => [s.id, s.name]), p.site)}</select></label><label>Device<select name="device">${options(draft.devices.map(x => [x.id, x.hostname]), p.device, "Choose a device")}</select></label></div>`;
    } else {
      const dev = id ? draft.devices.find(x => x.id === id) : { id: "", hostname: "", site: draft.sites[0]?.id, vmid: null, observedIp: null };
      title = mapOnly ? `Map ${dev.hostname} to a VM` : id ? "Edit device" : "Add device";
      const vmOpts = (data.vms || []).map(v => [v.vmid, `${v.name} (${v.vmid})${v.status !== "running" ? " · " + v.status : ""}`]);
      const observed = dev.vmid ? (vmById(dev.vmid)?.observedIps || []) : [];
      fields = `${mapOnly ? "" : `${id ? "" : `<label>Device ID<input name="id" placeholder="ctl-dal-lt-028" autocapitalize="none" spellcheck="false"></label>`}
        <label>Hostname<input name="hostname" value="${esc(dev.hostname)}" autocapitalize="none" spellcheck="false"></label>
        <label>Site<select name="site">${options(draft.sites.map(s => [s.id, s.name]), dev.site)}</select></label>`}
        <label>Lab VM<select name="vmid" data-org-vm>${options(vmOpts, dev.vmid, "Not mapped")}</select></label>
        <label><span>Observed IP ${helpButton("orgObservedIp", "About the observed IP", "The address the firewall sees for this VM. Pick one LabOps observed, or type it.")}</span><input name="observedIp" value="${esc(dev.observedIp || "")}" list="orgObservedIps" autocapitalize="none" spellcheck="false"><datalist id="orgObservedIps">${observed.map(ip => `<option value="${esc(ip)}"></option>`).join("")}</datalist></label>
        <p class="org-observed muted" data-org-observed>${observed.length ? "Observed: " + observed.map(esc).join(", ") : dev.vmid ? "No address observed for this VM yet." : ""}</p>`;
    }
    d.innerHTML = `<form method="dialog" autocomplete="off"><h2 id="orgDialogTitle">${esc(title)}</h2>${fields}<p class="form-error hidden" data-org-error></p>
      <div class="actions end"><button type="button" class="btn" value="cancel" data-org-cancel>Cancel</button><button type="submit" class="btn btn-primary">${mapOnly ? "Apply" : id ? "Apply" : "Add"}</button></div></form>`;
    const form = d.querySelector("form");
    const idInput = form.querySelector('input[name="id"]');
    if (idInput && kind === "person") idInput.oninput = () => { form.querySelector("[data-org-upn-preview]").textContent = idInput.value.trim().toLowerCase() || "username"; };
    const vmSel = form.querySelector("[data-org-vm]");
    if (vmSel) vmSel.onchange = () => {
      const vm = vmById(Number(vmSel.value));
      const ips = vm?.observedIps || [];
      form.querySelector("#orgObservedIps").innerHTML = ips.map(ip => `<option value="${esc(ip)}"></option>`).join("");
      const ipInput = form.querySelector('input[name="observedIp"]');
      // Follow the chosen VM: use its observed address when there is exactly one, otherwise clear a stale one.
      if (vm && ips.length === 1) ipInput.value = ips[0];
      else if (!ipInput.value || !ips.includes(ipInput.value)) ipInput.value = "";
      form.querySelector("[data-org-observed]").textContent = ips.length ? "Observed: " + ips.join(", ") : vmSel.value ? "No address observed for this VM yet." : "";
    };
    form.querySelector("[data-org-cancel]").onclick = () => d.close();
    form.onsubmit = e => {
      e.preventDefault();
      const f = new FormData(form);
      const err = applyEditor(f);
      const box = form.querySelector("[data-org-error]");
      if (err) { box.textContent = err; box.classList.remove("hidden"); return; }
      d.close();
      render();
    };
    d.showModal();
    form.querySelector("input,select")?.focus();
  }

  const slug = v => String(v || "").trim().toLowerCase();
  function applyEditor(f) {
    const { kind, id } = editor;
    if (kind === "site") {
      const sid = id || slug(f.get("id"));
      if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(sid)) return "Site ID must be lowercase letters, numbers and dashes.";
      if (!id && draft.sites.some(s => s.id === sid)) return "A site with that ID already exists.";
      const lan = String(f.get("lan") || "").trim();
      if (!/^(\d{1,3}\.){3}\d{1,3}\/(\d|[12]\d|3[0-2])$/.test(lan)) return "LAN must be a CIDR such as 10.10.20.0/24.";
      const s = id ? draft.sites.find(x => x.id === id) : { id: sid };
      s.name = String(f.get("name") || "").trim() || sid; s.lan = lan; s.timezone = String(f.get("timezone") || "").trim() || draft.company.timezone;
      if (!id) draft.sites.push(s);
      return null;
    }
    if (kind === "person") {
      const pid = id || slug(f.get("id"));
      if (!/^[a-z0-9][a-z0-9._-]{0,19}$/.test(pid)) return "Username must be lowercase letters, numbers, dots, dashes or underscores.";
      if (!id && draft.people.some(p => p.id === pid)) return "A person with that username already exists.";
      const first = String(f.get("first") || "").trim(), last = String(f.get("last") || "").trim();
      if (!first && !last) return "Enter a name.";
      const device = String(f.get("device") || "");
      if (!device) return "Choose a device.";
      const p = id ? draft.people.find(x => x.id === id) : { id: pid };
      Object.assign(p, { first, last, department: String(f.get("department") || "").trim(), title: String(f.get("title") || "").trim(),
        role: String(f.get("role") || ""), site: String(f.get("site") || ""), device });
      if (!id) draft.people.push(p);
      return null;
    }
    const did = id || slug(f.get("id"));
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(did)) return "Device ID must be lowercase letters, numbers and dashes.";
    if (!id && draft.devices.some(x => x.id === did)) return "A device with that ID already exists.";
    const dev = id ? draft.devices.find(x => x.id === id) : { id: did, owner: null };
    if (!editor.mapOnly) {
      const host = String(f.get("hostname") || "").trim();
      if (!host) return "Enter a hostname.";
      dev.hostname = host; dev.site = String(f.get("site") || "");
    }
    const vmid = String(f.get("vmid") || "");
    const ip = String(f.get("observedIp") || "").trim();
    if (ip && !/^(\d{1,3}\.){3}\d{1,3}$/.test(ip)) return "Observed IP must be an IPv4 address.";
    if (!vmid && ip) return "Choose a lab VM for this IP, or clear the IP.";
    dev.vmid = vmid ? Number(vmid) : null;
    dev.observedIp = ip || null;
    if (!id) draft.devices.push(dev);
    return null;
  }

  function removeItem(kind, id) {
    if (kind === "site") draft.sites = draft.sites.filter(s => s.id !== id);
    if (kind === "person") draft.people = draft.people.filter(p => p.id !== id);
    if (kind === "device") draft.devices = draft.devices.filter(d => d.id !== id);
    render();
  }

  async function save() {
    saving = true; render();
    try {
      const payload = {
        company: { ...draft.company, domain: String(draft.company.domain || "").trim().toLowerCase() },
        sites: draft.sites, people: draft.people,
        devices: draft.devices.map(d => ({ ...d, vmid: d.vmid ?? null, observedIp: d.observedIp ?? null })),
      };
      data = await api("/sophos/organization", { method: "PUT", body: JSON.stringify(payload) });
      draft = toDraft(data);
      notice("Organization saved. Populate Fusion uses it from now on.");
    } catch (e) {
      const list = e.data?.errors;
      notice(list && list.length > 1 ? `${e.message} (+${list.length - 1} more)` : e.message, "error");
    } finally { saving = false; render(); }
  }

  function reset() {
    showAction({
      title: "Reset to the default world?", kicker: "Organization", phrase: "RESET", danger: false, typed: false,
      body: `<p>This removes the Organization changes saved here and goes back to the bundled <strong>${esc(data?.bundled?.name || "Contoso Labs")}</strong> world. Environment fallbacks for the domain and target IP still apply.</p>`,
      confirmLabel: "Reset", successMessage: "Organization reset to the default world.",
      submit: async () => {
        data = await api("/sophos/organization/reset", { method: "POST", body: "{}" });
        draft = toDraft(data);
        render();
      },
    });
  }

  document.addEventListener("click", event => {
    const el = root(); if (!el || !el.contains(event.target)) return;
    const t = event.target.closest("button"); if (!t) return;
    if (t.dataset.orgTab) { tab = t.dataset.orgTab; render(); return; }
    if (t.dataset.orgAdd) { openEditor(t.dataset.orgAdd, null); return; }
    if (t.dataset.orgEdit) { const [kind, id] = t.dataset.orgEdit.split(":"); openEditor(kind, id); return; }
    if (t.dataset.orgMap) { openEditor("device", t.dataset.orgMap, { mapOnly: true }); return; }
    if (t.dataset.orgRemove) {
      if (t.getAttribute("aria-disabled") === "true") return;
      const [kind, id] = t.dataset.orgRemove.split(":"); removeItem(kind, id); return;
    }
    if (t.id === "orgSave") return save();
    if (t.id === "orgDiscard") { draft = toDraft(data); render(); return; }
    if (t.id === "orgReset") return reset();
  });

  window.fusionOrganization = { load };
})();
