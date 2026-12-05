"use strict";
/* Easy sign-in UI: passkeys on the sign-in page, "Passkeys & devices" in the account menu, and the Tailscale
   auto-login setting under System > People. Relies on shared.js globals (state, $, esc, api, helpButton, notice,
   afterSignIn, closeAccountMenu) at call time, and on the vendored SimpleWebAuthn browser library. */
window.easySignIn = (() => {
  const STABLE_NAME = "Passkeys need a stable name over HTTPS: your own domain, or your Tailscale MagicDNS name with a Tailscale certificate (for example machine.tailnet.ts.net). A passkey is tied to that name, so pick one and keep it.";
  const TAILSCALE_WARNING = "Anyone who can reach LabOps through Tailscale as a listed tailnet login is signed in without a password. That includes everyone who has access to those tailnet devices. List only logins you trust.";
  const lib = () => window.SimpleWebAuthnBrowser;
  const when = (iso) => iso ? new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "";
  const day = (iso) => iso ? new Date(iso).toLocaleDateString([], { dateStyle: "medium" }) : "";
  const post = (url, body) => fetch("/api/auth/" + url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) })
    .then(async (r) => { let j = {}; try { j = await r.json(); } catch {} if (!r.ok) throw Object.assign(new Error(j.error || `Request failed (${r.status})`), { status: r.status }); return j; });
  const support = () => {
    const server = state.passkeys || { available: false, message: STABLE_NAME };
    if (!lib() || !lib().browserSupportsWebAuthn()) return { available: false, message: "This browser does not support passkeys. " + STABLE_NAME };
    return server;
  };
  const tipFor = (info) => info.available ? STABLE_NAME : (info.message || STABLE_NAME);
  const friendly = (error) => /NotAllowed|AbortError/.test(error?.name || "") ? "" : (error?.name === "InvalidStateError" ? "That passkey is already saved on this device." : error?.message || "Something went wrong.");

  /* ---------- sign-in page ---------- */
  let conditional = false;
  function loginShown() {
    const info = support();
    $("#rememberMe").checked = false;
    $("#passkeyButton").disabled = !info.available;
    $("#passkeyLoginHelp").innerHTML = helpButton("passkey-login-tip", "About passkeys", tipFor(info));
    if (info.available && !conditional && lib().browserSupportsWebAuthnAutofill) {
      conditional = true;
      lib().browserSupportsWebAuthnAutofill().then((ok) => ok && signInWithPasskey(true)).catch(() => {}).finally(() => { conditional = false; });
    }
  }
  async function signInWithPasskey(autofill = false) {
    const button = $("#passkeyButton"), original = button.lastChild.textContent;
    if (!autofill) { $("#authError").textContent = ""; button.disabled = true; button.lastChild.textContent = "Waiting for your passkey…"; }
    try {
      const start = await post("passkey/options");
      const assertion = await lib().startAuthentication({ optionsJSON: start.options, useBrowserAutofill: autofill });
      const result = await post("passkey/verify", { challengeId: start.challengeId, response: assertion, remember: $("#rememberMe").checked });
      $("#password").value = "";
      await afterSignIn(result);
    } catch (error) {
      const message = friendly(error);
      if (message && !(autofill && /timed out/i.test(message))) $("#authError").textContent = message;
    } finally {
      if (!autofill) { button.disabled = !support().available; button.lastChild.textContent = original; }
    }
  }

  /* ---------- Passkeys & devices ---------- */
  let confirming = "";
  async function openSecurity() {
    closeAccountMenu();
    $("#passkeyAddForm").hidden = true;
    $("#passkeyError").textContent = "";
    $("#securityDialog").showModal();
    await loadSecurity();
  }
  async function loadSecurity() {
    try {
      const [keys, devices] = await Promise.all([api("/auth/passkeys"), api("/auth/devices")]);
      state.passkeys = keys.support;
      renderPasskeys(keys);
      renderDevices(devices);
    } catch (error) { $("#passkeyError").textContent = error.message; }
  }
  function renderPasskeys({ passkeys, support: server, max }) {
    const info = support();
    $("#passkeyHelp").innerHTML = helpButton("passkey-tip", "About passkeys", tipFor(info));
    const add = $("#addPasskey");
    add.disabled = !info.available || passkeys.length >= max;
    $("#passkeyList").innerHTML = passkeys.length ? passkeys.map((key) => `<div class="sec-row" data-key="${esc(key.id)}">
        <span class="sec-icon" aria-hidden="true"><svg class="ico" viewBox="0 0 24 24"><circle cx="8.5" cy="12" r="3.5"/><path d="M12 12h9M18 12v3M15.5 12v2"/></svg></span>
        <div class="sec-main"><strong>${esc(key.name)}</strong>
          <small>Added ${esc(day(key.createdAt))} · ${key.lastUsedAt ? "Last used " + esc(day(key.lastUsedAt)) : "Not used yet"}${key.synced ? " · Synced" : ""}</small></div>
        ${key.usableHere ? "" : `<span class="chip" data-tip="${esc("Saved for " + key.rpId + ". It only works at that address.")}" tabindex="0">${esc(key.rpId)}</span>`}
        <button type="button" class="btn small" data-rename="${esc(key.id)}">Rename</button>
        <button type="button" class="btn small ${confirming === key.id ? "btn-danger" : ""}" data-remove="${esc(key.id)}">${confirming === key.id ? "Confirm remove" : "Remove"}</button>
      </div>`).join("")
      : `<p class="sec-empty">No passkeys yet.</p>`;
  }
  function renderDevices({ devices }) {
    $("#signOutOthers").disabled = devices.length < 2;
    $("#deviceList").innerHTML = devices.map((d) => `<div class="sec-row" data-device="${esc(d.id)}">
        <span class="sec-icon" aria-hidden="true"><svg class="ico" viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="12" rx="2"/><path d="M8 21h8M12 17v4"/></svg></span>
        <div class="sec-main"><strong>${esc(d.label)}</strong>${d.current ? ' <span class="chip ok">This device</span>' : ""}
          <small>${d.remembered ? "Remembered · stays signed in until " + esc(day(d.expiresAt)) : d.via === "tailscale" ? "Signed in with Tailscale" : "Signed in " + esc(when(d.createdAt))} · Last used ${esc(when(d.lastSeenAt))}</small></div>
        ${d.current ? "" : `<button type="button" class="btn small" data-revoke="${esc(d.id)}">Sign out</button>`}
      </div>`).join("");
  }
  function showAddForm(show) {
    const form = $("#passkeyAddForm");
    form.hidden = !show;
    $("#passkeyError").textContent = "";
    if (show) {
      form.reset();
      const ua = navigator.userAgent, os = /iPhone|iPad/.test(ua) ? "iPhone" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Mac/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "";
      $("#passkeyName").value = os ? `My ${os}` : "My passkey";
      $("#passkeyPassword").focus();
    }
  }
  async function addPasskey(event) {
    event.preventDefault();
    const button = $("#passkeyAddSave"), original = button.textContent;
    $("#passkeyError").textContent = "";
    button.disabled = true; button.textContent = "Waiting for your device…";
    try {
      const start = await api("/auth/passkeys/register/options", { method: "POST", body: JSON.stringify({ name: $("#passkeyName").value, currentPassword: $("#passkeyPassword").value }) });
      $("#passkeyPassword").value = "";
      const attestation = await lib().startRegistration({ optionsJSON: start.options });
      await api("/auth/passkeys/register/verify", { method: "POST", body: JSON.stringify({ challengeId: start.challengeId, response: attestation }) });
      showAddForm(false);
      notice("Passkey added.");
      await loadSecurity();
    } catch (error) {
      $("#passkeyPassword").value = "";
      $("#passkeyError").textContent = friendly(error);
    } finally { button.disabled = false; button.textContent = original; }
  }
  async function securityClick(event) {
    const t = event.target.closest("button");
    if (!t) return;
    try {
      if (t.dataset.rename) {
        const row = t.closest(".sec-row"), current = row.querySelector("strong").textContent;
        const main = row.querySelector(".sec-main");
        main.innerHTML = `<form class="sec-rename" data-rename-form="${esc(t.dataset.rename)}"><input maxlength="40" required value="${esc(current)}" aria-label="Passkey name"><button class="btn small btn-primary">Save</button></form>`;
        main.querySelector("input").select();
        t.remove();
      } else if (t.dataset.remove) {
        if (confirming !== t.dataset.remove) {
          confirming = t.dataset.remove;
          t.textContent = "Confirm remove"; t.classList.add("btn-danger");
          setTimeout(() => { if (confirming === t.dataset.remove) { confirming = ""; if (t.isConnected) { t.textContent = "Remove"; t.classList.remove("btn-danger"); } } }, 4000);
          return;
        }
        confirming = "";
        await api(`/auth/passkeys/${encodeURIComponent(t.dataset.remove)}`, { method: "DELETE" });
        notice("Passkey removed.");
        await loadSecurity();
      } else if (t.dataset.revoke) {
        await api(`/auth/devices/${encodeURIComponent(t.dataset.revoke)}`, { method: "DELETE" });
        notice("Device signed out.");
        await loadSecurity();
      } else if (t.id === "signOutOthers") {
        const r = await api("/auth/devices/revoke-others", { method: "POST" });
        notice(r.revoked ? `Signed out ${r.revoked} other ${r.revoked === 1 ? "device" : "devices"}.` : "No other devices were signed in.");
        await loadSecurity();
      }
    } catch (error) { $("#passkeyError").textContent = error.message; }
  }
  async function renameSubmit(event) {
    const form = event.target.closest("[data-rename-form]");
    if (!form) return;
    event.preventDefault();
    try {
      await api(`/auth/passkeys/${encodeURIComponent(form.dataset.renameForm)}/rename`, { method: "POST", body: JSON.stringify({ name: form.querySelector("input").value }) });
      await loadSecurity();
    } catch (error) { $("#passkeyError").textContent = error.message; }
  }

  /* ---------- Tailscale auto-login (owners) ---------- */
  let ts = null;
  async function loadTailscale() {
    if (state.role !== "owner" || state.mustChangePassword || !state.csrf) return;
    try { ts = await api("/auth/tailscale"); } catch { return; }
    $("#tailscaleSection").hidden = false;
    $("#tailscaleHelp").innerHTML = helpButton("tailscale-tip", "About Tailscale auto-login", TAILSCALE_WARNING);
    renderTailscale();
  }
  function mappingRow(row = { login: "", username: "" }) {
    return `<div class="ts-row"><input class="ts-login" type="email" inputmode="email" autocomplete="off" spellcheck="false" placeholder="name@example.com" aria-label="Tailnet login" value="${esc(row.login)}">
      <span class="ts-arrow" aria-hidden="true">→</span>
      <select class="ts-user" aria-label="LabOps account">${ts.users.map((u) => `<option${u.toLowerCase() === String(row.username).toLowerCase() ? " selected" : ""}>${esc(u)}</option>`).join("")}</select>
      <button type="button" class="btn btn-quiet small" data-ts-remove aria-label="Remove">Remove</button></div>`;
  }
  function renderTailscale() {
    const seen = ts.header;
    const me = seen.trusted && seen.login && !ts.mappings.some((m) => m.login === seen.login) ? seen.login : "";
    $("#tailscaleBody").innerHTML = `<div class="ts-top"><label class="ts-switch"><input id="tsEnabled" type="checkbox" ${ts.enabled ? "checked" : ""}><span class="ts-track" aria-hidden="true"></span><span class="ts-label"><strong>Sign in people automatically</strong><small>${ts.enabled ? "On: listed tailnet logins skip the password." : "Off: everyone signs in with a password or passkey."}</small></span></label>
        <span class="chip ${ts.enabled ? "attention" : ""}">${ts.enabled ? "On" : "Off"}</span></div>
      <div class="ts-map"><p class="ts-head">Who gets in <small>tailnet login → LabOps account</small></p><div id="tsRows">${ts.mappings.map(mappingRow).join("")}</div>
        <div class="ts-actions"><button type="button" class="btn small" id="tsAdd">Add login</button>${me ? `<button type="button" class="btn small btn-quiet" id="tsAddMe" data-login="${esc(me)}">Add ${esc(me)} (you)</button>` : ""}</div></div>
      <p class="ts-note">Only requests from ${ts.trustedProxies.map((p) => `<code>${esc(p)}</code>`).join(", ")} are believed. ${seen.present && !seen.trusted ? "This request carried a Tailscale header from an address that is not trusted, so it was ignored." : ""}</p>
      <form id="tsForm" class="ts-save" autocomplete="off"><label>Your owner password<input id="tsPassword" type="password" maxlength="128" autocomplete="current-password" required></label><button class="btn btn-primary" id="tsSave">Save</button></form>
      <p id="tsError" class="form-error" role="alert"></p>`;
  }
  function tailscaleInput(event) {
    if (event.target.id === "tsEnabled") $("#tsPassword")?.focus();
  }
  async function tailscaleClick(event) {
    const t = event.target.closest("button");
    if (!t) return;
    if (t.id === "tsAdd") { $("#tsRows").insertAdjacentHTML("beforeend", mappingRow()); $("#tsRows").lastElementChild.querySelector("input").focus(); }
    else if (t.id === "tsAddMe") { $("#tsRows").insertAdjacentHTML("beforeend", mappingRow({ login: t.dataset.login, username: state.username })); t.remove(); }
    else if (t.hasAttribute("data-ts-remove")) t.closest(".ts-row").remove();
  }
  async function tailscaleSave(event) {
    if (event.target.id !== "tsForm") return;
    event.preventDefault();
    const button = $("#tsSave"), original = button.textContent;
    $("#tsError").textContent = "";
    button.disabled = true; button.textContent = "Saving…";
    try {
      const mappings = [...document.querySelectorAll("#tsRows .ts-row")].map((r) => ({ login: r.querySelector(".ts-login").value, username: r.querySelector(".ts-user").value })).filter((m) => m.login.trim());
      ts = { ...ts, ...(await api("/auth/tailscale", { method: "PUT", body: JSON.stringify({ enabled: $("#tsEnabled").checked, mappings, ownerPassword: $("#tsPassword").value }) })) };
      renderTailscale();
      notice(ts.enabled ? "Tailscale auto-login is on." : "Tailscale auto-login is off.");
    } catch (error) {
      $("#tsPassword").value = "";
      $("#tsError").textContent = error.message;
    } finally { if (button.isConnected) { button.disabled = false; button.textContent = original; } }
  }

  /* ---------- wiring ---------- */
  document.addEventListener("DOMContentLoaded", () => {
    $("#passkeyButton").addEventListener("click", () => signInWithPasskey(false));
    $("#accountSecurity").addEventListener("click", openSecurity);
    $("#securityClose").addEventListener("click", () => $("#securityDialog").close());
    $("#addPasskey").addEventListener("click", () => showAddForm($("#passkeyAddForm").hidden));
    $("#passkeyAddCancel").addEventListener("click", () => showAddForm(false));
    $("#passkeyAddForm").addEventListener("submit", addPasskey);
    $("#securityDialog").addEventListener("click", securityClick);
    $("#securityDialog").addEventListener("submit", renameSubmit);
    $("#tailscaleBody").addEventListener("click", tailscaleClick);
    $("#tailscaleBody").addEventListener("change", tailscaleInput);
    $("#tailscaleBody").addEventListener("submit", tailscaleSave);
  });
  return { loginShown, loadTailscale, STABLE_NAME, TAILSCALE_WARNING };
})();
