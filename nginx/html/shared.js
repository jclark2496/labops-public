const $ = (s, r = document) => r.querySelector(s),
  $$ = (s, r = document) => [...r.querySelectorAll(s)];
function initAppearance() {
  const form = $("#appearanceForm");
  const { skin, mode } = form.elements;
  const systemDark = window.matchMedia("(prefers-color-scheme: dark)");
  // Only the two radio values belong in this host-only preference cookie.
  const preference = document.cookie.split("; ").find(part => part.startsWith("labops_appearance="));
  if (preference) {
    const [savedSkin, savedMode] = preference.slice("labops_appearance=".length).split(".");
    // Unrecognized values leave the native radio groups on their defaults.
    skin.value = savedSkin;
    mode.value = savedMode;
  }
  function apply() {
    document.documentElement.dataset.skin = skin.value;
    const systemTheme = systemDark.matches ? "dark" : "light";
    document.documentElement.dataset.theme = mode.value === "system" ? systemTheme : mode.value;
  }
  apply();
  systemDark.addEventListener("change", apply);
  form.addEventListener("change", () => {
    apply();
    const secure = location.protocol === "https:" ? "; Secure" : "";
    document.cookie = `labops_appearance=${skin.value}.${mode.value}; Path=/; Max-Age=31536000; SameSite=Strict${secure}`;
  });
}
initAppearance();

const VIEWS = ["lab", "library", "simulations", "activity", "system"];
const LIBRARY_ALIASES = { media: "os", builds: "templates", guests: "signins", installers: "software" };
const state = {
  csrf: "",
  username: "",
  role: null,
  setupCsrf: "",
  setupMode: "real",
  config: null,
  adapterActive: false,
  inventory: null,
  inventoryUpdatedAt: null,
  workspaceLoad: 0,
  templates: [],
  library: { entries: [], instances: [] },
  imageBuilds: [],
  storage: null,
  serviceHealth: null,
  tasks: [],
  onboarding: null,
  diagnostics: null,
  labBench: null,
  labBenchFor: null,
  labResources: null,
  labBenchProfile: "unmanaged",
  labBenchOutcomes: new Set(), labBenchDesired: {},
  benchOpen: new Set(["setup", "os"]),
  guestSetup: {},
  installers: null,
  software: null,
  sophos: null,
  protection: null,
  sophosInstallers: null,
  templatePreparation: { unmanaged: new Set(), managed: new Set() },
  prepProfile: "unmanaged",
  poll: null,
  taskSig: "",
  view: "lab",
  systemTab: "overview",
  guestProfiles: [],
  libTab: "templates",
  labFilter: "all",
  labQuery: "",
  sheet: null,
  sheetSig: "",
  pendingDestination: null,
  pendingRouteFocus: null,
  sheetOpener: null,
  drafts: {},
  snapshots: {},
  credentials: {},
  flashVm: null,
};
const esc = (v) =>
  String(v ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const hasMeasurement = (value) => Number.isFinite(value) && value >= 0;
const bytes = (v) => {
  if (!hasMeasurement(v)) return "Not reported";
  if (v === 0) return "0 B";
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = Math.min(Math.floor(Math.log(v) / Math.log(1024)), 4);
  return `${(v / 1024 ** i).toFixed(i > 2 ? 1 : 0).replace(/\.0$/, "")} ${u[i]}`;
};
const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : "—");
const mib = (v) => (v >= 1024 ? `${+(v / 1024).toFixed(1)} GB` : `${v} MB`);
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const ago = (iso) => {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString([], { month: "short", day: "numeric" });
};
const svg = (d) => `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const ICON = {
  template: svg('<path d="M12 4l8 4-8 4-8-4zM4 12l8 4 8-4M4 16l8 4 8-4"/>'),
  upload: svg('<path d="M12 16V5M7.5 9.5L12 5l4.5 4.5M5 19h14"/>'),
  build: svg('<path d="M14 6l4 4-9 9H5v-4zM13 7l4 4"/>'),
  media: svg('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2"/>'),
  app: svg('<path d="M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8"/>'),
  close: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  screen: svg('<rect x="3" y="5" width="18" height="12" rx="2"/><path d="M9 21h6M12 17v4"/>'),
  host: svg('<rect x="3" y="3" width="18" height="7" rx="2"/><rect x="3" y="14" width="18" height="7" rx="2"/><path d="M6 6.5h1m-1 11h1M11 6.5h6m-6 11h6"/>'),
  shield: svg('<path d="M12 3 4.5 6v5c0 4.2 3 7.8 7.5 10 4.5-2.2 7.5-5.8 7.5-10V6z"/>'),
  network: svg('<rect x="8.5" y="3" width="7" height="5" rx="1"/><path d="M12 8v4M5 16v-4h14v4"/><rect x="2" y="16" width="6" height="5" rx="1"/><rect x="16" y="16" width="6" height="5" rx="1"/>'),
  refresh: svg('<path d="M20 4v6h-6"/><path d="M20 10a8 8 0 1 0-.5 6"/>'),
  activity: svg('<path d="M2 12h5l3-7 4 14 3-7h5"/>'),
  play: svg('<path d="M8 5l11 7-11 7z"/>'),
};
const hex = (icon = "template", extra = "") => `<span class="hex ${extra}">${ICON[icon] || ""}</span>`;
const READ_ONLY = "Read-only: changes are turned off on this server";
const canMutate = () => Boolean(state.config?.mutationsEnabled);
const gate = (ok = true) => state.inventoryError ? 'disabled title="Refresh the machine list before continuing"' : (canMutate() && ok ? "" : `disabled${canMutate() ? "" : ` title="${READ_ONLY}"`}`);
async function api(path, options = {}) {
  const method = options.method || "GET";
  if (method !== "GET" && state.inventoryError && /^\/(vms|image-builds|templates)(\/|$)|^\/library\/[^/]+\/deploy$/.test(path))
    throw new Error("Inventory is stale. Refresh the machine list before continuing.");
  const headers = {
    ...(options.body ? { "Content-Type": "application/json" } : {}),
    ...(state.csrf ? { "X-CSRF-Token": state.csrf } : {}),
    ...(options.headers || {}),
  };
  const response = await fetch("/api" + path, { ...options, method, headers });
  let data = {};
  try {
    data = await response.json();
  } catch {}
  if (response.status === 401) {
    showLogin();
    throw new Error("Your session ended. Sign in again.");
  }
  if (!response.ok)
    throw Object.assign(new Error(data.error || data.message || data.detail || `Request failed (${response.status})`), {status:response.status, data});
  return data;
}
function notice(message, type = "success") {
  const el = $("#notice");
  el.className = `toast${type === "error" ? " error" : ""}`;
  el.textContent = message;
  clearTimeout(el.timer);
  el.timer = setTimeout(() => el.classList.add("hidden"), 5000);
}
function empty(title, detail, actions = "") {
  return `<div class="empty"><strong>${esc(title)}</strong><span>${esc(detail)}</span>${actions ? `<div class="actions">${actions}</div>` : ""}</div>`;
}
function loading() {
  return '<div class="skeleton"></div><div class="skeleton short"></div>';
}

/* ---------- Sign-in and first run ---------- */
function authView(name) {
  for (const id of ["loginPanel", "setupPanel", "setupSuccess", "pairingPanel", "setupUnavailable"])
    $("#" + id).classList.toggle("hidden", id !== name);
  if (!$("#authDialog").open) $("#authDialog").showModal();
}
async function pairBrowser(event) {
  event.preventDefault();
  const button = $("#pairingButton"), original = button.textContent;
  $("#pairingError").textContent = "";
  button.disabled = true;
  button.textContent = "Pairing…";
  try {
    const response = await fetch("/api/auth/setup/pair", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: $("#pairingCode").value }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Pairing failed");
    state.setupCsrf = result.csrfToken;
    $("#pairingCode").value = "";
    showSetup({ csrfToken: result.csrfToken }, "real");
  } catch (error) {
    $("#pairingCode").value = "";
    $("#pairingError").textContent = error.message;
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}
function showLogin() {
  if (state.username) {
    // Clear the preceding user's inventory, dialogs, drafts, and outstanding UI callbacks.
    location.reload();
    return;
  }
  if (state.setupConnect) leaveSetupConnect();
  if (state.setupSophos) leaveSetupSophos(false);
  state.csrf = "";
  state.username = "";
  clearInterval(state.poll);
  closeSheet();
  $("#authError").textContent = "";
  $("#password").value = "";
  authView("loginPanel");
  queueMicrotask(() => $("#username").focus());
  window.easySignIn?.loginShown();
}
function modeGuidance(mode, afterSetup = false) {
  if (mode === "demo")
    return afterSetup
      ? "Choose “Continue to sign in” to explore clearly labeled synthetic inventory. No Proxmox host is connected."
      : "Demo mode is active. After setup, you can explore synthetic inventory without connecting a Proxmox host.";
  return afterSetup
    ? "Continue to sign in. Infrastructure credentials remain server-managed and are never entered in this browser flow."
    : "Real mode is configured by the operator. This step creates only the local LabOps administrator.";
}
function showSetup(status, mode) {
  state.setupCsrf = status.csrfToken || "";
  state.setupMode = mode;
  $("#setupError").textContent = "";
  $("#setupModeNote").textContent = modeGuidance(mode);
  authView("setupPanel");
  queueMicrotask(() => $("#setupUsername").focus());
}
async function logout() {
  try {
    if (state.csrf) await api("/auth/logout", { method: "POST" });
  } catch (error) { return notice(error.message, "error"); }
  showLogin();
}
// Shared by password and passkey sign-in: open the app for the person who just signed in.
async function afterSignIn(result) {
  enterAccount(result);
  if (state.mustChangePassword) return;
  $("#authDialog").close();
  await loadAll();
  // The first time an owner signs in to an unconnected installation, offer the setup steps.
  await maybeStartWizard();
  state.justCreated = false;
}
async function unlock(event) {
  event.preventDefault();
  const username = $("#username").value.trim(), password = $("#password").value;
  const button = $("#loginButton"), original = button.textContent;
  $("#authError").textContent = "";
  button.disabled = true;
  button.textContent = "Signing in…";
  try {
    const response = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password, remember: $("#rememberMe").checked }),
    });
    let result = {};
    try { result = await response.json(); } catch {}
    if (!response.ok) throw new Error(result.error || "Sign-in failed");
    $("#password").value = "";
    await afterSignIn(result);
  } catch (error) {
    $("#password").value = "";
    $("#authError").textContent = error.message;
    $("#password").focus();
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}
async function createAdministrator(event) {
  event.preventDefault();
  const username = $("#setupUsername").value.trim(),
    password = $("#setupPassword").value,
    confirmPassword = $("#setupConfirmPassword").value,
    button = $("#setupButton"), original = button.textContent;
  $("#setupError").textContent = "";
  if (password !== confirmPassword) {
    $("#setupError").textContent = "Passwords do not match.";
    $("#setupConfirmPassword").focus();
    return;
  }
  button.disabled = true;
  button.textContent = "Creating administrator…";
  try {
    const response = await fetch("/api/auth/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-CSRF-Token": state.setupCsrf },
      body: JSON.stringify({ username, password, confirmPassword }),
    });
    let result = {};
    try { result = await response.json(); } catch {}
    if (!response.ok) throw new Error(result.error || "Administrator setup failed");
    state.setupCsrf = "";
    $("#username").value = username;
    $("#setupPassword").value = "";
    $("#setupConfirmPassword").value = "";
    if (result.signedIn && result.csrfToken) {
      // Signed in already: go straight on to the next setup step instead of asking for the password again.
      enterAccount(result);
      $("#authDialog").close();
      await loadAll();
      await maybeStartWizard();
      return;
    }
    state.justCreated = true;
    $("#setupNextStep").textContent = modeGuidance(state.setupMode, true);
    authView("setupSuccess");
    queueMicrotask(() => $("#continueToLogin").focus());
  } catch (error) {
    $("#setupPassword").value = "";
    $("#setupConfirmPassword").value = "";
    $("#setupError").textContent = error.message;
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}
async function initializeAuth() {
  try {
    const response = await fetch("/api/auth/session");
    const result = response.ok ? await response.json().catch(() => ({})) : {};
    if (response.ok && result.signedIn !== false && result.username) {
      enterAccount(result);
      if (state.mustChangePassword) return;
      await loadAll();
      return maybeStartWizard();
    }
    state.passkeys = result.passkeys || { available: false };
    const [setup, health] = await Promise.all([
      fetch("/api/auth/setup/status"),
      fetch("/api/health"),
    ]);
    const status = setup.ok ? await setup.json() : {};
    const mode = health.ok ? (await health.json()).mode : "real";
    if (!status.setupRequired) {
      showLogin();
      const change = new URLSearchParams(location.search).get("password");
      if (change === "changed" || change === "cleanup-pending") {
        $("#loginStatus").textContent = change === "cleanup-pending"
          ? "Password changed. Ask an owner to open Activity and inspect Console cleanup."
          : "Password changed. Sign in with your new password.";
        $("#loginStatus").classList.remove("hidden");
        history.replaceState(null, "", location.pathname + location.hash);
      }
      return;
    }
    if (status.browserSetupAvailable && status.csrfToken) return showSetup(status, mode);
    if (status.pairingRequired) return authView("pairingPanel");
    authView("setupUnavailable");
  } catch {
    showLogin();
    $("#authError").textContent = "Unable to reach the authentication service";
  }
}

/* Installation-local accounts */
function enterAccount(result) {
  state.username = result.username;
  state.csrf = result.csrfToken;
  state.role = result.role;
  state.mustChangePassword = result.mustChangePassword === true;
  document.body.dataset.access = state.role;
  $("#lab").setAttribute("aria-labelledby", state.role === "operator" ? "assignedTitle" : "labTitle");
  if (state.role === "operator") go(currentPath(), false);
  if (state.mustChangePassword) {
    $("#authDialog").close();
    openPasswordForm();
  }
}
function openPasswordForm() {
  closeAccountMenu();
  $("#ownPasswordForm").reset();
  $("#ownPasswordError").textContent = "";
  $("#passwordReason").textContent = state.mustChangePassword ? "Choose a personal password before opening this installation." : "Changing your password signs you out of this installation.";
  $("#passwordBack").textContent = state.mustChangePassword ? "Sign out" : "Cancel";
  $("#ownPasswordDialog").showModal();
}
async function saveOwnPassword(event) {
  event.preventDefault();
  if ($("#newPersonalPassword").value !== $("#confirmPersonalPassword").value) {
    $("#ownPasswordError").textContent = "The new passwords do not match.";
    return;
  }
  const button = $("#ownPasswordSave");
  button.disabled = true;
  try {
    const result = await api("/auth/password", { method:"POST", body:JSON.stringify({
      currentPassword:$("#currentPersonalPassword").value, password:$("#newPersonalPassword").value,
    }) });
    $("#ownPasswordDialog").close();
    $("#ownPasswordForm").reset();
    location.replace(location.pathname + "?password=" + (result.consoleCleanupPending ? "cleanup-pending" : "changed"));
  } catch (error) {
    $("#ownPasswordError").textContent = error.message;
  } finally { button.disabled = false; }
}
async function loadPeople() {
  if (state.role !== "owner" || state.mustChangePassword || !state.csrf) return;
  const root = $("#peopleList");
  try {
    window.easySignIn?.loadTailscale();
    const { people, changes } = await api("/people");
    const actions = { create:"Added account", access:"Updated access", disable:"Disabled account", enable:"Enabled account",
      revoke:"Revoked sessions", "reset-password":"Reset password", "password-changed":"Changed password" };
    $("#peopleHistory").hidden = !changes?.length;
    $("#peopleChanges").innerHTML = (changes || []).map(change => `<li><strong>${esc(actions[change.action] || change.action)}</strong> · ${esc(change.account)}
      <small>${esc(change.actor)} · ${esc(new Date(change.at).toLocaleString())}</small></li>`).join("");
    root.innerHTML = people.map(person => {
      const mine = person.username === state.username;
      const access = person.role === "owner" ? "All machines and settings" : plural(person.vmids.length, "assigned machine");
      const status = person.disabled ? "Disabled" : person.mustChangePassword ? "Password change required" : "Active";
      return `<article class="person-row"><div><strong>${esc(person.username)}</strong>${mine ? ' <small>(you)</small>' : ""}
        <p class="muted">${person.role === "owner" ? "Owner" : "Operator"} · ${esc(access)}</p></div>
        <span class="chip ${person.disabled ? "" : person.mustChangePassword ? "pending" : "ok"}">${status}</span><button type="button" class="btn small" data-person="${esc(person.username)}">${mine ? "Change password" : "Manage"}</button></article>`;
    }).join("");
    return people;
  } catch (e) { root.innerHTML = `<p role="alert">${esc(e.message)}</p><button type="button" class="btn small" id="retryPeople">Try again</button>`; }
}
function syncPersonFields() {
  const action = $("#personAction").value;
  $("#personAccess").hidden = action !== "access";
  $("#personMachines").hidden = action !== "access" || $("#personRole").value !== "operator";
  const needsPassword = !state.editPerson || action === "reset-password";
  $("#personTempField").hidden = !needsPassword;
  $("#personTemp").required = needsPassword;
  $("#personTemp").disabled = !needsPassword;
  const effects = {
    access:"Saving access signs this person out.", disable:"This blocks sign-in and ends their LabOps sessions.",
    enable:"This restores sign-in with the existing password.", revoke:"They can sign back in with their current password.",
    "reset-password":"Share the temporary password privately. They must choose a new one at sign-in.",
  };
  $("#personEffect").hidden = !state.editPerson;
  $("#personEffect").textContent = state.editPerson ? effects[action] : "";
  renderAssignmentChecks();
}
function renderPersonChoices() {
  const assigned = state.editPerson?.vmids || [];
  const ids = [...new Set([...vms().map(vm => vm.vmid), ...assigned])].sort((a,b) => a-b);
  $("#personVmChoices").innerHTML = ids.length ? ids.map(id => `<label class="check-line"><input type="checkbox" value="${id}" ${assigned.includes(id) ? "checked" : ""}>${esc(vmById(id)?.name || "Unavailable machine")} <small>VM ${id}</small></label>`).join("") :
    '<p class="muted">No machines are available. You can assign them later.</p>';
}
function renderAssignmentChecks() {
  const checks = state.assignmentChecks || new Map();
  const blocked = [...checks].filter(([, check]) => check.status !== "ready");
  $("#personAssignmentStatus").innerHTML = blocked.map(([id, {status}]) => {
    const name = esc(vmById(id)?.name || "Machine");
    if (status === "checking") return `<p>Checking the identity of ${name} (VM ${id})…</p>`;
    const reason = status === "unavailable" ? "Its machine identity could not be verified." : "LabOps could not complete the identity check.";
    return `<p><strong>${name} (VM ${id})</strong> · ${reason}</p><button class="btn small" type="button" data-omit-assignment="${id}">Continue without VM ${id}</button>`;
  }).join("");
  $("#savePerson").disabled = Boolean(state.savingPerson || (!$("#personMachines").hidden && blocked.length));
}
async function checkPersonAssignment(input) {
  const checks = state.assignmentChecks, id = Number(input.value);
  if (!input.checked || state.editPerson?.vmids.includes(id)) {
    checks.delete(id);
    return renderAssignmentChecks();
  }
  const check = {status:"checking"};
  checks.set(id, check);
  renderAssignmentChecks();
  try {
    const result = await api(`/people/assignment-targets/${id}`);
    check.status = result.assignable ? "ready" : "unavailable";
  } catch { check.status = "error"; }
  if (state.assignmentChecks === checks && checks.get(id) === check) renderAssignmentChecks();
}
function openPerson(person = null) {
  const form = $("#personForm");
  form.reset();
  state.editPerson = person;
  $("#personTitle").textContent = person ? `Manage ${person.username}` : "Add user";
  $("#savePerson").textContent = person ? "Save" : "Create user";
  $("#personError").textContent = "";
  $("#personNameField").hidden = !!person;
  $("#personName").required = !person;
  $("#personActionField").hidden = !person;
  $("#personAction").innerHTML = '<option value="access">Edit access</option><option value="reset-password">Reset password</option><option value="revoke">Sign out sessions</option>' +
    (person?.disabled ? '<option value="enable">Enable account</option>' : '<option value="disable">Disable account</option>');
  $("#personRole").value = person?.role || "operator";
  state.assignmentChecks = new Map();
  state.savingPerson = false;
  renderPersonChoices();
  syncPersonFields();
  $("#personDialog").showModal();
}
async function savePersonForm(event) {
  event.preventDefault();
  if (event.submitter?.value === "cancel") return $("#personDialog").close();
  if ($("#savePerson").disabled) return;
  const person = state.editPerson, action = $("#personAction").value;
  const data = { ownerPassword:$("#personOwnerPassword").value };
  if (person) Object.assign(data, { action, revision:person.revision });
  else data.username = $("#personName").value.trim();
  if (action === "access") {
    data.role = $("#personRole").value;
    data.vmids = data.role === "owner" ? [] : $$("#personVmChoices input:checked").map(el => Number(el.value));
  }
  if (!person || action === "reset-password") data.password = $("#personTemp").value;
  state.savingPerson = true;
  renderAssignmentChecks();
  try {
    const result = await api(person ? "/people/" + encodeURIComponent(person.username) : "/people", { method:"POST", body:JSON.stringify(data) });
    $("#personDialog").close();
    await loadPeople();
    notice(result.consoleCleanupPending ? "Account saved. Open Activity to inspect Console cleanup." : "Account saved.");
  } catch (e) {
    $("#personError").textContent = e.message;
    const rejected = /^VM (\d+) is unavailable or has no verifiable machine identity$/.exec(e.message);
    if (rejected) state.assignmentChecks.set(Number(rejected[1]), {status:"unavailable"});
    else $("#personOwnerPassword").value = "";
    await loadPeople();
  } finally { state.savingPerson = false; renderAssignmentChecks(); }
}
const INVENTORY_INTERVAL = 10000;
let inventoryRead = null;
let lastInventoryAttempt = 0;

// Keep one inventory read in flight. A submission waits for any earlier poll,
// then reads again so a pre-confirmation response cannot authorize the action.
async function readInventory(fresh = false) {
  if (fresh && inventoryRead) await inventoryRead.catch(() => {});
  if (!inventoryRead) {
    const generation = state.workspaceLoad;
    lastInventoryAttempt = Date.now();
    inventoryRead = api("/inventory", { cache: "no-store", signal: AbortSignal.timeout(20000) }).then(inventory => {
      if (generation !== state.workspaceLoad) throw new Error("A newer workspace refresh is in progress.");
      if (!Array.isArray(inventory.vms) || !Array.isArray(inventory.nodes))
        throw new Error("The server returned incomplete inventory.");
      state.inventory = inventory;
      state.inventoryUpdatedAt = new Date();
      state.inventoryError = null;
      return inventory;
    }).catch(error => {
      if (generation === state.workspaceLoad) state.inventoryError = error.message || "Inventory unavailable";
      throw error;
    }).finally(() => {
      inventoryRead = null;
      if (generation === state.workspaceLoad) showInventoryTime(state.inventoryUpdatedAt);
    });
  }
  return inventoryRead;
}
function renderAssignedInventory() {
  const inventory = state.inventory;
  const root = $("#assignedList");
  if (!inventory) return updateMarkup(root, "");
  state.config = { mode:inventory.synthetic ? "demo" : "real", syntheticData:inventory.synthetic, mutationsEnabled:inventory.mutationsEnabled };
  $("#demoBanner").classList.toggle("hidden", !inventory.synthetic);
  $("#accountName").textContent = `Signed in as ${state.username} · Operator`;
  $("#modeBadge").textContent = inventory.synthetic ? "Synthetic demo" : "LabOps";
  $("#mutationLabel").textContent = "Operator access";
  $("#navLabCount").textContent = String(inventory.vms.length);
  const rows = inventory.vms.map(vm => {
    const running = vm.status === "running", powerAction = running ? "shutdown" : "start";
    const disabled = state.inventoryError ? "disabled" : "";
    const powerButton = (action, label) => `<button class="btn small" data-power-action="${action}" data-vmid="${vm.vmid}" ${vmActionAvailability(vm.vmid, action).disabled ? "disabled" : ""}>${label}</button>`;
    return [vm.vmid, `<article class="person-row"><div><strong>${esc(vm.name)}</strong><p class="muted">VM ${vm.vmid} · ${esc(vm.status)}</p><span class="vm-usage" data-vm-usage="${vm.vmid}"></span></div>
      <div class="actions">${connectButton(vm, "btn small")}
      ${inventory.mutationsEnabled ? powerButton(powerAction,running ? "Shut down" : "Start") + (running ? powerButton("reboot","Restart") : "") : ""}</div>${desktopFeedback(vm.vmid)}</article>`];
  });
  renderKeyedRows(root, rows, empty("No machines assigned","An owner can give you access under System → People."), $("#assignedTitle"));
  paintVmUsage(root);
}
async function loadAssignedWorkspace(generation, fresh = false) {
  const [, activity] = await Promise.allSettled([readInventory(fresh), api("/tasks")]);
  if (generation !== state.workspaceLoad || state.role !== "operator") return;
  if (activity.status === "fulfilled") {
    state.tasks = activity.value.tasks;
    renderActivity();
  } else if (!state.tasks.length) $("#taskList").textContent = "Activity could not be refreshed.";
  renderAssignedInventory();
}

/* ---------- Loading ---------- */
const LIST_IDS = ["vms", "libraryEntries", "imageBuildList", "imageList", "labResourceTargets", "taskList", "serviceHealth", "storageList"];
async function loadAll() {
  const generation = ++state.workspaceLoad;
  clearInterval(state.poll);
  if (state.role === "operator") {
    await loadAssignedWorkspace(generation, true);
    if (generation !== state.workspaceLoad) return;
    finishNavigation();
    let busy = false;
    state.poll = setInterval(async () => {
      if (busy || document.hidden || !state.csrf) return;
      busy = true;
      try { await loadAssignedWorkspace(generation); } finally { busy = false; }
    }, INVENTORY_INTERVAL);
    return;
  }
  if (state.view === "simulations") simulationUI.open();
  if (state.view === "activity") loadConsoleCleanup();
  if (state.view === "system" && state.systemTab === "people") loadPeople();
  if (state.view === "library" && state.libTab === "signins") loadLibrarySignins();
  if (!state.inventory) LIST_IDS.forEach((id) => ($("#" + id).innerHTML = loading()));
  $("#refreshBtn").classList.add("spin");
  let requestedInventory = false;
  try {
    const [config, onboarding, labBench, labResources, management] = await Promise.all([api("/config"), api("/settings/proxmox"), api("/lab-bench/options"), api("/lab-resources"), api("/settings/management").catch(() => null), loadSoftwareCatalog()]);
    if (generation !== state.workspaceLoad) return;
    state.permissionLoadError = false;
    state.management = management;
    state.consoles = await api("/console-targets").catch(() => null);
    state.installers = await api("/settings/installers").catch(() => null);
    const connectionRequest = Symbol();
    state.sophosConnectionRequest = connectionRequest;
    const connection = await api("/sophos").catch(() => null);
    if (generation !== state.workspaceLoad) return;
    if (state.sophosConnectionRequest === connectionRequest) {
      setSophosConnection(connection);
      if (connection?.connected) loadSophosInstallers();
    }
    const adapterActive = config.mode === "demo" || ["active", "legacy-environment-active"].includes(onboarding.activation);
    state.adapterActive = adapterActive;
    if (!state.labBenchFor) state.labBench = labBench;
    if (!adapterActive) {
      Object.assign(state, {
        config, onboarding, labResources, library: { entries: [], instances: [] }, inventory: { nodes: [], vms: [] }, inventoryUpdatedAt: null, inventoryError: null, templates: [], imageBuilds: [],
        storage: { storages: [], images: [] }, tasks: [],
        serviceHealth: { status: "unknown", checks: [], note: "Connect LabOps to Proxmox to load health checks." },
      });
      render();
      return;
    }
    requestedInventory = true;
    const [, templates, library, imageBuilds, storage, tasks, serviceHealth] = await Promise.all([
      readInventory(true), api("/templates"), api("/library"), api("/image-builds"), api("/storage"), api("/tasks"), api("/service-health"),
    ]);
    if (generation !== state.workspaceLoad) return;
    Object.assign(state, {
      config, templates: templates.templates || [], library, imageBuilds: imageBuilds.builds || [],
      storage, tasks: tasks.tasks || [], serviceHealth, onboarding, labResources,
    });
    state.taskSig = "";
    render();
    if (state.sheet?.type === "instance" && vmById(state.sheet.id) && ["guest", "protection"].includes(state.sheet.tab)) loadGuestSetup(state.sheet.id);
    if (state.sheet?.type === "build" && state.imageBuilds.find(b => b.vmid === state.sheet.id)?.softwareAvailable) loadImageAccountSetup(state.sheet);
    loadProtection();
  } catch (e) {
    if (generation !== state.workspaceLoad) return;
    notice(e.message, "error");
    if (!state.inventory) LIST_IDS.forEach((id) => ($("#" + id).innerHTML = empty("Couldn’t load this", e.message)));
    if (!requestedInventory || !state.config) state.inventoryError ||= e.message;
    showInventoryTime(state.inventoryUpdatedAt);
    if (state.config) {
      if (state.view === "system" && state.systemTab === "proxmox") renderSettings();
      renderInventoryViews();
    }
    else if (state.libTab === "software") renderSoftwareCatalog();
  } finally {
    if (generation === state.workspaceLoad && state.config && state.adapterActive) startPolling();
    setTimeout(() => $("#refreshBtn").classList.remove("spin"), 700);
  }
}
async function loadLabBenchCapability(sheet) {
  if (sheet.optionsRequest) return;
  const request = Symbol();
  sheet.optionsRequest = request;
  try {
    const data = await api(`/lab-bench/options?vmid=${sheet.id}`);
    if (state.sheet !== sheet || sheet.optionsRequest !== request) return;
    state.labBench = data;
    state.labBenchFor = sheet.id;
    const selectable = new Set(data.groups.flatMap(group => group.options.filter(option => option.selectable).map(option => option.id)));
    state.labBenchOutcomes = new Set([...state.labBenchOutcomes].filter(id => selectable.has(id)));
    state.labBenchDesired = {};
    for (const option of data.groups.flatMap(group => group.options)) {
      if (option.offAction) state.labBenchDesired[option.id] = !!option.applied;
    }
  } catch (error) {
    sheet.optionsError = error.message;
  } finally {
    if (sheet.optionsRequest === request) delete sheet.optionsRequest;
  }
  if (state.sheet === sheet && sheet.tab === "guest") renderSheet();
}

/* ---------- Derived data ---------- */
const vms = () => state.inventory?.vms || [];
const vmById = (id) => vms().find((v) => v.vmid === id);
const entryById = (id) => (state.library.entries || []).find((e) => e.id === id);
const isActive = (t) => ["submitting", "running"].includes(t.state);
function conclusiveChromeCheck(t) {
  const check = t?.chromeObservation;
  return t?.operation === "software-chrome" && !isActive(t) && ["present", "absent"].includes(check?.status) ? check : null;
}
const needsAttention = (t) => (t.state === "manual-reconciliation" || t.outcome === "ambiguous") && !conclusiveChromeCheck(t);
const activeTaskFor = (vmid) => state.tasks.find((t) => isActive(t) && (t.targetVmid ? t.targetVmid === vmid : t.vmid === vmid));
function nameOf(id) {
  const hit = vmById(id) || state.templates.find((t) => t.vmid === id) || state.imageBuilds.find((b) => b.vmid === id) ||
    (state.library.instances || []).find((i) => i.vmid === id);
  return hit?.name || `VM ${id}`;
}
function lineageFor(vmid) {
  const instance = (state.library.instances || []).find((i) => i.vmid === vmid && i.state !== "failed");
  if (instance) {
    const entry = entryById(instance.libraryEntryId);
    if (entry) return { entry, label: `${entry.name} ${entry.version}` };
  }
  const cloned = state.tasks.find((t) => t.operation === "clone" && t.targetVmid === vmid && t.outcome === "ok");
  if (cloned) return { templateId: cloned.vmid, label: nameOf(cloned.vmid) };
  return null;
}
const instancesOf = (entryId) => (state.library.instances || []).filter((i) => i.libraryEntryId === entryId);
const registeredTemplateIds = () => new Set((state.library.entries || []).map((e) => e.source.vmid));
const BUSY = {
  start: "Starting", shutdown: "Shutting down", stop: "Stopping", reboot: "Restarting", delete: "Deleting", reset: "Resetting",
  "snapshot-create": "Taking a snapshot", "snapshot-rollback": "Rolling back", clone: "Deploying",
  "lab-bench-configure": "Applying guest changes", "template-preparation": "Preparing the image", "sophos-install": "Installing Sophos",
  "image-local-user": "Creating a local user", "template-finalize": "Making the template", "image-vm-create": "Creating the build VM",
  "vm-account-create": "Creating a local user", "vm-account-disable": "Disabling a local user", "vm-account-reset": "Resetting a local password",
  "software-chrome": "Installing Google Chrome", "software-install": "Installing software", "sophos-control": "Updating endpoint protection",
  "media-download": "Downloading media", "media-delete": "Deleting a file", "disk-image-import": "Importing the disk image", "template-version": "Saving a new template version",
};
function opTitle(t) {
  if (t.operation === "light-up-fusion") return t.lightUp?.trigger === "schedule" ? "Light up Fusion (scheduled)" : "Light up Fusion";
  const name = nameOf(t.vmid);
  switch (t.operation) {
    case "software-install": return `Install ${t.install?.name || "software"} on ${t.targetName || name}`;
    case "software-chrome": return `Install Google Chrome on ${t.targetName || (t.targetType === "image" ? "image" : "VM") + " " + t.vmid}`;
    case "start": return `Start ${name}`;
    case "shutdown": return `Shut down ${name}`;
    case "stop": return `Force stop ${name}`;
    case "reboot": return `Restart ${name}`;
    case "delete": return `Delete ${name}`;
    case "reset": return `Reset ${name} to its baseline`;
    case "clone": return `Deploy ${nameOf(t.targetVmid)} from ${name}`;
    case "snapshot-create": return `Take a snapshot of ${name}`;
    case "snapshot-rollback": return `Roll back ${name}`;
    case "lab-bench-configure": return `Apply guest changes to ${name}`;
    case "sophos-control": return `${FUSION_ACTIONS[t.controlAction]?.label || "Update Sophos protection"} · ${t.targetName || name}`;
    case "sophos-install": return `${t.selectedOptions?.includes("move") ? "Move Sophos registration" : t.selectedOptions?.includes("reinstall") ? "Reinstall Sophos" : t.selectedOptions?.includes("register-only") ? "Re-register Sophos" : "Install Sophos protection"} on ${t.targetName || name}`;
    case "image-local-user": return `Prepare a local user on image ${t.vmid}`;
    case "vm-account-create": return `Create a local user on ${name}`;
    case "vm-account-disable": return `Disable a local user on ${name}`;
    case "vm-account-reset": return `Reset a local account password on ${name}`;
    case "template-preparation": return `Prepare image ${name}`;
    case "template-finalize": return `Make a template from ${name}`;
    case "image-vm-create": return `Create build VM ${name}`;
    case "media-delete": return `Delete ${String(t.media?.volid || t.media?.name || "a file").split("/").pop()}`;
    case "media-download": return `Add ${t.media?.name || "media"} to ${t.media?.storage || "storage"}`;
    case "template-version": return `Save VM ${t.vmid} as ${t.templateVersion?.name || "a template"} ${t.templateVersion?.version || ""}`.trim();
    case "disk-image-import": return `Import ${t.media?.filename || "a disk image"} as build VM ${t.vmid}`;
    default: return `${t.operation} on ${name}`;
  }
}
function guestAddressChoices(reported) {
  // Inventory already normalizes IPs and drops loopback, unspecified and link-local addresses.
  const ipv4 = [], ipv6 = [];
  for (const ip of reported) {
    if (ip.includes(":")) {
      if (!ip.startsWith("ff") && !ip.startsWith(":")) ipv6.push(ip);
    } else {
      const firstOctet = Number(ip.split(".")[0]);
      if (firstOctet > 0 && firstOctet < 224) ipv4.push(ip);
    }
  }
  return [...ipv4, ...ipv6];
}
function copyAddressButton(ip) {
  return `<button type="button" class="btn small btn-quiet" data-copy-text="${esc(ip)}" aria-label="Copy ${esc(ip)}">Copy</button>`;
}
function addressLabel(v) {
  if (v.ipAddresses?.length) {
    const all = v.ipAddresses;
    const primary = guestAddressChoices(all)[0] || all[0];
    const extra = all.filter((a) => a !== primary);
    const more = extra.length ? `<details class="address-more">
      <summary aria-label="${extra.length} more ${extra.length === 1 ? "address" : "addresses"}">+${extra.length}</summary>
      <div class="address-popover" role="dialog" aria-label="Other addresses">
        <ul>${extra.map((a) => `<li><span class="network-address">${esc(a)}</span>${copyAddressButton(a)}</li>`).join("")}</ul>
      </div>
    </details>` : "";
    return `<span class="address-line"><span class="network-address">${esc(primary)}</span>${copyAddressButton(primary)}${more}</span>`;
  }
  const labels = {
    "not-running": "Guest is not running",
    "no-usable-addresses": "No usable guest address reported",
    unavailable: "Guest agent unavailable",
    synthetic: "Not queried in synthetic demo",
  };
  return `<span class="muted">${esc(labels[v.ipDiscovery] || "No address data")}</span>`;
}

/* ---------- Rendering ---------- */
function render() {
  if ($("#personDialog").open && !$("#personVmChoices input") && vms().length) renderPersonChoices();
  renderChrome();
  renderLab();
  renderLibrary();
  renderActivity();
  renderSystem();
  renderSheet();
  renderGettingStarted();
  finishNavigation();
}
function showInventoryTime(readAt) {
  const status = $("#inventoryStatus"), time = $("#inventoryTime"), warning = $("#inventoryWarning"), retry = $("#inventoryRetry");
  if (state.role === "operator" && status.parentElement !== $("#assignedWorkspace"))
    $("#assignedList").before(status);
  status.hidden = !readAt && !state.inventoryError;
  const stamp = readAt?.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  time.textContent = stamp ? `Last read ${stamp} · checks every ${INVENTORY_INTERVAL / 1000}s in Lab` : "No successful inventory read yet";
  time.title = readAt ? readAt.toLocaleString() : "";
  const message = state.inventoryError ? "Couldn’t refresh inventory." : "";
  if (warning.textContent !== message) warning.textContent = message;
  status.classList.toggle("stale", Boolean(message));
  if (!message && document.activeElement === retry) status.focus({ preventScroll: true });
  retry.hidden = !message;
  $("#lastUpdated").textContent = readAt ? `Inventory ${stamp}` : "";
  $("#lastUpdated").title = readAt ? `Last inventory read: ${readAt.toLocaleString()}` : "";
}
function renderInventoryViews() {
  if (state.role === "operator") return renderAssignedInventory();
  if (!state.config) return;
  renderChrome();
  renderLab();
  renderLibrary();
  if (state.view === "system" && state.systemTab === "proxmox") renderVmPermissions();
  refreshSheet();
}
function renderChrome() {
  const c = state.config;
  if (!c) return;
  $("#modeBadge").innerHTML = `<span class="dot ${c.mode === "demo" ? "demo" : state.adapterActive ? "live" : ""}"></span><span>${c.mode === "demo" ? "Synthetic demo" : state.adapterActive ? "Live Proxmox" : "Not connected"}</span>`;
  $("#demoBanner").classList.toggle("hidden", !c.syntheticData);
  $("#mutationLabel").textContent = !state.adapterActive ? "" : c.mutationsEnabled ? "Management is on" : "Read-only";
  const readAt = state.adapterActive && state.inventoryUpdatedAt;
  showInventoryTime(readAt || null);
  const deploy = $("#deployBtn");
  deploy.disabled = !state.adapterActive || !canMutate() || Boolean(state.inventoryError);
  deploy.title = !state.adapterActive ? "Connect Proxmox to deploy a machine" : state.inventoryError ? "Refresh the machine list to deploy" : !canMutate() ? READ_ONLY : "Deploy a machine";
  $("#accountName").textContent = state.username ? `Signed in as ${state.username}` : "";
  const running = vms().filter((v) => v.status === "running").length,
    attention = state.tasks.filter(needsAttention).length, busy = state.tasks.filter(isActive).length;
  $("#navLabCount").textContent = vms().length || "";
  $("#navLabCount").title = vms().length ? `${running} of ${vms().length} running` : "";
  $("#navLibraryCount").textContent = (state.library.entries?.length || 0) + (state.templates || []).filter((t) => !registeredTemplateIds().has(t.vmid)).length || "";
  const activity = $("#navActivityCount");
  activity.textContent = attention || busy || "";
  activity.className = `nav-count${attention ? " alert" : busy ? " busy" : ""}`;
  activity.title = attention ? `${plural(attention, "task")} need a manual check` : busy ? `${busy} in progress` : "";
}
// Each chassis is an illustration of one reported host. Only the labeled meters encode usage.
function chassisDiagram() {
  const bay = (y) => `<g transform="translate(0 ${y})" stroke-linejoin="round">
    <path d="m37 74 101-54 122 49-101 58z" fill="#b2b6ff" stroke="#e2e4ff"/>
    <path d="m37 74 122 53v16L37 91z" fill="#696dc0" stroke="#a6abf2"/>
    <path d="m159 127 101-58v16l-101 58z" fill="#46497e" stroke="#919bdc"/>
    <g transform="matrix(1 .435 0 1 45 82)" fill="#323858"><rect width="20" height="5" rx="1"/><rect x="25" width="20" height="5" rx="1"/><rect x="50" width="20" height="5" rx="1"/><rect x="83" y="1" width="15" height="2" rx="1" fill="#dce1ff"/><circle cx="104" cy="2" r="1.6" fill="#c3efeb"/></g>
    <path d="m174 123 34-19m-34 23 34-19m4-6 32-18m-32 22 32-18" stroke="#939ac9" fill="none"/>
  </g>`;
  return `<svg class="chassis" viewBox="0 0 300 220" aria-hidden="true" focusable="false">
    <g fill="none" stroke="#aeb1e6" stroke-width=".8" opacity=".55"><path d="m5 159 133-73 148 64-135 76z" stroke-dasharray="3 5"/><path d="m17 158 134 58 123-68-135-57z"/><path d="m2 175 134-74m28 119 130-73"/></g>
    ${bay(52)}${bay(30)}${bay(8)}
    <g transform="matrix(.99 .423 -.96 .534 138 38)" fill="none" stroke="#7e84c5" stroke-width="1.1">
      <rect x="0" y="0" width="103" height="78" rx="4"/><rect x="10" y="11" width="81" height="54" rx="2"/>
      <path d="M17 24h31m-31 4h31m-31 4h31m-31 4h31m-31 4h31m-31 4h31m-31 4h31M58 23h23m-23 4h23m-23 4h23m-23 4h23m-23 4h23m-23 4h23m-23 4h23"/>
    </g>
  </svg>`;
}
function hostPanel(n) {
  const cpu = Number.isFinite(n.cpu) ? Math.round(n.cpu * 100) : null;
  const memory = Number.isFinite(n.mem) && n.maxmem > 0 ? Math.round(n.mem / n.maxmem * 100) : null;
  const meter = (label, value, detail) => `<div class="host-meter"><div><span>${label}</span><strong>${value == null ? "—" : value + "%"}</strong></div>
    ${value == null ? "" : `<progress max="100" value="${value}" class="${value >= 85 ? "high" : ""}" aria-label="${label} in use on ${esc(n.node)}"></progress>`}
    <small>${esc(detail)}</small></div>`;
  return `<article class="host-panel"><div class="host-copy"><div class="host-label">${ICON.host} Proxmox host</div>
    <div class="host-name"><h2>${esc(n.node)}</h2><span class="host-state"><i class="dot ${esc(n.status)}"></i>${esc(n.status || "Unknown")}</span></div>
    <div class="host-meters">${meter("CPU", cpu, n.maxcpu ? plural(n.maxcpu, "core") : "")}
    ${meter("Memory", memory, n.maxmem ? (Number.isFinite(n.mem) ? bytes(n.mem) + " / " : "") + bytes(n.maxmem) : "")}</div></div>
    <div class="host-drawing">${chassisDiagram()}</div></article>`;
}

function renderLab() {
  const rows = vms(), nodes = state.inventory?.nodes || [];
  const running = rows.filter((v) => v.status === "running").length;
  $("#labSummary").textContent = !state.adapterActive ? "LabOps isn’t connected to Proxmox yet."
    : `${plural(nodes.length, "host")} · ${plural(rows.length, "instance")} · ${running} running`;
  $("#instanceTotal").textContent = rows.length;
  updateMarkup($("#nodes"), nodes.map(hostPanel).join(""));
  renderAttention();
  renderVms();
  renderLabApps();
  renderLabHistory();
}
function renderAttention() {
  const items = [];
  if (state.adapterActive && !canMutate()) {
    const [title, detail, canEnable] = managementOff();
    items.push(`<div class="alert calm" id="managementPrompt"><div class="grow"><strong>${esc(title)}</strong><small>${esc(detail)}</small></div>${canEnable ? '<button class="btn btn-primary small" data-open-management>Turn on management</button>' : ""}</div>`);
  } else if (state.adapterActive && !guestSetupIncluded()) {
    items.push('<div class="alert calm" id="guestSetupPrompt"><div class="grow"><strong>Management doesn’t cover guest setup yet</strong><small>It was turned on before LabOps could change settings inside guests under the same authorization. Review it once to include that.</small></div><button class="btn btn-primary small" data-open-management>Review management</button></div>');
  }
  for (const n of state.inventory?.nodes || [])
    if (n.status !== "online") items.push(`<div class="alert bad"><div class="grow"><strong>Host ${esc(n.node)} is ${esc(n.status)}</strong><small>Instances on it can’t be managed until it is back.</small></div></div>`);
  for (const t of state.tasks.filter(needsAttention))
    items.push(`<div class="alert"><span class="dot attention"></span><div class="grow"><strong>${esc(opTitle(t))} needs a manual check</strong><small>LabOps couldn’t confirm how this ended, so it won’t retry on its own.</small></div><button class="btn small" data-open-task="${esc(t.id)}">Review</button></div>`);
  for (const e of (state.library.entries || []).filter((e) => e.validation.state !== "available"))
    items.push(`<div class="alert"><span class="dot attention"></span><div class="grow"><strong>${esc(e.name)} has lost its source template</strong><small>The library entry is kept, but it can’t be deployed until template ${e.source.vmid} is back in Proxmox.</small></div><button class="btn small" data-open-entry="${esc(e.id)}">Open</button></div>`);
  for (const t of state.tasks.filter((t) => t.outcome === "failed" && !needsAttention(t) && Date.now() - new Date(t.updatedAt).getTime() < 600000).slice(0, 2))
    items.push(`<div class="alert bad"><span class="dot failed"></span><div class="grow"><strong>${esc(opTitle(t))} failed</strong><small>${esc(t.error || t.recoveryNote || t.progress?.error || (t.operation === "software-install" && t.progress?.lines?.at(-1)) || "Open Activity for the details.")}</small></div><button class="btn small" data-open-task="${esc(t.id)}">Details</button></div>`);
  for (const t of state.tasks.filter(isActive))
    items.push(`<div class="alert busy"><span class="dot busy"></span><div class="grow"><strong>${esc(BUSY[t.operation] || "Working on")} ${esc(nameOf(t.targetVmid || t.vmid))}…</strong><div class="indeterminate" role="progressbar" aria-label="In progress"></div></div><button class="btn small btn-quiet" data-open-task="${esc(t.id)}">Activity</button></div>`);
  updateMarkup($("#attention"), items.join(""));
}
function instanceSize(v, detail = false) {
  const cpu = hasMeasurement(v.maxcpu) ? `${v.maxcpu} CPU` : "";
  const memory = hasMeasurement(v.maxmem) ? bytes(v.maxmem) + (detail ? " memory" : "") : "";
  if (!cpu && !memory) return "Size not reported";
  if (detail) return [cpu || "CPU not reported", memory || "Memory not reported"].join(", ");
  return [cpu, memory].filter(Boolean).join(", ");
}
// Inventory samples change independently of the controls and forms around them.
function paintVmUsage(root) {
  const cells = $$("[data-vm-usage]", root);
  if (!cells.length) return;
  const machines = new Map(vms().map(vm => [String(vm.vmid), vm]));
  for (const cell of cells) {
    const vm = machines.get(cell.dataset.vmUsage);
    if (vm) updateMarkup(cell, vmUsage(vm, cell.classList.contains("vm-usage-detail")));
  }
}
function vmUsage(vm, detail) {
  if (state.inventoryError) return "Usage unavailable";
  if (vm.status !== "running")
    return vm.status === "stopped" ? (detail ? "VM stopped" : "") : "Usage unavailable";
  const used = hasMeasurement(vm.mem) ? vm.mem : null;
  const cpu = hasMeasurement(vm.cpu) ? vm.cpu : null;
  const memory = used !== null && vm.maxmem > 0 ? used / vm.maxmem : null;
  if (cpu === null && used === null) return "Usage not reported";
  const metric = (label, ratio, amount) => {
    const percent = ratio === null ? null : Math.round(ratio * 100);
    const reading = percent === null ? amount || "Not reported" : ratio > 0 && percent === 0 ? "&lt;1%" : percent + "%";
    return `<span class="vm-metric"><span>${label}</span> <strong>${reading}</strong>${detail && percent !== null ?
      `<meter min="0" max="100" value="${Math.min(100, percent)}" aria-label="${label} usage"></meter>` : ""}
      ${detail && amount && percent !== null ? `<small>${amount}</small>` : ""}</span>`;
  };
  const capacity = vm.maxcpu > 0 ? plural(vm.maxcpu, "vCPU") + " allocated" : "";
  const amount = used === null ? "" : bytes(used) + (memory === null ? " used" : " of " + bytes(vm.maxmem) + " used");
  return metric("CPU", cpu, cpu === null ? "" : capacity) + metric("Memory", memory, amount);
}
function instanceRow(v, overview = false) {
  const line = lineageFor(v.vmid), task = activeTaskFor(v.vmid), on = v.status === "running";
  const power = vmActionAvailability(v.vmid, on ? "shutdown" : "start");
  const quick = connectButton(v, "btn small") + (task ? `<span class="chip busy">${esc(BUSY[task.operation] || "Working")}…</span>`
    : `<button class="btn small" data-power-action="${on ? "shutdown" : "start"}" data-vmid="${v.vmid}" ${power.disabled ? "disabled" : ""}>${on ? "Shut down" : ICON.play + "Start"}</button>`);
  const state_ = on ? "Running" : v.status[0].toUpperCase() + v.status.slice(1);
  return `<article class="inst${state.flashVm === v.vmid ? " flash" : ""}" id="${overview ? "overview" : "instance"}-${v.vmid}">
    <div class="inst-lead"><span class="machine-mark">${ICON.screen}<span class="dot ${task ? "busy" : esc(v.status)}" aria-hidden="true"></span></span></div>
    <button class="inst-open" type="button" data-open-instance="${v.vmid}" title="${esc(v.name)}"><h3>${esc(v.name)}</h3><p class="inst-sub"><span class="state-line ${esc(v.status)}">${esc(state_)}</span><span class="id">VM ${v.vmid}</span>${line ? `<span class="lineage"><i class="hex sm"></i><span>From ${esc(line.label)}</span></span>` : ""}</p></button>
    <div class="inst-facts">${addressCell(v)}<span class="inst-spec"><span class="vm-usage" data-vm-usage="${v.vmid}"></span><small>${esc(instanceSize(v))}</small>${(state.inventory?.nodes || []).length > 1 ? `<small>${esc(v.node)}</small>` : ""}</span><span class="inst-protect">${protectionChip(v.vmid)}</span></div>
    <div class="inst-actions">${quick}<button class="btn small" data-open-instance="${v.vmid}">Manage</button></div>
    ${desktopFeedback(v.vmid)}
    ${vmActionNote(power, v.vmid)}
  </article>`;
}
/* The list shows the addresses people type, IPv4. Every address the guest reports is in the
   instance panel, and LabOps never picks one of them to connect to from here. */
function addressCell(v) {
  // Link-local and loopback addresses can't be reached from another machine, so they aren't counted here.
  const reported = v.ipAddresses || [], all = reported.filter((a) => !/^(fe80:|169\.254\.|127\.|::1$)/i.test(a));
  const shown = all.filter((a) => /^\d{1,3}(\.\d{1,3}){3}$/.test(a)).slice(0, 2), rest = all.length - shown.length;
  if (!all.length) return `<span class="inst-addr none"${reported.length ? ` title="${esc(reported.join(", "))}"` : ""}>${v.status !== "running" ? "" : reported.length ? "No routable address" : "No address reported"}</span>`;
  const more = !rest ? "" : shown.length ? `+${rest} more` : `${rest} IPv6 ${rest === 1 ? "address" : "addresses"}`;
  return `<span class="inst-addr" title="${esc(reported.join(", "))}">${shown.map((a) => `<span class="mono">${esc(a)}</span>`).join("")}${more ? `<small>${more}</small>` : ""}</span>`;
}
/* On a wide screen the machines live in the left column and the one you pick fills the page.
   On a narrow one the list stays in the Lab view and a machine opens as a panel over it. */
const wideScreen = matchMedia("(min-width: 981px)");
function markCurrent() {
  const id = state.sheet?.type === "instance" ? `instance-${state.sheet.id}` : "";
  $$("#vms .inst").forEach((row) => row.classList.toggle("current", row.id === id));
}
function placeList() {
  const pending = (state.library?.instances || []).some((i) => i.state === "deploying");
  const dock = wideScreen.matches && Boolean(state.adapterActive) && (vms().length > 0 || pending) && !document.body.classList.contains("setup-connect");
  const home = $(dock ? "#railList" : "#labListHome"), list = $("#machineList");
  if (list.parentElement !== home) home.append(list);
  document.body.classList.toggle("list-docked", dock);
  markCurrent();
}
wideScreen.addEventListener("change", () => { syncSheetAccess(); if (state.config) renderVms(); });
/* Shared LabOps tip: one floating panel, anchored in JS (hover ~150ms, focus, tap-to-pin).
   CSS anchor()/popover left tips at (0,0) in browsers without anchor support. */
function helpButton(id, label, text) {
  return `<button type="button" class="help-trigger" data-tip-id="${esc(id)}" data-tip="${esc(text)}" aria-label="${esc(label)}" aria-expanded="false">
    <span aria-hidden="true">i</span></button>`;
}
const labopsTip = (() => {
  let panel = null, showTimer = 0, hideTimer = 0, active = null, pinned = false;
  const HOVER_MS = 150, HIDE_MS = 120;
  function ensure() {
    if (panel) return panel;
    panel = document.createElement("div");
    panel.id = "labops-tip";
    panel.className = "labops-tip";
    panel.setAttribute("role", "tooltip");
    panel.hidden = true;
    document.body.appendChild(panel);
    return panel;
  }
  function clearTimers() { clearTimeout(showTimer); clearTimeout(hideTimer); showTimer = hideTimer = 0; }
  function place(trigger) {
    const tip = ensure(), r = trigger.getBoundingClientRect(), gap = 8, pad = 8;
    tip.hidden = false;
    // Measure after show; width capped in CSS.
    const tw = tip.offsetWidth || 240, th = tip.offsetHeight || 48;
    let place = "above";
    let top = r.top - th - gap;
    let left = r.left + (r.width / 2) - (tw / 2);
    // data-tip-place="below" keeps a tip off the text above its trigger (for example a heading's subtitle).
    if (top < pad || (trigger.dataset.tipPlace === "below" && r.bottom + gap + th <= window.innerHeight - pad)) { place = "below"; top = r.bottom + gap; }
    if (top + th > window.innerHeight - pad) {
      // Prefer right of the trigger when vertical space is tight.
      const rightTop = Math.min(Math.max(pad, r.top), window.innerHeight - pad - th);
      const rightLeft = r.right + gap;
      if (rightLeft + tw <= window.innerWidth - pad) { place = "right"; top = rightTop; left = rightLeft; }
      else { top = Math.max(pad, window.innerHeight - pad - th); }
    }
    left = Math.min(Math.max(pad, left), window.innerWidth - pad - tw);
    tip.style.top = Math.round(top) + "px";
    tip.style.left = Math.round(left) + "px";
    tip.dataset.place = place;
  }
  function show(trigger, { pin = false } = {}) {
    if (!trigger || !trigger.getAttribute("data-tip")) return;
    clearTimers();
    if (active && active !== trigger) active.setAttribute("aria-expanded", "false");
    const tip = ensure();
    // A tip opened inside a modal dialog has to live inside it, or the dialog's top layer would cover the tip.
    const home = trigger.closest("dialog[open]") || document.body;
    if (tip.parentNode !== home) home.appendChild(tip);
    tip.textContent = trigger.getAttribute("data-tip");
    active = trigger;
    pinned = pin;
    trigger.setAttribute("aria-expanded", "true");
    tip.hidden = false;
    place(trigger);
  }
  function hide() {
    clearTimers();
    if (active) active.setAttribute("aria-expanded", "false");
    active = null; pinned = false;
    if (panel) panel.hidden = true;
  }
  function scheduleShow(trigger) {
    clearTimeout(showTimer);
    showTimer = setTimeout(() => show(trigger), HOVER_MS);
  }
  function scheduleHide() {
    if (pinned) return;
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hide, HIDE_MS);
  }
  function onScrollOrResize() { if (active && !panel?.hidden) place(active); }
  function bind() {
    if (bind.ready) return; bind.ready = true;
    document.addEventListener("pointerover", (event) => {
      const t = event.target.closest?.(".help-trigger,[data-tip]");
      if (!t || event.pointerType === "touch") return;
      clearTimeout(hideTimer);
      if (active === t && !panel?.hidden) return;
      scheduleShow(t);
    });
    document.addEventListener("pointerout", (event) => {
      const t = event.target.closest?.(".help-trigger,[data-tip]");
      if (!t) return;
      const to = event.relatedTarget;
      if (to && (t.contains(to) || panel?.contains(to))) return;
      scheduleHide();
    });
    document.addEventListener("focusin", (event) => {
      const t = event.target.closest?.(".help-trigger,[data-tip]");
      if (t) show(t);
    });
    document.addEventListener("focusout", (event) => {
      const t = event.target.closest?.(".help-trigger,[data-tip]");
      if (!t) return;
      const to = event.relatedTarget;
      if (to && (t.contains(to) || to.closest?.(".help-trigger,[data-tip]") === t)) return;
      scheduleHide();
    });
    document.addEventListener("pointerdown", (event) => {
      const t = event.target.closest?.(".help-trigger,[data-tip]");
      if (t) {
        event.preventDefault();
        event.stopPropagation();
        if (active === t && !panel?.hidden && pinned) hide();
        else show(t, { pin: true });
        return;
      }
      if (pinned && panel && !panel.hidden && !panel.contains(event.target)) hide();
    }, true);
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && active) { event.preventDefault(); event.stopPropagation(); hide(); }
    }, true);
    window.addEventListener("scroll", onScrollOrResize, true);
    window.addEventListener("resize", onScrollOrResize);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bind);
  else bind();
  return { show, hide, place, bind };
})();

const addressMore = (() => {
  function closeAll(except) {
    for (const open of document.querySelectorAll("details.address-more[open]")) {
      if (open !== except) open.removeAttribute("open");
    }
  }
  function place(open) {
    const pop = open?.querySelector(".address-popover"), summary = open?.querySelector("summary");
    if (!pop || !summary) return;
    const r = summary.getBoundingClientRect(), gap = 6, pad = 8;
    pop.style.position = "fixed";
    pop.style.visibility = "hidden";
    pop.style.display = "block";
    const tw = pop.offsetWidth || 288, th = pop.offsetHeight || 160;
    let top = r.bottom + gap, left = r.left;
    if (top + th > window.innerHeight - pad && r.top - gap - th >= pad) top = r.top - gap - th;
    left = Math.min(Math.max(pad, left), window.innerWidth - pad - tw);
    pop.style.top = Math.round(top) + "px";
    pop.style.left = Math.round(left) + "px";
    pop.style.visibility = "";
    pop.style.display = "";
  }
  function bind() {
    if (bind.ready) return; bind.ready = true;
    document.addEventListener("toggle", (event) => {
      const open = event.target.closest?.("details.address-more");
      if (open?.open) { closeAll(open); place(open); }
    }, true);
    window.addEventListener("scroll", () => {
      const open = document.querySelector("details.address-more[open]");
      if (open) place(open);
    }, true);
    window.addEventListener("resize", () => {
      const open = document.querySelector("details.address-more[open]");
      if (open) place(open);
    });
    document.addEventListener("pointerdown", (event) => {
      const open = document.querySelector("details.address-more[open]");
      if (open && !open.contains(event.target)) open.removeAttribute("open");
    });
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      const open = document.querySelector("details.address-more[open]");
      if (!open) return;
      event.preventDefault();
      event.stopPropagation();
      open.removeAttribute("open");
      open.querySelector("summary")?.focus();
    }, true);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bind);
  else bind();
  return { bind };
})();

function updateMarkup(root, html) {
  if (root.renderedMarkup === html) return;
  root.innerHTML = html;
  root.renderedMarkup = html;
}
// Reuse a row until its displayed content changes. Capture the action within
// its own row so an update cannot move a keyboard user onto another machine.
function renderKeyedRows(root, rows, emptyHtml, fallback) {
  const focused = document.activeElement;
  const focusedRow = root.contains(focused) && focused.closest("[data-row-key]");
  const attr = focusedRow && focused.getAttributeNames().find(name => name.startsWith("data-") && name !== "data-row-key");
  const sameAction = el => attr && el.getAttribute(attr) === focused.getAttribute(attr);
  const index = focusedRow ? $$("button", focusedRow).filter(sameAction).indexOf(focused) : -1;
  const previous = new Map([...root.children].map(el => [el.dataset.rowKey, el]));
  const current = new Map();
  if (!rows.length) updateMarkup(root, emptyHtml);
  else {
    delete root.renderedMarkup;
    for (const [id, html] of rows) {
      const key = String(id);
      let row = previous.get(key);
      if (row?.renderedMarkup !== html) {
        const template = document.createElement("template");
        template.innerHTML = html;
        const next = template.content.firstElementChild;
        next.dataset.rowKey = key;
        next.tabIndex = -1;
        next.renderedMarkup = html;
        if (row) row.replaceWith(next);
        row = next;
      }
      current.set(key, row);
    }
    for (const el of [...root.children]) if (!current.has(el.dataset.rowKey)) el.remove();
    let position = 0;
    for (const row of current.values()) {
      if (root.children[position] !== row) root.insertBefore(row, root.children[position] || null);
      position++;
    }
  }
  if (focusedRow && document.activeElement !== focused) {
    const row = current.get(focusedRow.dataset.rowKey);
    const buttons = row ? $$("button", row) : [];
    const action = buttons.filter(sameAction)[index];
    const power = attr === "data-power-action" && buttons.find(el => el.hasAttribute(attr) && !el.disabled);
    const next = action && !action.disabled ? action : power || buttons.find(el => !el.disabled) || row || fallback;
    next.focus({ preventScroll: true });
  }
}
function renderVms() {
  placeList();
  drawVms();
}
function drawVms() {
  const root = $("#vms"), rows = vms(), c = state.config;
  $("#labOverview").classList.toggle("with-protection", Boolean(state.sophos?.connected));
  root.classList.toggle("with-protection", Boolean(state.sophos?.connected));
  $$("[data-lab-filter]").forEach((b) => {
    const active = b.dataset.labFilter === state.labFilter;
    b.classList.toggle("active", active);
    b.setAttribute("aria-pressed", String(active));
  });
  const known = new Set(rows.map((v) => v.vmid));
  const pending = (state.library.instances || []).filter((i) => i.state === "deploying" && !known.has(i.vmid));
  const docked = document.body.classList.contains("list-docked");
  if (!docked) updateMarkup($("#labOverview"), "");
  $("#labToolbar").classList.toggle("hidden", !rows.length && !pending.length);
  if (!state.adapterActive)
    return updateMarkup(root, empty("Connect a Proxmox server", "Connect Proxmox to see your hosts, templates and VMs.", '<button class="btn btn-primary" data-goto="settings">Connect Proxmox</button>'));
  if (!rows.length && !pending.length) {
    const hasSources = state.library.entries.length || state.templates.length;
    return updateMarkup(root, empty("Nothing is deployed yet", hasSources
      ? "Deploy your first instance from a reusable library source."
      : "Add a Proxmox template or build an image to deploy your first instance.",
      hasSources ? `<button class="btn btn-primary" data-deploy-open ${gate()}>Deploy an instance</button>` : '<button class="btn btn-primary" data-view="library">Open the library</button>'));
  }
  const q = state.labQuery.trim().toLowerCase();
  const shown = rows.filter((v) => (state.labFilter === "all" || (state.labFilter === "running" ? v.status === "running" : v.status === "stopped")) &&
    (!q || v.name.toLowerCase().includes(q) || String(v.vmid).includes(q)));
  const pendingRows = (items, prefix) => items.map((i) => `<article class="inst pending" id="${prefix}-${i.vmid}"><div class="inst-lead"><span class="dot deploying"></span></div><div class="inst-open"><h3>${esc(i.name)}</h3><p class="inst-sub"><span class="state-line">Deploying…</span><span class="id">VM ${i.vmid}</span><span class="lineage"><i class="hex sm"></i><span>From ${esc(entryById(i.libraryEntryId)?.name || "the library")}</span></span></p></div><div class="inst-facts"><div class="indeterminate" role="progressbar" aria-label="Deploying"></div></div><div class="inst-actions"><button class="btn small btn-quiet" data-view="activity">Activity</button></div></article>`).join("");
  const filteredPending = pending.filter((i) => state.labFilter === "all" &&
    (!q || i.name.toLowerCase().includes(q) || String(i.vmid).includes(q)));
  const listRows = pendingRows(filteredPending, docked ? "overview" : "instance") +
    shown.map((v) => instanceRow(v, docked)).join("");
  const header = `<div class="inventory-columns" aria-hidden="true"><span>Instance</span><span>Address</span><span>Resources</span>${state.sophos?.connected ? "<span>Protection</span>" : ""}<span>Actions</span></div>`;
  const inventory = listRows ? header + listRows : empty("No instances match", "Try a different filter or clear the search.");
  if (docked) {
    updateMarkup(root, pendingRows(pending, "instance") + rows.map((v) => instanceRow(v)).join(""));
    markCurrent();
  }
  const visibleList = docked ? $("#labOverview") : root;
  updateMarkup(visibleList, inventory);
  paintVmUsage(visibleList);
  if (state.flashVm && known.has(state.flashVm)) setTimeout(() => (state.flashVm = null), 2500);
}
// A finished Light up Fusion run (Simulations → Demo data), listed in Activity with the tasks.
function lightUpSummary(t) {
  const r = t.lightUp || {}, n = (v) => Number(v || 0).toLocaleString();
  const org = { applied: "Organization updated", unchanged: "Organization unchanged", failed: "Organization step failed", skipped: "Organization skipped" }[r.org];
  const secs = Math.round((r.durationMs || 0) / 1000), took = secs < 60 ? `${secs} s` : `${Math.floor(secs / 60)} m ${String(secs % 60).padStart(2, "0")} s`;
  return [r.sims ? `${n(r.events)} events · ${n(r.accepted)} of ${n(r.sims)} sims accepted` : "", org, r.sims ? took : "", r.message, ...(r.notes || [])].filter(Boolean).join(" · ");
}
function taskResult(t) {
  if (t.operation === "light-up-fusion") {
    const [statusClass, friendly] = ({ succeeded: ["ok", "Sent to Fusion"], partial: ["attention", "Partly sent"],
      failed: ["failed", "Nothing accepted"], blocked: ["failed", "Blocked"] })[t.outcome] || ["attention", t.outcome || "Unknown"];
    return { statusLabel: t.outcome || t.state, statusClass, friendly, ambiguous: false };
  }
  if (t.operation === "sophos-control") {
    const outcome = t.outcome || t.progress?.status;
    const [statusClass, friendly] = ({
      accepted: ["attention", "Accepted by Fusion · pending on device"],
      confirmed: ["ok", ["policy-apply", "policy-restore"].includes(t.controlAction)
        ? "Assignment confirmed in Fusion · device enforcement unverified" : "Confirmed by Sophos"],
      unverified: ["attention", "Result unverified"], failed: ["failed", "Request failed"],
    })[outcome] || (isActive(t) ? ["busy", "Submitting request"] : ["attention", "Check endpoint result"]);
    return { statusLabel: outcome || t.state, statusClass, friendly, ambiguous: outcome === "unverified" };
  }
  if (t.operation === "sophos-install") {
    const registration = t.selectedOptions?.includes("register-only");
    const status = t.progress?.status, ambiguous = t.state === "manual-reconciliation" || t.outcome === "ambiguous";
    const result = ambiguous ? ["attention", status === "deregistration-unverified" ? "Check template registration" : "Guest result needs a manual check"]
      : isActive(t) ? ["busy", status === "installer-finished" ? "Waiting for enrollment" : registration ? "Registration requested" : "Installation requested"]
      : ({
        "enrolled-healthy": ["ok", registration ? "Endpoint checked in · health reported good" : "Enrolled and healthy"], enrolled: ["attention", "Enrolled · check health"],
        "installed-deregistered": ["ok", "Installed for a template"],
        "installer-finished-not-enrolled": ["attention", "Installed, not enrolled"],
        "installer-finished-enrollment-unknown": ["attention", "Enrollment unverified"],
        "installer-blocked": ["attention", "Installer did not run"],
        "installer-failed": ["failed", "Installation failed"],
      })[status] || ["attention", "Check installation result"];
    return { statusLabel: t.outcome || t.state, statusClass: result[0], friendly: result[1], ambiguous };
  }
  if (t.operation === "software-install") {
    const code = t.install?.exitCode, ambiguous = t.state === "manual-reconciliation";
    const [statusClass, friendly] = isActive(t) ? ["busy", "Installing"]
      : ambiguous ? ["attention", "Result unknown. Check the machine"]
      : t.install?.rebootRequired ? ["attention", "Installed · restart needed"]
      : t.outcome === "installed" ? ["ok", "Installed"]
      : t.install?.reason === "checksum" ? ["failed", "Checksum didn’t match, nothing was run"]
      : t.install?.reason === "download" ? ["failed", "Couldn’t download the installer"]
      : t.install?.reason === "exit-code" ? ["failed", `Installer exited with code ${code}`]
      : ["failed", "Didn’t install"];
    return { ambiguous, statusClass, statusLabel: t.outcome || t.state, friendly };
  }
  if (t.operation === "software-chrome" && !isActive(t)) {
    const check = conclusiveChromeCheck(t);
    const status = check ? `observed-${check.status}` : t.outcome;
    const [statusClass, friendly] = {
      installed: ["ok", "Installed and verified"], "already-installed": ["ok", "Already installed"],
      "observed-present": ["ok", "Chrome verified on inspection"], "observed-absent": ["attention", "Chrome not found"],
      failed: ["failed", "Installation failed"], unsupported: ["attention", "Unsupported platform"],
    }[status] || ["attention", "Needs a manual check"];
    return { ambiguous: needsAttention(t), statusClass, statusLabel: status || t.state,
      friendly: check?.status === "present" && check.version ? `Chrome ${check.version} verified on inspection` : friendly };
  }
  if (t.state === "complete" && t.operation.startsWith("vm-account-")) {
    const result = {
      "account-created": ["ok", "Local user created and verified"], "account-exists": ["attention", "Account already exists"],
      "account-disabled": ["ok", "Account disabled"], "password-reset": ["ok", "Password reset"],
      "account-protected": ["attention", "Account is protected"], "account-absent": ["attention", "Account no longer exists"],
      "account-state-observed": ["ok", "Current account state verified"],
      "account-changed": ["attention", "Account changed since review"],
    }[t.outcome];
    if (result) return { ambiguous: false, statusClass: result[0], statusLabel: t.outcome, friendly: result[1] };
  }
  const ambiguous = t.state === "manual-reconciliation" || t.outcome === "ambiguous";
  const expired = t.outcome === "failed" && Boolean(t.recoveryNote);
  const statusClass = ambiguous || t.outcome === "not-enrolled" ? "attention" : expired ? "expired" : t.outcome === "failed" ? "failed" : ["ok", "runner-ok", "account-created", "account-exists"].includes(t.outcome) ? "ok" : t.state;
  const statusLabel = ambiguous ? "manual reconciliation" : expired ? "expired" : t.state === "complete" ? t.outcome : t.state;
  const friendly = { "account-created": "Local user created and verified", "account-exists": "Account already exists", ok: t.operation === "lab-bench-configure" ? "Ran without errors" : "Done", "not-enrolled": "Installed, not enrolled", "runner-ok": "Done, verify in guest", failed: "Failed", running: "In progress", submitting: "Sending", "manual reconciliation": "Needs a manual check", expired: "Timed out" }[statusLabel] || statusLabel;
  return { ambiguous, statusClass, statusLabel, friendly };
}
function renderLabHistory() {
  const recent = state.tasks.slice(0, 3);
  $("#labHistory").innerHTML = recent.length ? `<div class="sub-head"><h2>Recent activity</h2><button class="text-link" data-view="activity">View activity</button></div><div class="history-list">${recent.map((t) => `<div class="history-item">${ICON.activity}<strong>${esc(opTitle(t))}</strong><span>${esc(taskResult(t).friendly)}</span><time>${esc(ago(t.createdAt))}</time></div>`).join("")}</div>` : "";
}
// Attack tools on the Lab page: Caldera and Atomic Red Team, each linking to its latest upstream
// release. LabOps doesn't download or run them itself; the links always point at the newest version.
// DVWA and Juice Shop are vulnerable targets, not attack tools. They only appear, in their own
// "Vulnerable targets" section, when an administrator has registered them with the lab-resource provider.
const ATTACK_TOOLS = [
  { id: "caldera", name: "MITRE Caldera", description: "Automated adversary emulation. The project moved from mitre/caldera to apache/caldera on GitHub.",
    links: [
      ["Latest release", "https://github.com/mitre/caldera/releases/latest"],
      ["Container image (ghcr.io/mitre/caldera)", "https://github.com/orgs/mitre/packages/container/package/caldera"],
    ] },
  { id: "atomic-red-team", name: "Atomic Red Team", description: "Small tests mapped to MITRE ATT&CK. The tests live in the repository; the PowerShell runner is Invoke-AtomicRedTeam.",
    links: [
      ["Latest source (GitHub)", "https://github.com/redcanaryco/atomic-red-team"],
      ["Invoke-AtomicRedTeam (PowerShell Gallery)", "https://www.powershellgallery.com/packages/Invoke-AtomicRedTeam"],
    ] },
];
const TARGET_RESOURCE_IDS = new Set(["dvwa", "juice-shop"]);
function renderLabApps() {
  const tools = ATTACK_TOOLS.map((tool) => `<article class="library-row attack-tool" id="attack-tool-${esc(tool.id)}">${libTile(tool.name, "tool")}
      <div class="library-copy"><strong>${esc(tool.name)}</strong><small>${esc(tool.description)}</small></div>
      <div class="library-service-controls"><div class="library-actions attack-tool-links">${tool.links.map(([label, href]) =>
        `<a class="btn small" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`).join("")}</div></div></article>`).join("");
  $("#labApps").hidden = false;
  updateMarkup($("#labResourceTargets"), tools);
  const targets = (state.labResources?.resources || []).filter((resource) => TARGET_RESOURCE_IDS.has(resource.id) && resource.registered);
  const section = $("#labTargets");
  if (section) section.hidden = !targets.length;
  const rows = targets.map((resource) => {
    const running = resource.state === "running", stopped = resource.state === "stopped";
    const detail = resource.error || (!state.labResources.actionsEnabled ? "Starting and stopping services is turned off on this server." : "");
    return `<article class="library-row" id="target-card-${esc(resource.id)}">${libTile(resource.name, "tool")}
      <div class="library-copy"><strong>${esc(resource.name)}</strong><small>${esc(resource.description)}</small>
        ${resource.tags.length ? `<small>${resource.tags.map(esc).join(" · ")}</small>` : ""}
        ${detail ? `<small>${esc(detail)}</small>` : ""}</div>
      <div class="library-service-controls"><span class="library-state"><span class="dot ${running ? "running" : stopped ? "stopped" : ""}"></span><span class="target-state">${esc(resource.state)}</span></span>
      <div class="library-actions">${appButtons(resource)}</div></div></article>`;
  }).join("");
  if ($("#labTargetList")) updateMarkup($("#labTargetList"), rows);
}
function appItem(resource) {
  const running = resource.state === "running", stopped = resource.state === "stopped";
  return `<div class="item"><span class="dot ${running ? "running" : stopped ? "stopped" : "attention"}"></span><div class="grow"><strong>${esc(resource.name)}</strong><small>${esc(resource.error || resource.description)}</small></div><div class="item-actions">${appButtons(resource)}</div></div>`;
}
function appButtons(resource) {
  const running = resource.state === "running", stopped = resource.state === "stopped";
  return `<button class="btn small" data-resource-action="start" data-resource-id="${esc(resource.id)}" ${resource.actionsAvailable && stopped ? "" : "disabled"}>Start</button><button class="btn small" data-resource-action="stop" data-resource-id="${esc(resource.id)}" ${resource.actionsAvailable && running ? "" : "disabled"}>Stop</button>${resource.registered && resource.openUrl && running ? `<a class="btn small btn-primary" href="${esc(resource.openUrl)}" target="_blank" rel="noopener noreferrer">Open</a>` : ""}`;
}
/* ---------- Library: shared bits ---------- */
// A small tile with the first letter of what a row is, tinted by family, so lists scan quickly.
function libTile(name, family = "") {
  const text = String(name || "?").trim();
  const kind = family || (/windows|virtio/i.test(text) ? "win" : /ubuntu|debian|kali|linux|rocky|alma|fedora|centos/i.test(text) ? "lin" : "");
  return `<span class="lib-tile ${kind}" aria-hidden="true">${esc((text.match(/[A-Za-z0-9]/) || ["?"])[0].toUpperCase())}</span>`;
}
// Every Library row is one stretched button (the name) that opens a panel, plus a chevron. Real buttons in the row sit above it.
const SHEETS = {};
const CHEVRON = '<svg class="row-chevron" viewBox="0 0 20 20" aria-hidden="true"><path d="m7.5 4.5 5.5 5.5-5.5 5.5"/></svg>';
const rowLink = (text, attrs) => `<button type="button" class="library-name row-link" ${attrs}>${text}</button>`;
const libPill = (tone, text) => `<span class="pill ${tone}">${esc(text)}</span>`;
// The Library's first-run guide: what a template is and the three steps to the first one.
function libraryGuide() {
  const media = (state.storage?.images || []).some((i) => !i.unavailable && i.content === "iso");
  const step = (n, title, text, action, next) => `<div class="lib-step${next ? " next" : ""}"><span class="lib-step-n">${n}</span><strong>${title}</strong><small>${text}</small>${next && action ? action : ""}</div>`;
  if (!state.adapterActive) return `<div class="lib-empty" id="libraryGuide"><div><h3>Connect Proxmox to get started</h3><p>The Library lists what’s in your Proxmox storage. Connect it, then add your first operating system.</p></div><div class="actions"><button class="btn btn-primary" data-goto="settings">Connect Proxmox</button></div></div>`;
  return `<div class="lib-empty" id="libraryGuide"><div><h3>Let’s get your first machine ready</h3><p>A template is a machine you set up once and copy as often as you like. It takes three steps, and you can leave and come back at any time.</p></div>
    <div class="lib-steps">${step(1, "Get an operating system", "Pick Windows or Linux from the catalog. LabOps downloads it for you and checks it.", `<button class="btn btn-primary small" type="button" data-add-media ${gate()}>Add operating system</button>`, !media)}
      ${step(2, "Make it a template", "LabOps creates a machine from it. You finish the install, then save it as a template.", `<button class="btn btn-primary small" type="button" data-new-build ${gate()}>Build a machine</button>`, media)}
      ${step(3, "Deploy copies", "Deploy as many machines as you need from the template.", "", false)}</div>
    <p class="footnote">Already have a template or disk image in Proxmox? <button class="text-link" type="button" data-media-existing>Use what’s already there</button></p></div>`;
}
function renderLibrary() {
  const data = state.library || { entries: [], instances: [] }, registered = registeredTemplateIds();
  const loose = state.templates.filter((t) => !registered.has(t.vmid));
  const media = state.storage?.images || [], apps = state.labResources?.resources || [];
  $("#tabTemplates").textContent = data.entries.filter((e) => !data.entries.some((o) => o.id !== e.id && (o.family || o.id) === (e.family || e.id) && o.createdAt > e.createdAt)).length + loose.length || "";
  $("#librarySection").value = state.libTab;
  $("#tabMedia").textContent = media.filter((i) => !i.unavailable).length || "";
  $("#tabSoftware").textContent = 1 + (state.sophos?.connected ? 1 : 0) + (state.installers?.installers || []).filter((i) => i.configured).length;
  $("#tabSignins").textContent = state.guestProfiles?.length || "";
  $$("[data-lib-tab]").forEach((b) => { const on = b.dataset.libTab === state.libTab; b.classList.toggle("active", on); b.setAttribute("aria-selected", String(on)); b.tabIndex = on ? 0 : -1; });
  $$("[data-lib-pane]").forEach((p) => p.classList.toggle("hidden", p.dataset.libPane !== state.libTab));

  // One list: every Proxmox template is a source you can deploy. The ones saved with a name,
  // version and defaults are library entries and say so; the rest deploy as they are.
  const focusedTemplate = document.activeElement.closest("[data-template-vmid]")?.dataset.templateVmid;
  // Versions of one entry show as its newest version; the entry sheet lists the history.
  const newest = data.entries.filter((e) => !data.entries.some((o) => o.id !== e.id && (o.family || o.id) === (e.family || e.id) && o.createdAt > e.createdAt));
  const saved = newest.map((entry) => {
    const valid = entry.validation.state === "available", d = entry.defaults, made = instancesOf(entry.id);
    const dots = made.slice(0, 8).map((i) => { const vm = vmById(i.vmid); return `<span class="dot ${i.state === "deploying" ? "deploying" : i.state === "failed" ? "failed" : vm ? esc(vm.status) : ""}" title="${esc(i.name)}"></span>`; }).join("");
    const note = valid ? (entry.validation.changedSinceRegistration ? "The source template was renamed or moved since you saved this. Check it before deploying." : "") : "Source template is missing from Proxmox. This entry is kept but can’t be deployed.";
    const status = !valid ? libPill("bad", "Source missing") : entry.validation.changedSinceRegistration ? libPill("warn", "Check source") : libPill("ok", "Ready");
    return [entry.id, `<article class="item library-row rowlink" data-template-vmid="${esc(entry.source.vmid)}" id="library-entry-${esc(entry.id)}">${libTile(entry.name + " " + (entry.validation.observedName || ""))}
      <div class="library-copy"><span class="library-title">${rowLink(esc(entry.name), `data-open-entry="${esc(entry.id)}"`)}${status}<span class="chip">Version ${esc(entry.version)}</span></span>
        <small>${(entry.history || []).length > 1 ? `${entry.history.length} versions · ` : ""}From ${esc(entry.validation.observedName || entry.source.registeredName)}</small>
        <small>${d.cores} CPU, ${mib(d.memory)} memory · ${esc(d.storage)} · ${d.full ? "Full copy" : "Linked copy"}</small>
        ${note ? `<small class="source-note">${note}</small>` : ""}
        ${made.length ? `<small><span class="dots">${dots}</span> ${plural(made.length, "instance")}</small>` : ""}</div>
      <div class="library-actions"><button class="btn small" data-library-deploy="${esc(entry.id)}" ${gate(valid)}>Deploy</button></div>${CHEVRON}</article>`];
  });
  const templatesTab = $('[data-lib-tab="templates"]');
  const tab = templatesTab.getClientRects().length ? templatesTab : $("#librarySection");
  // Nothing at all yet: the first-run guide replaces the empty list and the "Being built" group.
  const firstRun = !loose.length && !state.imageBuilds.length;
  const emptyEntries = !state.adapterActive || firstRun ? libraryGuide() : loose.length ? ""
    : `<div class="lib-empty compact"><p>No templates are ready yet. Finish a machine that’s being built, or start a new one with <strong>New template</strong>.</p></div>`;
  $("#readyTemplatesTitle").hidden = (!state.adapterActive || firstRun) && !data.entries.length;

  renderKeyedRows($("#libraryEntries"), saved, emptyEntries, tab);
  const templates = loose.map((t) => [t.vmid, `<article class="item library-row rowlink" data-template-vmid="${esc(t.vmid)}">${libTile(t.name)}
    <div class="library-copy"><span class="library-title">${rowLink(esc(t.name), `data-open-template="${t.vmid}"`)}${libPill("warn", "Not saved in LabOps")}</span><small>Found in Proxmox (template ${t.vmid} on ${esc(t.node)}) · ${esc(instanceSize(t, true))}</small><small>Give it a name and default sizes so it’s easy to find and deploy.</small></div>
    <div class="library-actions"><button class="btn small btn-quiet" data-credential-kind="templates" data-credential-id="${t.vmid}" data-credential-label="${esc(t.name)}">Sign-in</button>
      <button class="btn small" data-register="${t.vmid}" title="Save it with a name, a version and default sizing">Set up</button>
      <button class="btn small" data-clone="${t.vmid}" ${gate()}>Deploy</button></div>${CHEVRON}</article>`]);
  renderKeyedRows($("#templateList"), templates, "", tab);
  // Registration moves a template from the Proxmox list to the saved entries.
  if (focusedTemplate && document.activeElement === tab)
    $(`[data-template-vmid="${CSS.escape(focusedTemplate)}"] button:not(:disabled)`)?.focus({ preventScroll: true });
  $("#librarySourcePolicy").classList.toggle("hidden", !saved.length && !loose.length);

  renderImageBuilds();
  renderMedia();
  if (state.libTab === "software") renderSoftwareCatalog();
  renderLabApps();
}
/* The built-in package has a fixed source. Registering custom installers stays a separate workflow. */
async function loadSoftwareCatalog() {
  const request = Symbol();
  state.softwareRequest = request;
  try {
    const { packages } = await api("/software");
    if (!Array.isArray(packages)) throw new Error("The server returned an incomplete package list.");
    if (state.softwareRequest === request) state.software = { chrome: packages.find(p => p.id === "google-chrome") };
  } catch (error) {
    if (state.softwareRequest === request) state.software = { error: error.message };
  }
}
const softwareMark = '<span class="software-mark" aria-hidden="true"><i></i></span>';
function catalogProblem() {
  return state.software?.error || (state.software ? "Google Chrome is unavailable in this server’s software catalog." : "Loading software…");
}
function softwareTargetOptions(targets, kind, label) {
  if (!targets.length) return "";
  return `<optgroup label="${label}">${targets.map(v => `<option value="${kind}:${v.vmid}">${esc(v.name)} · ${kind === "vm" ? "VM" : "Image"} ${v.vmid} · ${esc(v.status)}</option>`).join("")}</optgroup>`;
}
function softwareMode() {
  return state.config?.syntheticData ? "Demo inventory is available to explore. Software installation requires a live guest."
    : !state.adapterActive ? "Connect Proxmox to choose a machine or image build."
    : !canMutate() ? "This lab is read-only. Turn on management before installing software." : "";
}
function renderSoftwareCatalog() {
  const root = $("#chromeCatalog"), pkg = state.software?.chrome;
  const waitingForInventory = !state.config || !state.inventory;
  $("#installersCard").hidden = waitingForInventory;
  if (!waitingForInventory) renderInstallers();
  renderLibrarySophos();
  const retry = '<button type="button" class="btn small" data-software-retry>Try again</button>';
  if (state.inventoryError) return updateMarkup(root, empty("Couldn’t refresh software targets", state.inventoryError, '<button type="button" class="btn small" data-software-reload>Try again</button>'));
  if (!state.config || !state.inventory || !state.software)
    return updateMarkup(root, '<p class="software-loading" role="status">Loading software and targets…</p>');
  if (!pkg) return updateMarkup(root, empty("Software catalog", catalogProblem(), state.software ? retry : ""));
  updateMarkup(root, `<div class="library-list"><article class="library-row rowlink">${libTile("Google Chrome", "tool")}
    <div class="library-copy"><span class="library-title">${rowLink(esc(pkg.name), 'data-open-software="chrome"')}${libPill("ok", "Ready")}</span><small>Web browser · ${esc(pkg.platform)}</small></div>${CHEVRON}</article></div>`);
}
// A panel's "Install on a machine": pick one, then continue in that machine's own page where the install runs.
function installPicker(kind, options, disabled, note) {
  return `<div class="sheet-section"><h3>Install on a machine</h3>${note ? `<p class="muted">${esc(note)}</p>` : ""}
    <form id="softwareTargetForm" class="form" data-install-kind="${esc(kind)}"><label>Machine<select id="softwareTarget" required ${disabled ? "disabled" : ""}><option value="">Choose a machine</option>${options}</select></label>
    <div class="actions"><button class="btn btn-primary" ${disabled ? "disabled" : ""}>Continue</button></div></form>
    ${options ? "" : '<p class="footnote">No machines yet. Deploy or build one first.</p>'}</div>`;
}
SHEETS.software = (sheet) => {
  const owner = state.role === "owner", mode = softwareMode();
  if (sheet.pkg === "chrome") {
    const pkg = state.software?.chrome;
    if (!pkg) return null;
    const options = softwareTargetOptions(vms(), "vm", "Machines") + softwareTargetOptions(state.imageBuilds, "image", "Being built");
    return sheetHead(libTile("Google Chrome", "tool"), pkg.name, "Software · built in") +
      `<div class="sheet-status">${libPill("ok", "Ready")}</div><p class="lede">Google’s web browser. LabOps installs it quietly on a Windows machine, or one you’re building, and checks that it’s there afterwards.</p>
      <div class="sheet-section"><dl class="facts"><div><dt>Publisher</dt><dd>${esc(pkg.publisher)}</dd></div><div><dt>Platform</dt><dd>${esc(pkg.platform)}</dd></div><div><dt>Package</dt><dd>Google Enterprise MSI</dd></div></dl></div>` +
      installPicker("chrome", options, !owner || !options, mode);
  }
  const key = String(sheet.pkg || "").replace(/^sophos:/, ""), offer = sophosOffers().find((o) => `${o.platform}-${o.type}` === key);
  if (!offer) return null;
  const products = (offer.supportedProducts || []).map((c) => `<span class="chip">${esc(SOPHOS_PRODUCTS[c] || c)}</span>`).join(" ") || '<span class="muted">Components not listed</span>';
  const options = softwareTargetOptions(vms(), "vm", "Machines");
  return sheetHead(`<span class="lib-tile">S</span>`, offer.label, "Software · from Sophos") +
    `<div class="sheet-status">${libPill("ok", "Offered by your tenant")}</div><p class="lede">The Sophos installer for a ${esc(offer.label)}, fetched from your tenant. LabOps runs it inside the machine and enrolls it in ${esc(state.sophos?.tenant?.name || "your tenant")}.</p>
    <div class="sheet-section"><h3>Installs</h3><div class="chips">${products}</div></div>` +
    installPicker(`sophos`, options, !owner || !options, "Installing and checking protection happens on the machine’s Protection tab.");
};
function openInstallOnMachine(event) {
  const form = event.target.closest("#softwareTargetForm");
  if (!form) return;
  event.preventDefault();
  if (state.role !== "owner") return;
  const [kind, value] = $("#softwareTarget").value.split(":"), id = Number(value);
  if (form.dataset.installKind === "sophos") {
    if (kind !== "vm" || !vmById(id)) return;
    closeSheet(); return go(`lab/vm/${id}/protection`);
  }
  if (kind === "vm" ? !vmById(id) : kind !== "image" || !state.imageBuilds.some((b) => b.vmid === id)) return;
  closeSheet();
  history.replaceState(history.state, "", `#/library/software/${kind}/${id}`);
  go(kind === "vm" ? `lab/vm/${id}/guest/software` : `library/builds/${id}/software`);
}
function softwareContext() {
  const sheet = state.sheet;
  if (!sheet || (sheet.type !== "build" && !(sheet.type === "instance" && sheet.tab === "guest"))) return null;
  const image = sheet.type === "build";
  const v = image ? state.imageBuilds.find(b => b.vmid === sheet.id) : vmById(sheet.id);
  if (!v) return null;
  const last = unresolvedChromeFor(image, v.vmid) || state.tasks.find(t => t.operation === "software-chrome" && t.targetType === (image ? "image" : "vm")
    && t.vmid === v.vmid && t.targetName === v.name && t.targetNode === v.node);
  const check = conclusiveChromeCheck(last);
  const chromeInstalled = check ? check.status === "present" :
    last?.state === "complete" && ["installed", "already-installed"].includes(last.outcome);
  return { sheet, image, v, setup: image ? sheet.userSetup : state.guestSetup[v.vmid], last, check, chromeInstalled };
}
const CONFIRM_SOFTWARE_OS = "Confirm that this guest runs Windows before reviewing the installation.";
function unresolvedChromeFor(image, id) {
  return state.tasks.find(t => t.operation === "software-chrome" && t.targetType === (image ? "image" : "vm") &&
    t.vmid === id && needsAttention(t) && !(t.chromeObservation?.historical && t.chromeObservation.status === "different-machine"));
}
function chromeCheckButton(t) {
  return t?.operation === "software-chrome" && t.state === "manual-reconciliation" && state.role === "owner"
    ? `<button class="btn small" type="button" data-inspect-chrome="${esc(t.id)}">${conclusiveChromeCheck(t) ? "Check again" : "Check current guest"}</button>` : "";
}
function chromeSoftwareRoute(t) {
  if (state.role !== "owner" || conclusiveChromeCheck(t)?.status !== "absent" || state.inventoryError) return "";
  const latest = state.tasks.find(row => row.operation === "software-chrome" && row.targetType === t.targetType && row.vmid === t.vmid);
  if (latest !== t) return "";
  if (!["vm", "image"].includes(t.targetType)) return "";
  const image = t.targetType === "image";
  const target = image ? state.imageBuilds.find(b => b.vmid === t.vmid) : vmById(t.vmid);
  if (!target || (t.targetName && t.targetName !== target.name) || (t.targetNode && t.targetNode !== target.node)) return "";
  return image ? `library/builds/${target.vmid}/software` : `lab/vm/${target.vmid}/guest/software`;
}
function chromeCheckTime(check) {
  const time = accountTime(check.at);
  return `System-wide check${time ? " · " + time : ""}`;
}
function softwareBlocker({ sheet, image, v, setup, chromeInstalled }) {
  if (chromeInstalled) return "Chrome has already been verified on this guest.";
  if (state.inventoryError) return "Refresh the inventory before reviewing an installation.";
  if (!state.software?.chrome) return catalogProblem();
  if (state.role !== "owner") return "An owner can install software.";
  if (state.config?.syntheticData) return "The demo has no live guest to install software on.";
  if (!canMutate()) return "This lab is read-only. Turn on management to install software.";
  if (v.status !== "running") return `Start this ${image ? "image build" : "VM"} to install software.`;
  if (image && !v.softwareAvailable) return "Software installation requires a dedicated image build covered by guest management.";
  if (sheet.setupError || setup?.error) return sheet.setupError || setup.error;
  if (!setup) return "Checking the guest connection…";
  if (setup.authorization?.state !== "authorized") return "Guest management must cover this target before installing software.";
  if (setup.os?.value === "linux") return "This is a Linux guest. This package requires Windows x64.";
  if (setup.os?.value !== "windows" || !["proxmox", "guest-agent", "chosen"].includes(setup.os?.source)) return CONFIRM_SOFTWARE_OS;
  if (unresolvedChromeFor(image, v.vmid)) return "Check the current guest before reviewing another Chrome installation.";
  if (activeTaskFor(v.vmid)) return "Another operation is in progress on this target. Check Activity for its result.";
  if (!setup.ready || !setup.softwareAvailable
      || ["failed", "certificate-changed", "certificate-unconfirmed"].includes(setup.lastCheck?.connection?.state)
      || ["rejected", "unreachable", "unknown"].includes(setup.lastCheck?.signIn?.state)) {
    return image ? "Complete the image management connection to install Chrome." : "Complete the Guest setup connection checks to install Chrome.";
  }
  return "";
}
/* Detection Pack row in a VM's Software list: version chip + Install / Update, owner only. */
const detectPackCache = new Map(); // vmid -> view
const detectPackPolling = new Set();
function detectPackChip(view) {
  const state = view.packBusy ? "busy" : view.packState;
  const label = view.packBusy ? (view.packBusy === "install" ? "Installing…" : "Checking…") : (view.packLabel || "Not checked");
  const tone = state === "installed" ? "ok" : state === "outdated" || state === "missing" ? "attention" : "";
  return `<span class="chip ${tone}" data-detect-pack-chip="${esc(state)}">${esc(label)}</span>`;
}
function detectPackRow(v, osName) {
  const view = detectPackCache.get(v.vmid);
  const linux = osName === "linux" || Boolean(view && view.os === "linux");
  const owner = state.role === "owner", running = v.status === "running";
  const name = `<div class="software-mini"><div><strong>Detection Pack ${helpButton("detectPackVm" + v.vmid, "About the Detection Pack", "Benign Sophos detection scenarios that Simulations runs on this Windows VM. LabOps copies the pack bundled with this version.")}</strong><small>Windows · For Simulations</small></div></div>`;
  if (linux) return `<div class="soft-row" data-detect-pack-row="${v.vmid}">${name}<span class="chip" title="The Detection Pack runs on Windows only.">Windows only</span></div>`;
  if (!view) { loadDetectPack(v.vmid); return `<div class="soft-row" data-detect-pack-row="${v.vmid}">${name}<span class="chip">Checking…</span></div>`; }
  const needs = ["missing", "outdated", "unknown"].includes(view.packState) && !view.packBusy;
  const label = view.packState === "outdated" ? "Update" : view.packState === "installed" ? "" : "Install";
  const why = !owner ? "Only an owner can install the Detection Pack" : !running ? "Start the machine before installing the Detection Pack" : "";
  const action = label ? `<button type="button" class="btn small" data-detect-pack-install="${v.vmid}" ${why || view.packBusy ? "disabled" : ""} ${why ? `title="${esc(why)}"` : ""}>${label}</button>` : "";
  const recheck = `<button type="button" class="btn small btn-quiet" data-detect-pack-probe="${v.vmid}" ${!owner || !running || view.packBusy ? "disabled" : ""} title="Check which Detection Pack version is on this VM">Check</button>`;
  return `<div class="soft-row" data-detect-pack-row="${v.vmid}">${name}<div class="soft-row-actions">${detectPackChip(view)}${action}${recheck}</div></div>`;
}
async function loadDetectPack(vmid, { probe = false } = {}) {
  if (detectPackPolling.has(vmid)) return;
  detectPackPolling.add(vmid);
  try {
    const view = await api(`/sophos/simulations/detect-pack/vms/${vmid}`);
    detectPackCache.set(vmid, view);
    renderSheet();
    if (probe && view.os !== "linux" && view.running && state.role === "owner") {
      await api("/sophos/simulations/detect-pack/probe", { method: "POST", body: JSON.stringify({ targets: [vmid] }) });
      pollDetectPack(vmid);
    } else if (view.packBusy) pollDetectPack(vmid);
  } catch (e) {
    detectPackCache.set(vmid, { packState: "unknown", packLabel: "Not checked", packReason: e.message });
    renderSheet();
  } finally { detectPackPolling.delete(vmid); }
}
async function installDetectPackOnVm(vmid) {
  const view = detectPackCache.get(vmid) || {};
  detectPackCache.set(vmid, { ...view, packBusy: "install" });
  renderSheet();
  try { await api("/sophos/simulations/detect-pack/install", { method: "POST", body: JSON.stringify({ targets: [vmid] }) }); pollDetectPack(vmid); }
  catch (e) { detectPackCache.set(vmid, { ...view, packBusy: null, packReason: e.message }); renderSheet(); notice(e.message); }
}
async function probeDetectPackOnVm(vmid) {
  const view = detectPackCache.get(vmid) || {};
  detectPackCache.set(vmid, { ...view, packBusy: "probe" });
  renderSheet();
  try { await api("/sophos/simulations/detect-pack/probe", { method: "POST", body: JSON.stringify({ targets: [vmid] }) }); pollDetectPack(vmid); }
  catch (e) { detectPackCache.set(vmid, { ...view, packBusy: null }); renderSheet(); notice(e.message); }
}
function pollDetectPack(vmid) {
  const started = Date.now();
  const tick = async () => {
    try {
      const view = await api(`/sophos/simulations/detect-pack/vms/${vmid}`);
      detectPackCache.set(vmid, view);
      renderSheet();
      if (view.packBusy && Date.now() - started < 15 * 60 * 1000) setTimeout(tick, 2500);
    } catch { /* leave the last saved state */ }
  };
  setTimeout(tick, 2000);
}
function targetSoftwareSection() {
  const ctx = softwareContext();
  if (!ctx || state.role !== "owner") return "";
  const { image, v, last, check, chromeInstalled } = ctx, blocked = softwareBlocker(ctx);
  const pkg = state.software?.chrome;
  const lines = check ? [] : [...new Set([...(last?.progress?.lines || []), last?.recoveryNote].filter(Boolean))];
  const result = last ? `<div class="software-last" role="status"><div><small>${check ? chromeCheckTime(check) : "Last installation request " + accountTime(last.createdAt)}</small>
    <strong>${esc(taskResult(last).friendly)}</strong>${lines.map(line => `<p>${esc(line)}</p>`).join("")}</div>
    ${chromeCheckButton(last)}<button type="button" class="text-link" data-software-activity="${esc(last.id)}">View in Activity</button></div>` : "";
  const confirmOs = blocked === CONFIRM_SOFTWARE_OS ? `<button class="btn small" type="button" data-guest-os="windows" data-vmid="${v.vmid}">Confirm Windows</button>` : "";
  const installAction = blocked ? `<p class="software-mode">${esc(blocked)}</p>${confirmOs}` : '<button type="button" class="btn" data-review-software>Review installation</button>';
  const chrome = pkg ? `<div class="software-mini">${softwareMark}<div><strong>${esc(pkg.name)}</strong><small>${esc(pkg.platform)} · Built-in package</small></div></div>` : "";
  if (!image) {
    const osName = state.guestSetup[v.vmid]?.os?.value, running = v.status === "running";
    const mine = (state.installers?.items || []).filter((item) => item.os === "any" || item.os === osName);
    const rows = [chrome && osName !== "linux" ? `<div class="soft-row">${chrome}${chromeInstalled ? '<span class="chip ok">Installed</span>' : blocked ? "" : '<button type="button" class="btn small" data-review-software>Install…</button>'}</div>` : "",
      detectPackRow(v, osName),
      ...mine.map((item) => `<div class="soft-row"><div class="software-mini"><div><strong>${esc(item.name)}</strong><small>${esc({ windows: "Windows", linux: "Linux", any: "Any system" }[item.os] || item.os)} · Your installer</small></div></div><button type="button" class="btn small" data-install-on="${esc(item.id)}" data-vmid="${v.vmid}" ${running && state.role === "owner" ? "" : "disabled"}>Install…</button></div>`)].join("");
    return `<section class="sheet-section manage-section software-section" id="targetSoftware" tabindex="-1" aria-labelledby="targetSoftwareTitle"><div class="section-head"><h3 id="targetSoftwareTitle">Software</h3><p>Install on this machine. LabOps downloads each one inside it and checks its checksum first.</p></div>
      ${blocked ? `<p class="software-mode">${esc(blocked)}</p>${confirmOs}` : ""}
      <div class="soft-rows">${rows}</div>
      <p class="soft-foot">${mine.length ? "" : "No installers of your own yet. "}<button class="text-link" type="button" data-add-installer>Add an installer</button> to run any file on any machine.</p>
      ${result}</section>`;
  }
  return `<section class="sheet-section software-section" id="targetSoftware" tabindex="-1" aria-labelledby="targetSoftwareTitle"><h3 id="targetSoftwareTitle">Software</h3>
    <p class="software-target-name">${esc(v.name)} · Image ${v.vmid}</p>
    ${chrome}
    ${image && pkg && !chromeInstalled ? "<p>Future clones made from this image will include Chrome after installation.</p>" : ""}
    ${chromeInstalled ? "" : installAction}
    ${result}</section>`;
}
function softwareReviewContext(ctx) {
  const { v, setup } = ctx;
  return JSON.stringify([v.vmid, v.node, v.name, setup.os, setup.address?.value, setup.trust, setup.signIn?.updatedAt]);
}
function reviewChrome() {
  const ctx = softwareContext();
  if (!ctx || softwareBlocker(ctx)) return;
  const { sheet, image, v } = ctx, id = v.vmid, kind = image ? "Image" : "VM";
  const phrase = `INSTALL CHROME ON ${kind.toUpperCase()} ${id}`, reviewed = softwareReviewContext(ctx);
  let sent = false;
  showAction({
    title: "Install Google Chrome?", kicker: "Software installation", phrase, typed: true, danger: false,
    confirmLabel: "Install Chrome", working: "Submitting installation…",
    body: `<dl class="facts"><div><dt>Target</dt><dd><strong>${esc(v.name)}</strong> · ${kind} ${id} on ${esc(v.node)}</dd></div>
      <div><dt>Package</dt><dd>Google Chrome Enterprise MSI · Windows x64</dd></div></dl>
      <p>The guest checks for Chrome first. If installation is needed, it downloads Google’s signed installer and verifies the installed version.</p>
      ${image ? "<p class=\"hint\">Future clones made from this image will include Chrome after installation.</p>" : ""}`,
    submit: async confirmation => {
      const current = softwareContext();
      if (sent) throw new Error("Close this review and check Activity before submitting another request.");
      if (!current || current.sheet !== sheet || softwareBlocker(current) || softwareReviewContext(current) !== reviewed)
        throw new Error("The target or its readiness changed. Close this review and check the target again.");
      sent = true;
      const { task } = await api(`/${image ? "image-builds" : "vms"}/${id}/software/google-chrome`, { method: "POST", body: JSON.stringify({ confirmation }) });
      if (!task?.id) throw new Error("The server did not return a task. Check Activity before trying again.");
      state.tasks = [task, ...state.tasks.filter(t => t.id !== task.id)];
      renderSheet();
    },
    successMessage: "Chrome installation submitted. Follow the result in Activity.",
  });
}
function reviewChromeCheck(taskId) {
  const t = state.tasks.find(row => row.id === taskId);
  if (!t || !chromeCheckButton(t)) return;
  const image = t.targetType === "image", target = image ? state.imageBuilds.find(b => b.vmid === t.vmid) : vmById(t.vmid);
  const subject = `${image ? "Image" : "VM"} ${t.vmid}`;
  let note;
  showAction({
    title: "Check Chrome on the current guest?", kicker: "Installation recovery", danger: false, phrase: "",
    confirmLabel: "Check guest", working: "Checking Chrome…",
    body: `<p><strong>${esc(target?.name || subject)}</strong> · ${esc(subject)}</p>
      <p>Checks system-wide Chrome and Windows Installer activity.</p>
      ${t.originalIdentityRecorded ? "" : "<p>The original install has no saved machine identity. This check applies to the current guest.</p>"}`,
    submit: async () => {
      const { task } = await api(`/${image ? "image-builds" : "vms"}/${t.vmid}/software/google-chrome/inspect`,
        { method: "POST", body: JSON.stringify({ taskId }) });
      if (!task?.chromeObservation) throw new Error("No inspection receipt was returned. Refresh Activity and check the guest again.");
      note = conclusiveChromeCheck(task) ? taskResult(task).friendly : "Guest check recorded. See the result for details.";
      state.tasks = state.tasks.map(row => row.id === task.id ? task : row);
    },
    successMessage: () => note,
  });
}
function focusActivityTask(id) {
  const task = $(`#taskList [data-task-id="${CSS.escape(id)}"]`);
  $("#taskRouteStatus").textContent = task ? "" : "This task is unavailable in the current Activity list.";
  if (!task) return;
  const log = task.querySelector("details");
  if (log) log.open = true;
  task.tabIndex = -1;
  task.focus({ preventScroll: true });
  task.scrollIntoView({ block: "center" });
}

const TEMPLATE_PREP_OPTIONS = [
  ["endpoint-provider", "Install endpoint provider", "Managed profile only; fixed HTTPS artifact and SHA-256 binding required."],
  ["rdp", "Enable RDP", "Enables remote desktop without changing firewall policy."],
  ["firewall", "Disable Windows Firewall", "Security impact; all profiles are disabled."],
  ["defender", "Disable Windows Defender", "Security impact; protection settings are weakened."],
  ["windows-update", "Disable Windows Update", "Stops and disables update services."],
  ["lsass", "Disable LSASS protection", "Security impact; RunAsPPL is disabled."],
  ["credential-guard", "Disable Credential Guard", "Security impact; virtualization-based credential protection is disabled."],
  ["smb-signing", "Disable SMB signing", "Security impact; client and server signing requirements are disabled."],
  ["uac", "Disable UAC", "Security impact; EnableLUA is set to disabled."],
];
const PREP_HIGH_IMPACT = ["firewall", "defender", "lsass", "credential-guard", "smb-signing", "uac"];
function latestPreparation(id) {
  return state.tasks.find(task => task.operation === "template-preparation" && task.vmid === id) || null;
}
function buildProgress(v) {
  const prep = latestPreparation(v.vmid), prepReady = prep?.state === "complete" && prep.outcome === "runner-ok";
  const prepBusy = prep && isActive(prep), prepStuck = prep && !prepBusy && !prepReady;
  const creatingUser = state.tasks.some(t => t.vmid === v.vmid && t.operation === "image-local-user" && isActive(t));
  const canFinalize = v.status === "stopped" && !creatingUser && (!prep || prepReady);
  return { prep, prepReady, prepBusy, prepStuck, canFinalize };
}
function buildSteps(v) {
  // LabOps can't see inside the guest, so the install step is only marked done once a preparation has run against it.
  const p = buildProgress(v), installed = Boolean(p.prep);
  const cls = (done, now, stuck) => (stuck ? "stuck" : done ? "done" : now ? "now" : "");
  return `<ol class="steps"><li class="done"><b>1</b>Build VM created</li><li class="${cls(installed, !installed)}"><b>2</b>Install the OS in its console</li><li class="${cls(p.prepReady, p.prepBusy, p.prepStuck)}"><b>3</b>${p.prepStuck ? "Preparation needs a check" : p.prepBusy ? "Preparing…" : "Prepare (optional)"}</li><li class="${cls(false, p.prepReady && p.canFinalize)}"><b>4</b>Make template</li></ol>`;
}
function renderImageBuilds() {
  const root = $("#imageBuildList"), rows = state.imageBuilds;
  $("#buildsPanel").hidden = !rows.length;
  if (!rows.length) return updateMarkup(root, "");
  updateMarkup(root, `<div class="library-list">${rows.map((v) => {
    const p = buildProgress(v);
    let progress = "Install the operating system in the machine’s console.", stage = 2;
    if (p.canFinalize) { progress = "Ready to make a template."; stage = 4; }
    else if (p.prepBusy) { progress = "Preparing the machine for copying…"; stage = 3; }
    else if (p.prepStuck) progress = "Preparation needs a check.";
    else if (p.prepReady) { progress = p.canFinalize ? "Ready to make a template." : "Preparation complete."; stage = 4; }
    const steps = ["Create machine", "Install the operating system", "Prepare for copying", "Make template"].map((label, i) =>
      `<span class="${i + 1 < stage ? "done" : i + 1 === stage ? "now" : ""}">${i + 1 < stage ? "✓" : i + 1 === stage ? "●" : "○"} ${label}</span>`).join("");
    const pill = p.prepStuck ? libPill("warn", "Needs a check") : p.canFinalize ? libPill("ok", "Ready to finish") : libPill("busy", `Step ${stage} of 4`);
    return `<article class="library-row rowlink" id="build-${v.vmid}">${libTile(v.name)}<div class="library-copy"><span class="library-title">${rowLink(esc(v.name), `data-open-build="${v.vmid}"`)}${pill}</span>
      <small>Machine ${v.vmid} on ${esc(v.node)} · ${esc(v.status)} · ${esc(instanceSize(v, true))}</small><small>${progress}</small></div>
      <div class="library-actions"><button class="btn small" data-open-build="${v.vmid}">Prepare</button>
      <button class="btn small" data-finalize="${v.vmid}" data-preparation-task="${p.prepReady ? p.prep.id : ""}" ${gate(p.canFinalize)}>Make template</button></div>${CHEVRON}
      <div class="lib-progress"><div class="lib-steps-line">${steps}</div><div class="lib-bar"><i style="width:${Math.round((stage - .5) / 4 * 100)}%"></i></div></div></article>`;
  }).join("")}</div>`);
}
// Recognize specific filename conventions. An unrecognized ISO may still be a bootable image.
function describeMedia(image) {
  const file = String(image.volid).split("/").pop();
  const describe = (group, title, variant = "") => ({ group, title, variant, file });
  if (image.content === "import") return describe("disks", file, (file.split(".").pop() || "").toUpperCase());
  if (image.content !== "iso") return describe("containers", file);
  const ubuntu = /^ubuntu-(\d{2}\.\d{2}(?:\.\d+)*)-(live-server|desktop)-(amd64|arm64)\.iso$/i.exec(file);
  if (ubuntu) return describe("os", `Ubuntu ${ubuntu[1]} ${ubuntu[2] === "desktop" ? "Desktop" : "Server"}`, ubuntu[3]);
  // Microsoft evaluation media, as the evaluation center names it.
  const evaluation = [[/SERVER_EVAL_x64FRE/i, /^17763\./, "Windows Server 2019"], [/SERVER_EVAL_x64FRE/i, null, "Windows Server 2022"],
    [/^Windows_Server_2016_Datacenter_EVAL/i, null, "Windows Server 2016"], [/CLIENT_LTSC_EVAL/i, null, "Windows 11 Enterprise LTSC 2024"],
    [/CLIENTENTERPRISEEVAL/i, /^19045\./, "Windows 10 Enterprise 22H2"], [/CLIENTENTERPRISEEVAL/i, null, "Windows 11 Enterprise"]]
    .find(([pattern, build]) => pattern.test(file) && (!build || build.test(file)));
  if (evaluation) return describe("os", evaluation[2], "Evaluation");
  const windows = /^([a-z]{2}-[a-z]{2})_windows_(10|11)_(business|consumer)_editions_version_(\d{2}h[12])_(x64|x86|arm64)_dvd_[a-f0-9]+\.iso$/i.exec(file);
  if (windows) {
    const [, language, release, edition, version, arch] = windows;
    const locale = language.slice(0, 2).toLowerCase() + "-" + language.slice(3).toUpperCase();
    return describe("os", `Windows ${release} ${edition.toLowerCase() === "business" ? "Business" : "Consumer"} Editions`,
      `${version.toUpperCase()} · ${arch.toLowerCase()} · ${locale}`);
  }
  const kali = /^kali-linux-(\d{4}\.\d+[a-z]?)-installer-(amd64|arm64|i386)\.iso$/i.exec(file);
  if (kali) return describe("os", `Kali Linux ${kali[1]}`, kali[2]);
  const drivers = /^virtio(?:-win|-drivers)?(?:-(\d+(?:\.\d+)+))?\.iso$/i.exec(file);
  if (drivers) return describe("support", "Windows VirtIO drivers", drivers[1] || "");
  if (/^autounattend\.iso$/i.test(file)) return describe("support", "Windows unattended setup");
  const seed = /^sophos-ndr-(\d+)-seed\.iso$/i.exec(file);
  if (seed) return describe("support", `Sophos NDR seed ${seed[1]}`);
  return describe("other", file);
}
// What each file is for, in one line. Helper disks are explained, not just listed.
function mediaPurpose(d) {
  const f = d.file;
  if (/^virtio/i.test(f)) return "Drivers that let Windows see its virtual disk and network card. LabOps attaches this as a second CD drive when you build a Windows machine.";
  if (/^autounattend\.iso$/i.test(f)) return "An answer file for Windows setup. When it’s attached to a machine as an extra CD drive, Windows installs without asking questions.";
  if (/^sophos-ndr-/i.test(f)) return "A small disk of settings for a Sophos NDR sensor. Attached to the sensor as an extra CD drive, it’s read the first time the sensor starts.";
  return ({ os: `The installer for ${d.title}. Build a machine from it, finish the install, then save the machine as a template.`,
    other: "An installer file LabOps doesn’t recognize. You can still build a machine from it.",
    disks: "A ready-made disk. LabOps imports it into a new machine that you can turn into a template.",
    support: "A helper disk that goes with a machine as an extra CD drive.",
    containers: "A container template for Proxmox containers. LabOps lists it; containers are managed in Proxmox." })[d.group];
}
const mediaKey = (d) => d.group === "support" ? `support|${d.title}` : `${d.group}|${d.title}|${d.variant}`;
const mediaVersion = (d) => { const m = /(\d+(?:\.\d+)+)/.exec(d.variant || d.file); return m ? m[1].split(".").map(Number) : null; };
function newerMedia(a, b) {
  const va = mediaVersion(a.d), vb = mediaVersion(b.d);
  if (va && !vb) return -1;
  if (vb && !va) return 1;
  if (va && vb) for (let i = 0; i < Math.max(va.length, vb.length); i++) if ((va[i] || 0) !== (vb[i] || 0)) return (vb[i] || 0) - (va[i] || 0);
  return (b.image.size || 0) - (a.image.size || 0);
}
// Files that are the same thing (several copies of the VirtIO drivers) become one row; the copies live in its panel.
function mediaGroups() {
  const map = new Map();
  for (const image of state.storage?.images || []) {
    if (image.unavailable) continue;
    const d = describeMedia(image), key = mediaKey(d);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push({ image, d });
  }
  for (const copies of map.values()) copies.sort(newerMedia);
  return map;
}
function renderMedia() {
  const groups = { os: [], support: [], other: [], disks: [], containers: [] }, errors = [];
  for (const image of state.storage?.images || [])
    if (image.unavailable) errors.push(`<p class="error-text">${esc(image.storage)} content unavailable: ${esc(image.error)}</p>`);
  for (const copies of mediaGroups().values()) {
    const { image, d } = copies[0], { group, file, title, variant } = d;
    const location = [image.storage, image.node].filter(Boolean).map(esc).join(" · ");
    const build = group === "os" || group === "other", disk = group === "disks";
    const dup = copies.length > 1 ? `<span class="chip" title="The other copies are in this file’s panel">${copies.length} copies</span>` : "";
    groups[group].push(`<article class="library-row media-row rowlink">${libTile(title)}
      <div class="library-copy"><span class="library-title">${rowLink(`${esc(title)}${variant ? ` <span class="media-variant">${esc(variant)}</span>` : ""}`, `data-open-media="${esc(image.volid)}" data-media-node="${esc(image.node || "")}"`)}${libPill("ok", "Ready")}${dup}</span>
        ${file === title ? "" : `<small class="media-filename">${esc(file).replaceAll("_", "_<wbr>")}</small>`}</div>
      <div class="media-location"><span>${bytes(image.size)}</span><small>${location}</small></div>
      ${build ? `<div class="library-actions"><button class="btn small" data-new-build-iso="${esc(image.volid)}" data-media-node="${esc(image.node || "")}" ${gate()}>Build a machine</button></div>` : ""}
      ${disk ? `<div class="library-actions"><button class="btn small" data-disk-build="${esc(image.volid)}" data-media-node="${esc(image.node || "")}" ${gate()}>Build a machine</button></div>` : ""}
      ${CHEVRON}</article>`);
  }
  const titles = { os: "Ready to use", support: "Drivers and setup files", other: "Other installer files", disks: "Ready-made disks", containers: "Container templates" };
  const sections = Object.entries(groups).filter(([, rows]) => rows.length).map(([group, rows]) =>
    `<section class="lib-group"><h3>${titles[group]}</h3><div class="library-list">${rows.join("")}</div></section>`);
  updateMarkup($("#mediaHint"), mediaPermissionHint());
  renderMediaDownloads();
  updateMarkup($("#imageList"), sections.join("") + errors.join("") ||
    (!state.adapterActive ? `<div class="lib-empty"><div><h3>Connect Proxmox to see your operating systems</h3><p>Installer files are read from your Proxmox storage.</p></div><div class="actions"><button class="btn btn-primary" data-goto="settings">Connect Proxmox</button></div></div>`
      : `<div class="lib-empty"><div><h3>No operating systems yet</h3><p>Every machine starts from one. Pick Windows or Linux from the catalog and LabOps downloads it into Proxmox and checks it.</p></div><div class="actions"><button class="btn btn-primary" type="button" data-add-media ${gate()}>Choose from the catalog</button><button class="btn" type="button" data-media-url>Use a web address</button></div></div>`));
}
// Who attaches a file, read from Proxmox when a file's panel opens (it can't be known from the file list).
async function loadMediaUsage() {
  try { state.mediaUsage = await api("/media/usage"); }
  catch (error) { state.mediaUsage = { error: error.message, usage: {}, unreadable: [] }; }
  refreshSheet();
}
const usageKind = (u) => u.template ? "Template" : state.imageBuilds.some((b) => b.vmid === u.vmid) ? "Build" : "Machine";
function mediaUsers(volid) {
  const usage = state.mediaUsage;
  if (!usage) return null;
  return usage.usage[volid] || [];
}
// Why a file can't be deleted right now, or "" when it can.
function mediaBlock(image, d) {
  if (d.group === "containers") return "Container templates are removed in Proxmox.";
  const users = mediaUsers(image.volid), usage = state.mediaUsage;
  if (!users) return "Checking whether anything uses it…";
  if (usage.error) return "LabOps couldn’t check what uses it, so it won’t delete it.";
  if (usage.unreadable?.length) return `LabOps couldn’t read machine ${usage.unreadable[0]} to check, so it won’t delete anything yet.`;
  if (users.length) return `In use by ${users.map((u) => u.name).join(", ")}. Detach it there first.`;
  return "";
}
function mediaDeleteBlock(image, d, key) {
  const block = mediaBlock(image, d), asking = state.sheet.confirm === image.volid + "@" + image.node;
  const id = `${image.volid}@${image.node}`;
  if (asking) return `<div class="confirm-box" role="group" aria-label="Confirm delete">
      <p><strong>Delete ${esc(d.file)}?</strong> Proxmox removes it from ${esc(image.storage)} on ${esc(image.node)}. This can’t be undone. Machines aren’t touched.</p>
      ${state.sheet.deleteError ? `<p class="form-error" role="alert">${esc(state.sheet.deleteError)}</p>` : ""}
      <div class="actions"><button type="button" class="btn btn-danger" data-media-delete="${esc(id)}" ${gate()}>Delete file</button><button type="button" class="btn btn-quiet" data-media-delete-cancel>Keep it</button></div></div>`;
  return `<div class="actions"><button type="button" class="btn btn-danger-quiet" data-media-delete-ask="${esc(id)}" ${block ? `disabled title="${esc(block)}"` : gate()}>Delete file…</button></div>
    ${block ? `<p class="footnote" data-delete-blocked>${esc(block)}</p>` : ""}`;
}
SHEETS.media = (sheet) => {
  const all = mediaGroups(), image = (state.storage?.images || []).find((i) => i.volid === sheet.volid && i.node === sheet.node && !i.unavailable);
  if (!image) return null;
  const d = describeMedia(image), group = all.get(mediaKey(d)) || [], others = group.filter((c) => !(c.image.volid === image.volid && c.image.node === image.node));
  const users = mediaUsers(image.volid), location = `${image.storage} on ${image.node}`;
  const kind = { os: "Operating systems", other: "Operating systems", disks: "Operating systems", support: "Operating systems · helper disk", containers: "Operating systems · container template" }[d.group];
  const usedBy = users === null ? '<p class="muted">Checking Proxmox…</p>' : state.mediaUsage.error ? `<p class="hint warn">${esc(state.mediaUsage.error)}</p>`
    : users.length ? `<div class="rows">${users.map((u) => `<div class="row"><div class="grow"><strong>${esc(u.name)}</strong> <span class="id">${u.vmid}</span></div><span class="chip">${usageKind(u)}</span></div>`).join("")}</div>`
    : `<p class="muted">Nothing uses this file right now.</p>`;
  const otherRows = others.map(({ image: o, d: od }) => {
    const ou = mediaUsers(o.volid), blocked = mediaBlock(o, od);
    return `<div class="copy-row"><div class="grow"><strong>${esc(od.file)}</strong><small>${bytes(o.size)} · ${esc(o.storage)} on ${esc(o.node)} · ${ou === null ? "checking…" : ou.length ? `used by ${esc(ou.map((u) => u.name).join(", "))}` : "not used"}</small></div>
      <div class="copy-actions"><button type="button" class="btn small btn-quiet" data-open-media="${esc(o.volid)}" data-media-node="${esc(o.node)}">Details</button>
        <button type="button" class="btn small btn-danger-quiet" data-media-delete-open="${esc(o.volid)}@${esc(o.node)}" ${blocked ? `disabled title="${esc(blocked)}"` : gate()}>Delete…</button></div></div>`;
  }).join("");
  return sheetHead(libTile(d.title), `${d.title}${d.variant ? ` ${d.variant}` : ""}`, kind) +
    `<div class="sheet-status">${libPill("ok", "Ready")}</div><p class="lede">${esc(mediaPurpose(d))}</p>` + readOnlyHint() +
    ((d.group === "os" || d.group === "other") ? `<div class="actions"><button class="btn btn-primary" data-new-build-iso="${esc(image.volid)}" data-media-node="${esc(image.node)}" ${gate()}>Build a machine</button></div>` : "") +
    (d.group === "disks" ? `<div class="actions"><button class="btn btn-primary" data-disk-build="${esc(image.volid)}" data-media-node="${esc(image.node)}" ${gate()}>Build a machine</button></div>` : "") +
    `<div class="sheet-section"><dl class="facts">
      <div><dt>File name</dt><dd><code>${esc(d.file)}</code></dd></div><div><dt>Size</dt><dd>${bytes(image.size)}</dd></div>
      <div><dt>Location</dt><dd>${esc(location)}</dd></div></dl></div>
    ${d.group === "containers" ? "" : `<div class="sheet-section"><h3>Used by</h3>${usedBy}</div>`}
    ${others.length ? `<div class="sheet-section"><h3>Other copies <span class="chip">${others.length}</span></h3>
      <p class="muted">These are the same kind of file. Open one to see what uses it, then delete the older or unused copy.</p><div class="copy-list">${otherRows}</div></div>` : ""}
    <div class="sheet-section"><h3>Delete</h3>${mediaDeleteBlock(image, d)}</div>`;
};
SHEETS.looseTemplate = (sheet) => {
  const t = state.templates.find((x) => x.vmid === sheet.id);
  if (!t) return null;
  return sheetHead(hex("template", "warn"), t.name, "Machine template") +
    `<div class="sheet-status">${libPill("warn", "Not saved in LabOps")}</div>
    <p class="lede">A template LabOps found in Proxmox. You can deploy copies of it right now. Set it up to give it a name, a version and default sizes that LabOps remembers.</p>` + readOnlyHint() +
    `<div class="actions"><button class="btn btn-primary" data-clone="${t.vmid}" ${gate()}>Deploy</button><button class="btn" data-register="${t.vmid}" ${gate()}>Set up</button></div>
    <div class="sheet-section"><dl class="facts"><div><dt>In Proxmox</dt><dd>Template <span class="id">${t.vmid}</span> on ${esc(t.node)}</dd></div>
      <div><dt>Size</dt><dd>${esc(instanceSize(t, true))}</dd></div>${credentialRow("templates", t.vmid, t.name)}</dl></div>
    <p class="footnote">The template stays in Proxmox. LabOps never deletes it.</p>`;
};
SHEETS.signinPanel = (sheet) => {
  const p = (state.guestProfiles || []).find((x) => x.id === sheet.id);
  if (!p) return null;
  const os = /win/i.test(p.platform) ? "Windows" : /linux/i.test(p.platform) ? "Linux" : p.platform;
  const asking = sheet.confirm;
  return sheetHead(libTile(p.label, /win/i.test(p.platform) ? "win" : /linux/i.test(p.platform) ? "lin" : ""), p.label, "Sign-in") +
    `<div class="sheet-status"><span class="chip">${esc(os)}</span> ${libPill("ok", "Saved")}</div>
    <p class="lede">A saved ${esc(os)} account. LabOps signs in with it to set up, prepare and install software on machines. The password is stored encrypted and is never shown again.</p>
    <div class="actions"><button class="btn" type="button" data-signin-replace="${esc(p.id)}">Replace password</button></div>
    <div class="sheet-section"><dl class="facts"><div><dt>System</dt><dd>${esc(os)}</dd></div><div><dt>Storage</dt><dd>Encrypted on this server</dd></div></dl></div>
    <div class="sheet-section"><h3>Used by</h3><p class="muted">You choose it when you build or set up a machine. Machines you’ve already set up keep the sign-in they were saved with.</p></div>
    <div class="sheet-section"><h3>Remove</h3>${asking ? `<div class="confirm-box" role="group" aria-label="Confirm remove"><p><strong>Remove ${esc(p.label)}?</strong> Machines already set up keep working. You’ll need to add it again to use it for new ones.</p>
      <div class="actions"><button class="btn btn-danger" type="button" data-signin-remove="${esc(p.id)}">Remove sign-in</button><button class="btn btn-quiet" type="button" data-signin-remove-cancel>Keep it</button></div></div>`
      : `<div class="actions"><button class="btn btn-danger-quiet" type="button" data-signin-remove-ask>Remove sign-in…</button></div>`}</div>`;
};
const installerItem = (id) => (state.installers?.items || []).find((i) => i.id === id);
const roleOptions = (current) => `<option value="" ${current ? "" : "selected"}>Nothing, just keep it here</option>` +
  Object.entries(INSTALLER_ROLE).map(([k, r]) => `<option value="${k}" ${current === k ? "selected" : ""}>${esc(r.label)}</option>`).join("");
// Running any installer: a type, silent arguments for the types that take them, one confirm step, then a status that follows the job.
const INSTALL_KINDS = { msi: ".msi · Windows Installer", exe: ".exe · Windows program", ps1: ".ps1 · PowerShell script", deb: ".deb · Debian or Ubuntu package", rpm: ".rpm · Red Hat or SUSE package", sh: ".sh · shell script" };
const INSTALL_OS_KINDS = { windows: ["msi", "exe", "ps1"], linux: ["deb", "rpm", "sh"], any: ["msi", "exe", "ps1", "deb", "rpm", "sh"] };
const INSTALL_PRESETS = { inno: ["Inno Setup", "/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /SP-"], nsis: ["NSIS", "/S"], installshield: ["InstallShield", '/s /v"/qn /norestart"'] };
const installTakesArgs = (kind) => ["exe", "ps1", "sh"].includes(kind);
const installDefaultArgs = (item, kind) => installTakesArgs(kind) ? (item.args || (kind === "exe" ? "/S" : "")) : "";
const installHelp = (kind) => kind === "msi" ? "Runs msiexec /i with /qn /norestart. An .msi takes no arguments here."
  : kind === "exe" ? "Silent switches differ by installer. /S suits NSIS; pick another preset or type your own."
  : kind === "ps1" ? "Passed to the script after its path." : kind === "sh" ? "Passed to the script, split on spaces." : kind ? "Installed with the machine’s package manager. It takes no arguments here." : "";
const installMachines = () => vms().filter((v) => !v.template);
function installTaskFor(item) {
  return (state.tasks || []).find((t) => t.operation === "software-install" && t.install?.installerId === item.id);
}
// What the panel says about the latest install of this installer. It is repainted as the job moves, without touching the form.
function installStatusHtml(item) {
  const t = installTaskFor(item);
  if (!t) return "";
  const result = taskResult(t), where = t.targetName || `VM ${t.vmid}`;
  const pill = isActive(t) ? libPill("busy", "Installing") : t.state === "manual-reconciliation" ? libPill("warn", "Result unknown")
    : t.install?.rebootRequired ? libPill("warn", "Installed · restart needed") : t.outcome === "installed" ? libPill("ok", "Installed") : libPill("bad", "Didn’t install");
  const retry = !isActive(t) && t.outcome !== "installed" ? `<div class="actions"><button type="button" class="btn small btn-primary" data-install-retry="${esc(t.id)}" ${gate()}>Try again</button></div>` : "";
  return `<div class="install-status" role="status" aria-live="polite" data-install-task="${esc(t.id)}"><p>${pill} <strong>${esc(where)}</strong></p>
    ${isActive(t) ? '<div class="indeterminate" role="progressbar" aria-label="Installing"></div>' : ""}
    <p class="muted">${esc((t.progress?.lines || []).join(" ") || result.friendly)}</p>${t.install?.exitCode !== null && t.install?.exitCode !== undefined && !isActive(t) ? `<p class="footnote">Exit code ${esc(t.install.exitCode)}</p>` : ""}
    ${retry}<p class="footnote"><button type="button" class="text-link" data-open-task="${esc(t.id)}">Open in Activity</button></p></div>`;
}
function paintInstallStatus() {
  const sheet = state.sheet, item = sheet?.type === "installerItem" && installerItem(sheet.id), root = $("#installStatus");
  if (!item || !root) return;
  updateMarkup(root, installStatusHtml(item));
  const t = installTaskFor(item), busy = Boolean(t && isActive(t));
  // While a job runs the form is locked; when it ends the form goes back to what it was.
  $("#installRunForm")?.querySelectorAll("button, select, input").forEach((el) => {
    if (busy && el.dataset.wasOff === undefined) { el.dataset.wasOff = el.disabled ? "1" : "0"; el.disabled = true; }
    else if (!busy && el.dataset.wasOff !== undefined) { el.disabled = el.dataset.wasOff === "1"; delete el.dataset.wasOff; }
  });
}
function askInstall(form) {
  const sheet = state.sheet, item = installerItem(form.dataset.installerId);
  if (!item || state.role !== "owner") return;
  const kind = $("#installKind").value, machine = $("#installMachine").value, args = installTakesArgs(kind) ? $("#installArgs").value.trim() : "";
  sheet.installError = "";
  if (!machine || !kind) { sheet.installError = "Choose a running machine and the installer type."; return renderSheet(); }
  if (args.length > 400 || /[^\x20-\x7e]/.test(args) || /\{[{%#]/.test(args)) { sheet.installError = "Arguments can use plain keyboard characters only, up to 400, and no {{ or {%."; return renderSheet(); }
  sheet.installDraft = { machine, kind, args };
  sheet.installConfirm = { vmid: Number(machine), kind, args };
  renderSheet(); $("[data-install-go]")?.focus();
}
async function runInstall() {
  const sheet = state.sheet, item = sheet && installerItem(sheet.id), d = sheet?.installConfirm;
  if (!item || !d) return;
  const button = $("[data-install-go]"); if (button) button.disabled = true;
  try {
    const { task } = await api(`/vms/${d.vmid}/software/install`, { method: "POST", body: JSON.stringify({
      installerId: item.id, kind: d.kind, ...(installTakesArgs(d.kind) ? { args: d.args } : {}), confirmation: `INSTALL ${item.id} ON VM ${d.vmid}` }) });
    if (!task?.id) throw new Error("The server did not return a task. Check Activity before trying again.");
    state.tasks = [task, ...state.tasks.filter((t) => t.id !== task.id)];
    sheet.installConfirm = null; sheet.installError = ""; renderSheet();
    notice(`Installing ${item.name}. Follow it here or in Activity.`);
  } catch (e) { sheet.installConfirm = null; sheet.installError = e.message; renderSheet(); }
}
function retryInstall(taskId) {
  const sheet = state.sheet, item = sheet && installerItem(sheet.id), t = state.tasks.find((row) => row.id === taskId);
  if (!item || !t?.install) return;
  const kind = t.install.kind, args = sheet.installDraft?.args ?? installDefaultArgs(item, kind);
  sheet.installDraft = { machine: String(t.vmid), kind, args };
  sheet.installConfirm = { vmid: t.vmid, kind, args: installTakesArgs(kind) ? args : "" };
  renderSheet(); $("[data-install-go]")?.focus();
}
function installFormHtml(item, sheet) {
  const kinds = item.upload ? [item.installKind] : INSTALL_OS_KINDS[item.os] || INSTALL_OS_KINDS.any, draft = sheet.installDraft || {};
  const kind = draft.kind || item.installKind && kinds.includes(item.installKind) && item.installKind || "";
  const machines = installMachines(), owner = state.role === "owner", off = !owner || !machines.some((v) => v.status === "running");
  const options = machines.map((v) => `<option value="${v.vmid}" ${v.status !== "running" ? "disabled" : ""} ${String(draft.machine) === String(v.vmid) ? "selected" : ""}>${esc(v.name)} · VM ${v.vmid} · ${esc(v.status)}</option>`).join("");
  const args = draft.args ?? installDefaultArgs(item, kind);
  return `<form id="installRunForm" class="form" data-installer-id="${esc(item.id)}" autocomplete="off">
    <label>Machine<select id="installMachine" required ${off ? "disabled" : ""}><option value="">Choose a running machine</option>${options}</select></label>
    <label>Installer type<select id="installKind" required ${off ? "disabled" : ""}>${kind ? "" : '<option value="">Choose the type of file</option>'}${kinds.map((k) => `<option value="${k}" ${k === kind ? "selected" : ""}>${esc(INSTALL_KINDS[k])}</option>`).join("")}</select>
      <span class="field-help">${item.installKind ? `Taken from the ${item.upload ? "file name" : "web address"} (.${esc(item.installKind)}). ${item.upload ? "" : "Change it if the file is a different type."}` : "The web address doesn’t end in a known type, so say what the file is."}</span></label>
    <div id="installArgsWrap" ${installTakesArgs(kind) ? "" : "hidden"}>
      <label id="installPresetLabel" ${kind === "exe" ? "" : "hidden"}>Silent switches for<select id="installPreset"><option value="">Custom</option>${Object.entries(INSTALL_PRESETS).map(([k, [label, value]]) => `<option value="${k}" ${value === args ? "selected" : ""}>${esc(label)} · ${esc(value)}</option>`).join("")}</select></label>
      <label>Arguments <span class="optional">(optional)</span><input id="installArgs" maxlength="400" spellcheck="false" value="${esc(args)}" placeholder="/S"><span id="installArgsHelp" class="field-help">${esc(installHelp(kind))}</span></label></div>
    <p id="installPlainHelp" class="field-help" ${!kind || installTakesArgs(kind) ? "hidden" : ""}>${esc(installHelp(kind))}</p>
    <p id="installError" class="form-error" role="alert">${esc(sheet.installError || "")}</p>
    <div class="actions"><button class="btn btn-primary" ${off ? "disabled" : ""} ${gate()}>Install…</button></div>
    ${off ? `<p class="footnote">${!owner ? "Only the owner can install software." : machines.length ? "Start a machine to install on it." : "No machines yet. Deploy or build one first."}</p>` : ""}</form>`;
}
function installConfirmHtml(item, sheet) {
  const d = sheet.installConfirm, v = vmById(d.vmid), where = v ? `${v.name} (VM ${d.vmid})` : `VM ${d.vmid}`;
  return `<div class="confirm-box install-confirm" role="group" aria-label="Confirm install"><p><strong>Install ${esc(item.name)} on ${esc(where)}?</strong> ${item.upload ? "LabOps copies the file to the machine and checks its SHA-256" : item.verified ? "The machine downloads the file over https, LabOps checks its SHA-256" : "The machine downloads the file over https. It has no checksum, so the download isn’t verified"}, and the installer runs with administrator rights${d.args ? ` and these arguments: <code>${esc(d.args)}</code>` : ""}.
    An exit code of 0 or 3010 counts as success. 3010 means the machine needs a restart; LabOps won’t do that for you.</p>
    <div class="actions"><button type="button" class="btn btn-primary" data-install-go ${gate()}>Install ${esc(item.name)}</button><button type="button" class="btn btn-quiet" data-install-cancel>Cancel</button></div></div>`;
}
SHEETS.installerItem = (sheet) => {
  const item = installerItem(sheet.id);
  if (!item) return null;
  const os = { windows: "Windows", linux: "Linux", any: "Any operating system" }[item.os] || item.os, serverSet = item.source === "server-configuration";
  const usedBy = state.installers?.installers?.find((i) => i.kind === item.useAs)?.usedBy || [];
  const role = item.useAs ? INSTALLER_ROLE[item.useAs] : null;
  return sheetHead(libTile(item.name, item.os === "windows" ? "win" : item.os === "linux" ? "lin" : ""), item.name, "Software · your own") +
    `<div class="sheet-status"><span class="chip">${esc(os)}</span> ${serverSet ? libPill("muted", "Set on the server") : item.useAs ? libPill("ok", `Used as ${role.short}`) : libPill("ok", "Ready to install")}</div>
    <p class="lede">${role ? esc(role.text) : serverSet ? "This installer comes from the server’s configuration, so it can’t be changed here." : item.upload ? "An installer you uploaded. LabOps copies it to the machine you pick and checks its SHA-256 before it runs." : item.verified ? "An installer you added. You can run it on any machine below. LabOps downloads it inside the machine and checks its SHA-256 before it runs." : "An installer you added. You can run it on any machine below. It has no checksum, so the download isn’t verified."}</p>` +
    (serverSet ? "" : `<div class="sheet-section"><dl class="facts">
      ${item.upload ? `<div><dt>File</dt><dd class="wrap">${esc(item.upload.filename)} · ${esc(fileSize(item.upload.size))}</dd></div>`
        : `<div><dt>Web address</dt><dd class="wrap"><a href="${esc(item.artifactUrl)}" target="_blank" rel="noopener noreferrer">${esc(item.artifactUrl)}</a></dd></div>`}
      <div><dt>SHA-256</dt><dd>${item.verified ? `<code class="wrap">${esc(item.sha256)}</code> <button type="button" class="btn small btn-quiet" data-copy-text="${esc(item.sha256)}">Copy</button>`
        : `<span class="muted">Not verified</span> ${helpButton("installerUnverifiedHelp", "About an unverified installer", "No checksum was saved, so LabOps can’t tell whether the download is the file you meant. It still runs.")}`}</dd></div>
      ${item.serverUrl ? `<div><dt>Reports to</dt><dd class="wrap">${esc(item.serverUrl)}</dd></div>` : ""}
      <div><dt>Added</dt><dd>${esc(new Date(item.addedAt).toLocaleString())}</dd></div></dl></div>
    <div class="sheet-section"><h3>Install on a machine</h3><p class="muted">Run it on any running machine, whatever it is. ${item.upload ? "LabOps copies it there, checks the checksum and runs it." : item.verified ? "LabOps downloads it there, checks the checksum and runs it." : "The machine downloads it and runs it."}</p>
      ${sheet.installConfirm ? installConfirmHtml(item, sheet) : installFormHtml(item, sheet)}<div id="installStatus">${installStatusHtml(item)}</div></div>
    <div class="sheet-section"><h3>Used by</h3>${usedBy.length ? `<div class="chips">${usedBy.map((u) => `<span class="chip">${esc(u)}</span>`).join(" ")}</div>`
      : `<p class="muted">Nothing. That’s fine; you don’t need a role to run an installer.</p>`}</div>
    ${item.upload || !item.verified ? "" : `<div class="sheet-section"><h3>Use as <span class="optional">(optional)</span></h3><p class="muted">Only if you want LabOps to use this in place of its own agent, endpoint or browser installer when it sets up a machine.</p>
      <form id="installerUseForm" class="form" data-installer-id="${esc(item.id)}"><label>Use as<select id="installerUseAs">${roleOptions(item.useAs)}</select></label>
        <label id="installerUseServerLabel" ${item.useAs === "agent" ? "" : "hidden"}>Server address the agent reports to<input id="installerUseServer" type="url" maxlength="2048" value="${esc(item.serverUrl || "")}" placeholder="https://caldera.example.org:8443" spellcheck="false"></label>
        <label>Your LabOps password<input id="installerUsePassword" type="password" autocomplete="current-password" required><span class="field-help">Installers run with administrator rights on machines, so LabOps asks again.</span></label>
        <p id="installerUseError" class="form-error" role="alert">${esc(sheet.useError || "")}</p>
        <div class="actions"><button class="btn btn-primary" ${gate()}>Save</button></div></form></div>`}
    <div class="sheet-section"><h3>Remove</h3>${sheet.confirm ? `<div class="confirm-box" role="group" aria-label="Confirm remove"><p><strong>Remove ${esc(item.name)}?</strong> ${item.upload ? "LabOps deletes the file it holds." : "LabOps forgets the address and checksum. The file itself isn’t touched."}</p>
      ${sheet.removeError ? `<p class="form-error" role="alert">${esc(sheet.removeError)}</p>` : ""}
      <div class="actions"><button class="btn btn-danger" type="button" data-installer-item-remove="${esc(item.id)}">Remove installer</button><button class="btn btn-quiet" type="button" data-installer-item-remove-cancel>Keep it</button></div></div>`
      : `<div class="actions"><button class="btn btn-danger-quiet" type="button" data-installer-item-remove-ask>Remove installer…</button></div>`}</div>`);
};
SHEETS.installerItem.bind = () => {
  $("#installKind")?.addEventListener("change", (e) => {
    const sheet = state.sheet, item = installerItem(sheet.id), kind = e.target.value, takes = installTakesArgs(kind);
    $("#installArgsWrap").hidden = !takes; $("#installPresetLabel").hidden = kind !== "exe"; $("#installPlainHelp").hidden = !kind || takes;
    $("#installPlainHelp").textContent = installHelp(kind); $("#installArgsHelp").textContent = installHelp(kind);
    $("#installArgs").value = installDefaultArgs(item, kind); $("#installPreset").value = "";
    for (const [k, [, value]] of Object.entries(INSTALL_PRESETS)) if (value === $("#installArgs").value) $("#installPreset").value = k;
  });
  $("#installPreset")?.addEventListener("change", (e) => { if (e.target.value) $("#installArgs").value = INSTALL_PRESETS[e.target.value][1]; });
  $("#installArgs")?.addEventListener("input", (e) => { const hit = Object.entries(INSTALL_PRESETS).find(([, [, value]]) => value === e.target.value); $("#installPreset").value = hit ? hit[0] : ""; });
  $("#installerUseAs")?.addEventListener("change", (e) => { $("#installerUseServerLabel").hidden = e.target.value !== "agent"; $("#installerUseServer").required = e.target.value === "agent"; });
};
const INSTALLER_TYPES = ".msi,.exe,.ps1,.deb,.rpm,.sh";
const installerTypeOf = (name) => (/\.(msi|exe|ps1|deb|rpm|sh)$/i.exec(String(name || "")) || [])[1]?.toLowerCase() || "";
const installerOsGuess = (type) => ({ msi: "windows", exe: "windows", ps1: "windows", deb: "linux", rpm: "linux", sh: "linux" })[type] || "";
const installerNameGuess = (file) => String(file || "").replace(/\.[A-Za-z0-9]+$/, "").replace(/[_]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
const fileSize = (bytes) => bytes >= 1073741824 ? `${(bytes / 1073741824).toFixed(1)} GB` : bytes >= 1048576 ? `${Math.round(bytes / 1048576)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
const installerUploadMax = () => state.installers?.uploadMaxBytes || 1073741824;
let installerUpload = { file: null, id: null, xhr: null };
SHEETS.installerAdd = () => sheetHead("", "Add installer", "Software · your own") +
  `<form id="installerAddForm" class="form sheet-section installer-add" autocomplete="off">${readOnlyHint()}
    <div class="installer-source-row"><div class="seg" role="group" aria-label="Where the installer comes from">
      <button type="button" class="seg-btn active" data-installer-source="upload" aria-pressed="true">Upload a file</button>
      <button type="button" class="seg-btn" data-installer-source="url" aria-pressed="false">From a web address</button></div>
      ${helpButton("installerAddHelp", "About adding an installer", "A .msi, .exe or .ps1 for Windows, or a .deb, .rpm or .sh for Linux. An uploaded file is kept by LabOps and copied to a machine when you install it. A web address is downloaded by the machine itself.")}</div>
    <div id="installerSrcUpload">
      <label class="drop-zone" id="installerDrop"><input id="installerFile" class="sr-only" type="file" accept="${INSTALLER_TYPES}">
        <span class="drop-icon" aria-hidden="true">${ICON.upload || "⬆"}</span>
        <span class="drop-copy" id="installerDropCopy"><strong>Drop a file here</strong> or <span class="text-link">browse</span></span>
        <small id="installerDropNote">${INSTALLER_TYPES.replaceAll(",", " ")} · up to ${esc(fileSize(installerUploadMax()))}</small></label>
    </div>
    <div id="installerSrcUrl" hidden>
      <label>Web address<input id="installerAddUrl" type="url" maxlength="2048" placeholder="https://example.org/downloads/installer.msi" spellcheck="false"><span class="field-help">Must start with https://</span></label>
      <label>SHA-256 checksum <span class="optional">(optional)</span><input id="installerAddSha" spellcheck="false" pattern="[0-9A-Fa-f]{64}" placeholder="64 characters, from the publisher’s download page">
        <span class="field-help" id="installerShaNote">Without one, the download isn’t verified.</span></label>
    </div>
    <label>Name<input id="installerName" required maxlength="60" placeholder="Wireshark 4.4" data-autofocus></label>
    <label>Runs on<select id="installerOs"><option value="windows">Windows</option><option value="linux">Linux</option><option value="any">Any operating system</option></select></label>
    <label>Silent arguments <span class="optional">(optional)</span> ${helpButton("installerArgsHelp", "About silent arguments", "Saved as the default for an .exe, .ps1 or .sh, and you can change them each time you install. An .msi always runs with /qn /norestart.")}<input id="installerAddArgs" maxlength="400" spellcheck="false" placeholder="/S or /VERYSILENT /NORESTART"></label>
    <div id="installerUseWrap" hidden>
      <label>Use as <span class="optional">(optional)</span> ${helpButton("installerUseHelp", "About Use as", "Only to replace what LabOps normally uses, such as its endpoint protection installer. It needs a web address and a checksum. Any installer can be run on a machine without it.")}<select id="installerAddUseAs">${roleOptions("")}</select></label>
      <label id="installerAddServerLabel" hidden>Server address the agent reports to<input id="installerAddServer" type="url" maxlength="2048" placeholder="https://caldera.example.org:8443" spellcheck="false"></label>
    </div>
    <label>Your LabOps password ${helpButton("installerPwHelp", "Why LabOps asks for your password", "Installers run with administrator rights on machines, so LabOps asks again.")}<input id="installerAddPassword" type="password" autocomplete="current-password" required></label>
    <div id="installerProgress" class="upload-progress" hidden role="status" aria-live="polite"><div class="upload-bar"><i id="installerProgressBar"></i></div><small id="installerProgressText"></small></div>
    <p id="installerAddError" class="form-error" role="alert"></p>
    <div class="actions"><button id="installerAddSubmit" class="btn btn-primary" ${gate()}>Add installer</button><button type="button" class="btn btn-quiet" data-close-sheet>Cancel</button></div>
  </form>`;
function installerSourceMode() { return $("#installerSrcUrl")?.hidden === false ? "url" : "upload"; }
function setInstallerSource(mode) {
  const url = mode === "url";
  $("#installerSrcUpload").hidden = url; $("#installerSrcUrl").hidden = !url; $("#installerUseWrap").hidden = !url;
  $("#installerAddUrl").required = url;
  document.querySelectorAll("[data-installer-source]").forEach((b) => { const on = b.dataset.installerSource === mode; b.classList.toggle("active", on); b.setAttribute("aria-pressed", String(on)); });
  if (!url) { $("#installerAddUseAs").value = ""; $("#installerAddServerLabel").hidden = true; $("#installerAddServer").required = false; }
  $("#installerAddError").textContent = "";
}
// A file name or web address says what the installer is and where it runs; fill those in until the person changes them.
function suggestInstaller(fileName) {
  const type = installerTypeOf(fileName), name = $("#installerName"), os = $("#installerOs");
  if (name && (!name.value.trim() || name.dataset.auto === name.value)) { const guess = installerNameGuess(fileName); name.value = guess; name.dataset.auto = guess; }
  if (os && os.dataset.touched !== "1" && installerOsGuess(type)) os.value = installerOsGuess(type);
}
function chooseInstallerFile(file) {
  const copy = $("#installerDropCopy"), note = $("#installerDropNote"), err = $("#installerAddError");
  err.textContent = "";
  installerUpload = { file: null, id: null, xhr: null };
  $("#installerDrop").classList.remove("has-file");
  if (!file) { copy.innerHTML = '<strong>Drop a file here</strong> or <span class="text-link">browse</span>'; note.textContent = `${INSTALLER_TYPES.replaceAll(",", " ")} · up to ${fileSize(installerUploadMax())}`; return; }
  if (!installerTypeOf(file.name)) { err.textContent = "Choose a .msi, .exe, .ps1, .deb, .rpm or .sh file."; return; }
  if (file.size > installerUploadMax()) { err.textContent = `That file is ${fileSize(file.size)}. LabOps accepts up to ${fileSize(installerUploadMax())}; add it from a web address instead.`; return; }
  if (!file.size) { err.textContent = "That file is empty."; return; }
  installerUpload.file = file;
  $("#installerDrop").classList.add("has-file");
  copy.innerHTML = `<strong>${esc(file.name)}</strong> <span class="text-link">Change</span>`;
  note.textContent = `${fileSize(file.size)} · LabOps works out the checksum`;
  suggestInstaller(file.name);
}
SHEETS.installerAdd.bind = () => {
  $("#installerAddUseAs").addEventListener("change", (e) => { $("#installerAddServerLabel").hidden = e.target.value !== "agent"; $("#installerAddServer").required = e.target.value === "agent"; });
  $("#installerOs").addEventListener("change", (e) => { e.target.dataset.touched = "1"; });
  $("#installerAddUrl").addEventListener("input", (e) => { try { suggestInstaller(decodeURIComponent(new URL(e.target.value).pathname.split("/").pop() || "")); } catch {} });
  const drop = $("#installerDrop");
  for (const type of ["dragenter", "dragover"]) drop.addEventListener(type, (e) => { e.preventDefault(); drop.classList.add("dragging"); });
  for (const type of ["dragleave", "drop"]) drop.addEventListener(type, (e) => { e.preventDefault(); drop.classList.remove("dragging"); });
  drop.addEventListener("drop", (e) => { const file = e.dataTransfer?.files?.[0]; if (file) chooseInstallerFile(file); });
};
/* The file goes up as the raw request body, so the browser can report progress and LabOps can hash it as it arrives. */
function uploadInstallerFile(file, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    installerUpload.xhr = xhr;
    xhr.open("POST", `/api/settings/installer-uploads?filename=${encodeURIComponent(file.name)}`);
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    if (state.csrf) xhr.setRequestHeader("X-CSRF-Token", state.csrf);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    xhr.onerror = () => reject(new Error("The upload didn’t finish. Check your connection and try again."));
    xhr.onabort = () => reject(Object.assign(new Error("Upload cancelled"), { cancelled: true }));
    xhr.onload = () => {
      let data = {}; try { data = JSON.parse(xhr.responseText); } catch {}
      if (xhr.status === 401) { showLogin(); return reject(new Error("Your session ended. Sign in again.")); }
      if (xhr.status >= 200 && xhr.status < 300 && data.uploadId) return resolve(data);
      reject(new Error(xhr.status === 413 && !data.error ? "That file is larger than LabOps accepts." : data.error || `The upload failed (${xhr.status})`));
    };
    xhr.send(file);
  });
}
// Closing the form drops a half-finished upload, and tells LabOps to delete a finished one nobody added.
function abortInstallerUpload() {
  try { installerUpload.xhr?.abort(); } catch {}
  if (installerUpload.id) api(`/settings/installer-uploads/${installerUpload.id}`, { method: "DELETE" }).catch(() => {});
  installerUpload = { file: null, id: null, xhr: null };
}
async function submitInstallerAdd(form) {
  const button = $("#installerAddSubmit"), err = $("#installerAddError"), mode = installerSourceMode();
  err.textContent = "";
  const useAs = mode === "url" ? $("#installerAddUseAs").value : "", sha = $("#installerAddSha").value.trim();
  if (mode === "upload" && !installerUpload.file) { err.textContent = "Choose a file to upload, or use a web address."; return; }
  if (mode === "url" && useAs && !sha) { err.textContent = "Add the SHA-256 checksum to use this in place of LabOps’s own installer."; return; }
  button.disabled = true;
  const bar = $("#installerProgress"), fill = $("#installerProgressBar"), text = $("#installerProgressText");
  try {
    let source;
    if (mode === "upload") {
      if (!installerUpload.id) {
        bar.hidden = false; fill.style.width = "0%"; text.textContent = "Uploading…"; button.textContent = "Uploading…";
        const up = await uploadInstallerFile(installerUpload.file, (f) => { const pct = Math.round(f * 100); fill.style.width = `${pct}%`; text.textContent = `Uploading ${installerUpload.file.name} · ${pct}%`; button.textContent = `Uploading ${pct}%`; });
        installerUpload.id = up.uploadId; installerUpload.xhr = null;
      }
      bar.hidden = true; button.textContent = "Adding…";
      source = { uploadId: installerUpload.id };
    } else source = { artifactUrl: $("#installerAddUrl").value.trim(), ...(sha ? { sha256: sha } : {}) };
    const name = $("#installerName").value.trim();
    state.installers = await api("/settings/installer-items", { method: "POST", body: JSON.stringify({
      name, os: $("#installerOs").value, ...source,
      useAs, ...($("#installerAddArgs").value.trim() ? { args: $("#installerAddArgs").value.trim() } : {}), ...(useAs === "agent" ? { serverUrl: $("#installerAddServer").value.trim() } : {}), password: $("#installerAddPassword").value }) });
    installerUpload = { file: null, id: null, xhr: null };
    closeSheet(); state.labBenchFor = null; render();
    notice(mode === "upload" ? `${name} uploaded and added.` : `${name} added. A machine downloads it when you use it.`);
  } catch (error) {
    if (error.cancelled) return;
    bar.hidden = true; button.textContent = "Add installer";
    // A wrong password keeps the uploaded file for another try; an expired one is uploaded again.
    if (error.status === 409) installerUpload.id = null;
    $("#installerAddPassword").value = ""; err.textContent = error.message; button.disabled = false;
  }
}
async function submitInstallerUse(form) {
  const id = form.dataset.installerId, useAs = $("#installerUseAs").value;
  const error = $("#installerUseError"); error.textContent = "";
  try {
    state.installers = await api(`/settings/installer-items/${id}`, { method: "PUT", body: JSON.stringify({ useAs, ...(useAs === "agent" ? { serverUrl: $("#installerUseServer").value.trim() } : {}), password: $("#installerUsePassword").value }) });
    state.labBenchFor = null; render(); renderSheet();
    notice(useAs ? `Saved. It’s now used as ${INSTALLER_ROLE[useAs].short}.` : "Saved. It’s kept here and isn’t used by anything.");
  } catch (e) { $("#installerUsePassword").value = ""; error.textContent = e.message; }
}
async function removeInstallerItem(id) {
  try {
    const item = installerItem(id);
    state.installers = await api(`/settings/installer-items/${id}`, { method: "DELETE" });
    closeSheet(); state.labBenchFor = null; render();
    notice(`${item?.name || "Installer"} removed.`);
  } catch (e) { state.sheet.removeError = e.message; renderSheet(); }
}
async function deleteMediaFile(id) {
  const at = id.lastIndexOf("@"), volid = id.slice(0, at), node = id.slice(at + 1), file = volid.split("/").pop();
  try {
    await api("/media/delete", { method: "POST", body: JSON.stringify({ node, volid, confirmation: `DELETE MEDIA ${volid}` }) });
    closeSheet(); notice(`Deleting ${file}. Follow it in Activity.`); await loadAll();
  } catch (error) { state.sheet.deleteError = error.message; renderSheet(); $("[data-media-delete-cancel]")?.focus(); }
}
// Downloads in progress (and recent failures) show in the list itself; Activity keeps the full log.
// Proxmox reports no byte counts for these, so progress is the state plus a moving bar.
const MEDIA_FAILURE_WINDOW_MS = 24 * 60 * 60 * 1000;
function renderMediaDownloads() {
  const now = Date.now();
  const rows = (state.tasks || []).filter((t) => t.operation === "media-download" && (isActive(t)
    || (["failed", "error", "rejected"].includes(t.state) && now - Date.parse(t.updatedAt || t.createdAt || 0) < MEDIA_FAILURE_WINDOW_MS)));
  $("#mediaDownloads").hidden = !rows.length;
  updateMarkup($("#mediaDownloadList"), rows.map((t) => {
    const m = t.media || {}, name = m.name || m.filename || "Download", active = isActive(t);
    const where = [m.storage, t.node].filter(Boolean).join(" on ");
    const retry = m.entryId ? `data-media-retry="${esc(m.entryId)}"` : "data-media-url";
    return `<article class="library-row rowlink media-download" data-download-task="${esc(t.id)}">${libTile(name)}
      <div class="library-copy"><span class="library-title">${rowLink(esc(name), `data-open-task="${esc(t.id)}"`)}${active ? libPill("busy", t.state === "submitting" ? "Starting" : "Downloading") : libPill("bad", "Download failed")}</span>
        <small>${active ? `To ${esc(where)} · then Proxmox checks the checksum` : esc(t.error || t.message || "The download didn’t finish. Nothing was added to Proxmox.")}</small></div>
      <div class="library-actions">${active ? "" : `<button class="btn small btn-primary" type="button" ${retry} ${gate()}>Try again</button>`}</div>${CHEVRON}
      ${active ? '<div class="lib-progress"><div class="lib-bar indeterminate" role="progressbar" aria-label="Downloading"><i></i></div></div>' : ""}</article>`;
  }).join(""));
}
/* ---------- Library media: add from the catalog or a URL ---------- */
const MEDIA_GROUPS = { windows: "Windows (Microsoft evaluations)", linux: "Linux", security: "Security", drivers: "Drivers" };
const MEDIA_PRIVILEGE_TEXT = { "Datastore.AllocateTemplate": "Datastore.AllocateTemplate on the storage", "Sys.AccessNetwork": "Sys.AccessNetwork on the node (or Sys.Audit with Sys.Modify on /)" };
function mediaPermissionHint() {
  const permissions = state.library?.mediaPermissions;
  if (!state.adapterActive || permissions?.state !== "missing") return "";
  return `<div class="locked" id="mediaPermissionHint"><div class="grow"><strong>LabOps can show media but can’t download it yet</strong><small>Its Proxmox token needs ${esc(permissions.missing.map((p) => MEDIA_PRIVILEGE_TEXT[p] || p).join(" and "))}. Media already on storage still works.</small></div><button class="btn btn-primary small" type="button" data-fix-permissions>Repair LabOps token permissions</button></div>`;
}
async function openAddMedia(extra = {}) {
  try { state.mediaCatalog = await api("/media/catalog"); }
  catch (error) { notice(error.message, "error"); return; }
  openSheet({ type: extra.entry ? "mediaReview" : extra.url ? "mediaUrl" : "addMedia", ...extra });
}
const mediaTargets = (content) => (state.mediaCatalog?.targets || []).filter((t) => t.content.includes(content));
function mediaTargetOptions(content) {
  return mediaTargets(content).map((t) => `<option value="${esc(t.node)}|${esc(t.storage)}">${esc(t.storage)} · ${esc(t.node)}${Number.isFinite(t.avail) ? ` · ${bytes(t.avail)} free` : ""}</option>`).join("");
}
async function loadConsoleCleanup() {
  const root = $("#consoleCleanup"), request = Symbol(), csrf = state.csrf;
  state.cleanupRequest = request;
  const current = () => request === state.cleanupRequest && csrf === state.csrf && state.role === "owner";
  try {
    const { sessions } = await api("/console-cleanup");
    if (!current()) return;
    root.hidden = !sessions.length;
    root.innerHTML = sessions.length ? "<h2>Console cleanup</h2>" + sessions.map(session => `<article class="task attention">
      <h3>Console access${session.vmid ? " for VM " + esc(session.vmid) : ""}</h3>
      <span class="task-when">Expiry ${esc(new Date(session.expiresAt).toLocaleString())}</span>
      <div class="task-guidance"><p>LabOps could not confirm removal of the temporary broker user and connection. Compare these details with the original Guacamole broker before changing either resource.</p>
      <dl class="facts"><div><dt>User and connection name</dt><dd><code>${esc(session.username)}</code></dd></div>
      <div><dt>Data source</dt><dd>${esc(session.dataSource)}</dd></div><div><dt>Recorded connection ID</dt><dd>${esc(session.connectionId || "Unknown")}</dd></div></dl>
      <button type="button" class="btn small" data-inspect-cleanup="${esc(session.id)}">Inspect broker records</button>
      <p role="status" class="hint" data-cleanup-result></p></div></article>`).join("") : "";
  } catch (error) {
    if (!current()) return;
    root.hidden = false;
    root.innerHTML = `<h2>Console cleanup</h2><p role="alert">Cleanup records could not be loaded. ${esc(error.message)}</p><button class="btn small" type="button" data-reload-cleanup>Try again</button>`;
  }
}
async function inspectConsoleCleanup(button) {
  const output = button.parentElement.querySelector("[data-cleanup-result]");
  output.textContent = "Checking the current broker…";
  button.disabled = true;
  try {
    const result = await api(`/console-cleanup/${encodeURIComponent(button.dataset.inspectCleanup)}/inspect`, { method: "POST" });
    const connections = { "matched":"An exact-name connection is visible.", "absent":"No exact-name connection is visible.",
      "different-name":"The recorded connection ID now has a different name. Leave it in place.",
      "different-id":"The name was found under a different connection ID. Verify its origin before taking action.",
      "multiple":"Several connections have the recorded name. Verify each identity before taking action." };
    const users = { "matched":"The recorded username is visible.", "absent":"The recorded username was not found.",
      "different-name":"The broker returned a different username. Leave that account in place." };
    output.textContent = `Checked at ${new Date(result.checkedAt).toLocaleTimeString()}. ${connections[result.connection]} ${users[result.user]} Inspect the original broker’s active sessions as well. LabOps keeps this cleanup record open.`;
  } catch (error) { output.textContent = error.message; }
  finally { button.disabled = false; }
}
function activityLog(progress, message, check) {
  const lines = progress.lines || [];
  const entries = progress.error && !lines.includes(progress.error) ? [...lines, progress.error] : lines;
  const normalized = text => text.trim().replace(/\s+/g, " ");
  const shown = normalized(message);
  const diagnostics = check || !shown ? entries : entries.filter(line => normalized(line) !== shown);
  const text = diagnostics.join("\n");
  const history = check?.historical ? "<p>Original install outcome unknown.</p>" : "";
  if (!history && (!text.trim() || (!check && normalized(text) === shown))) return "";
  return `<details class="task-log"><summary>${check ? "Original installation log" : "Job log"}</summary>
    ${history}${text.trim() ? `<pre>${esc(text)}</pre>` : ""}</details>`;
}
/* Clearing Activity (owner only). The server decides what is finished; running, queued and
   unresolved items never get a clear button and Clear all leaves them in place. */
const activityClearable = (t) => t.clearable === true && !isActive(t) && !needsAttention(t);
function closeActivityConfirm() {
  const pop = $("#activityClearConfirm");
  if (!pop || pop.hidden) return;
  pop.hidden = true;
  $("#activityClearAll").setAttribute("aria-expanded", "false");
}
function openActivityConfirm() {
  const finished = state.tasks.filter(activityClearable).length, kept = state.tasks.length - finished;
  if (!finished) return;
  $("#activityClearText").textContent = `Clear ${plural(finished, "finished item")}?` + (kept ? ` ${kept} still running or needing you will stay.` : "");
  $("#activityClearConfirm").hidden = false;
  $("#activityClearAll").setAttribute("aria-expanded", "true");
  $("#activityClearConfirm [data-activity-clear-all]").focus();
}
async function clearActivity(id, button) {
  if (button) button.disabled = true;
  try {
    const result = await api("/activity/clear", { method: "POST", body: JSON.stringify(id ? { id } : { all: true }) });
    closeActivityConfirm();
    if (id) state.tasks = state.tasks.filter((t) => t.id !== id);
    else state.tasks = state.tasks.filter((t) => !activityClearable(t));
    renderActivity();
    renderChrome();
    if (id) notice("Cleared from Activity.");
    else notice(`Cleared ${plural(result.cleared, "item")}.` + (result.kept ? ` Kept ${result.kept} still running or needing you.` : ""));
    if (!id) $("#activityClearAll").focus();
  } catch (error) {
    if (button?.isConnected) button.disabled = false;
    notice(error.message, "error");
  }
}
function renderActivity() {
  const rows = state.tasks, root = $("#taskList");
  const groups = [
    ["Needs you", rows.filter(needsAttention), "attention"],
    ["In progress", rows.filter((t) => isActive(t) && !needsAttention(t)), "busy"],
    ["Finished", rows.filter((t) => !isActive(t) && !needsAttention(t)), "finished"],
  ];
  $("#activitySummary").innerHTML = groups.map(([label, list, kind]) => `<div><span><i class="dot ${kind}"></i>${label}</span><strong>${list.length}</strong></div>`).join("");
  const canClear = state.role === "owner", clearable = canClear ? rows.filter(activityClearable).length : 0;
  $("#activityTools").hidden = !canClear || !rows.length;
  $("#activityClearAll").disabled = !clearable;
  $("#activityClearAll").title = clearable ? "" : "Nothing finished to clear";
  if (!clearable) closeActivityConfirm();
  if (!rows.length)
    return updateMarkup(root, empty("No activity yet", state.role === "operator" ? "Your power actions will appear here." : "VM operations and their results appear here."));
  const card = (t) => {
    const { ambiguous, statusClass, statusLabel, friendly } = taskResult(t);
    const guidance = t.pollUnavailable ? "Showing the last known status. Refresh to check Proxmox again." : t.error || t.recoveryNote || "";
    const progress = t.progress || { status: "unknown", lines: [] };
    const check = conclusiveChromeCheck(t);
    const note = friendly === "Installer did not run"
      ? guidance.replace(/(?:^|\s)The (?:Sophos )?installer did not run\.(?=\s|$)/g, " ").trim()
      : guidance;
    const message = check ? chromeCheckTime(check) : t.operation === "light-up-fusion" ? esc(lightUpSummary(t)) : esc(note);
    const log = activityLog(progress, guidance, check);
    const openSoftware = chromeSoftwareRoute(t)
      ? `<button class="btn small" type="button" data-task-software="${esc(t.id)}">Open ${t.targetType === "image" ? "image" : "VM"} software</button>` : "";
    const recoveryAction = t.operation === "light-up-fusion" ? '<a class="btn small" href="#/simulations">Open Demo data</a>' : t.canReconcileAbsentClone && t.targetVmid
      ? `<button class="btn small" data-reconcile-task="${esc(t.id)}" data-reconcile-target="${esc(t.targetVmid)}">Check that nothing was created</button>` : openSoftware + (chromeCheckButton(t) || accountCheckButton(t));
    const sophosObservation = t.operation === "sophos-install" && progress.lastSeenAt
      ? `<p class="task-message">Health at installation · ${esc(progress.health || "unknown")} · Last seen ${sophosTime(progress.lastSeenAt)}</p>` : "";
    const subject = t.targetType === "image" ? "Image" : "VM";
    const target = t.vmid == null ? "" : `<span>${subject} ${esc(t.vmid)}${t.targetVmid ? " → " + esc(t.targetVmid) : ""}</span>`;
    const actor = t.requestedBy ? `<span>By ${esc(t.requestedBy)}</span>` : "";
    return `<article class="task activity-event${ambiguous ? " attention" : ""}" data-task-id="${esc(t.id)}" data-op="${esc(t.operation)}" data-status="${esc(statusLabel)}">
      <header><h3>${esc(opTitle(t))}</h3><span class="task-end"><time class="task-when" datetime="${esc(t.createdAt)}" title="${esc(new Date(t.createdAt).toLocaleString())}">${esc(ago(t.createdAt))}</time>${canClear && activityClearable(t)
        ? `<button type="button" class="activity-clear" data-clear-activity="${esc(t.id)}" data-tip="Clear from Activity" aria-label="Clear ${esc(opTitle(t))} from Activity"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>` : ""}</span></header>
      <div class="task-meta"><span class="chip ${statusClass}">${esc(friendly)}</span>${target}${actor}</div>
      ${message ? `<p class="task-message">${message}</p>` : ""}${sophosObservation}
      ${isActive(t) || needsAttention(t) ? '<p class="task-message">Until the outcome is confirmed, do not repeat the operation.</p>' : ""}
      ${isActive(t) ? '<div class="indeterminate" role="progressbar" aria-label="In progress"></div>' : ""}
      ${recoveryAction ? `<div class="task-actions">${recoveryAction}</div>` : ""}
      ${log}</article>`;
  };
  const opened = new Set($$("details[open]", root).map((d) => d.closest("[data-task-id]").dataset.taskId));
  const focused = document.activeElement;
  const focusTask = root.contains(focused) && focused.closest("[data-task-id]");
  const markup = groups.filter(([, list]) => list.length).map(([title, list]) => `<section class="task-group"><h2>${title}</h2>${list.map(card).join("")}</section>`).join("");
  updateMarkup(root, markup);
  $$("[data-task-id] details", root).forEach((detail) => {
    if (opened.has(detail.closest("[data-task-id]").dataset.taskId)) detail.open = true;
  });
  if (focusTask && !focused.isConnected) {
    const row = root.querySelector(`[data-task-id="${CSS.escape(focusTask.dataset.taskId)}"]`);
    if (row) {
      const action = focused.getAttributeNames().find(name => name.startsWith("data-") && focused.matches("button"));
      const control = action ? row.querySelector(`button[${action}]`) : focused.matches("summary") ? row.querySelector("summary") : null;
      row.tabIndex = -1;
      (control || row).focus({ preventScroll:true });
    }
  }
}
/* Installers a guest change downloads inside the guest. Each is a download address plus the
   checksum the file must match. */
function renderInstallers() {
  const root = $("#installerList"), list = state.installers;
  if (!root) return;
  const items = list?.items || [], add = $("#addInstallerBtn");
  if (add) add.hidden = !items.length;
  root.classList.toggle("library-list", items.length > 0);
  if (!list) return updateMarkup(root, '<div class="lib-empty compact"><p>Your installers couldn’t be loaded. Refresh to try again.</p></div>');
  if (!items.length) return updateMarkup(root, `<div class="lib-empty"><div><h3>Add any installer ${helpButton("customInstallerHelp", "About your own installers", "Any .msi, .exe, .ps1, .deb, .rpm or .sh. Upload the file, or give LabOps a web address, then install it on a running machine from its panel. LabOps checks the file’s SHA-256 before it runs.")}</h3><p>Run your own installer on any machine.</p></div>
    <div class="actions"><button type="button" class="btn btn-primary" data-add-installer>Add installer</button></div></div>`);
  updateMarkup(root, items.map((item) => {
    const os = { windows: "Windows", linux: "Linux", any: "Any OS" }[item.os] || item.os;
    const pill = item.source === "server-configuration" ? libPill("muted", "Set on the server") : item.useAs ? libPill("ok", `Used as ${INSTALLER_ROLE[item.useAs].short}`) : item.verified === false ? libPill("muted", "Not verified") : "";
    const where = item.upload ? `Uploaded · ${item.upload.filename} · ${fileSize(item.upload.size)}` : item.artifactUrl ? new URL(item.artifactUrl).hostname : "Set in the server’s configuration";
    return `<div class="library-row rowlink" data-installer-item="${esc(item.id)}" data-use-as="${esc(item.useAs || "")}">${libTile(item.name, item.os === "windows" ? "win" : item.os === "linux" ? "lin" : "")}
      <div class="library-copy"><span class="library-title">${rowLink(esc(item.name), `data-open-installer-item="${esc(item.id)}"`)}<span class="chip">${esc(os)}</span>${pill}</span>
        <small>${esc(where)}${item.addedAt ? ` · added ${esc(new Date(item.addedAt).toLocaleDateString([], { dateStyle: "medium" }))}` : ""}</small></div>${CHEVRON}</div>`;
  }).join(""));
}
const INSTALLER_ROLE = {
  agent: { short: "the security-test agent", label: "Security-test agent", text: "LabOps installs it when you choose “Install the security-test agent” while setting up a machine. It needs the address of the server the agent reports to, such as your Caldera server." },
  endpoint: { short: "endpoint protection", label: "Endpoint protection", text: "Used for “Install endpoint protection” and when preparing a managed image, in place of Sophos." },
  browser: { short: "the browser", label: "Browser", text: "Used for “Install a browser” when you set up a machine." },
};
function openInstallerDialog(kind) {
  const item = state.installers?.installers.find((entry) => entry.kind === kind);
  if (!item) return;
  $("#installerKind").value = kind;
  $("#installerTitle").textContent = `${item.configured ? "Change" : "Add"} the ${INSTALLER_NAMES[kind].toLowerCase()} installer`;
  $("#installerUrl").value = item.artifactUrl || "";
  $("#installerSha").value = item.sha256 || "";
  $("#installerServer").value = item.serverUrl || "";
  $("#installerServerLabel").classList.toggle("hidden", !item.needsServerUrl);
  $("#installerServer").required = item.needsServerUrl;
  $("#installerPassword").value = "";
  $("#installerError").textContent = "";
  $("#installerDialog").showModal();
  queueMicrotask(() => $("#installerUrl").focus());
}
async function saveInstaller(event) {
  if (event.submitter?.value === "cancel") return $("#installerDialog").close();
  event.preventDefault();
  const kind = $("#installerKind").value, button = $("#saveInstallerBtn");
  $("#installerError").textContent = "";
  button.disabled = true;
  try {
    state.installers = await api(`/settings/installers/${kind}`, { method: "PUT", body: JSON.stringify({
      artifactUrl: $("#installerUrl").value.trim(), sha256: $("#installerSha").value.trim(), password: $("#installerPassword").value,
      ...(kind === "agent" ? { serverUrl: $("#installerServer").value.trim() } : {}),
    }) });
    $("#installerPassword").value = "";
    $("#installerDialog").close();
    state.labBenchFor = null;
    render();
    renderSheet();
    notice(`${INSTALLER_NAMES[kind]} installer saved. LabOps hasn’t downloaded it; the guest does, and checks the checksum, when you apply a change that uses it.`);
  } catch (error) {
    $("#installerPassword").value = "";
    $("#installerError").textContent = error.message;
  } finally { button.disabled = false; }
}
async function removeInstaller(kind) {
  try {
    state.installers = await api(`/settings/installers/${kind}`, { method: "DELETE" });
    state.labBenchFor = null;
    render();
    renderSheet();
    notice(`${INSTALLER_NAMES[kind]} installer removed.`);
  } catch (error) { notice(error.message, "error"); }
}
async function copyScript(button) {
  const text = $("#" + button.dataset.copyScript)?.textContent || "";
  try { await navigator.clipboard.writeText(text); button.textContent = "Copied"; }
  catch { button.textContent = "Select the text and copy it"; }
  setTimeout(() => (button.textContent = "Copy commands"), 2500);
}
function renderSystem() {
  renderServiceHealth();
  renderUpdates();
  renderVmPermissions();
  renderStorage();
  renderSophos();
  renderSettings();
  if (state.view === "system" && state.systemTab === "sophos") window.fusionOrganization?.load();
}
const VM_PERMISSION_LABELS = {
  inspect:"Read VM details", addresses:"Read guest IP addresses", power:"Start, stop or restart", snapshot:"Take a snapshot", rollback:"Roll back or reset to baseline",
  delete:"Delete instance", guestAgent:"Set up WinRM through the guest agent", cloneSource:"Use as a clone source", finalize:"Convert build to template",
};
function permissionKeys(groups) {
  return groups.map(group => {
    const choices = group.map(priv => `<code>${esc(priv)}</code>`).join(" or ");
    return groups.length > 1 && group.length > 1 ? `(${choices})` : choices;
  }).join(" + ");
}
function vmActionInScope(vmid, actionId, machine) {
  if (actionId === "delete") return machine?.deleteInScope !== false && deletable(vmid);
  if (actionId === "guestAgent") return machine?.guestInScope !== false;
  return true;
}
function applicablePermissionActions(machine) {
  return machine.actions.filter(action => vmActionInScope(machine.vmid, action.id, machine));
}
// Combine the latest token check with the installation policy and the target's current state.
function vmActionAvailability(vmid, operation, machine = null, token = null) {
  const permissionId = ({start:"power", shutdown:"power", reboot:"power", stop:"power", reset:"rollback"})[operation] || operation;
  const mutation = !["inspect", "addresses"].includes(permissionId);
  const report = state.management?.vmPermissions;
  machine ||= !state.permissionLoadError && report?.machines?.find(item => item.vmid === vmid);
  token ||= machine?.actions?.find(item => item.id === permissionId);
  const vm = vmById(vmid) || state.imageBuilds.find(item => item.vmid === vmid) || state.templates.find(item => item.vmid === vmid);
  const blocked = (state, label, reason) => ({state, label, reason, disabled:true});
  if (state.inventoryError) return blocked("stale", "Inventory stale", "Inventory is stale. Refresh the machine list.");
  if (!vm || machine?.visible === false) return blocked("unavailable", "Unavailable", "This machine is absent from the current inventory.");
  if (machine?.node && vm.node !== machine.node) return blocked("unknown", "Unknown", "Permission check unavailable for this machine’s current host.");
  if (!vmActionInScope(vmid, permissionId, machine))
    return blocked("scope", "Outside scope", "This action is not enabled for this VM.");
  if (mutation && !canMutate()) return blocked("read-only", "Read-only", "Management is off for this installation.");
  const capability = {power:"power", snapshot:"snapshots", rollback:operation === "reset" ? "resetToBaseline" : "snapshots",
    cloneSource:"cloneFromTemplate", finalize:"templateFinalize"}[permissionId];
  if (capability && state.config?.capabilities?.[capability] === false)
    return blocked("unavailable", "Unavailable", "This operation is disabled on this installation.");
  if (state.role !== "operator" && !state.config?.syntheticData) {
    if (state.permissionLoadError || !token || token.state === "unknown")
      return blocked("unknown", "Unknown", "Permission check unavailable. Check this VM’s permissions again.");
    if (token.state === "missing") {
      const needed = token.missing.map(group => group.join(" or ")).join(" + ");
      return blocked("missing", "Missing access", `The Proxmox token needs ${needed}.`);
    }
  }
  if (mutation && activeTaskFor(vmid)) return blocked("busy", "Busy", "Another operation is in progress on this VM.");
  if (["delete","finalize","start"].includes(operation) && vm.status !== "stopped")
    return blocked("state", "Requires stopped VM", "The VM must be stopped first.");
  if (["shutdown","stop","reboot","guestAgent"].includes(operation) && vm.status !== "running")
    return blocked("state", "Requires running VM", "The VM must be running first.");
  if (permissionId === "power" && !["running","stopped"].includes(vm.status))
    return blocked("state", "Unavailable", "Power controls require a running or stopped VM.");
  if (permissionId === "rollback" && Array.isArray(state.snapshots[vmid])) {
    const snapshots = state.snapshots[vmid];
    if (!snapshots.length) return blocked("state", "No snapshots", "Take a snapshot before rolling back.");
    if (operation === "reset" && !snapshots.some(item => item.name === state.config.resetSnapshot))
      return blocked("state", "No baseline", `The configured baseline snapshot “${state.config.resetSnapshot}” is absent.`);
  }
  if (token?.conditional) return {state:"conditional", label:"Conditional", reason:"Changing power state also requires VM.PowerMgmt.", disabled:false};
  return {state:"available", label:"Available", reason:"", disabled:false};
}
function assertVmAction(vmid, operation) {
  const result = vmActionAvailability(vmid, operation);
  if (result.disabled) throw new Error(`VM ${vmid} · ${result.reason}`);
}
function vmActionNote(result, vmid, link = true) {
  if (!result?.reason || result.state === "scope") return "";
  const review = link && ["missing","unknown"].includes(result.state) ? ` <button type="button" class="btn small btn-quiet" ${vmById(vmid) ? "data-vm-permissions" : "data-proxmox-settings"}="${vmid}">View permissions</button>` : "";
  return `<p class="vm-action-note">${esc(result.reason)}${review}</p>`;
}
function permissionGroups(vm, applicable) {
  const groups = new Map();
  for (const action of applicable) {
    const result = vmActionAvailability(vm.vmid, action.id, vm, action);
    const actions = groups.get(result.label) || [];
    actions.push({action, result});
    groups.set(result.label, actions);
  }
  // A local restriction and a missing token privilege are independent findings.
  // Keep both when the local restriction takes precedence.
  const group = ([label, actions]) => {
    const available = actions[0].result.state === "available";
    const reason = actions[0].result.reason;
    const commonReason = actions.length > 1 && actions.every(row => row.result.reason === reason) ? reason : "";
    const rows = actions.map(({action, result}) => {
      const missing = action.state === "missing" ? `Needs ${permissionKeys(action.missing)}` : "";
      const detail = result.reason !== commonReason && result.state !== "missing" ? esc(result.reason) : "";
      return `<li data-permission-action="${esc(action.id)}" data-state="${esc(action.state)}" data-availability="${esc(result.state)}">
        ${available ? '<span class="permission-tick" aria-hidden="true">✓</span>' : ""}<div>${esc(VM_PERMISSION_LABELS[action.id])}
        ${detail ? `<small>${detail}</small>` : ""}${missing && (!commonReason || result.state !== "missing") ? `<small>${missing}</small>` : ""}</div></li>`;
    }).join("");
    return `<section class="permission-group" data-available="${available}"><h4>${esc(label)} <span class="permission-count">(${actions.length})</span></h4>
      ${commonReason ? `<p>${esc(commonReason)}</p>` : ""}<ul aria-label="${esc(label)}">${rows}</ul></section>`;
  };
  const restricted = [...groups].filter(([, actions]) => actions[0].result.state !== "available");
  const available = [...groups].filter(([, actions]) => actions[0].result.state === "available");
  return restricted.concat(available).map(group).join("");
}
function currentTokenReport() {
  if (state.permissionLoadError) return null;
  const report = state.management?.vmPermissions;
  if (state.onboarding?.activation === "active" && report?.tokenId !== state.onboarding.tokenId) return null;
  return report;
}
function renderVmPermissions() {
  const root = $("#vmPermissions"), refresh = $("#refreshPermissions"), report = currentTokenReport();
  const attention = $("#permissionAttention");
  const missing = report?.machines.find(vm => applicablePermissionActions(vm).some(action => action.state === "missing"));
  attention.hidden = !missing;
  updateMarkup(attention, missing ? `<span>Proxmox permissions are missing for ${esc(missing.name || `VM ${missing.vmid}`)}.</span>
    <button class="btn small" type="button" data-review-permissions="${esc(missing.vmid)}">Review permissions</button>` : "");
  refresh.hidden = !state.adapterActive || state.config?.syntheticData;
  if (!report) {
    updateMarkup($("#permissionSelector"), "");
    updateMarkup(root, state.config?.syntheticData ? "No Proxmox token in demo mode." : state.adapterActive ?
      "Permission check unavailable. Check the Proxmox connection and try again." : "Connect Proxmox to check its token privileges.");
    return;
  }
  const vm = state.permissionVmid == null ? report.machines[0] : report.machines.find(item => item.vmid === state.permissionVmid);
  const identity = permissionIdentity(report);
  if (vm) state.permissionVmid = vm.vmid;
  const options = report.machines.map(item => {
    const applicable = applicablePermissionActions(item);
    const missing = applicable.filter(a => a.state === "missing").length;
    const result = missing ? ` · ${missing} ${missing === 1 ? "action" : "actions"} missing access` : applicable.some(a => a.state === "unknown") ? " · check incomplete" : "";
    return `<option value="${item.vmid}" ${item.vmid === vm?.vmid ? "selected" : ""}>${item.vmid} · ${esc(item.name || "Unreported ID")}${result}</option>`;
  }).join("");
  const placeholder = vm ? "" : '<option value="" disabled selected>Choose a machine</option>';
  const picker = options ? `<div class="permission-picker"><label for="permissionMachine">Machine</label><select id="permissionMachine">${placeholder}${options}</select></div>` : "";
  updateMarkup($("#permissionSelector"), picker);
  if (!vm) {
    const reason = state.permissionVmid == null ? "No VMs or templates are in the selected scope." : `VM ${state.permissionVmid} is absent from this report. Check again to refresh the inventory and permissions.`;
    updateMarkup(root, identity + `<p>${esc(reason)}</p>`);
    return;
  }
  updateMarkup(root, identity + permissionCard(vm));
}
function permissionIdentity(report) {
  const checked = new Date(report.checkedAt);
  const stamp = report.checkedAt && Number.isFinite(checked.getTime())
    ? `<time datetime="${esc(report.checkedAt)}">${esc(checked.toLocaleString(undefined, { dateStyle:"medium", timeStyle:"short" }))}</time>` : "Unknown";
  return `<dl class="permission-identity"><div><dt>Token ID</dt><dd><code>${esc(report.tokenId || "Unknown")}</code></dd></div>
    <div><dt>Last checked</dt><dd>${stamp}</dd></div></dl>`;
}
function permissionCard(vm) {
  return `<div class="permission-card">${permissionGroups(vm, applicablePermissionActions(vm))}</div>`;
}
function instancePermissions(vm) {
  const report = state.management?.vmPermissions;
  const machine = report?.machines.find(item => item.vmid === vm.vmid);
  let content;
  if (!report || state.permissionLoadError) content = '<p>Permission check unavailable. Check the Proxmox connection and try again.</p>';
  else if (!machine) content = `<p>VM ${vm.vmid} is absent from this permission report.</p>`;
  else content = permissionIdentity(report) + permissionCard(machine);
  return `<section class="permission-workspace" aria-labelledby="instanceAccessTitle">
    <header class="permission-toolbar"><h3 id="instanceAccessTitle">Proxmox access</h3><div class="permission-actions">
    <button type="button" class="btn small" data-refresh-vm-permissions>${ICON.refresh}Check again</button>
    <button type="button" class="btn small btn-quiet" data-proxmox-settings="${vm.vmid}">Open Proxmox settings</button></div></header>
    <div id="instancePermissions" class="permission-report">${content}</div><p class="permission-message" role="status" id="instancePermissionMessage"></p></section>`;
}
async function refreshVmPermissions(event) {
  const button = event.currentTarget, local = button.hasAttribute("data-refresh-vm-permissions");
  const restoreFocus = document.activeElement === button;
  const messageId = local ? "#instancePermissionMessage" : "#permissionMessage";
  const vmid = local && state.sheet?.id;
  button.disabled = true;
  $(messageId).textContent = "Checking Proxmox…";
  let message;
  try {
    state.management = await api("/settings/management");
    state.permissionLoadError = false;
    message = state.management.vmPermissions ? "Permission check finished." : "The check could not be completed.";
  } catch {
    state.permissionLoadError = true;
    message = "Refresh failed. Try again.";
  } finally {
    button.disabled = false;
    renderSettings();
    renderVmPermissions();
    renderVms();
    if (state.sheet?.type === "instance") renderSheet();
    if ($(messageId) && (!local || state.sheet?.id === vmid)) {
      $(messageId).textContent = message;
      if (restoreFocus && document.activeElement === document.body)
        (local ? $("[data-refresh-vm-permissions]") : button)?.focus({ preventScroll:true });
    }
  }
}

function connectionActive(setup = state.onboarding || {}) {
  return ["active", "legacy-environment-active"].includes(setup.activation);
}
// The connection badge describes the adapter. Only the token report can establish grants.
function tokenCheckState() {
  const report = currentTokenReport();
  if (!report?.tokenId) return "unknown";
  const privileges = state.management.privileges;
  const actions = privileges?.state === "known" ? privileges.actions.filter(a => a.applicable !== false) : [];
  const machineActions = report.machines.flatMap(applicablePermissionActions);
  if (actions.some(a => a.missing.length) || machineActions.some(a => a.state === "missing")) return "missing";
  if (!actions.length || actions.some(a => a.unknown) || machineActions.some(a => a.state !== "granted")) return "unknown";
  return "verified";
}
// The privilege names the token is missing, across installation-wide actions and each machine.
function tokenMissingPrivileges() {
  const names = new Set(), report = currentTokenReport(), privileges = state.management?.privileges;
  if (privileges?.state === "known") for (const a of privileges.actions) if (a.applicable !== false) a.missing.forEach((p) => names.add(p));
  for (const m of report?.machines || []) for (const a of applicablePermissionActions(m)) if (a.state === "missing") (a.missing || []).forEach((group) => names.add([].concat(group).join(" or ")));
  return [...names];
}
function renderSettings() {
  if (!state.config) return;
  const demo = state.config.mode === "demo";
  $("#settingsConnection").textContent = demo ? "Demo inventory" : connectionActive() ? "Configured and active" : "Not connected";
  $("#settingsMode").textContent = demo ? "Synthetic demo" : "Real mode";
  const installPill = $("#installPill");
  if (installPill) {
    const [tone, text] = demo ? ["busy", "Demo"] : connectionActive() ? ["ok", "Connected"] : ["warn", "Not connected"];
    installPill.className = `pill ${tone}`; installPill.textContent = text;
  }
  $("#settingsMutations").innerHTML = `${state.config.mutationsEnabled ? "Management is on" : "Read-only"}${state.management?.controllable ? ' <button class="btn small btn-quiet" type="button" data-open-management>Manage</button>' : state.config.mutationsEnabled ? " (set in the server configuration)" : ""}`;
  $("#settingsConsole").textContent = state.consoles?.serverFile ? "Configured on the server" : state.config.capabilities.console ? "Available per instance" : "Not available: no console broker on this server";
  const setup = state.onboarding || { allowlists: {} }, active = connectionActive(setup), nodes = setup.allowlists?.nodes || [];
  $("#wizardConnectionBadge").textContent = setup.configured ? "Saved" : "Not saved";
  // Once connected, this card is the summary of the connection, and the same sign-in repairs
  // permissions instead of making another token. The form to change it stays folded away.
  const managed = setup.activation === "active", kept = managed && adminSignIn();
  const canRepair = managed && !demo && state.role === "owner";
  const check = managed ? tokenCheckState() : "unknown";
  const lacking = check === "missing" ? tokenMissingPrivileges() : [];
  const permissionText = check === "verified" ? '<span class="perm-status ok"><span class="dot ok" aria-hidden="true"></span>All permissions OK</span>'
    : check === "missing" ? `<span class="perm-status missing"><span class="dot failed" aria-hidden="true"></span>Missing ${plural(lacking.length || 1, "permission")}${lacking.length ? ": " + esc(lacking.join(", ")) : ""}</span>${canRepair ? ' <button type="button" class="btn small btn-primary" data-fix-permissions>Fix permissions</button>' : ""}`
    : '<span class="perm-status">Not checked yet. Refresh to check again.</span>';
  const editing = !demo && (!active || state.editConnection || state.setupConnect);
  $("#connectionEditor").classList.toggle("hidden", !editing);
  $("#settingsLede").classList.toggle("hidden", active || demo);
  $("#changeConnectionBtn").classList.toggle("hidden", !active || demo);
  $("#changeConnectionBtn").textContent = state.editConnection ? "Hide connection settings" : "Change connection";
  $("#changeConnectionBtn").setAttribute("aria-expanded", String(Boolean(state.editConnection)));
  $("#adminSetupCard").classList.toggle("hidden", demo);
  $("#adminSetupCard").classList.toggle("connected", managed);
  $("#adminSetupTitle").innerHTML = managed ? `<span class="dot ok" aria-hidden="true"></span>Connected to ${esc(String(setup.endpoint).replace(/^https:\/\//, ""))}` : "Let LabOps set it up";
  $("#connectionFacts").classList.toggle("hidden", !managed);
  const focusedRepair = $("#connectionFacts [data-fix-permissions]:focus");
  updateMarkup($("#connectionFacts"), !managed ? "" : [
    ["Token", esc(setup.tokenId)], ["Hosts", nodes.map(esc).join(", ")],
    ["Certificate", setup.certificate?.confirmed ? `Pinned certificate · ending <code class="fingerprint">${esc(fingerprintText(setup.certificate.fingerprint).slice(-11))}</code>` : "Trusted by this server’s certificate authorities"],
    ["Permissions", permissionText],
    ["Saved sign-in", kept ? esc(kept.username) + " " + helpButton("adminSignInHelp", "About the saved Proxmox sign-in",
      `Encrypted on this server since ${new Date(kept.savedAt).toLocaleDateString()}. Used only to repair permissions for the LabOps API token.`) : "Not saved"],
  ].map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join(""));
  $("#proxmoxAdminForget").classList.toggle("hidden", !kept);
  $("#adminSetupText").hidden = managed;
  $("#proxmoxAdminBtn").classList.toggle("hidden", managed);
  $("#manualTokenRepair").hidden = !canRepair;
  if (focusedRepair && !focusedRepair.isConnected)
    ($("#connectionFacts [data-fix-permissions]") || $("#permissionsTitle")).focus({ preventScroll:true });
  if (document.activeElement !== $("#proxmoxEndpoint")) $("#proxmoxEndpoint").value = setup.endpoint || "";
  if (document.activeElement !== $("#proxmoxTokenId")) $("#proxmoxTokenId").value = setup.tokenId || "";
  $("#testConnectionBtn").disabled = !setup.configured || demo;
  $("#saveConnectionBtn").disabled = demo;
  $("#wizardActivationBadge").textContent = active ? "Connected" : "Not connected";
  $("#activateSettingsBtn").classList.toggle("hidden", demo || active || !setup.configured || !nodes.length);
  $("#wizardReview").innerHTML = demo ? `<p class="hint">Connection setup is unavailable in demo mode.</p>`
    : setup.activation === "legacy-environment-active" ? `<p class="hint">Using the server configuration. Saving a connection here replaces it.</p>`
      : active ? ""
        : setup.configured ? `<p class="hint warn">A connection to ${esc(setup.endpoint)} is saved but not in use yet. ${nodes.length ? "Apply it, or check it again below." : "Check it below to finish."}</p>` : "";
}
function fingerprintText(hex) {
  return String(hex || "").toUpperCase().match(/.{1,2}/g)?.join(":") || "";
}
function normalizeEndpoint(value) {
  let text = value.trim();
  if (!text) return text;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `https://${text}`;
  try {
    const url = new URL(text);
    // Proxmox serves its API on 8006 unless a proxy is in front of it.
    if (!url.port && !/:443(\/|$)/.test(text)) url.port = "8006";
    return url.origin;
  } catch { return text; }
}
const CONNECT_FAILURES = {
  refused: ["Nothing answered at that address", "The address may be wrong, or Proxmox isn’t listening on that port. Proxmox normally uses port 8006."],
  timeout: ["LabOps couldn’t reach that address in time", "Check the address, and that the machine running LabOps can reach Proxmox on your network."],
  unreachable: ["That address isn’t reachable from the LabOps server", "Check the address, and that both machines are on a network that can reach each other."],
  "not-https": ["Something answered, but not with HTTPS", "Check the port. Proxmox serves its interface over HTTPS on port 8006."],
  "not-proxmox": ["That address answered, but not like Proxmox", "Check that the address and port are the ones you use to open the Proxmox web interface."],
  "ca-file": ["The server’s certificate authority file can’t be read", "The file named in the server’s PROXMOX_CA_FILE setting is missing or unreadable."],
  failed: ["The connection failed", "LabOps couldn’t tell why. The LabOps server log has the details."],
};
const CERTIFICATE_REASONS = {
  "certificate-untrusted": ["Confirm this is your Proxmox server", "Proxmox signs its own certificate, so LabOps can’t verify it by itself. That is normal. Compare the fingerprint below with the one Proxmox shows. Once you confirm, LabOps accepts only this exact certificate."],
  "certificate-name": ["The certificate doesn’t list this address", "This usually happens when you connect by IP address and the certificate names the host. Compare the fingerprint below with the one Proxmox shows. Once you confirm, LabOps accepts only this exact certificate."],
  "certificate-expired": ["The certificate has expired or isn’t valid yet", "Check the dates below and the clock on both machines. If this is the certificate Proxmox shows, you can still confirm it, and LabOps will accept only this exact certificate."],
  "certificate-changed": ["Proxmox is presenting a different certificate than the one you confirmed", "This happens when Proxmox renews its certificate. It can also mean something is sitting between LabOps and Proxmox, so compare the fingerprint again before confirming."],
};
function connectProblem(title, detail) {
  return `<div class="result bad" data-result="problem"><span class="mark no">!</span><div><strong>${esc(title)}</strong><small>${esc(detail)}</small></div></div>`;
}
function certificatePanel(tls) {
  const [title, detail] = CERTIFICATE_REASONS[tls.reason] || CERTIFICATE_REASONS["certificate-untrusted"], c = tls.certificate;
  const day = (value) => (value ? new Date(value).toLocaleDateString() : "unknown");
  return `<div class="result cert" data-result="certificate" data-reason="${esc(tls.reason)}"><div class="grow">
    <strong>${esc(title)}</strong><small>${esc(detail)}</small>
    <dl class="facts"><div><dt>Fingerprint</dt><dd><code id="certFingerprint" class="fingerprint">${esc(fingerprintText(c.fingerprint))}</code></dd></div>
      <div><dt>Issued to</dt><dd>${esc(c.subject || "not stated")}</dd></div><div><dt>Issued by</dt><dd>${esc(c.issuer || "not stated")}</dd></div>
      <div><dt>Valid</dt><dd>${esc(day(c.validFrom))} to ${esc(day(c.validTo))}</dd></div></dl>
    <p class="where">In the Proxmox web interface, select the node, then <strong>System</strong>, then <strong>Certificates</strong>, and read the Fingerprint column. From a Proxmox shell: <code>openssl x509 -noout -fingerprint -sha256 -in /etc/pve/local/pve-ssl.pem</code> (use <code>pveproxy-ssl.pem</code> if you installed your own certificate).</p>
    <p id="certError" class="form-error" role="alert"></p>
    <div class="actions"><button class="btn btn-primary" type="button" data-confirm-certificate="${esc(c.fingerprint)}">They match, trust this certificate</button></div>
  </div></div>`;
}
function renderDiagnostics(result) {
  state.diagnostics = result;
  const tls = result.tls, res = result.resources, missing = result.permissions?.missing || [];
  const ready = tls.state === "verified" && result.authentication.state === "accepted" && result.permissions.state === "read-ready";
  $("#connectionDiagnostics").innerHTML = tls.state !== "verified"
    ? (tls.certificate ? certificatePanel(tls) : connectProblem(...(CONNECT_FAILURES[tls.reason] || CONNECT_FAILURES.failed)))
    : result.authentication.state !== "accepted"
      ? connectProblem("Proxmox rejected the token", "Check the token ID and the secret. Proxmox shows the secret only once, when the token is created, so you may need to make a new token.")
      : result.permissions?.state === "unknown" ? connectProblem("Permission check unavailable", "Proxmox accepted the token. Check the connection again to read its permissions and inventory.")
      : !ready
        ? connectProblem("The token works, but it can’t read enough", `It is missing ${missing.join(", ") || "the audit privileges"}. Use “Set up Proxmox for me” above, or the commands under “I’d rather create the token myself”.`)
        : `<div class="result ok" data-result="ready"><span class="mark yes">✓</span><div><strong>Proxmox answered and accepted the token</strong><small>It reported ${plural(res.nodes.length, "host")}, ${plural(res.vms.length, "VM")}, ${plural(res.templates.length, "template")} and ${plural(res.storages.length, "storage pool")}. ${tls.trust === "confirmed-certificate" ? "LabOps is using the certificate you confirmed." : "The certificate was verified."}</small></div></div>`;
  $("#scopeCard").classList.toggle("hidden", !ready);
  if (!ready) return;
  const saved = state.onboarding?.allowlists || {}, restore = (saved.nodes || []).length > 0;
  const groups = [
    ["nodes", "Hosts", res.nodes.map((value) => ({ value, label: value }))],
    ["vmIds", "Virtual machines", res.vms.map((item) => ({ value: item.vmid, label: `${item.name} (VM ${item.vmid} on ${item.node})` }))],
    ["templateIds", "Templates", res.templates.map((item) => ({ value: item.vmid, label: `${item.name} (template ${item.vmid} on ${item.node})` }))],
    ["storages", "Storage", res.storages.map((value) => ({ value, label: value }))],
  ];
  $("#scopeChoices").innerHTML = groups.map(([key, title, rows]) => `<fieldset><legend>${esc(title)}</legend>${rows.length ? rows.map((row) => `<label class="check-line"><input type="checkbox" data-scope="${key}" value="${esc(row.value)}" ${!restore || (saved[key] || []).map(String).includes(String(row.value)) ? "checked" : ""}> ${esc(row.label)}</label>`).join("") : `<p class="muted">None found</p>`}</fieldset>`).join("");
}
// Checked in the browser before anything is sent, so a typo is pointed out next to its field.
function connectionFormProblem() {
  const endpoint = normalizeEndpoint($("#proxmoxEndpoint").value), tokenId = $("#proxmoxTokenId").value.trim();
  const secret = $("#proxmoxTokenSecret").value, needSecret = $("#proxmoxTokenSecret").required;
  let url = null; try { url = new URL(endpoint); } catch {}
  if (!url || url.protocol !== "https:") return ["proxmoxEndpoint", "Enter the address you use for the Proxmox web interface, such as 10.0.0.10 or pve.example.lan."];
  if (!/^[^\s=!]+@[^\s=!]+![A-Za-z0-9._-]+$/.test(tokenId)) return ["proxmoxTokenId", "A token ID looks like user@realm!name, for example labops@pve!labops."];
  if ((needSecret || secret) && !/^\S{16,}$/.test(secret.trim()))
    return ["proxmoxTokenSecret", "Paste the token secret: the long value Proxmox showed once when the token was made."];
  return null;
}
function clearConnectionProblems() {
  $("#wizardConnectionError").textContent = "";
  for (const id of ["proxmoxEndpoint", "proxmoxTokenId", "proxmoxTokenSecret"]) {
    $("#" + id).removeAttribute("aria-invalid");
    document.getElementById(id + "Problem")?.remove();
  }
}
function showConnectionProblem(id, text) {
  const input = $("#" + id);
  input.setAttribute("aria-invalid", "true");
  const note = document.createElement("p");
  note.id = id + "Problem"; note.className = "field-error"; note.textContent = text;
  input.setAttribute("aria-describedby", note.id);
  input.insertAdjacentElement("afterend", note);
  input.focus();
}
async function saveProxmoxConnection(event) {
  event.preventDefault();
  const button = $("#saveConnectionBtn");
  clearConnectionProblems();
  const problem = connectionFormProblem();
  if (problem) return showConnectionProblem(...problem);
  button.disabled = true;
  try {
    const endpoint = normalizeEndpoint($("#proxmoxEndpoint").value);
    $("#proxmoxEndpoint").value = endpoint;
    state.onboarding = await api("/settings/proxmox", { method: "PUT", body: JSON.stringify({
      endpoint, tokenId: $("#proxmoxTokenId").value.trim(), tokenSecret: $("#proxmoxTokenSecret").value,
    }) });
    $("#proxmoxTokenSecret").value = "";
    $("#proxmoxTokenSecret").required = false;
    state.diagnostics = null;
    renderSettings();
  } catch (error) {
    // Keep what was typed (including the secret) so a fix does not mean pasting it again.
    $("#wizardConnectionError").textContent = error.message;
    return;
  } finally { button.disabled = state.config.mode === "demo"; }
  await testProxmoxConnection();
}
async function testProxmoxConnection() {
  const button = $("#testConnectionBtn");
  $("#wizardConnectionError").textContent = "";
  $("#scopeCard").classList.add("hidden");
  $("#connectionDiagnostics").innerHTML = `<div class="result" data-result="checking"><span class="dot busy"></span><div><strong>Contacting Proxmox…</strong></div></div>`;
  button.disabled = true;
  try {
    renderDiagnostics(await api("/settings/proxmox/test", { method: "POST" }));
  } catch (error) {
    $("#connectionDiagnostics").innerHTML = "";
    $("#wizardConnectionError").textContent = error.message;
  } finally { button.disabled = false; }
}
async function confirmCertificate(button) {
  button.disabled = true;
  try {
    state.onboarding = await api("/settings/proxmox/certificate", { method: "PUT", body: JSON.stringify({ fingerprint: button.dataset.confirmCertificate }) });
    renderSettings();
  } catch (error) {
    button.disabled = false;
    return void ($("#certError").textContent = error.message);
  }
  await testProxmoxConnection();
}
async function saveScope(event) {
  event.preventDefault();
  const selected = (key) => $$(`[data-scope="${key}"]:checked`).map((input) => key.endsWith("Ids") ? Number(input.value) : input.value);
  const button = $("#scopeSubmit");
  $("#scopeError").textContent = "";
  button.disabled = true;
  try {
    state.onboarding = await api("/settings/proxmox/scope", { method: "PUT", body: JSON.stringify({
      nodes: selected("nodes"), vmIds: selected("vmIds"), templateIds: selected("templateIds"), storages: selected("storages"),
    }) });
    await activateSettings();
  } catch (error) { $("#scopeError").textContent = error.message; }
  finally { button.disabled = false; }
}
async function activateSettings() {
  const button = $("#activateSettingsBtn");
  $("#scopeError").textContent = "";
  button.disabled = true;
  try {
    state.onboarding = await api("/settings/proxmox/activate", { method: "POST" });
    notice("Connected to Proxmox. The connection is read-only.");
    await loadAll();
    if (state.setupConnect) { leaveSetupConnect(); enterSetupSophos(); }
  } catch (error) {
    ($("#scopeCard").classList.contains("hidden") ? $("#wizardConnectionError") : $("#scopeError")).textContent = error.message;
    renderSettings();
  } finally { button.disabled = false; }
}
/* The connect step of first-run setup: the same connection section, shown on its own right after
   the administrator is created. Skipping leaves everything as it is; Lab then offers the same step. */
function enterSetupConnect() {
  state.setupConnect = true;
  document.body.classList.add("setup-connect");
  $("#setupStepLabel").classList.remove("hidden");
  $("#skipConnectBtn").classList.remove("hidden");
  $("#settingsTitle").textContent = "Connect your Proxmox server";
  $("#tokenHelp").open = false;
  go("system/proxmox");
}
/* Step 3 of first-run setup: Sophos Fusion, optional. Skipping or finishing ends the wizard for good;
   the getting-started checklist on Lab keeps anything skipped one click away. */
function enterSetupSophos() {
  state.setupSophos = true;
  document.body.classList.add("setup-sophos");
  go("system/sophos");
  queueMicrotask(() => $("#sophosSetupTitle")?.focus({ preventScroll: true }));
}
function leaveSetupSophos(finished = true) {
  state.setupSophos = false;
  document.body.classList.remove("setup-sophos");
  if (!finished) return;
  saveOnboarding({ wizardDone: true });
  go("lab");
}
async function saveOnboarding(change) {
  try { state.onboardingPrefs = await api("/onboarding", { method: "POST", body: JSON.stringify(change) }); }
  catch { state.onboardingPrefs = { ...(state.onboardingPrefs || {}), ...change }; }
  renderGettingStarted();
}
// The checklist's simulation item is done once an owner has opened Simulations → Setup. It is saved on the server
// (onboarding.json, per installation), so it does not reset on another address, browser or device.
const SIM_SETUP_SEEN_KEY = "labops.simSetupSeen"; // where 1.2.0 and earlier kept it, per browser
let simSetupMarked = false; // opened here before the saved preferences arrived
function simSetupSeen() { return simSetupMarked || state.onboardingPrefs?.simSetupSeen === true; }
function markSimSetupSeen() {
  if (state.role !== "owner" || !state.csrf || simSetupSeen()) return;
  simSetupMarked = true;
  saveOnboarding({ simSetupSeen: true });
}
// One-time move of the old per-browser flag to the server; the browser copy is removed once the server has it.
async function migrateSimSetupSeen() {
  let old = false;
  try { old = localStorage.getItem(SIM_SETUP_SEEN_KEY) === "1"; } catch {}
  if (!old) return false;
  let changed = false;
  if (!simSetupSeen()) {
    try { state.onboardingPrefs = await api("/onboarding", { method: "POST", body: JSON.stringify({ simSetupSeen: true }) }); changed = true; }
    catch { return false; } // try again next time
  }
  try { localStorage.removeItem(SIM_SETUP_SEEN_KEY); } catch {}
  return changed;
}
async function maybeStartWizard() {
  if (state.role !== "owner" || state.mustChangePassword || !state.config || state.config.mode === "demo") return;
  let prefs;
  try { prefs = await api("/onboarding"); } catch { return; }
  try { state.simDefaultTarget = (await api("/sophos/simulations/settings")).targetVmid || null; } catch { state.simDefaultTarget = null; }
  // Set the preferences and decide on the setup steps in the same tick, so nothing sees one without the other.
  state.onboardingPrefs = prefs;
  renderGettingStarted();
  migrateSimSetupSeen().then((changed) => { if (changed) renderGettingStarted(); });
  if (state.onboardingPrefs.wizardDone || state.setupConnect || state.setupSophos) return;
  // An installation that is already connected has nothing to walk through.
  if (state.adapterActive) return saveOnboarding({ wizardDone: true });
  enterSetupConnect();
}
function renderGettingStarted() {
  const root = $("#gettingStarted");
  if (!root) return;
  const prefs = state.onboardingPrefs;
  const items = [
    { label: "Create the administrator", done: true },
    { label: "Connect Proxmox", done: Boolean(state.adapterActive), href: "#/system/proxmox" },
    { label: "Connect Sophos Fusion (optional)", done: Boolean(state.sophos?.connected), href: "#/system/sophos" },
    { label: "Check simulation setup (optional)", done: simSetupSeen(), href: "#/simulations/setup" },
  ];
  const show = Boolean(prefs) && state.role === "owner" && state.config?.mode !== "demo" && !prefs.checklistDismissed &&
    !state.setupConnect && !state.setupSophos && items.some(i => !i.done);
  root.hidden = !show;
  if (!show) return void (root.innerHTML = "");
  const left = items.filter(i => !i.done).length;
  updateMarkup(root, `<div class="gs-head"><h2 id="gettingStartedTitle">Getting started <span class="count-tag">${left} left</span></h2>
    <button type="button" class="btn small btn-quiet" data-dismiss-checklist>Dismiss</button></div>
    <ol>${items.map(i => `<li class="${i.done ? "done" : ""}"><span class="gs-mark" aria-hidden="true">${i.done ? "✓" : ""}</span>
      <span class="gs-label">${esc(i.label)}${i.done ? '<span class="sr-only"> (done)</span>' : ""}</span>
      ${!i.done && i.href ? `<a class="btn small" href="${i.href}">Set up</a>` : ""}</li>`).join("")}</ol>`);
}
function leaveSetupConnect() {
  state.setupConnect = false;
  document.body.classList.remove("setup-connect");
  if (state.config) renderVms();
  renderSettings();
  $("#setupStepLabel").classList.add("hidden");
  $("#skipConnectBtn").classList.add("hidden");
  $("#settingsTitle").textContent = "Proxmox connection";
}
/* One-time Proxmox administrator sign-in. "connect" makes LabOps its own token; "repair" gives the
   token already in use the permissions it is missing. The password lives only in the dialog field
   and is cleared as soon as the dialog closes. */
const adminSignIn = () => (state.onboarding?.adminSignIn?.saved ? state.onboarding.adminSignIn : null);
function finishRepair(result) {
  state.onboarding = result.onboarding;
  state.management = result.management;
  const still = result.management?.privileges?.state === "known" ? [...new Set(result.management.privileges.actions.flatMap((a) => a.missing))] : [];
  const incomplete = result.management?.privileges?.state !== "known" || result.management.privileges.actions.some(a => a.unknown);
  notice(still.length ? `Proxmox accepted the change, but the token is still missing ${still.join(", ")}. Something in Proxmox is overriding it; check the token’s permissions there.`
    : incomplete ? "Proxmox accepted the update. Some permission checks are still unknown." : "Proxmox permissions updated. All permissions OK.");
}
async function forgetProxmoxAdmin() {
  try {
    state.onboarding = await api("/settings/proxmox/admin-credential", { method: "DELETE" });
    renderSettings();
    notice("Forgotten. LabOps will ask for the Proxmox administrator sign-in when it next needs it.");
  } catch (failure) { notice(failure.message); }
}
function openProxmoxAdmin(mode) {
  if (state.role !== "owner") return;
  const repair = mode === "repair", saved = repair && adminSignIn();
  state.proxmoxAdmin = { mode, usingSaved:Boolean(saved), fingerprint:null };
  $("#proxmoxAdminTitle").textContent = repair ? "Repair LabOps token permissions" : "Set up Proxmox for me";
  $("#proxmoxAdminSub").textContent = repair
    ? `${saved ? "Use the saved sign-in for " + saved.username : "Sign in as a Proxmox administrator"} on ${state.onboarding?.endpoint || "your Proxmox server"} to apply this installation-wide token repair.`
    : "Sign in as a Proxmox administrator. LabOps uses the sign-in to:";
  const token = state.onboarding?.tokenId || "its token";
  $("#proxmoxAdminPlan").innerHTML = (repair
    ? ["Create or extend the shared LabOps role with privileges for LabOps features, including guest-agent commands. Other identities using this role can gain privileges.",
      `Grant the role to ${token.split("!")[0]} across Proxmox and at its existing ACL paths. If ${token} uses separate privileges, grant the role to the token too.`,
      "The LabOps management setting stays as it is."]
    : ["create a role named LabOps with the permissions LabOps features use", "create the user labops@pve and an API token for it, with that role across Proxmox",
      "save the token here, read-only, so you can choose what LabOps sees next"]).map((line) => `<li>${esc(line)}</li>`).join("");
  $("#proxmoxAdminAddressRow").classList.toggle("hidden", repair);
  $("#proxmoxAdminAddress").required = !repair;
  $("#proxmoxAdminAddress").value = $("#proxmoxEndpoint").value || "";
  $("#proxmoxAdminCredentials").hidden = Boolean(saved);
  $("#proxmoxAdminRetention").hidden = Boolean(saved);
  $("#proxmoxAdminUser").disabled = $("#proxmoxAdminPassword").disabled = Boolean(saved);
  $("#proxmoxAdminKeep").checked = false;
  $("#proxmoxAdminPassword").value = "";
  $("#proxmoxAdminResult").innerHTML = $("#proxmoxAdminError").textContent = "";
  $("#proxmoxAdminSubmit").textContent = repair ? "Repair token permissions" : "Sign in and set up";
  if (!$("#proxmoxAdminDialog").open) $("#proxmoxAdminDialog").showModal();
  queueMicrotask(() => (saved ? $("#proxmoxAdminDialog .actions [value=cancel]") : repair ? $("#proxmoxAdminPassword") : $("#proxmoxAdminAddress")).focus());
}
async function submitProxmoxAdmin(event) {
  if (event.submitter?.value === "cancel") return $("#proxmoxAdminDialog").close();
  event.preventDefault();
  const pending = state.proxmoxAdmin, repair = pending.mode === "repair", button = $("#proxmoxAdminSubmit"), error = $("#proxmoxAdminError");
  const label = button.textContent;
  error.textContent = "";
  button.disabled = true;
  button.textContent = pending.usingSaved ? "Repairing…" : "Signing in…";
  try {
    const endpoint = repair ? undefined : normalizeEndpoint($("#proxmoxAdminAddress").value);
    if (!repair) $("#proxmoxAdminAddress").value = endpoint;
    const result = await api("/settings/proxmox/admin-setup", { method: "POST", body: JSON.stringify(pending.usingSaved ? {useSaved:true} : {
      username: $("#proxmoxAdminUser").value.trim(), password: $("#proxmoxAdminPassword").value, keep: $("#proxmoxAdminKeep").checked,
      ...(repair ? {} : { endpoint, ...(pending.fingerprint ? { fingerprint: pending.fingerprint } : {}) }),
    }) });
    if (result.state === "certificate") {
      // Nothing was sent to Proxmox yet. The sign-in goes only after this certificate is confirmed.
      const [title, detail] = CERTIFICATE_REASONS[result.reason] || CERTIFICATE_REASONS["certificate-untrusted"], c = result.certificate;
      return void ($("#proxmoxAdminResult").innerHTML = `<div class="result cert" data-result="certificate"><div class="grow"><strong>${esc(title)}</strong><small>${esc(detail)} Your sign-in has not been sent yet.</small>
        <dl class="facts"><div><dt>Fingerprint</dt><dd><code class="fingerprint">${esc(fingerprintText(c.fingerprint))}</code></dd></div><div><dt>Issued to</dt><dd>${esc(c.subject || "not stated")}</dd></div></dl>
        <p class="where">In the Proxmox web interface, select the node, then <strong>System</strong>, then <strong>Certificates</strong>, and read the Fingerprint column.</p>
        <div class="actions"><button class="btn btn-primary" type="button" data-admin-certificate="${esc(c.fingerprint)}">They match, trust it and sign in</button></div></div></div>`);
    }
    if (result.state !== "done") {
      const [title, detail] = repair && /^certificate/.test(result.reason) ? ["Proxmox is presenting a different certificate than the one you confirmed", "Check the connection under System first."]
        : CONNECT_FAILURES[result.reason] || CONNECT_FAILURES.failed;
      return void (error.textContent = `${title}. ${detail}`);
    }
    $("#proxmoxAdminDialog").close();
    if (repair) { finishRepair(result); return void (await loadAll()); }
    state.onboarding = result.onboarding;
    state.diagnostics = null;
    $("#proxmoxTokenSecret").required = false;
    renderSettings();
    notice(`LabOps created its own Proxmox token, ${result.tokenId}.`);
    await testProxmoxConnection();
  } catch (failure) {
    // The dialog stays open on a refusal, so say so where the person is looking and make retyping one step.
    if (pending.usingSaved) {
      try { state.onboarding = await api("/settings/proxmox"); } catch {}
      if (!adminSignIn()) openProxmoxAdmin("repair");
    }
    error.textContent = failure.message;
    error.scrollIntoView({ block: "nearest" });
    if (!$("#proxmoxAdminPassword").disabled) $("#proxmoxAdminPassword").select();
  }
  finally { button.disabled = false; button.textContent = label; }
}
async function copyTokenScript() {
  const button = $("#copyTokenScript"), text = $("#tokenScript").textContent;
  try { await navigator.clipboard.writeText(text); button.textContent = "Copied"; }
  catch {
    // Clipboard access can be refused; select the text so it can be copied by hand.
    const range = document.createRange();
    range.selectNodeContents($("#tokenScript"));
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    button.textContent = "Selected. Press Ctrl+C or ⌘C";
  }
  setTimeout(() => (button.textContent = "Copy commands"), 2500);
}
function renderServiceHealth() {
  const root = $("#serviceHealth"), data = state.serviceHealth;
  // A server with no health checks set up has nothing to show, so the card isn't drawn.
  root.closest(".card").classList.toggle("hidden", Boolean(state.adapterActive) && !data?.checks?.length);
  if (!data?.checks?.length)
    return (root.innerHTML = `<p class="muted">${esc(data?.note || "No health checks are configured on this server.")}</p>`);
  root.innerHTML = data.checks.map((check) => `<div class="row"><div class="grow"><strong>${esc(check.name)}</strong><small>${esc(check.error || (check.latencyMs == null ? "Fixed endpoint check" : `${check.latencyMs} ms, HTTP ${check.statusCode ?? "—"}`))}</small></div><span class="chip ${esc(check.state)}">${esc(check.state)}</span></div>`).join("");
}

/* ---------- Software updates ---------- */
async function loadUpdates(forceCheck = false) {
  // Version is public; the updater status/settings are owner-only. Operators still see the version.
  try {
    const version = await api("/version");
    state.updates = { ...(state.updates || {}), version };
    if (state.role === "owner") {
      const status = await api("/updates/status");
      state.updates = { ...state.updates, settings: status.settings, status: status.status, updater: status.updater, version: status.version };
      if (forceCheck) {
        state.updates.checking = true; renderUpdates();
        const check = await api("/updates/check");
        state.updates = { ...state.updates, check, checking: false };
      }
      if (status.whatsNew?.show && !state.whatsNewShown) { state.whatsNewShown = true; openWhatsNew(status.whatsNew.version, true); }
    }
  } catch (error) {
    state.updates = { ...(state.updates || {}), error: error.message };
  }
  renderUpdates();
}
// Same rules as the server: a leading "v" is ignored and a release outranks its pre-releases.
function newerVersion(a, b) {
  const parse = (v) => /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(String(v || "").trim());
  const pa = parse(a), pb = parse(b);
  if (!pa || !pb) return false;
  for (let i = 1; i <= 3; i++) if (+pa[i] !== +pb[i]) return +pa[i] > +pb[i];
  if ((pa[4] || "") === (pb[4] || "")) return false;
  if (!pa[4]) return true;
  if (!pb[4]) return false;
  return pa[4].localeCompare(pb[4], undefined, { numeric: true }) > 0;
}
// Remember whether the last input was a pointer or the keyboard, so focus rings on drop-downs show for
// keyboard users only (browsers treat a clicked <select> as focus-visible).
addEventListener("pointerdown", () => { document.documentElement.dataset.input = "pointer"; }, true);
addEventListener("keydown", (event) => { if (!event.metaKey && !event.ctrlKey && !event.altKey) document.documentElement.dataset.input = "keyboard"; }, true);
/* ---------- What's new ---------- */
// A small, safe Markdown subset for release notes: headings, bullets, paragraphs, **bold**, `code`
// and https links. Everything is escaped first, so notes can never inject markup.
function renderMarkdown(md) {
  const inline = (text) => esc(text)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/(^|[\s(])(https:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener">$2</a>');
  const out = [];
  let list = null, para = [];
  const flushPara = () => { if (para.length) out.push(`<p>${inline(para.join(" "))}</p>`); para = []; };
  const flushList = () => { if (list) out.push(`<ul>${list.map((item) => `<li>${inline(item)}</li>`).join("")}</ul>`); list = null; };
  for (const raw of String(md || "").split(/\r?\n/)) {
    const line = raw.trimEnd();
    let m;
    if (!line.trim()) { flushPara(); flushList(); continue; }
    if ((m = /^(#{1,4})\s+(.*)$/.exec(line))) {
      flushPara(); flushList();
      const level = Math.min(4, m[1].length + 1);
      out.push(`<h${level}>${inline(m[2])}</h${level}>`);
      continue;
    }
    if ((m = /^\s*[-*]\s+(.*)$/.exec(line))) { flushPara(); (list ||= []).push(m[1]); continue; }
    if (list && /^\s{2,}\S/.test(raw)) { list[list.length - 1] += ` ${line.trim()}`; continue; }
    flushList(); para.push(line.trim());
  }
  flushPara(); flushList();
  return out.join("");
}
async function openWhatsNew(version, afterUpgrade = false) {
  const dialog = $("#whatsNewDialog");
  if (!dialog) return;
  // After an upgrade it shows once: closing it tells the server this version has been seen.
  if (afterUpgrade) dialog.addEventListener("close", () => api("/updates/whats-new/seen", { method: "POST", body: "{}" }).catch(() => {}), { once: true });
  const current = state.updates?.version?.version;
  $("#whatsNewTitle").textContent = `What\u2019s new in LabOps ${version}`;
  $("#whatsNewKicker").textContent = afterUpgrade ? `LabOps was upgraded to ${version}` : version === current ? "You\u2019re on this version" : `Available \u00b7 you\u2019re on ${current || "?"}`;
  $("#whatsNewBody").innerHTML = '<p class="muted">Loading\u2026</p>';
  $("#whatsNewLink").href = `https://github.com/jclark2496/labops-public/releases/tag/v${encodeURIComponent(version)}`;
  if (!dialog.open) dialog.showModal();
  try {
    const data = await api(`/updates/whats-new?version=${encodeURIComponent(version)}`);
    if (data.url) $("#whatsNewLink").href = data.url;
    $("#whatsNewBody").innerHTML = data.notes ? renderMarkdown(data.notes) : '<p class="muted">No highlights were published for this version.</p>';
  } catch (error) {
    $("#whatsNewBody").innerHTML = `<p class="muted">Couldn\u2019t load the highlights: ${esc(error.message)}</p>`;
  }
}
function renderUpdates() {
  const root = $("#updatesPanel");
  if (!root) return;
  const u = state.updates;
  if (!u) { loadUpdates(); return; }
  if (u.error) return (root.innerHTML = `<p class="muted">Updates unavailable: ${esc(u.error)}</p>`);
  const v = u.version || {};
  const owner = state.role === "owner";
  const check = u.check || u.settings?.lastResult;
  const latest = check?.latest;
  const available = Boolean(latest && newerVersion(latest.version, v.version));
  const channel = u.settings?.channel || v.channel || "stable";
  const st = u.status || {};
  const updater = u.updater || { installed: false };
  const busy = ["upgrading", "rolling-back"].includes(st.state);
  const pill = $("#updatesPill");
  if (pill) {
    const [tone, text] = busy ? ["busy", st.state === "upgrading" ? "Upgrading" : "Rolling back"]
      : available ? ["warn", `${latest.version} available`] : check ? ["ok", "Up to date"] : ["", "Not checked yet"];
    pill.className = `pill ${tone}`.trim(); pill.textContent = text; pill.hidden = false;
  }
  const facts = [`${channel === "beta" ? "Beta" : "Stable"} channel`, `Detect pack ${v.packVersion || "?"}`];
  if (check?.checkedAt) facts.push(`checked ${localStamp(check.checkedAt)}${check.reachable === false ? " (GitHub unreachable)" : ""}`);
  const rows = [`<div class="update-current"><strong>LabOps ${esc(v.version || "?")}</strong><small>${esc(facts.join(" \u00b7 "))}</small></div>`];
  if (!owner) { root.innerHTML = rows.join(""); return; }
  if (st.state && !["idle", "success"].includes(st.state) && !busy)
    rows.push(`<p class="update-note${st.state === "failed" ? " error-text" : ""}">${esc(st.message || st.state)}</p>`);
  const actions = [`<button class="btn small" data-update="check"${u.checking?" disabled":""}>${u.checking?"Checking\u2026":"Check for updates"}</button>`];
  if (available && updater.installed) actions.push(`<button class="btn small btn-primary" data-update="upgrade" data-target="${esc(latest.version)}"${busy ? " disabled" : ""}>Upgrade to ${esc(latest.version)}</button>`);
  if (updater.installed) actions.push(`<button class="btn small btn-quiet" data-update="rollback"${updater.rollbackAvailable && !busy ? "" : " disabled"} title="${esc(updater.rollbackAvailable ? "Restore the previously running version" : "Available after an upgrade")}">Roll back</button>`);
  const notesFor = available ? latest.version : v.version;
  if (notesFor) actions.push(`<button class="btn small" data-whats-new="${esc(notesFor)}">What\u2019s new${available ? ` in ${esc(latest.version)}` : ""}</button>`);
  actions.push(`<label class="inline-select">Channel <select id="updateChannel"><option value="stable"${channel==="stable"?" selected":""}>Stable</option><option value="beta"${channel==="beta"?" selected":""}>Beta</option></select></label>`);
  if (!updater.installed && !state.config?.syntheticData)
    rows.push(`<p class="update-note muted">${updater.seenAt
      ? `The updater last checked in ${esc(localStamp(updater.seenAt))}. Upgrade and Roll back come back as soon as it does again; restarting LabOps restarts it.`
      : "The updater is starting. Upgrade and Roll back appear here once it checks in, usually within a minute."}</p>`);
  rows.push(`<div class="actions update-actions card-foot">${actions.join("")}</div>`);
  if (busy && !u.polling) { u.polling = true; setTimeout(() => { if (state.updates) state.updates.polling = false; loadUpdates(); }, 3000); }
  root.innerHTML = rows.join("");
}

function renderStorage() {
  const pools = state.storage?.storages || [];
  const labels = { images: "VM disks", rootdir: "containers", iso: "ISOs", vztmpl: "container templates", backup: "backups", snippets: "snippets" };
  const rows = pools.map((pool) => {
    const hasUsed = hasMeasurement(pool.used), hasTotal = hasMeasurement(pool.total);
    let reading = "Not reported";
    if (hasUsed && hasTotal) reading = `${bytes(pool.used)} of ${bytes(pool.total)}`;
    else if (hasUsed) reading = `${bytes(pool.used)} used · Capacity not reported`;
    else if (hasTotal) reading = `${bytes(pool.total)} capacity · Usage not reported`;
    const percent = hasUsed && hasTotal && pool.total > 0 ? Math.round(100 * pool.used / pool.total) : null;
    const meter = percent === null ? "" : `<progress max="100" value="${percent}" class="${percent > 85 ? "high" : ""}" aria-label="${percent}% used"></progress>`;
    const content = String(pool.content || "").split(",").map((item) => labels[item] || item).join(", ");
    return `<tr><td><strong>${esc(pool.storage)}</strong> <span class="id">${esc(pool.type)}</span></td><td>${esc(pool.node)}</td><td>${esc(content)}</td><td>${reading}</td><td>${meter}</td></tr>`;
  });
  $("#storageList").innerHTML = rows.length
    ? `<table><thead><tr><th>Storage</th><th>Host</th><th>Holds</th><th>Used</th><th></th></tr></thead><tbody>${rows.join("")}</tbody></table>`
    : '<p class="muted">No storage is visible to LabOps.</p>';
}
/* ---------- Side sheet ---------- */
function openSheet(sheet) {
  if (!state.sheet) state.sheetOpener = document.activeElement;
  state.sheet = sheet;
  state.drafts = {};
  if (sheet.type === "instance") delete state.guestSetup[sheet.id];
  renderSheet(true);
  if (sheet.type === "instance" && vmById(sheet.id)) {
    fetchCredential("vms", sheet.id);
    if (sheet.tab === "overview" && state.role === "owner" && !state.config.syntheticData) loadGuestSetup(sheet.id, true);
  }
  if (sheet.type === "entry") { const e = entryById(sheet.id); if (e) fetchCredential("templates", e.source.vmid); }
  if (sheet.type === "media") { state.mediaUsage = null; loadMediaUsage(); }
  if (sheet.type === "deploy" && sheet.kind) {
    const id = sheet.kind === "template" ? sheet.id : entryById(sheet.id)?.source.vmid;
    if (id) fetchCredential("templates", id);
  }
  if (sheet.type === "build") {
    fetchCredential("image-builds", sheet.id);
    const build = state.imageBuilds.find(b => b.vmid === sheet.id);
    if (build?.localUserAvailable || build?.softwareAvailable) loadImageAccountSetup(sheet);
  }
}
function syncSheetAccess() {
  const open = Boolean(state.sheet), docked = open && state.sheet.type === "instance" && wideScreen.matches;
  $(".app").inert = open && !docked;
  $("#main").inert = open;
  $("#sheet").inert = !open;
  $("#sheet").setAttribute("role", docked ? "region" : "dialog");
  if (open && !docked) $("#sheet").setAttribute("aria-modal", "true");
  else $("#sheet").removeAttribute("aria-modal");
}
function closeSheet() {
  if (!state.sheet) return;
  if (state.sheet.type === "installerAdd") abortInstallerUpload();
  state.sheet = null;
  syncSheetAccess();
  state.drafts = {};
  document.body.classList.remove("docked");
  markCurrent();
  if (state.labBenchFor) { state.labBenchFor = null; state.labBenchOutcomes = new Set(); state.labBenchDesired = {}; }
  state.benchOpen = new Set(["setup", "os"]);
  $("#sheet").classList.remove("open");
  $("#sheet").setAttribute("aria-hidden", "true");
  $("#sheetScrim").classList.add("hidden");
  if (state.sheetOpener?.isConnected && state.sheetOpener.getClientRects().length) state.sheetOpener.focus({ preventScroll: true });
  else $("#main").focus({ preventScroll: true });
  state.sheetOpener = null;
}
function sheetSignature() {
  const endpoint = state.sheet?.type === "instance" && state.protection?.instances?.[state.sheet.id]?.endpoint;
  return JSON.stringify([
    state.sheet, state.inventoryError, vms().map((v) => [v.vmid, v.status, v.name, v.node, v.maxcpu, v.maxmem, v.ipAddresses, v.ipDiscovery, v.deleteEligible]), state.tasks.map((t) => [t.id, t.state, t.outcome, ["software-chrome", "sophos-install"].includes(t.operation) ? t.progress : null, t.chromeObservation]),
    (state.library.entries || []).map((e) => [e.id, e.validation.state]), (state.library.instances || []).map((i) => [i.id, i.state]),
    state.imageBuilds.map((b) => [b.vmid, b.name, b.node, b.status, b.templatePreparationAvailable, b.softwareAvailable]), state.snapshots, state.credentials,
    state.labBench && [state.labBench.deployment, state.labBench.groups.map((g) => g.options.map((o) => o.selectable))],
    state.labBenchProfile, [...state.labBenchOutcomes], state.prepProfile, [...state.templatePreparation.unmanaged], [...state.templatePreparation.managed],
    state.config?.mutationsEnabled, state.consoles, state.guestSetup, state.installers, state.software, state.management?.guestSetup, state.sophos, state.protection, state.sophosInstallers, state.mediaUsage, (state.storage?.images || []).map((i) => i.volid),
    endpoint && endpointConnectivity(endpoint).state,
  ]);
}
function refreshSheet() {
  if (state.sheet?.type === "installerItem") return paintInstallStatus();
  if (!state.sheet || ["deploy", "register", "newBuild", "add", "management", "installerAdd"].includes(state.sheet.type)) return;
  if (sheetSignature() === state.sheetSig) {
    if (state.sheet.type === "instance" && state.sheet.tab === "overview") paintVmUsage($("#sheetBody"));
    return;
  }
  const focused = document.activeElement;
  if (focused && $("#sheet").contains(focused) && ["INPUT", "SELECT", "TEXTAREA"].includes(focused.tagName) && focused.type !== "checkbox"
      && !(state.sheet.accounts && !currentAccountPanel(state.sheet))
      && !(state.sheet.fusion && state.sheet.fusion.scope !== fusionScope(vmById(state.sheet.id)))) return;
  renderSheet();
}
function renderSheet(focus = false) {
  const sheet = state.sheet, root = $("#sheetBody");
  if (!sheet || !state.config) return;
  const html = SHEETS[sheet.type]?.(sheet);
  if (html == null) return closeSheet();
  // A background refresh must not undo what the person did in the panel: keep scroll position and opened sections.
  const scroll = root.scrollTop, opened = focus ? [] : $$("details", root).map((d) => d.open);
  // Named sections keep their state even when the number of sections around them changes.
  const foldKey = (d) => d.id || d.dataset.benchGroup;
  const named = new Map(focus ? [] : $$("details", root).filter(foldKey).map((d) => [foldKey(d), d.open]));
  const previousStrip = root.querySelector(".sheet-tabs");
  const tabScroll = previousStrip?.scrollLeft ?? 0;
  const restoreTab = !focus && previousStrip?.querySelector("[role=tab]:focus");
  // Close any open tip before replacing the sheet DOM (triggers are about to disappear).
  try { labopsTip.hide(); } catch {}
  root.innerHTML = html;
  if (sheet.type === "instance") paintVmUsage(root);
  const sections = $$("details", root);
  if (sections.length === opened.length) sections.forEach((d, i) => (d.open = opened[i]));
  sections.forEach((d) => { if (named.has(foldKey(d))) d.open = named.get(foldKey(d)); });
  for (const [id, value] of Object.entries(state.drafts)) { const el = root.querySelector("#" + CSS.escape(id)); if (el) el.value = value; }
  root.scrollTop = focus ? 0 : scroll;
  state.sheetSig = sheetSignature();
  document.body.classList.toggle("docked", sheet.type === "instance");
  markCurrent();
  $("#sheet").classList.add("open");
  syncSheetAccess();
  $("#sheet").setAttribute("aria-hidden", "false");
  $("#sheetScrim").classList.remove("hidden");
  const strip = root.querySelector(".sheet-tabs");
  if (strip) {
    if (!focus && previousStrip) strip.scrollLeft = tabScroll;
    else {
      const selected = strip.querySelector('[aria-selected="true"]').getBoundingClientRect();
      const bounds = strip.getBoundingClientRect();
      if (selected.right > bounds.right) strip.scrollLeft += selected.right - bounds.right;
      else if (selected.left < bounds.left) strip.scrollLeft -= bounds.left - selected.left;
    }
  }
  SHEETS[sheet.type].bind?.(sheet);
  if (sheet.focusSoftware && $("#targetSoftware")) {
    delete sheet.focusSoftware;
    $("#targetSoftware").focus({ preventScroll: true });
    $("#targetSoftware").scrollIntoView({ block: "start" });
  } else if (focus) (root.querySelector("[data-autofocus]") || $("#sheet")).focus();
  else if (restoreTab) root.querySelector(".sheet-tabs [aria-selected=true]")?.focus({ preventScroll: true });
}
const softwareFromActivity = () => /^activity(?:\/|$)/.test(history.state?.from || "");
const sheetHead = (lead, title, kind, backToLab = false) => `${state.sheet?.fromSoftware ? `<button type="button" class="instance-back" data-return-software><span aria-hidden="true">←</span> Return to ${softwareFromActivity() ? "Activity" : "Software"}</button>` : backToLab ? `<button type="button" class="instance-back" data-close-sheet><span aria-hidden="true">←</span> Back to Lab</button>` : ""}<div class="sheet-head">${lead}<div class="grow">${kind ? `<p class="sheet-kind">${kind}</p>` : ""}<h2 id="sheetTitle">${esc(title)}</h2></div>${backToLab ? "" : `<button class="icon-btn sheet-close" type="button" data-close-sheet aria-label="Close">${ICON.close}</button>`}</div>`;
/* ---------- Management: what LabOps may change ---------- */
function instanceRange() {
  const text = state.management?.controllable && state.management.enabled ? state.management.newInstanceIds : null;
  return text ? text.split("-").map(Number) : null;
}
function deletable(vmid) {
  return state.config?.capabilities.delete && vmById(vmid)?.deleteEligible === true;
}
/* Why changes are off, said once, with the way forward when there is one. */
function managementOff() {
  const m = state.management, reason = m?.controllable ? "browser" : m?.reason || (state.config?.mode === "demo" ? "demo" : "server-configuration");
  return {
    browser: ["LabOps can see this lab but can’t change it yet", "Management is off. Turning it on is a deliberate step and does nothing to any VM by itself.", true],
    demo: ["This demo was started read-only", "Start it with make preview to try actions on the synthetic lab.", false],
    "server-configuration": ["Changes are turned off in this server’s configuration", "This connection comes from the server’s own configuration file, where LABOPS_MUTATIONS_ENABLED is not true. Connect from System instead to control it here.", false],
    "not-connected": ["LabOps isn’t connected to Proxmox", "Connect a Proxmox server first.", false],
  }[reason];
}
/* Guest setup follows management. An authorization given before that was so does not include it. */
const guestSetupIncluded = () => state.management?.guestSetup?.state !== "review-needed";
const readOnlyHint = () => {
  if (canMutate()) return "";
  const [title, detail, canEnable] = managementOff();
  return `<div class="locked" data-locked><div class="grow"><strong>${esc(title)}</strong><small>${esc(detail)}</small></div>${canEnable ? '<button class="btn btn-primary small" type="button" data-open-management>Turn on management</button>' : ""}</div>`;
};
const ACTION_LABELS = {
  power: ["Start, shut down and restart", "instances LabOps can see"],
  snapshots: ["Snapshot, roll back and reset", "instances LabOps can see"],
  deploy: ["Deploy new instances", "Checked source templates, a destination ID and configured storage. Network and hardware requirements depend on the template."],
  delete: ["Delete instances", "only ones made in LabOps’s own ID range"],
  guest: ["Change settings inside Windows guests", "over WinRM, on instances LabOps can see, once each is reachable"],
  guestAgent: ["Turn on WinRM inside Windows guests for you", "through the QEMU guest agent, with one fixed setup"],
  media: ["Add installer media and disk images to the Library", "Proxmox downloads them straight to configured storage"],
};
/* Proxmox's download-url needs Datastore.AllocateTemplate on the storage and Sys.AccessNetwork on the
   node. Versions without Sys.AccessNetwork accept Sys.Audit with Sys.Modify on / instead. */
const MEDIA_PRIVILEGE_HELP = {
  "Datastore.AllocateTemplate": "store ISOs and disk images on the configured storage",
  "Sys.AccessNetwork": "let Proxmox download from a URL (or Sys.Audit with Sys.Modify on /)",
};
function tokenUser() {
  return String(state.onboarding?.tokenId || "labops@pve!labops").split("!")[0];
}
function privilegeList(m) {
  const actions = m.privileges?.actions || [], known = m.privileges?.state === "known";
  const applicable = actions.filter(a => a.applicable !== false);
  const rows = applicable.map((a) => {
    const [label, scope] = ACTION_LABELS[a.id] || [a.id, ""];
    const checked = known && (!a.unknown || a.missing.length > 0);
    const ok = checked && !a.missing.length;
    return `<div class="row" data-privilege="${esc(a.id)}" data-allowed="${checked ? ok : "unknown"}"><span class="mark ${ok ? "yes" : "no"}" aria-hidden="true">${ok ? "✓" : checked ? "!" : "?"}</span><div class="grow"><strong>${esc(label)}</strong><small>${checked ? (ok ? esc(scope) : `Missing in the checked scope · ${esc(a.missing.map((p) => a.id === "media" && MEDIA_PRIVILEGE_HELP[p] ? `${p} (${MEDIA_PRIVILEGE_HELP[p]})` : p).join(", "))}`) : "The required scope or permission check is unavailable"}</small></div></div>`;
  }).join("");
  const missing = known ? [...new Set(applicable.flatMap((a) => a.missing))] : [];
  const all = [...new Set(actions.flatMap((a) => a.required))].join(" ");
  const fix = missing.length ? `<div class="locked" id="fixPermissions"><div class="grow"><strong>Proxmox will refuse the actions marked above</strong><small>Review the installation-wide role granted to the LabOps token across Proxmox.</small></div><button class="btn btn-primary small" type="button" data-fix-permissions>Repair LabOps token permissions</button></div>
    <details class="more"><summary>Or add them yourself in a Proxmox shell</summary><div class="prose"><p>Paste this into a Proxmox shell:</p>
    <pre class="script" tabindex="0">pveum role add LabOpsManage --privs "${esc(all)}"
pveum acl modify / --users ${esc(tokenUser())} --roles LabOpsManage
pveum acl modify / --tokens '${esc(state.onboarding?.tokenId || "labops@pve!labops")}' --roles LabOpsManage</pre>
    <p>This grants the permissions across Proxmox; LabOps still only acts on what you let it see. You can turn management on first and add permissions later.</p></div></details>` : "";
  return `<div class="rows privileges">${rows}</div>${fix}`;
}
SHEETS.management = (sheet) => {
  const m = state.management, c = state.config;
  const parent = /^lab\/vm\/(\d+)\/guest$/.exec(currentPath());
  const head = (parent ? `<button class="instance-back" type="button" data-close-sheet>← Return to ${esc(nameOf(Number(parent[1])))}</button>` : "") + sheetHead("", "Management", "");
  if (!m?.controllable) {
    const [title, detail] = managementOff();
    return head + (c.mutationsEnabled
      ? `<div class="locked ok"><div class="grow"><strong>Management is on</strong><small>Managed in the server configuration.</small></div></div>`
      : `<div class="locked"><div class="grow"><strong>${esc(title)}</strong><small>${esc(detail)}</small></div></div>`);
  }
  const range = (m.newInstanceIds || "").split("-").map(Number), suggested = m.suggestedRange;
  const first = m.newInstanceIds ? range[0] : suggested?.first ?? "", last = m.newInstanceIds ? range[1] : suggested?.last ?? "";
  if (m.enabled && !sheet.editing) {
    const seen = vms().length;
    return head + `<div class="locked ok" data-management="on"><div class="grow"><strong>Management is on</strong><small>LabOps can act on the ${plural(seen, "instance")} it can see.</small></div></div>
      <div class="sheet-section"><dl class="facts">
        <div><dt>New instances</dt><dd>${m.newInstanceIds ? `Created with IDs ${esc(range.join(" to "))}` : "Not allowed. No ID range is set."}</dd></div>
        <div><dt>Deleting</dt><dd>${m.deleteNewInstances ? `Allowed for IDs ${esc(range.join(" to "))} only` : "Not allowed"}</dd></div>
        <div><dt>Guest setup</dt><dd data-guest-setup-state="${esc(m.guestSetup?.state || "")}">${guestSetupIncluded() ? "Included, on the instances LabOps can see" : "Not included yet"}</dd></div>
      </dl></div>
      ${guestSetupIncluded() ? "" : `<div class="locked" id="guestSetupReview"><div class="grow"><strong>Guest setup isn’t included yet</strong><small>Review management to allow changes inside guests.</small></div><button class="btn btn-primary small" type="button" data-management-edit>Review management</button></div>`}
      <div class="sheet-section"><h3>What your Proxmox token allows</h3>${privilegeList(m)}</div>
      <p id="managementError" class="form-error" role="alert"></p>
      <div class="actions"><button class="btn" type="button" data-management-edit>Change these settings</button><button class="btn" type="button" id="managementOff">Turn off management</button></div>
      <p class="footnote">Turning management off takes effect immediately. Changing Proxmox scope also turns it off.</p>`;
  }
  return head + `<p class="lede">${m.enabled ? "Review the actions and VM range for this installation." : "Read-only until you enable management."}</p>
    <div class="sheet-section"><h3>What becomes possible</h3>${privilegeList(m)}</div>
    <form id="managementForm" class="form sheet-section" autocomplete="off">
      <h3>New instances</h3>
      <label class="check-line"><input type="checkbox" id="managementCreate" ${m.newInstanceIds || suggested ? "checked" : ""}> Let LabOps create instances in its own ID range</label>
      <div id="managementRange"><div class="field-grid two"><label>First ID<input id="managementFirst" type="number" min="100" max="999999999" value="${first}"></label><label>Last ID<input id="managementLast" type="number" min="100" max="999999999" value="${last}"></label></div>
        <span class="field-help">${m.newInstanceIds ? "This is the range already in use for LabOps instances." : suggested ? "Suggested because Proxmox has nothing in this range. A new range must be unused." : "Choose a range Proxmox has nothing in."}</span>
        <label class="check-line"><input type="checkbox" id="managementDelete" ${m.enabled ? (m.deleteNewInstances ? "checked" : "") : "checked"}> Allow deleting instances in this range</label>
        </div>
      <p id="managementError" class="form-error" role="alert"></p>
      <div class="actions"><button id="managementSubmit" class="btn btn-primary" type="submit">${m.enabled ? "Review changes" : "Review and turn on"}</button><button class="btn btn-quiet" type="button" ${m.enabled ? "data-management-view" : "data-close-sheet"}>Cancel</button></div>
    </form>`;
};
SHEETS.management.bind = () => {
  const form = $("#managementForm"), off = $("#managementOff");
  if (off) off.onclick = async () => {
    off.disabled = true;
    try {
      state.management = await api("/settings/management", { method: "PUT", body: JSON.stringify({ enabled: false }) });
      notice("Management is off. LabOps is read-only again.");
      await loadAll();
    } catch (error) { off.disabled = false; $("#managementError").textContent = error.message; }
  };
  if (!form) return;
  const create = $("#managementCreate"), sync = () => {
    $("#managementRange").classList.toggle("hidden", !create.checked);
    $("#managementFirst").required = $("#managementLast").required = create.checked;
  };
  create.onchange = sync;
  sync();
  form.onsubmit = (event) => {
    event.preventDefault();
    const first = Number($("#managementFirst").value), last = Number($("#managementLast").value);
    // The choices are kept in memory only until the password dialog is answered.
    state.managementRequest = create.checked ? { newInstanceIds: { first, last }, deleteNewInstances: $("#managementDelete").checked } : {};
    $("#managementSummary").textContent = create.checked
      ? `LabOps will be able to act on the instances it can see and change settings inside their guests, create new ones with IDs ${first} to ${last}, and ${$("#managementDelete").checked ? "delete instances in that range" : "not delete anything"}.`
      : "LabOps will be able to act on the instances it can see and change settings inside their guests. It will not create or delete instances.";
    $("#managementPassword").value = $("#managementPhrase").value = "";
    $("#managementConfirmError").textContent = "";
    $("#managementDialog").showModal();
    queueMicrotask(() => $("#managementPassword").focus());
  };
};
async function confirmManagement(event) {
  if (event.submitter?.value === "cancel") return $("#managementDialog").close();
  event.preventDefault();
  const button = $("#managementConfirmBtn"), error = $("#managementConfirmError");
  error.textContent = "";
  if (!confirmWord($("#managementPhrase"), "enable", error)) return;
  button.disabled = true;
  try {
    state.management = await api("/settings/management", { method: "PUT", body: JSON.stringify({
      enabled: true, password: $("#managementPassword").value, confirmation: state.management.confirmation, ...state.managementRequest,
    }) });
    $("#managementPassword").value = $("#managementPhrase").value = "";
    state.managementRequest = null;
    await loadAll();
    $("#managementDialog").close();
    if (state.sheet?.type === "management") { state.sheet = { type: "management" }; renderSheet(true); }
    notice("Management is on. Nothing in Proxmox was changed.");
  } catch (failure) {
    $("#managementPassword").value = "";
    error.textContent = failure.message;
    $("#managementPassword").focus();
  } finally { button.disabled = false; }
}
/* Opening setup only reads the reviewed target. Every broker grant starts with a separate click. */
const desktopMessages = new Map();
let consoleEditor = null, consoleEditorRequest = null;
function consoleReady(id) {
  return Boolean(state.consoles?.broker && state.consoles.targets[id]?.state === "saved");
}
function connectButton(vm, classes) {
  return `<button class="${classes}" type="button" data-console="${vm.vmid}" ${state.inventoryError ? "disabled" : ""}>${ICON.screen}Connect</button>`;
}
function desktopFeedback(id) {
  const item = desktopMessages.get(id), owner = state.role !== "operator";
  const revision = owner ? state.consoles?.targets[id]?.targetRevision : vmById(id)?.targetRevision;
  const current = item && item.revision === revision ? item : null;
  const action = current?.action;
  return `<div class="desktop-feedback" data-desktop-feedback="${id}" role="status" ${current ? "" : "hidden"}>${current ? esc(current.text) : ""}${action === "review" && owner ? ` <button class="btn small btn-quiet" type="button" data-console-setup="${id}">Review desktop settings</button>` : ""}
    ${action === "open" ? ` <button class="btn small" type="button" data-open-desktop="${id}">Open desktop</button>` : ""}${action === "cleanup" && owner ? ' <button class="btn small btn-quiet" type="button" data-goto="activity">Inspect console cleanup</button>' : ""}</div>`;
}
function desktopMessage(id, text, action = null, error = false) {
  const revision = state.role === "operator" ? vmById(id)?.targetRevision : state.consoles?.targets[id]?.targetRevision;
  desktopMessages.set(id, { text, action, revision });
  for (const element of $$('[data-desktop-feedback="' + id + '"]')) element.outerHTML = desktopFeedback(id);
  notice(text, error ? "error" : "success");
}
function noBrokerMessage() {
  if (state.config?.mode === "demo") return "The synthetic demo has no live desktops. Install LabOps and connect Proxmox to open a machine's console.";
  return "Desktop broker unavailable. Use an RDP or VNC client, or ask the server operator to configure Guacamole.";
}
function consoleDestination(target) {
  if (!target?.protocol) return "Saved";
  const host = String(target.hostname || ""), port = target.port;
  const dest = host.includes(":") ? `[${host}]:${port}` : `${host}:${port}`;
  return `${target.protocol.toUpperCase()} · ${dest}`;
}
function consoleDetails(target) {
  const signIn = { "saved-windows-sign-in": "Uses the saved Windows sign-in.", own: "Uses its own sign-in.", password: "Uses a password." }[target.signIn];
  const cert = target.protocol === "rdp" ? (target.acceptSelfSignedCertificate ? "Certificate is not checked." : "Certificate is checked.") : "";
  const issued = target.lastIssuedAt
    ? `Temporary desktop access issued ${new Date(target.lastIssuedAt).toLocaleString()}. ${target.protocol === "rdp" ? "Windows connection" : "Desktop connection"} unconfirmed.`
    : "";
  const source = target.source === "server-file" ? "Configured in the server file." : "";
  return [signIn, cert, issued, source, target.reason].filter(Boolean).join(" ");
}
function consoleCell(v) {
  const c = state.consoles, target = c?.targets[v.vmid];
  if (!c) return "Desktop settings could not be loaded. Refresh to try again.";
  if (target) {
    const unconfirmed = Boolean(target.lastIssuedAt) || Boolean(target.reason);
    const tip = consoleDetails(target);
    const actions = target.source === "server-file"
      ? ""
      : `<button class="btn small btn-quiet" type="button" data-console-setup="${v.vmid}">Change</button><button class="btn small btn-quiet" type="button" data-console-remove="${v.vmid}">Remove</button>`;
    return `<span class="access-line"><span class="dot ${unconfirmed ? "attention" : "ok"}" aria-hidden="true"></span><span class="access-dest">${esc(consoleDestination(target))}</span>${tip ? helpButton("console-access-" + v.vmid, "Remote console details", tip) : ""}${actions}</span>`;
  }
  if (c.fileUnavailable) return "The server console file could not be read. Ask the server operator to check it.";
  if (c.broker) return `Not set up <button class="btn small btn-quiet" type="button" data-console-setup="${v.vmid}">Set up</button>`;
  return noBrokerMessage();
}
function syncConsoleDialog() {
  const vnc = $("#consoleProtocol").value === "vnc", saved = $("#consoleUseSaved").checked && !vnc;
  $("#consoleSignIn").classList.toggle("hidden", vnc);
  $("#consoleCertificate").classList.toggle("hidden", vnc);
  $("#consoleCertificate summary").textContent = `RDP certificate checking is ${$("#consoleAcceptCert").checked ? "off" : "on"}`;
  $("#consoleOwnSignIn").classList.toggle("hidden", saved);
  $("#consolePasswordLabel").classList.toggle("hidden", saved);
  $("#consolePort").placeholder = vnc ? "5900" : "3389";
  $("#consoleUsername").required = !vnc && !saved;
  $("#consolePassword").required = !saved;
  const host = $("#consoleHost").value.trim(), port = $("#consolePort").value || $("#consolePort").placeholder;
  const destination = host.includes(":") ? `[${host}]:${port}` : `${host}:${port}`;
  $("#consoleConsent").textContent = saved ? `Future opens send this VM’s saved Windows sign-in to ${destination}.` :
    consoleEditor?.review.savedSignInAt ? "Enter a separate desktop sign-in, or select the saved Windows sign-in for this destination." : "Enter a separate desktop sign-in.";
}
function resetDesktopConsent() {
  $("#consoleUseSaved").checked = false;
  syncConsoleDialog();
}
async function openConsoleDialog(id, opener = document.activeElement) {
  const v = vmById(id), request = Symbol(), route = currentPath();
  if (!v || state.role === "operator") return;
  consoleEditorRequest = request;
  try {
    const review = await api(`/vms/${id}/console-target`);
    if (consoleEditorRequest !== request || route !== currentPath()) return;
    if (!review.broker || review.source === "server-file") return desktopMessage(id, review.reason || "Ask the server operator to review the desktop broker settings.", null, true);
    const target = review.source === "browser" ? review : null;
    const addresses = guestAddressChoices(v.ipAddresses || []);
    const observed = state.inventoryUpdatedAt?.toLocaleString();
    consoleEditor = { id, opener, review, observed };
    $("#consoleForm").reset();
    $("#consoleVmid").value = String(id);
    $("#consoleTarget").textContent = `VM ${id} · ${v.node}`;
    $("#consoleDialogTitle").textContent = `${target ? "Review desktop settings" : "Set up remote desktop"} for ${v.name}`;
    $("#consoleProtocol").value = target?.protocol || "rdp";
    $("#consoleHost").value = target?.hostname || addresses[0] || "";
    $("#consoleAddressSource").textContent = target ? "Saved desktop destination." : addresses.length ? `Reported by the QEMU guest agent${observed ? " · inventory read " + observed : ""}.` : "Enter the address you use to reach this VM’s desktop.";
    $("#consolePort").value = target?.port || "";
    $("#consoleCertificate").open = target?.acceptSelfSignedCertificate === true;
    $("#consoleAcceptCert").checked = target?.acceptSelfSignedCertificate === true;
    $("#consoleUseSaved").disabled = !review.savedSignInAt;
    $("#consoleUseSaved").checked = target?.state === "saved" && target.signIn === "saved-windows-sign-in";
    $("#consoleUseSavedLabel").textContent = review.savedSignInAt ? `Use this VM’s saved Windows sign-in (saved ${new Date(review.savedSignInAt).toLocaleString()})` : "No Windows sign-in available for this VM";
    const choices = $("#consoleAddresses");
    choices.hidden = !addresses.length;
    choices.open = false;
    $(".address-picks", choices).innerHTML = addresses.map(address =>
      `<button type="button" class="btn small btn-quiet" data-console-address="${esc(address)}">${esc(address)}</button>`).join("");
    $("#consoleError").textContent = !review.machineIdentified ? "LabOps could not verify the VM identity. Check its hardware identity and Proxmox VM audit access." : review.reason || "";
    $("#saveConsoleBtn").disabled = !review.machineIdentified;
    syncConsoleDialog();
    $("#consoleDialog").showModal();
    $("#consoleHost").focus();
  } catch (error) { if (request === consoleEditorRequest) desktopMessage(id, error.message, null, true); }
}
async function saveConsoleSettings(event) {
  if (event.submitter?.value === "cancel") {
    event.preventDefault();
    $("#consoleForm").reset();
    return $("#consoleDialog").close();
  }
  event.preventDefault();
  const editor = consoleEditor;
  if (!editor) return;
  const { id, review } = editor, vnc = $("#consoleProtocol").value === "vnc", saved = $("#consoleUseSaved").checked && !vnc, button = $("#saveConsoleBtn");
  $("#consoleError").textContent = "";
  button.disabled = true;
  try {
    const target = await api(`/vms/${id}/console-target`, { method: "PUT", body: JSON.stringify({
      reviewRevision: review.reviewRevision, protocol: $("#consoleProtocol").value, hostname: $("#consoleHost").value.trim(),
      ...($("#consolePort").value ? { port: Number($("#consolePort").value) } : {}),
      ...(!vnc && $("#consoleAcceptCert").checked ? { acceptSelfSignedCertificate: true } : {}),
      ...(saved ? { useSavedSignIn: true } : { password: $("#consolePassword").value, ...(vnc ? {} : { username: $("#consoleUsername").value.trim(), domain: $("#consoleDomain").value.trim() }) }),
    }) });
    state.consoles.targets[id] = target;
    if (consoleEditor === editor && $("#consoleDialog").open) $("#consoleDialog").close();
    render();
    desktopMessage(id, "Desktop settings saved.", vmById(id)?.status === "running" ? "open" : null);
  } catch (error) {
    if (consoleEditor !== editor) return;
    $("#consolePassword").value = "";
    if (error.status === 409) {
      resetDesktopConsent();
      $("#consoleError").textContent = error.message + " Close and reopen these settings to review the current values.";
    } else {
      $("#consoleError").textContent = error.message;
      button.disabled = false;
    }
  }
}
async function removeConsoleSettings(id) {
  const target = state.consoles?.targets[id];
  if (!target) return;
  try {
    const next = await api(`/vms/${id}/console-target`, { method: "DELETE", body: JSON.stringify({ reviewRevision: target.reviewRevision }) });
    if (next.state === "not-configured") delete state.consoles.targets[id];
    else state.consoles.targets[id] = next;
    desktopMessages.delete(id);
    render();
    notice("Console settings removed.");
  } catch (error) { desktopMessage(id, error.message, "review", true); }
}
function connectDesktop(id, opener) {
  const v = vmById(id);
  if (!v) return;
  if (state.role === "operator") {
    if (!v.consoleReady) return desktopMessage(id, "Ask a LabOps owner to set up or review remote desktop for this assigned VM.");
  } else {
    const c = state.consoles, target = c?.targets[id];
    if (!c) return desktopMessage(id, "Desktop settings could not be loaded. Refresh to try again.", null, true);
    if (!c.broker) return desktopMessage(id, noBrokerMessage());
    if (!target && c.fileUnavailable) return desktopMessage(id, "The server console file could not be read. Ask the server operator to check it.", null, true);
    if (!consoleReady(id)) return openConsoleDialog(id, opener);
  }
  if (v.status !== "running") return desktopMessage(id, "Start this VM before opening its desktop.");
  return openConsole(id);
}
function credentialCell(kind, id, label) {
  const status = state.credentials[`${kind}:${id}`];
  if (state.management && !state.management.guestCredentials.storage && state.config.mode !== "demo")
    return `Can’t be saved yet <details class="explain"><summary>What’s needed</summary><p>LabOps encrypts saved sign-ins with a key kept on the server. This server has no key yet (<code>LABOPS_GUEST_CREDENTIAL_KEY_FILE</code>), and it can’t be created from this page yet.</p><p>A saved sign-in is what Guest setup and image preparation use to reach Windows. It is separate from the remote console.</p></details>`;
  const text = status == null ? "Checking…" : status === "saved" ? "Saved on the server" : status === "error" ? "Not available on this server" : "Not set";
  return `${text} <button class="btn small btn-quiet" data-credential-kind="${kind}" data-credential-id="${id}" data-credential-label="${esc(label)}">${status === "saved" ? "Replace" : "Set"}</button>`;
}
const credentialRow = (kind, id, label) => `<div><dt>Guest sign-in</dt><dd data-credential-cell="${kind}:${id}" data-label="${esc(label)}">${credentialCell(kind, id, label)}</dd></div>`;
// The status arrives just after a panel opens, so it is patched in place: re-rendering the whole panel would swallow a quick click.
function paintCredential(kind, id) {
  const cell = $(`[data-credential-cell="${kind}:${id}"]`);
  if (cell) cell.innerHTML = credentialCell(kind, id, cell.dataset.label);
  const choice = $("#cloneInheritCredential");
  if (kind === "templates" && choice && Number(choice.dataset.sourceId) === id) {
    const status = state.credentials[`templates:${id}`];
    choice.disabled = status !== "saved";
    if (choice.disabled) choice.checked = false;
    $("#cloneCredentialState").textContent = status === "saved" ? "Use the saved username and password for the new instance." :
      status === "none" ? "This template has no saved guest sign-in." : "The template sign-in could not be checked.";
  }
  if (state.sheet) state.sheetSig = sheetSignature();
}
async function fetchCredential(kind, id) {
  const key = `${kind}:${id}`;
  try { state.credentials[key] = (await api(`/guest-credentials/${kind}/${id}`)).state === "saved" ? "saved" : "none"; }
  catch { state.credentials[key] = "error"; }
  paintCredential(kind, id);
}

function managementName(setup) {
  if (setup?.os?.value === "linux") return "Manage Linux";
  if (setup?.os?.value === "windows" && setup.os.source !== "default") return "Manage Windows";
  return "Manage guest";
}
function managementOverview(v) {
  const setup = state.guestSetup[v.vmid];
  const status = setup?.verification?.state;
  const label = status === "verified" ? "Windows sign-in verified" : status === "rejected" ? "Windows rejected the sign-in"
    : setup?.signIn?.state === "saved" ? "Guest sign-in saved" : "Guest management";
  return `<div><dt>${label}</dt><dd><button type="button" class="btn small" data-manage-guest="${v.vmid}">${managementName(setup)}</button></dd></div>`;
}
// Destructive actions for one machine, at the bottom of both the Overview and Manage tabs.
// Delete keeps the existing guards: stopped VM, inside the deletion range, and the typed confirmation.
function instanceDangerZone(v) {
  if (!canMutate()) return "";
  const c = state.config, reset = vmActionAvailability(v.vmid, "reset"), deletion = vmActionAvailability(v.vmid, "delete");
  return `<div class="danger-zone"><h3>Danger zone</h3><div class="rows">
      <div class="row"><div class="grow"><strong>Reset to baseline</strong><small>Rolls back to the “${esc(c.resetSnapshot)}” snapshot. Everything changed in the guest since then is lost.</small>${vmActionNote(reset, v.vmid, false)}</div><button class="btn btn-danger small" data-reset="${v.vmid}" ${reset.disabled ? "disabled" : ""}>Reset</button></div>
      ${deletable(v.vmid) && deletion.state !== "scope" ? `<div class="row"><div class="grow"><strong>Delete this instance</strong><small>Permanently removes the VM and its disks. You’ll be asked to confirm.</small>${vmActionNote(deletion, v.vmid, false)}</div><button class="btn btn-danger small" data-delete="${v.vmid}" ${deletion.disabled ? "disabled" : ""}>Delete</button></div>` : ""}
    </div></div>`;
}
SHEETS.instance = (sheet) => {
  const v = vmById(sheet.id);
  if (!v) return sheetHead("", `VM ${sheet.id}`, "", true) + '<p>This VM is unavailable in the current inventory.</p>';
  const c = state.config, on = v.status === "running", task = activeTaskFor(v.vmid), line = lineageFor(v.vmid), tab = sheet.tab || "overview";
  const tabs = [["overview", "Overview"], ["snapshots", "Snapshots"], ["guest", "Manage"], ...(showProtectionTab() ? [["protection", "Protection"]] : []), ...(!c.syntheticData ? [["permissions", "Permissions"]] : [])];
  const status = task ? `<span class="chip busy">${esc(BUSY[task.operation] || "Working")}…</span>`
    : `<span class="chip ${esc(v.status)}">${on ? "Running" : esc(v.status)}</span>`;
  const head = sheetHead(`<span class="machine-mark detail-mark">${ICON.screen}<span class="dot ${task ? "busy" : esc(v.status)}"></span></span>`, v.name, `Instance, VM ${v.vmid} on ${esc(v.node)} ${status}`, true) +
    `<div class="actions">${connectButton(v, "btn btn-primary")}</div>${desktopFeedback(v.vmid)}<div class="sheet-tabs" role="tablist" aria-label="Instance sections">${tabs.map(([id, label]) => `<button type="button" role="tab" class="tab${tab === id ? " active" : ""}" aria-selected="${tab === id}" tabindex="${tab === id ? 0 : -1}" data-sheet-tab="${id}">${label}</button>`).join("")}</div>`;
  if (tab === "permissions") return head + instancePermissions(v);
  if (tab === "snapshots") return head + snapshotsTab(v);
  if (tab === "guest") return head + guestTab(v);
  if (tab === "protection" && showProtectionTab()) return head + (state.sophos.connected ? `<div class="protection-pane">${protectionTab(v)}</div>` :
    `<section class="sheet-section"><h3>Install or recover Sophos</h3><p>Connect this VM’s Sophos tenant to get started.</p>
      <button class="btn btn-primary small" type="button" data-sophos-connect>Connect Sophos</button></section>`);
  const powerState = vmActionAvailability(v.vmid, on ? "shutdown" : "start");
  const power = on
    ? `<button class="btn" data-power-action="shutdown" data-vmid="${v.vmid}" ${powerState.disabled ? "disabled" : ""}>Shut down</button><button class="btn" data-power-action="reboot" data-vmid="${v.vmid}" ${powerState.disabled ? "disabled" : ""}>Restart</button><button class="btn btn-quiet" data-power-action="stop" data-vmid="${v.vmid}" ${powerState.disabled ? "disabled" : ""}>Force stop</button>`
    : `<button class="btn btn-primary" data-power-action="start" data-vmid="${v.vmid}" ${powerState.disabled ? "disabled" : ""}>${ICON.play}Start</button>`;
  const recent = state.tasks.filter((t) => t.vmid === v.vmid || t.targetVmid === v.vmid).slice(0, 3);
  const top = (canMutate() ? `<div class="actions">${power}</div>${vmActionNote(powerState, v.vmid, false)}` : readOnlyHint()) + `
    <section class="vm-usage-panel" aria-labelledby="vmUsageTitle"><h3 id="vmUsageTitle">Resource usage</h3>
      <div class="vm-usage-detail" data-vm-usage="${v.vmid}"></div></section>
    <div class="detail-grid"><section class="detail-block"><h3>${ICON.host} Configuration</h3><dl class="facts">
      <div><dt>Made from</dt><dd>${line ? (line.entry ? `<button class="btn small btn-quiet" data-open-entry="${esc(line.entry.id)}"><i class="hex sm"></i>${esc(line.label)}</button>` : `<i class="hex sm"></i> ${esc(line.label)}`) : '<span class="muted">Not deployed from the library</span>'}</dd></div>
      <div><dt>Size</dt><dd>${esc(instanceSize(v, true))}</dd></div>
      <div><dt>Address</dt><dd>${addressLabel(v)}</dd></div>
    </dl></section><section class="detail-block"><h3>${ICON.screen} Access</h3><dl class="facts">
      <div><dt>Remote console</dt><dd>${consoleCell(v)}</dd></div>
      ${state.sophos?.connected ? `<div><dt>Protection</dt><dd>${protectionOverview(v.vmid)}</dd></div>` : ""}
      ${c.syntheticData ? "" : managementOverview(v)}
      ${credentialRow("vms", v.vmid, v.name)}
      ${c.syntheticData ? "" : `<div><dt>Proxmox permissions</dt><dd><button class="btn small btn-quiet" type="button" data-vm-permissions="${v.vmid}">View permissions</button></dd></div>`}
    </dl></section></div>`;
  const rest = `
    ${recent.length ? `<div class="sheet-section"><h3>Recent activity</h3><div class="rows">${recent.map((t) => `<div class="row"><div class="grow"><strong>${esc(opTitle(t))}</strong><small>${esc(ago(t.createdAt))}</small></div><span class="chip ${esc(taskResult(t).statusClass)}">${esc(taskResult(t).friendly)}</span></div>`).join("")}</div></div>` : ""}
    ${instanceDangerZone(v)}`;
  return head + top + rest;
};
function snapshotsTab(v) {
  const create = vmActionAvailability(v.vmid, "snapshot"), rollback = vmActionAvailability(v.vmid, "rollback");
  const list = state.snapshots[v.vmid];
  if (list === undefined) loadSnapshots(v.vmid);
  const rows = list == null ? loading() : list === false ? '<div class="actions"><p class="error-text">Snapshots couldn’t be loaded.</p><button class="btn small" type="button" data-retry-snapshots>Try again</button></div>'
    : list.length ? list.map((s) => {
      const created = new Date(Number(s.snaptime) * 1000);
      const time = s.snaptime && Number.isFinite(created.getTime())
        ? `<time datetime="${created.toISOString()}">${esc(created.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }))}</time>` : "";
      const baseline = s.name === state.config.resetSnapshot ? ' <span class="chip">Reset point</span>' : "";
      return `<div class="snapshot"><div class="grow"><strong>${esc(s.name)}${baseline}</strong>${s.description ? `<small>${esc(s.description)}</small>` : ""}${time}</div>
        ${canMutate() ? `<button type="button" class="btn small" data-rollback="${esc(s.name)}" data-vmid="${v.vmid}" ${rollback.disabled ? "disabled" : ""}>Roll back</button>` : ""}</div>`;
    }).join("") : '<p class="muted">No snapshots yet.</p>';
  const editor = canMutate() ? `<section class="detail-block"><h3>${ICON.plus} Take a snapshot</h3>
    <form id="snapshotForm" class="detail-body form"><label>Name<input id="snapshotName" pattern="[A-Za-z0-9][A-Za-z0-9._\\-]{0,62}" placeholder="before-update" required></label><label>Note <small>optional</small><input id="snapshotDescription" maxlength="200"></label><p id="snapshotError" class="form-error" role="alert"></p>
    <div class="actions"><button class="btn btn-primary" ${create.disabled ? "disabled" : ""}>Take snapshot</button></div>${vmActionNote(create, v.vmid)}</form></section>` : "";
  return `<div class="detail-grid snapshot-layout"><section class="detail-block"><h3>${ICON.template} Saved snapshots${Array.isArray(list) && !list.length ? " " + helpButton("snapshotHelp", "About snapshots", "A snapshot records the VM at a point in time. Roll back to restore that state.") : ""}</h3>
    <div class="detail-body">${rows}${Array.isArray(list) && list.length ? vmActionNote(rollback, v.vmid) : ""}${canMutate() ? "" : '<p class="hint">Taking and rolling back snapshots needs management turned on.</p>'}</div>
    </section>${editor}</div>`;
}
async function loadSnapshots(id) {
  state.snapshots[id] = null;
  try { state.snapshots[id] = (await api(`/vms/${id}/snapshots`)).snapshots || []; }
  catch { state.snapshots[id] = false; }
  refreshSheet();
}
/* ---------- Sophos protection ----------
   What is shown about an instance comes from its Sophos record, found by network card address.
   Nothing here is inferred from a label or from an installer having run. */
function showProtectionTab(connection = state.sophos) {
  return connection?.connected || (connection?.connected === false && state.role === "owner" && !state.config?.syntheticData);
}
function setSophosConnection(connection) {
  const previous = state.sophos;
  if (previous?.tenant?.id !== connection?.tenant?.id || previous?.connectedAt !== connection?.connectedAt ||
      previous?.groupName !== connection?.groupName || !connection?.connected) {
    state.sophosInstallers = state.protection = null;
    state.sophosInstallersRequest = state.protectionRequest = null;
    if (state.sheet?.type === "instance") {
      delete state.sheet.fusion;
      delete state.sheet.sophosInspection;
      delete state.sheet.sophosGoldImage;
      delete state.sheet.sophosRetry;
      if (!showProtectionTab(connection) && state.sheet.tab === "protection") {
        state.sheet.tab = "overview";
        history.replaceState(history.state, "", "#/" + instancePath(state.sheet));
      }
    }
  }
  state.sophos = connection;
}
async function loadSophosInstallers(fresh = false) {
  const tenantId = state.sophos?.tenant?.id;
  if (!tenantId || state.role !== "owner") return;
  const request = Symbol();
  state.sophosInstallersRequest = request;
  if (fresh) {
    state.sophosInstallers = null;
    renderLibrarySophos();
    refreshSheet();
  }
  let catalog;
  try {
    catalog = await api(`/sophos/installers${fresh ? "?fresh=1" : ""}`);
  } catch { catalog = null; }
  if (state.sophosInstallersRequest !== request || state.sophos?.tenant?.id !== tenantId) return;
  if (catalog?.connected && catalog.tenantId && catalog.tenantId !== tenantId) {
    // A second owner may have switched the saved tenant while this page was open.
    const connection = await api("/sophos").catch(() => null);
    if (state.sophosInstallersRequest !== request) return;
    state.sophosConnectionRequest = null;
    setSophosConnection(connection);
    if (connection?.tenant?.id !== catalog.tenantId) catalog = null;
    if (state.config) render();
    if (!connection?.connected) return;
    loadProtection();
  }
  if (catalog?.status === "not-connected" && catalog.connected === false) {
    state.sophosConnectionRequest = null;
    setSophosConnection({ connected: false });
    if (state.config) render();
  } else {
    const usable = catalog?.connected && catalog.tenantId === state.sophos?.tenant?.id &&
      (catalog.status === "unavailable" || (catalog.status === "ready" && Array.isArray(catalog.installers)));
    state.sophosInstallers = usable ? catalog : { status: "unavailable", problem: "failed" };
    renderLibrarySophos();
    renderSophos();
  }
  refreshSheet();
}
async function loadProtection(fresh = false) {
  if (!state.sophos?.connected) { state.protection = null; return; }
  const request = Symbol();
  state.protectionRequest = request;
  let result;
  try { result = await api(`/sophos/protection${fresh ? "?fresh=1" : ""}`); } catch { result = { connected: true, problem: "failed", instances: {} }; }
  if (state.protectionRequest !== request) return;
  state.protection = result;
  render();
  refreshSheet();
  return result;
}
const SOPHOS_PROBLEMS = {
  "credential-rejected": "Sophos no longer accepts the saved credential. It may have expired or been removed there.",
  unreachable: "LabOps couldn’t reach Sophos.", "rate-limited": "Sophos is limiting requests right now.", "not-permitted": "The Sophos credential isn’t allowed to read devices.",
  "incomplete-list": "Fusion returned incomplete or conflicting device records. Refresh to check enrollment.",
  "sign-in-failed": "The saved credential could not sign in to Sophos.",
};
const CONNECTIVITY_LABELS = { online: "Online", offline: "Offline", stale: "Stale check-in", unknown: "Connectivity unknown" };
function endpointGroup(endpoint, controls) {
  const group = controls?.deviceGroup;
  return group ? group.name || group.id || "None" : endpoint.group || endpoint.groupId || "None";
}
function endpointConnectivity(endpoint) {
  const report = endpoint.connectivity;
  const lastSeenAt = report ? report.lastSeenAt : endpoint.lastSeenAt;
  const age = Date.now() - Date.parse(lastSeenAt);
  // An open tab or an earlier API version can still carry an old online observation.
  let state = report && Object.hasOwn(CONNECTIVITY_LABELS, report.state) ? report.state
    : endpoint.online === false ? "offline" : endpoint.online === true ? "online" : "unknown";
  if (state === "online" && (!Number.isFinite(age) || age < -300000)) state = "unknown";
  if (state !== "offline" && age > 86400000) state = "stale";
  return { state, lastSeenAt: Number.isFinite(age) ? lastSeenAt : null };
}
/* [kind, sentence] for one instance: kind drives the indicator, the sentence says what is known. */
function protectionOverview(vmid) {
  const [kind, text] = protectionSummary(vmid);
  const short = kind === "ok" ? "Online · Healthy"
    : kind === "attention" ? (text.startsWith("Online") ? "Online · Needs attention" : (text.split(" · ")[0] || text))
    : kind === "enrolled" ? (text.split(" · ")[0] || text)
    : kind === "off" ? (text.includes("No longer") ? "No longer enrolled" : "Not enrolled")
    : kind === "none" ? "Sophos isn’t connected"
    : text.startsWith("Checking") ? "Checking…"
    : text === "Not checked yet" ? "Not checked yet"
    : text.startsWith("Device match") ? "Needs review"
    : text.startsWith("Proxmox returned") ? "No address to match"
    : text.includes(" · ") ? text.split(" · ")[0]
    : text;
  const tip = text && text !== short ? text : "";
  const dot = { ok: "ok", attention: "attention", enrolled: "offline", off: "offline", unknown: "", none: "" }[kind] || "";
  return `<span class="access-line">${dot ? `<span class="dot ${dot}" aria-hidden="true"></span>` : ""}<span class="access-dest">${esc(short)}</span>${tip ? helpButton("protection-access-" + vmid, "Protection details", text) : ""}<button class="btn small btn-quiet" type="button" data-sheet-tab="protection">Open</button></span>`;
}
function protectionSummary(vmid) {
  const p = state.protection, item = p?.instances?.[vmid];
  if (!state.sophos?.connected) return ["none", "Sophos isn’t connected"];
  if (!p) return ["unknown", "Checking Sophos…"];
  if (p.problem) return ["unknown", SOPHOS_PROBLEMS[p.problem] || "LabOps couldn’t read this from Sophos just now."];
  if (!item) return ["unknown", "Not checked yet"];
  if (item.state === "no-address") return ["unknown", "Proxmox returned no network card address for this VM, so Fusion cannot match a device."];
  if (item.state !== "enrolled") return ["off", item.previouslyLinked ? "No longer enrolled in Sophos" : "Not enrolled in Sophos"];
  const e = item.endpoint, { state: connectivity, lastSeenAt } = endpointConnectivity(e);
  const seen = lastSeenAt ? `Last seen ${sophosDate(lastSeenAt)}` : "Last seen time unavailable";
  const lastHealth = e.health ? `Last reported health was ${e.health}` : "Health unreported";
  if (item.superseded || item.sharedEndpoint || e.cloned) return ["unknown", `Device match needs review · ${lastHealth} · ${seen}`];
  if (connectivity !== "online") return ["enrolled", `${CONNECTIVITY_LABELS[connectivity]} · ${lastHealth} · ${seen}`];
  const health = e.isolated ? "Isolated at last check-in" : e.health === "good" ? "Healthy at last check-in" : lastHealth;
  const kind = e.isolated || ["bad", "suspicious"].includes(e.health) ? "attention" : e.health === "good" ? "ok" : "enrolled";
  return [kind, `Online · ${health} · ${seen}`];
}
function protectionChip(vmid) {
  if (!state.sophos?.connected) return "";
  const [kind, text] = protectionSummary(vmid);
  const endpoint = state.protection?.instances?.[vmid]?.endpoint;
  const label = { ok: "Reported healthy", attention: "Protection needs attention", enrolled: endpoint && CONNECTIVITY_LABELS[endpointConnectivity(endpoint).state], off: "Not in Sophos", unknown: "Protection unknown" }[kind];
  return ` <span class="chip protection ${kind}" title="${esc(text)}" data-protection="${kind}">${label}</span>`;
}
const SOPHOS_PACKAGE_LABELS = {
  "windows-computer": "Windows computer", "windows-server": "Windows server", "linux-server": "Linux server",
};
const SOPHOS_PRODUCTS = {
  coreAgent: "Core Agent", interceptX: "Intercept X", xdr: "XDR", endpointProtection: "Endpoint Protection",
  deviceEncryption: "Device Encryption", mtr: "MTR", ztna: "ZTNA",
};
function sophosOffers(platform) {
  const catalog = state.sophosInstallers;
  if (catalog?.status !== "ready") return [];
  return Object.entries(SOPHOS_PACKAGE_LABELS).flatMap(([key, label]) => {
    const match = catalog.installers.find(p => `${p.platform}-${p.type}` === key && (!platform || p.platform === platform));
    return match ? [{ ...match, label }] : [];
  });
}
function sophosProductNames(codes) {
  return (codes || []).map(code => SOPHOS_PRODUCTS[code] || code).join(", ");
}
function sophosCatalogMessage() {
  const catalog = state.sophosInstallers;
  if (!catalog) return "Checking installers with the saved Sophos connection…";
  if (catalog.status === "ready") return sophosOffers().length ? "" : "No supported installers were offered for this tenant.";
  return ({
    "not-permitted": "The saved credential lacks permission to read installers. Check its role in Sophos Fusion, then refresh.",
    "credential-rejected": "Sophos rejected the saved credential. Update the connection to read this tenant’s installers.",
    "sign-in-failed": "LabOps couldn’t sign in to Sophos. Check the connection, then refresh.",
    unreachable: "LabOps couldn’t reach Sophos Fusion. Check connectivity, then refresh.",
    "rate-limited": "Sophos is limiting requests. Wait a minute, then refresh.",
    "invalid-response": "Sophos returned an incomplete installer list. Refresh to check again.",
  })[catalog.problem] || "LabOps couldn’t read the tenant’s installer list. Refresh to try again.";
}
function sophosDate(value) {
  const date = new Date(value);
  return value && Number.isFinite(date.getTime()) ? date.toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "";
}
function sophosTime(value) {
  const date = sophosDate(value);
  return date ? `<time datetime="${esc(value)}">${esc(date)}</time>` : "Not reported";
}
function sophosCatalog() {
  const catalog = state.sophosInstallers, message = sophosCatalogMessage(), offers = sophosOffers();
  const rows = offers.map((offer) => `<article class="library-row rowlink" data-sophos-offer>${libTile("S")}
    <div class="library-copy"><span class="library-title">${rowLink(esc(offer.label), `data-open-software="sophos:${esc(offer.platform)}-${esc(offer.type)}"`)}${libPill("ok", "Available")}</span>
      <small>${esc(sophosProductNames(offer.supportedProducts) || "Components not listed")}</small></div>${CHEVRON}</article>`).join("");
  return `<section class="sophos-catalog" aria-labelledby="sophosInstallersTitle">
    <header class="lib-group-head"><h3 id="sophosInstallersTitle" tabindex="-1">From Sophos</h3>
      <button type="button" class="btn small btn-quiet" data-goto-sophos>Licences and tenant</button></header>
    ${message ? `<div class="lib-empty compact" role="status"><p>${esc(message)}</p><div class="actions"><button type="button" class="btn small" data-sophos-installers-refresh aria-disabled="${!catalog}">Refresh</button></div></div>` : `<div class="library-list" role="status">${rows}</div>`}</section>`;
}
function sophosPackageDescription(platform, offers) {
  if (platform === "linux") return "Linux server";
  if (offers.length === 2) return "Windows computer or Windows server";
  return `Only ${offers[0].label} is available.`;
}
function currentSophosTask(v) {
  // Older records lacking tenant and target attribution belong in Activity only.
  return state.tasks.find(t => t.operation === "sophos-install" && t.vmid === v.vmid &&
    t.tenantId === state.sophos?.tenant?.id && t.targetNode === v.node && t.targetName === v.name);
}
function interruptedSophosTask(v) {
  const task = currentSophosTask(v);
  return task?.state === "manual-reconciliation" && task.outcome === "ambiguous" ? task : null;
}
async function checkSophosRetry(id) {
  const sheet = state.sheet, v = vmById(id), task = v && interruptedSophosTask(v);
  if (!task || sheet?.type !== "instance" || sheet.id !== id) return;
  delete sheet.sophosRetry;
  const result = await loadProtection(true);
  if (state.sheet !== sheet || interruptedSophosTask(v)?.id !== task.id) return;
  if (result?.connected && !result.problem && result.instances?.[id]?.state === "not-enrolled") {
    sheet.sophosRetry = task.id;
    renderSheet();
    $("#sheet [data-sophos-install]")?.focus({ preventScroll: true });
  } else if (result?.instances?.[id]?.state !== "enrolled") {
    notice("Enrollment could not be verified. Check again before reviewing a retry.", "error");
  }
}
function sophosInstallBlocker(v, setup) {
  const guest = '<button class="btn small" type="button" data-sheet-tab="guest">Open Guest setup</button>';
  const catalog = '<button class="btn small" type="button" data-sophos-catalog>Open installer catalog in Library</button>';
  if (state.role !== "owner" || state.config?.syntheticData) return ["Installation requires a connected, owner-managed VM."];
  if (state.inventoryError) return ["Refresh the inventory before reviewing an installation."];
  const connectionFailed = ["failed", "certificate-changed", "certificate-unconfirmed"].includes(setup?.lastCheck?.connection?.state);
  const signInFailed = ["rejected", "unreachable", "unknown"].includes(setup?.lastCheck?.signIn?.state);
  if (!setup?.ready || setup.error || setup.authorization?.state !== "authorized" ||
      v.status !== "running" || connectionFailed || signInFailed)
    return [setup?.error ? "Guest setup could not be checked." : "LabOps can’t reach this guest yet.", guest];
  if (!canMutate()) return ["Turn on management to install protection.", guest];
  if (!["windows", "linux"].includes(setup.os?.value) || !["proxmox", "chosen"].includes(setup.os?.source))
    return ["Confirm the guest operating system in Guest setup.", guest];
  const message = sophosCatalogMessage();
  if (message) return [message, catalog];
  if (!sophosOffers(setup.os.value).length) return [
    `No ${setup.os.value === "linux" ? "Linux server" : "Windows"} installer is available for this tenant.`, catalog];
  if (state.tasks.some(t => (t.vmid === v.vmid || t.targetVmid === v.vmid) &&
      (isActive(t) || t.state === "manual-reconciliation" && ["clone", "delete", "template-finalize"].includes(t.operation))))
    return ["Check the existing job in Activity before starting another installation."];
  const item = state.protection?.instances?.[v.vmid], prior = interruptedSophosTask(v);
  if (prior) {
    if (prior.groupName !== state.sophos.groupName || prior.platform !== setup.os.value)
      return ["The interrupted installation used a different device group or operating system. Review its recorded settings in Activity.",
        `<button class="btn small" type="button" data-software-activity="${esc(prior.id)}">View in Activity</button>`];
    if (state.sheet?.sophosRetry !== prior.id || item?.state !== "not-enrolled")
      return ["Inspect the guest for a running installer, then check enrollment before reviewing a retry.",
        `<button class="btn small" type="button" data-sophos-retry-check="${v.vmid}">Check enrollment for retry</button>`];
  }
  if (item?.state !== "not-enrolled") return ["LabOps needs a current enrollment check for this VM."];
  const inspection = state.sheet?.sophosInspection;
  if (inspection?.pending) return ["Wait for the guest inspection to finish before reviewing an installation."];
  const facts = inspection?.scope === sophosInspectionScope(v) && inspection?.result?.facts;
  if (facts && (facts.components !== "none-found" || facts.services !== "missing" || facts.tenant !== "missing" ||
      facts.endpoint !== "missing" || facts.tamper !== "missing" || !["computer", "server"].includes(facts.edition) ||
      facts.hardware !== "matches" || facts.installer !== "idle"))
    return ["Review the Windows inspection findings before considering a fresh installation."];
  return null;
}
function sophosInstallHistory(t) {
  if (!t) return "";
  const registration = t.selectedOptions?.includes("register-only");
  const progress = t.progress || {};
  const enrolled = ["enrolled", "enrolled-healthy"].includes(progress.status);
  const image = progress.status === "installed-deregistered";
  const deregistrationPending = progress.status === "deregistration-unverified";
  const finished = enrolled || image || deregistrationPending || ["installer-finished", "installer-finished-not-enrolled", "installer-finished-enrollment-unknown"].includes(progress.status);
  const result = taskResult(t);
  const name = t.selectedOptions?.includes("move") ? "Tenant transfer" : t.selectedOptions?.includes("reinstall") ?
    "Reinstallation" : registration ? "Registration" : "Installation";
  const step = (key, label, done, value) => `<div data-step="${key}" data-done="${done}"><dt>${label}</dt><dd>${value}</dd></div>`;
  return `<details id="sophosJobHistory" class="protection-fold"><summary>${name} progress<span class="fold-value">${esc(result.friendly)}</span></summary>
    <div class="fold-body"><dl class="facts">
      ${step("requested", "Requested", true, sophosTime(t.createdAt))}
      ${step("installer", "Guest installer", finished, finished ? "Finished" : esc(result.friendly))}
      ${step("enrolled", "Fusion enrollment", enrolled, enrolled ? "Confirmed" : image ? "Template deregistered" : deregistrationPending ? "Template deregistration is unverified" : progress.status === "installer-finished-enrollment-unknown" ? "Unverified" : progress.status === "installer-finished-not-enrolled" ? "No enrollment found" : "Awaiting confirmation")}
      ${enrolled ? step("health", "Last reported health", !!progress.health, esc(progress.health || "Unknown")) : ""}
    </dl>${t.recoveryNote ? `<button type="button" class="text-link" data-open-task="${esc(t.id)}">View job details</button>` : ""}</div></details>`;
}
const FUSION_ACTIONS = {
  isolate: { label: "Isolate device", phrase: "ISOLATE VM", impact: "Sophos will restrict network traffic on this VM. Remote desktop, SSH and lab services may lose connectivity." },
  release: { label: "Release isolation", phrase: "RELEASE VM", impact: "Sophos will lift administrator isolation. This VM can communicate with the network again once the endpoint confirms release." },
  "tamper-on": { label: "Turn on tamper protection", phrase: "ENABLE TAMPER PROTECTION ON", impact: "Sophos will protect its local software and settings against unauthorized changes." },
  "tamper-off": { label: "Turn off tamper protection", phrase: "DISABLE TAMPER PROTECTION ON", impact: "Sophos will no longer protect its local software and settings from unauthorized changes on this VM." },
  clean: { label: "Clean", phrase: "CLEAN ALERT ON", impact: "Sophos will request cleanup for this alert on the matched endpoint. Check Sophos for the remediation result." },
  "policy-apply": { label: "Review policy change", phrase: "APPLY SOPHOS POLICY TO", impact: "This adds the device to the selected policy. Fusion uses policy priority and applicable group or user assignments to decide which settings the endpoint receives." },
  "policy-restore": { label: "Restore prior assignment", phrase: "RESTORE SOPHOS POLICY ON", impact: "LabOps will remove the direct assignment it added after checking the previous memberships." },
};
function fusionTargetProblem(v) {
  const item = state.protection?.instances?.[v?.vmid];
  if (state.role !== "owner") return "Only a LabOps owner can access endpoint controls.";
  if (!state.sophos?.connected || !state.sophos.tenant?.id) return "Connect a Sophos tenant to access its devices.";
  if (state.config?.syntheticData) return "The demo has no enrolled devices.";
  if (state.inventoryError) return "LabOps could not verify this VM in the Proxmox inventory.";
  if (!v || v.template || state.imageBuilds.some(b => b.vmid === v.vmid)) return "Controls are available only for deployed VMs.";
  if (state.protection?.problem) return SOPHOS_PROBLEMS[state.protection.problem] || "LabOps could not verify enrollment in Fusion.";
  if (item?.state === "no-address") return "Proxmox returned no network card address for this VM. Fusion cannot match a device.";
  if (item?.state === "not-enrolled") return "No device in the connected Sophos tenant matches this VM’s network cards.";
  if (item?.state !== "enrolled" || !item.endpoint?.id) return "Fusion has not identified an enrolled endpoint for this VM.";
  if (item.superseded) return "Multiple Fusion records match this VM’s network card. Resolve the duplicate to use controls.";
  if (item.sharedEndpoint) return "Another deployed VM matches this Fusion endpoint. Resolve the duplicate to use controls.";
  if (item.endpoint.cloned) return "Fusion marks this endpoint as cloned. Verify its identity to use controls.";
  return "";
}
function fusionScope(v) {
  if (fusionTargetProblem(v) || state.sheet?.type !== "instance" || state.sheet.tab !== "protection" || state.sheet.id !== v.vmid) return "";
  const item = state.protection.instances[v.vmid], s = state.sophos;
  return JSON.stringify([v.vmid, v.name, v.node, s.tenant.id, s.connectedAt, item.endpoint.id,
    item.endpoint.groupId, item.endpoint.group, item.endpoint.type, item.linkedBy, endpointConnectivity(item.endpoint).state]);
}
async function loadFusionControls(v, scope) {
  const sheet = state.sheet, item = state.protection.instances[v.vmid], tenant = state.sophos.tenant.id;
  const previous = sheet.fusion?.scope === scope ? sheet.fusion : null;
  const view = { scope, pending: true, policyOpen: previous && ($("#fusionPolicies")?.open ?? previous.policyOpen),
    policyType: previous?.policyType, policyId: previous?.policyId };
  sheet.fusion = view;
  try {
    const data = await api(`/vms/${v.vmid}/sophos/controls`);
    if (data.vmid === v.vmid && data.tenantId === tenant && !data.endpointId && data.canManage === false) {
      view.error = data.reason || "Fusion could not confirm a single endpoint for this VM.";
    } else if (data.vmid !== v.vmid || data.tenantId !== tenant || data.endpointId !== item.endpoint.id) {
      view.error = "The endpoint or tenant changed. Check enrollment again before reviewing controls.";
    } else view.data = data;
  } catch (error) { view.error = error.message || "Unable to read endpoint controls."; }
  view.pending = false;
  if (state.sheet === sheet && sheet.fusion === view && fusionScope(vmById(v.vmid)) === scope) renderSheet();
}
function refreshFusionControls() {
  const v = vmById(state.sheet?.id), scope = fusionScope(v);
  if (!scope) return;
  loadFusionControls(v, scope);
  renderSheet();
}
function fusionReadOnly(data) {
  if (!data.canManage || !data.reviewKey) return data.reason || "This endpoint is read-only.";
  if (!canMutate()) return "Turn on LabOps management to change this endpoint.";
  if (state.tasks.some(t => isActive(t) && (t.vmid === data.vmid || t.targetVmid === data.vmid))) return "Another job is active on this VM. Check Activity before making changes.";
  return "";
}
function isolationControl(i) {
  if (!i || !["isolated", "notIsolated"].includes(i.status)) return { state: "Unknown", detail: "The endpoint has not reported its isolation state." };
  const isolated = i.status === "isolated", stateLabel = isolated ? "Isolated" : "Not isolated";
  if (i.selfIsolated) return { state: stateLabel, detail: "The endpoint reported self-isolation. It controls when it can reconnect." };
  if (typeof i.enabled !== "boolean") return { state: stateLabel, detail: "The administrator isolation setting is unavailable." };
  if (i.enabled !== isolated) return { state: stateLabel, detail: `Awaiting device confirmation of ${i.enabled ? "isolation" : "release"}.` };
  return { state: stateLabel, action: isolated ? "release" : "isolate", detail: "" };
}
const policyTypeName = type => String(type).replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[._-]+/g, " ").replace(/\bdns\b/gi, "DNS").replace(/^./, s => s.toUpperCase());
function fusionReviewDetails(data, action, fields) {
  if (!FUSION_ACTIONS[action] || fusionReadOnly(data)) return null;
  const problems = data.problems || {};
  if (action === "isolate" || action === "release") {
    return !problems.isolation && state.sophos?.capabilities?.isolation === true && isolationControl(data.isolation).action === action ? [] : null;
  }
  if (action === "tamper-on") return !problems.tamper && data.tamper?.supported === true && data.tamper.enabled === false ? [["Tamper protection", "Off"]] : null;
  if (action === "tamper-off") return !problems.tamper && data.tamper?.supported === true && data.tamper.enabled === true ? [["Tamper protection", "On"]] : null;
  if (action === "clean") {
    const alert = data.alerts?.find(a => a.id === fields.alertId);
    return !problems.alerts && ["cleanVirus", "cleanPua"].includes(fields.cleanupAction) && alert?.actions?.includes(fields.cleanupAction)
      ? [["Alert", alert.description || "Endpoint alert"], ["Alert ID", alert.id], ["Cleanup", fields.cleanupAction === "cleanVirus" ? "Virus cleanup" : "Potentially unwanted application cleanup"]] : null;
  }
  const receipt = data.restores?.find(r => r.policyType === fields.policyType);
  if (problems.policies) return null;
  if (action === "policy-restore") return receipt?.available
    ? [["Policy type", policyTypeName(fields.policyType)], ["LabOps assignment", receipt.appliedPolicyName]] : null;
  const policies = data.policies?.items?.filter(p => p.type === fields.policyType) || [];
  const selected = policies.find(p => p.id === fields.policyId);
  if (receipt || !selected?.selectable) return null;
  const direct = policies.filter(p => p.direct).map(p => p.name), inherited = policies.filter(p => p.inherited).map(p => p.name);
  return [["Policy type", policyTypeName(fields.policyType)], ["Current direct assignment", direct.join(", ") || "None"],
    ...(inherited.length ? [["Inherited assignment", inherited.join(", ")]] : []),
    ["Selected policy", selected.name], ["Priority", selected.priority ?? "Not reported"],
    ...(selected.warnings || []).map(message => ["Priority note", message])];
}
function fusionButton(data, action, fields = {}, label = FUSION_ACTIONS[action].label) {
  const attributes = Object.entries(fields).map(([key, value]) => `data-${key.replace(/[A-Z]/g, ch => "-" + ch.toLowerCase())}="${esc(value)}"`).join(" ");
  return `<button type="button" class="btn small" data-fusion-action="${action}" aria-label="${esc(action === "tamper-on" || action === "tamper-off" || action === "isolate" || action === "release" ? FUSION_ACTIONS[action].label : label)}" ${attributes} ${fusionReviewDetails(data, action, fields) ? "" : "disabled"}>${esc(label)}</button>`;
}
function fusionProblem(code, subject) {
  const explanations = { "not-permitted": "The Sophos credential lacks permission.", "rate-limited": "Sophos is limiting requests.",
    "sign-in-failed": "The saved credential could not sign in to Sophos.", "credential-rejected": "Sophos rejected the saved credential.",
    "incomplete-list": "Fusion returned an incomplete list.", "invalid-response": "Fusion returned incomplete details.",
    unreachable: "Sophos could not be reached." };
  return `${subject} unavailable. ${explanations[code] || "Refresh controls to check again."}`;
}
const fusionNote = message => message ? `<p class="hint">${esc(message)}</p>` : "";
const POLICY_SOURCE = {
  base: "Base policy",
  device: "Assigned to this device",
  group: "Assigned through this device’s group",
  user: "Assigned to the signed-in user",
  "user-group": "Assigned through the user’s group",
};
function fusionPolicyMembership(data) {
  if (data.problems?.policies) return `<p>${esc(fusionProblem(data.problems.policies, "Policies"))}</p>`;
  const applied = data.policies?.applied || [];
  if (!applied.length) return fusionNote(data.reason || "Sophos did not return policies that apply to this endpoint.");
  return `<dl class="fusion-assignments">${applied.map(p => `<div><dt>${esc(policyTypeName(p.type))}</dt>
    <dd>${esc(p.name)}${p.base || p.source ? `<small>${esc(p.base ? "Base policy" : (POLICY_SOURCE[p.source] || ""))}</small>` : ""}</dd></div>`).join("")}</dl>
    ${fusionNote((data.policies?.warnings || []).filter(w => w !== "Sophos confirms cloud assignments here. The policy enforced on the endpoint may differ.").join(" "))}`;
}
function fusionPolicies(data, view) {
  if (data.problems?.policies) return `<p>${esc(fusionProblem(data.problems.policies, "Policy assignments"))}</p>`;
  const items = data.policies?.items || [], receipts = data.restores || [];
  const types = [...new Set([...items.map(p => p.type), ...receipts.map(r => r.policyType)])];
  if (!types.length) return fusionNote(data.reason || "Sophos returned no policy types for this endpoint.");
  const type = types.includes(view.policyType) ? view.policyType : (receipts[0]?.policyType || types[0]);
  const policies = items.filter(p => p.type === type), selected = policies.find(p => p.id === view.policyId);
  const receipt = receipts.find(r => r.policyType === type);
  const option = (value, label, selected) => `<option value="${esc(value)}" ${selected ? "selected" : ""}>${esc(label)}</option>`;
  const assigned = policies.filter(p => p.direct || p.inherited);
  let applyReason = fusionReadOnly(data);
  if (!applyReason && !receipt && selected && !selected.selectable) applyReason = selected.reason || "This policy cannot be assigned to this endpoint.";
  const current = assigned.length ? assigned.map(p => {
    const source = p.direct && p.inherited ? "Direct and inherited assignment" : p.direct ? "Direct assignment" : "Inherited assignment";
    return `<div><dt>${source}</dt><dd>${esc(p.name)}</dd></div>`;
  }).join("") : "<div><dt>Current assignment</dt><dd>None reported</dd></div>";
  return `<dl class="fusion-assignments">${current}</dl>
    <div class="fusion-pickers"><label><span id="fusionTypeLabel">Policy type</span><select aria-labelledby="fusionTypeLabel" data-fusion-policy-type>${types.map(t => option(t, policyTypeName(t), t === type)).join("")}</select></label>
    ${!receipt ? `<label><span id="fusionPolicyLabel">Policy</span><select aria-labelledby="fusionPolicyLabel" data-fusion-policy><option value="">Choose a policy</option>${policies.map(p => option(p.id, p.name, p === selected)).join("")}</select></label>` : ""}</div>
    ${receipt?.reason ? fusionNote(receipt.reason) : ""}
    ${receipt || selected ? `<div class="actions">${receipt
      ? fusionButton(data, "policy-restore", {policyType:type}, receipt.checkOnly ? "Check previous assignment" : "Restore prior assignment")
      : fusionButton(data, "policy-apply", {policyType:type, policyId:selected.id})}</div>` : ""}
    ${fusionNote(applyReason)}`;
}
function fusionControls(v) {
  const scope = fusionScope(v), sheet = state.sheet, e = state.protection?.instances?.[v.vmid]?.endpoint;
  if (!scope) delete sheet.fusion;
  else if (sheet.fusion?.scope !== scope) loadFusionControls(v, scope);
  const view = sheet.fusion, data = view?.data;
  const header = '<header class="fusion-head"><h3>Device controls</h3></header>';
  if (!data) {
    const reason = view?.error || fusionTargetProblem(v);
    return `<section class="fusion-controls" aria-label="Endpoint controls">${header}
      ${reason ? `<p class="fusion-message" role="status">${esc(reason)}</p>`
        : '<p role="status">Reading endpoint controls…</p>'}</section>`;
  }
  const i = isolationControl(data.isolation), tamper = data.tamper || {}, alerts = data.alerts || [], problems = data.problems || {};
  const readOnly = fusionReadOnly(data);
  const { state: connection, lastSeenAt } = endpointConnectivity(data.connectivity ? data : e);
  const observation = (value, reportedAt) => `<p class="control-state">${connection !== "online" ? "Last reported · " : ""}<strong>${esc(value)}</strong>${reportedAt && reportedAt !== lastSeenAt ? ` · ${sophosTime(reportedAt)}` : ""}</p>`;
  const last = state.tasks.find(t => t.operation === "sophos-control" && t.vmid === v.vmid && t.tenantId === data.tenantId &&
    t.endpointId === e.id && t.targetNode === v.node && t.targetName === v.name);
  const failure = last?.outcome === "failed" ? last.progress?.lines?.at(-1) : "";
  const protect = tamper.enabled === true ? "On" : tamper.enabled === false ? "Off" : "Unknown";
  const isolateReason = state.sophos.capabilities?.isolation !== true ? "The saved connection does not report an isolation entitlement." : readOnly;
  const tamperReason = tamper.supported === false ? "Unsupported on this endpoint."
    : tamper.supported !== true ? "Fusion has not reported support for a tamper protection change."
    : tamper.enabled == null ? "The current tamper setting could not be read."
    : readOnly;
  const canToggleTamper = !problems.tamper && tamper.supported === true && typeof tamper.enabled === "boolean" &&
    !!fusionReviewDetails(data, tamper.enabled ? "tamper-off" : "tamper-on", {});
  const tamperSwitch = canToggleTamper ? `<span class="switch"><input type="checkbox" role="switch" data-fusion-action="${tamper.enabled ? "tamper-off" : "tamper-on"}" aria-checked="${tamper.enabled ? "true" : "false"}" aria-label="${esc(tamper.enabled ? "Turn off tamper protection" : "Turn on tamper protection")}" ${tamper.enabled ? "checked" : ""}><i></i></span>` : "";
  const applied = data.policies?.applied || [];
  const policySummary = problems.policies ? "Unavailable" : applied.length ? (applied.length === 1 ? "1 policy" : `${applied.length} policies`) :
    (data.policies?.items || []).length ? "Base policies" : "None reported";
  return `<section class="fusion-controls" aria-label="Endpoint controls">${header}
    ${last ? `<p class="fusion-message" role="status"><strong>${esc(FUSION_ACTIONS[last.controlAction]?.label || "Last request")}</strong> · ${esc(taskResult(last).friendly)}
      ${failure ? `<br>${esc(failure)}` : ""} <button class="text-link" data-software-activity="${esc(last.id)}">View in Activity</button></p>` : ""}
    <div class="fusion-quick">
      <section class="fusion-block fusion-action"><div class="control-icon">${ICON.network}</div><div><h4>Network isolation</h4>
        ${!problems.isolation ? observation(i.state, data.isolation?.reportedAt) : ""}</div>
        ${!problems.isolation && i.action ? fusionButton(data, i.action, {}, i.action === "isolate" ? "Isolate" : "Release") : ""}
        ${fusionNote(problems.isolation ? fusionProblem(problems.isolation, "Isolation status") : [i.detail, isolateReason].filter(Boolean).join(" "))}</section>
      <section class="fusion-block fusion-action"><div class="control-icon">${ICON.shield}</div><div><h4>Tamper protection</h4>
        ${!problems.tamper ? observation(protect, tamper.reportedAt) : ""}</div>
        ${tamperSwitch}
        ${fusionNote(problems.tamper ? fusionProblem(problems.tamper, "Tamper status") : tamperReason)}</section>
    </div>
    <section class="fusion-block fusion-membership" aria-label="Sophos policies">
      <div class="fusion-row"><h4>Policies</h4><span class="fold-value">${esc(policySummary)}</span></div>
      ${fusionPolicyMembership(data)}
    </section>
    <details id="fusionPolicies" class="fusion-block protection-fold" ${view.policyOpen ? "open" : ""}><summary>Change policy assignment<span class="fold-value">${esc("Assign or restore")}</span></summary>
      <div class="fold-body">${fusionPolicies(data, view)}</div></details>
    <section class="fusion-block fusion-alert-section"><div class="fusion-row"><h4>Device alerts</h4>${problems.alerts ? "" : `<span class="fold-value">${alerts.length ? plural(alerts.length, "alert") : "None reported"}</span>`}</div>
    ${problems.alerts ? `<p>${esc(fusionProblem(problems.alerts, "Alerts"))}</p>` : alerts.length ? `<ul class="fusion-alerts">${alerts.map(a => {
      const actions = a.actions?.filter(x => ["cleanVirus", "cleanPua"].includes(x)) || [];
      return `<li class="fusion-row"><div><strong>${esc(a.description || "Endpoint alert")}</strong><p>${esc(a.severity || "Unknown")} severity${a.raisedAt ? ` · ${sophosTime(a.raisedAt)}` : ""}</p>
        ${fusionNote(actions.length ? readOnly : "Fusion offers no cleanup action for this alert.")}</div>
        ${actions.map(x => fusionButton(data, "clean", {alertId:a.id, cleanupAction:x}, actions.length === 1 ? "Clean" : x === "cleanVirus" ? "Clean virus" : "Clean application")).join("")}</li>`;
    }).join("")}</ul>` : ""}</section></section>`;
}
function reviewFusionAction(button) {
  const sheet = state.sheet, v = vmById(sheet?.id), scope = fusionScope(v), view = sheet?.fusion;
  if (!scope || view?.scope !== scope || !view.data || button.disabled) return;
  const data = view.data, action = button.dataset.fusionAction, spec = FUSION_ACTIONS[action], fields = {};
  for (const key of ["policyType", "policyId", "alertId", "cleanupAction"]) if (button.dataset[key]) fields[key] = button.dataset[key];
  const details = fusionReviewDetails(data, action, fields);
  if (!details) return;
  const phrase = `${spec.phrase} ${v.vmid}`, tenant = state.sophos.tenant, item = state.protection.instances[v.vmid];
  const { state: connection, lastSeenAt } = endpointConnectivity(data.connectivity ? data : item.endpoint);
  const facts = [["VM", `${v.name} · VM ${v.vmid} on ${v.node}`], ["Sophos endpoint", `${item.endpoint.hostname || "Unnamed device"} · ${data.endpointId}`],
    ["Tenant", tenant.name ? `${tenant.name} · ${tenant.id}` : tenant.id], ["Device group", endpointGroup(item.endpoint, data)],
    ["Connectivity", CONNECTIVITY_LABELS[connection]], ["Last seen", sophosDate(lastSeenAt) || "Not reported"], ...details];
  const receipt = action === "policy-restore" && data.restores?.find(r => r.policyType === fields.policyType);
  const label = receipt?.checkOnly ? "Check previous assignment" : action === "policy-apply" ? "Apply policy" : spec.label;
  const impact = receipt?.checkOnly ? receipt.reason || "LabOps will read back the assignment in Fusion." : spec.impact;
  let submitted = false;
  showAction({
    title: action === "policy-apply" ? "Apply policy to this device?" : `${label}?`, phrase, typed: true, danger: action === "isolate" || action === "tamper-off",
    word: receipt?.checkOnly ? "check" : undefined,
    confirmLabel: label,
    body: `<dl class="facts">${facts.map(([label, value]) => `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join("")}</dl><p>${esc(impact)}</p>
      ${!receipt?.checkOnly && connection !== "online" ? "<p>A request accepted by Fusion remains pending on device until the endpoint checks in and applies it.</p>" : ""}`,
    submit: async confirmation => {
      if (state.sheet !== sheet || fusionScope(vmById(v.vmid)) !== scope || sheet.fusion !== view || !fusionReviewDetails(data, action, fields))
        throw new Error("Review this VM again. Its endpoint, tenant or available controls changed.");
      if (submitted) throw new Error("Check Activity and refresh controls before reviewing another request.");
      submitted = true;
      const {task} = await api(`/vms/${v.vmid}/sophos/controls`, {method:"POST", body:JSON.stringify({reviewKey:data.reviewKey, action, confirmation, ...fields})});
      if (!task?.id) throw new Error("No task was returned. Check Activity before making another request.");
      state.tasks = [task, ...state.tasks.filter(t => t.id !== task.id)];
      if (state.sheet === sheet && sheet.fusion === view) refreshFusionControls();
    },
    working: "Submitting request…", successMessage: "Request recorded. Check Activity for the Sophos result.",
  });
}
function sophosInspectionScope(v) {
  const sheet = state.sheet, setup = state.guestSetup[v?.vmid], tenant = state.sophos?.tenant;
  if (!v || v.template || !setup || !tenant || sheet?.type !== "instance" || sheet.tab !== "protection" || sheet.id !== v.vmid) return "";
  return JSON.stringify([softwareReviewContext({v, setup}), v.status, setup.ready, setup.authorization?.state, tenant.id, state.sophos.connectedAt,
    state.protection?.instances?.[v.vmid]?.endpoint?.id, fusionScope(v), fusionTargetProblem(v)]);
}
const WINDOWS_RECOVERY = {
  register: { label: "Re-register endpoint", phrase: "REGISTER SOPHOS ON", impact: "The signed installer renews registration with this tenant." },
  move: { label: "Move endpoint", phrase: "MOVE SOPHOS ON", impact: "The destination tenant will manage this endpoint and apply its policies. Confirm that you are authorized to transfer this VM." },
  reinstall: { label: "Reinstall endpoint", phrase: "REINSTALL SOPHOS ON", impact: "Windows reported no installed agent. LabOps will run the signed installer for this tenant and place the VM in the selected device group." },
};
function installationRecovery(v) {
  if (state.role !== "owner" || state.config?.syntheticData) return "";
  const setup = state.guestSetup[v.vmid];
  if (!setup) { loadGuestSetup(v.vmid); return ""; }
  if (setup.os?.value === "linux") return "";
  const data = state.sheet.sophosInspection, scope = sophosInspectionScope(v);
  const view = scope && data?.scope === scope ? data : null;
  const result = view?.result, facts = result?.facts;
  const item = state.protection?.instances?.[v.vmid];
  const offline = item?.endpoint && ["offline","stale"].includes(endpointConnectivity(item.endpoint).state);
  const blocker = state.inventoryError ? "Refresh the VM inventory to check this guest." :
    v.status !== "running" ? "Start this VM to inspect Windows." : !canMutate() ? "Guest management is off." :
    !setup.ready || setup.os?.value !== "windows" || !["chosen", "proxmox"].includes(setup.os?.source) ||
    setup.authorization?.state !== "authorized" ? "Complete the Windows connection in Guest setup." : "";
  const busy = state.tasks.some(t => isActive(t) && (t.vmid === v.vmid || t.targetVmid === v.vmid));
  const action = recoveryAction(result);
  const offer = action && sophosOffers("windows").some(o => o.type === facts?.edition);
  const detail = blocker || view?.error || (busy ? "Another operation on this VM is running." :
    action && !offer ? "No installer is available for this Windows edition in Library → Software." :
    action ? "" : result?.nextStep || "");
  const label = view?.pending ? "Checking Windows…" : result || view?.error ? "Recheck Windows" : offline ? "Diagnose offline agent" : "Inspect installation";
  const display = value => esc(({inaccessible:"Access denied", failed:"Query failed", unknown:"Unknown", "none-found":"None found",
    detected:"Detected", missing:"Missing", different:"Different", matches:"Matches", present:"Present · no verified Fusion match"})[value] || value);
  const headline = result?.headline || (facts?.tenant === "different" && facts.hardware === "matches" ? "Registered to a different Fusion tenant" :
    result ? "Windows inspection" : view?.error ? "Windows inspection failed" : "Windows agent");
  const tenant = state.sophos?.tenant;
  const destination = action === "move" && tenant?.id === result.tenantId
    ? `<div class="move-destination"><span>Destination tenant</span> ${esc([tenant.name || tenant.id, tenant.region].filter(Boolean).join(" · "))}</div>` : "";
  const body = `<div class="recovery-decision"><div role="status"><strong>${esc(headline)}</strong>${destination}${detail ? `<p>${esc(detail)}</p>` : ""}</div>
    <div class="actions">${!blocker && !busy && offer && fusionScope(v) ? `<button class="btn btn-primary small" data-sophos-register="${v.vmid}">${action === "move" ? "Review move" : esc(WINDOWS_RECOVERY[action].label)}</button>` : ""}
    ${!blocker ? `<button type="button" class="btn small" data-sophos-inspect="${v.vmid}" ${busy || view?.pending ? "disabled" : ""}>${esc(label)}</button>` :
    setup.ready && v.status !== "running" ? '<button class="btn small" data-sheet-tab="overview">VM overview</button>' : '<button class="btn small" data-sheet-tab="guest">Guest setup</button>'}
    ${view?.error && !blocker ? '<button class="text-link" data-sheet-tab="guest">Guest setup</button>' : ""}</div></div>
    ${facts ? `<details id="sophosWindowsEvidence" class="protection-fold"><summary>Windows checks</summary><dl class="facts">
      ${[["Agent components","components"],["Management services","services"],["Tenant ID","tenant"],["Device ID","endpoint"],["Network card","hardware"],["Tamper protection","tamper"],["Windows edition","edition"],["Installer","installer"]].map(([name,key]) => `<div><dt>${name}</dt><dd>${display(facts[key])}</dd></div>`).join("")}
      <div><dt>Checked</dt><dd>${sophosTime(result.checkedAt)}</dd></div></dl></details>` : ""}`;
  if (item?.state === "enrolled") return `<section class="recovery-panel" aria-label="Windows agent recovery">${body}</section>`;
  return `<details id="sophosRecovery" class="protection-fold" open><summary>Installation and recovery</summary><div class="fold-body">${body}</div></details>`;
}
function recoveryAction(result) {
  if (!result?.reviewKey) return null;
  const action = result.action || (result.facts?.tenant === "matches" && result.facts?.endpoint === "matches" ? "register" : null);
  return Object.hasOwn(WINDOWS_RECOVERY, action) ? action : null;
}
async function inspectInstallation(id) {
  const v = vmById(id), sheet = state.sheet, scope = v && sophosInspectionScope(v);
  if (!scope || sheet.sophosInspection?.pending) return;
  const target = {tenantId: state.sophos.tenant.id};
  if (fusionScope(v)) target.endpointId = state.protection.instances[id].endpoint.id;
  const view = sheet.sophosInspection = { scope, pending: true };
  renderSheet();
  try {
    const result = await api(`/vms/${id}/sophos/inspect`, {method:"POST", body: JSON.stringify(target)});
    if (result.vmid !== id || result.tenantId !== target.tenantId || result.endpointId && result.endpointId !== target.endpointId ||
        result.reviewKey && (!target.endpointId || result.endpointId !== target.endpointId))
      throw new Error("The endpoint changed. Refresh Protection and inspect again.");
    view.result = result;
  } catch (e) { view.error = e.message; }
  view.pending = false;
  if (state.sheet === sheet && sheet.sophosInspection === view) renderSheet();
}
function reviewRegistration(id) {
  const v = vmById(id), sheet = state.sheet, view = sheet?.sophosInspection, r = view?.result;
  if (!v || !r?.reviewKey || !fusionScope(v) || sophosInspectionScope(v) !== view.scope || state.protection.instances[id].endpoint.id !== r.endpointId) return;
  const action = recoveryAction(r);
  if (!action) return;
  const { label, impact, phrase: verb } = WINDOWS_RECOVERY[action], phrase = `${verb} ${id}`;
  const tenant = state.sophos.tenant;
  if (r.tenantId !== tenant.id) return;
  showAction({ title:label, typed:true, phrase, confirmLabel:label,
    body: `<dl class="facts"><div><dt>VM</dt><dd>${esc(v.name)} · VM ${id}</dd></div>
      <div><dt>Fusion device</dt><dd>${esc(state.protection.instances[id].endpoint.hostname || r.endpointId)}</dd></div>
      <div><dt>Destination tenant</dt><dd>${esc([tenant.name, r.tenantId, tenant.region].filter(Boolean).join(" · "))}</dd></div>
      ${action === "reinstall" ? `<div><dt>Device group</dt><dd>${esc(state.sophos.groupName)}</dd></div>` : ""}
      <div><dt>Package</dt><dd>Windows ${esc(r.facts.edition)}</dd></div></dl>
      <p>${esc(impact)}</p><p>Fusion may create a new device record.</p>`,
    submit: async confirmation => {
      if (state.sheet !== sheet || sheet.sophosInspection !== view || !fusionScope(vmById(id)) || sophosInspectionScope(vmById(id)) !== view.scope)
        throw new Error("Inspect the installation again before submitting.");
      const { task } = await api(`/vms/${id}/sophos/${action}`, { method:"POST",
        body:JSON.stringify({confirmation, tenantId:r.tenantId, endpointId:r.endpointId, reviewKey:r.reviewKey}) });
      if (!task?.id) throw new Error("Check Activity for the registration request before retrying.");
      view.result = { ...r, action: null, reviewKey: null, nextStep: null };
      state.tasks = [task, ...state.tasks.filter(t => t.id !== task.id)];
      renderSheet();
    }, working:"Submitting…", successMessage:"Request submitted." });
}
function protectionTab(v) {
  const id = v.vmid, s = state.sophos, item = state.protection?.instances?.[id];
  const [kind, sentence] = protectionSummary(id);
  const task = currentSophosTask(v);
  const enrolled = item?.state === "enrolled", endpoint = item?.endpoint;
  const status = enrolled && !state.protection?.problem ? endpointConnectivity(endpoint) : null;
  const needsMatch = enrolled && (item.superseded || item.sharedEndpoint || endpoint.cloned);
  const inspection = state.sheet.sophosInspection;
  const local = inspection?.scope === sophosInspectionScope(v) && inspection?.result?.facts;
  const wrongRecord = local?.hardware === "matches" && (local.tenant === "different" || local.endpoint === "different");
  const head = `<header class="protection-status" data-protection-state="${kind}">
    <div class="protection-identity"><h3>Sophos Endpoint</h3>${status ? `<span class="endpoint-state" data-connectivity="${status.state}">${wrongRecord ? "Fusion record · " : ""}${esc(CONNECTIVITY_LABELS[status.state])}</span>` : ""}</div>
    <button class="btn small" type="button" data-protection-refresh>${ICON.refresh}Refresh Fusion</button>
    <div class="protection-meta">${status ? `<strong>${esc(endpoint.hostname || "Unnamed device")}</strong>
      <span>Last seen ${sophosTime(status.lastSeenAt)}</span>
      <span>${status.state === "online" ? "Health" : "Last reported health"} · <span class="sophos-health">${esc(endpoint.health || "unknown")}</span></span>` : `<span>${esc(sentence)}</span><span>Tenant ${esc(s.tenant.name || s.tenant.id)}</span>`}</div>
    ${needsMatch ? '<p class="protection-notice">Device match needs review</p>' : ""}</header>`;
  const history = sophosInstallHistory(task);
  if (item?.state === "enrolled") {
    const e = item.endpoint, { state: connection } = endpointConnectivity(e);
    const recovery = installationRecovery(v);
    const controls = wrongRecord ? "" : fusionControls(v);
    const priority = ["offline", "stale"].includes(connection) || wrongRecord;
    return head + (priority ? recovery + controls : controls + recovery) + history + `<details id="sophosEndpointRecord" class="protection-fold"><summary>Endpoint record</summary><div class="fold-body"><dl class="facts endpoint-facts">
      <div><dt>Tenant</dt><dd>${esc(s.tenant.name || s.tenant.id)}${s.tenant.region ? ` · ${esc(s.tenant.region)}` : ""}</dd></div>
      <div><dt>Operating system</dt><dd>${esc(e.os || "Not reported")}</dd></div>
      <div><dt>Matched network card</dt><dd class="mono">${esc(item.linkedBy)}</dd></div>
      <div><dt>Sophos group</dt><dd>${esc(endpointGroup(e, state.sheet.fusion?.data))}</dd></div>
      <div><dt>Last threat status</dt><dd class="sophos-health">${esc(e.threats || "Not reported")}</dd></div>
      <div><dt>Last service status</dt><dd class="sophos-health">${esc(e.services || "Not reported")}</dd></div>
      ${(wrongRecord || state.sheet.fusion?.data?.tamper?.enabled == null || state.sheet.fusion?.data?.problems?.tamper) && typeof e.tamperProtectionEnabled === "boolean"
        ? `<div><dt>Last reported tamper protection</dt><dd>${e.tamperProtectionEnabled ? "On" : "Off"}</dd></div>` : ""}
      ${state.sheet.fusion?.data?.checkedAt ? `<div><dt>Controls checked</dt><dd>${sophosTime(state.sheet.fusion.data.checkedAt)}</dd></div>` : ""}
    </dl><a class="text-link" href="https://fusion.sophos.com/" target="_blank" rel="noopener noreferrer">Open Sophos Fusion<span class="sr-only"> (opens in a new tab)</span></a></div></details>${item.superseded ? `<p class="hint">Sophos has ${plural(item.superseded, "older record")} with the same network card. LabOps shows the most recent record.</p>` : ""}`;
  }
  const setupHead = head + installationRecovery(v);
  delete state.sheet.fusion;
  const controls = item || state.protection?.problem ? fusionControls(v) : "";
  if (task && isActive(task)) return setupHead + history + controls;
  const setup = state.guestSetup[id];
  if (!setup) { loadGuestSetup(id); return setupHead + history + loading() + controls; }
  const blocker = sophosInstallBlocker(v, setup);
  if (blocker) return setupHead + history + `<div class="sheet-section locked"><div class="grow"><strong>Install protection</strong><small>${esc(blocker[0])}</small></div>${blocker[1] || ""}</div>` + controls;
  const linux = setup.os.value === "linux", packages = sophosPackageDescription(setup.os.value, sophosOffers(setup.os.value));
  return setupHead + history + `<section class="sheet-section sophos-install"><h3>Install protection</h3>
    <dl class="facts"><div><dt>Tenant installer</dt><dd><strong>${esc(packages)}</strong></dd></div><div><dt>Device group</dt><dd>${esc(s.groupName)}</dd></div></dl>
    <label class="check-line"><input type="checkbox" id="sophosGoldImage" ${state.sheet.sophosGoldImage ? "checked" : ""}> This VM will become a template</label>
    <div class="actions"><button class="btn btn-primary" type="button" data-sophos-install="${id}">${interruptedSophosTask(v) ? "Review retry" : "Install endpoint"}</button></div></section>` + controls;
}
function installSophosModal(id) {
  const v = vmById(id), setup = state.guestSetup[id], sheet = state.sheet;
  if (!v || sheet?.type !== "instance" || sheet.id !== id || !state.sophos?.connected || sophosInstallBlocker(v, setup)) return;
  const s = state.sophos, tenantId = s.tenant.id, groupName = s.groupName, platform = setup.os.value;
  const offers = sophosOffers(platform), packages = sophosPackageDescription(platform, offers), gold = !!sheet.sophosGoldImage;
  const phrase = `INSTALL SOPHOS ON ${id}`, reviewed = softwareReviewContext({ v, setup });
  const reviewedTypes = offers.map(offer => offer.type), prior = interruptedSophosTask(v);
  let submitted = false;
  showAction({
    title: prior ? "Retry Sophos installation?" : "Install Sophos protection?", phrase, typed: true, danger: false, word: prior ? "retry" : "install", confirmLabel: prior ? "Retry installation" : "Install protection",
    body: `<dl class="facts"><div><dt>Target</dt><dd><strong>${esc(v.name)}</strong> · VM ${id} on ${esc(v.node)}</dd></div>
      <div><dt>Tenant</dt><dd>${esc(s.tenant.name || tenantId)}${s.tenant.name ? ` <small class="id">${esc(tenantId)}</small>` : ""}</dd></div>
      <div><dt>Device group</dt><dd>${esc(groupName)}</dd></div><div><dt>Package</dt><dd>${esc(packages)}</dd></div></dl>
      ${platform === "windows" ? `<p>The guest selects the installer for its Windows edition.${offers.length === 1 ? " The installation stops if the edition does not match." : ""}</p>` : ""}
      <p>${gold ? "Uses Sophos gold image mode. " : ""}${gold && platform === "linux" ? "The template is deregistered after installation. Clones enroll when they start." : "After the guest finishes, LabOps checks Sophos Fusion for enrollment and endpoint health."}</p>
      ${prior ? `<label class="check-line"><input type="checkbox" id="sophosRetryAck"> I checked the guest and confirmed that no Sophos installer is running.</label>` : ""}`,
    submit: async confirmation => {
      if (prior && !$("#sophosRetryAck")?.checked) throw new Error("Confirm that you checked the guest before retrying.");
      if (submitted) throw new Error("Check Activity before submitting another installation.");
      const current = vmById(id), guest = state.guestSetup[id];
      if (state.sheet !== sheet || !current || !guest || softwareReviewContext({ v: current, setup: guest }) !== reviewed ||
          !state.sophos?.connected || state.sophos.tenant.id !== tenantId || state.sophos.groupName !== groupName ||
          state.sophos.connectedAt !== s.connectedAt || interruptedSophosTask(current)?.id !== prior?.id ||
          sophosInstallBlocker(current, guest) || guest.os.value !== platform ||
          JSON.stringify(sophosOffers(platform)) !== JSON.stringify(offers) || !!sheet.sophosGoldImage !== gold)
        throw new Error("Review this VM again. Its tenant, package or readiness changed.");
      submitted = true;
      const { task } = await api(`/vms/${id}/sophos/install`, { method: "POST",
        body: JSON.stringify({ confirmation, tenantId, groupName, platform, reviewedTypes, ...(prior ? { reviewedTaskId: prior.id } : {}), ...(gold ? { goldImage: true } : {}) }) });
      if (!task?.id) throw new Error("The server did not return a task. Check Activity for the request.");
      state.tasks = [task, ...state.tasks.filter(t => t.id !== task.id)];
      renderSheet();
    },
    working: "Submitting installation…", successMessage: "Installation requested. Follow the guest and enrollment checks in Protection.",
  });
}
function renderLibrarySophos() {
  const root = $("#librarySophos");
  root.hidden = !state.config || !state.inventory || state.role !== "owner" || !state.sophos?.connected;
  const refreshFocused = root.querySelector("[data-sophos-installers-refresh]:focus");
  updateMarkup(root, root.hidden ? "" : sophosCatalog());
  if (refreshFocused) root.querySelector("[data-sophos-installers-refresh]")?.focus({ preventScroll:true });
}
function renderSophos() {
  const root = $("#sophosStatus"), s = state.sophos;
  if (!root) return;
  const aiAuthorize = $("#aiAuthorizeTenant");
  if (aiAuthorize) aiAuthorize.hidden = !(s?.connected && state.role === "owner" && state.config?.mode === "real") ||
    s.httpIngestConfigured || Boolean(aiPilotView?.run && aiPilotView.tenant?.id === s.tenant?.id);
  const pill = $("#sophosPill");
  if (pill) {
    const [tone, text] = !s ? ["", "Unavailable"] : !s.connected ? ["", "Not connected"] : s.problem ? ["warn", "Needs attention"] : ["ok", "Connected"];
    pill.className = `pill ${tone}`.trim(); pill.textContent = text; pill.hidden = false;
  }
  if (!s) return updateMarkup(root, '<p class="muted">Sophos connection information is unavailable.</p>');
  if (!s.connected) return updateMarkup(root, `<p class="muted">Connect your tenant to see protection status and installers.</p>
    <div class="actions card-foot"><button class="btn btn-primary small" type="button" data-sophos-connect>Connect Sophos</button></div>`);
  const enrolled = Object.values(state.protection?.instances || {}).filter(item => item.state === "enrolled").length;
  const checked = state.protection?.connected && !state.protection.problem;
  updateMarkup(root, `${s.problem ? `<p class="hint warn" id="sophosProblem">${esc(SOPHOS_PROBLEMS[s.problem] || "The last request to Sophos failed.")}</p>` : ""}
    <dl class="sophos-connection"><div><dt>Connected tenant</dt><dd data-sophos-tenant>${esc(s.tenant.name || s.tenant.id)}${s.tenant.region ? ` <span class="id">${esc(s.tenant.region)}</span>` : ""}</dd></div>
      <div><dt>Device group</dt><dd>${esc(s.groupName)}</dd></div>
      <div><dt>Instances enrolled</dt><dd>${checked ? `${enrolled} of ${vms().length}` : state.protection ? "Unavailable" : "Checking…"}</dd></div></dl>
    ${sophosLicensing()}
    <div class="actions card-foot"><button class="btn small" type="button" data-sophos-catalog>Open Sophos installers</button><button class="btn small" type="button" data-sophos-connect>Change credential</button><button class="btn small btn-quiet" type="button" data-sophos-disconnect>Disconnect</button></div>
    <p class="footnote">Disconnecting forgets the credential. Enrolled devices stay in Sophos Fusion.</p>`);
}
// Licences and tenant details live here, with the connection, not in the Library.
function sophosLicensing() {
  const s = state.sophos, catalog = state.sophosInstallers, licenses = catalog?.licenses;
  const head = `<div class="card-subhead"><h3 id="sophosLicenses" tabindex="-1">Licensed products</h3><button type="button" class="btn small btn-quiet" data-sophos-installers-refresh aria-disabled="${!catalog}">Refresh</button></div>`;
  let body;
  if (!catalog) body = '<p class="muted" role="status">Checking with Sophos…</p>';
  else if (catalog.status !== "ready") body = `<p class="muted" role="status">${esc(sophosCatalogMessage())}</p>`;
  else if (licenses?.status === "ready") body = licenses.products.length ? `<ul class="chips">${licenses.products.map((p) => `<li class="chip">${esc(p.name)}</li>`).join("")}</ul>` : '<p class="muted">Sophos reported no licensed products.</p>';
  else body = `${catalog.licensedProducts?.length ? `<p class="muted">The full licence list isn’t available, so these are the products that have installers.</p><ul class="chips">${catalog.licensedProducts.map((c) => `<li class="chip">${esc(SOPHOS_PRODUCTS[c] || c)}</li>`).join("")}</ul>` : ""}
      <p class="muted">${licenses?.status === "not-permitted" ? "The full licence list needs a Sophos API credential that may read licences." : "LabOps couldn’t read the licence list this time. Refresh to try again."}</p>`;
  const checked = catalog?.checkedAt ? `<small class="muted">Checked ${sophosTime(catalog.checkedAt)}</small>` : "";
  return `<div class="sophos-licensing">${head}${body}${checked}
    <details class="tenant-id"><summary>Tenant ID</summary><code>${esc(s.tenant.id)}</code> <button type="button" class="btn small btn-quiet" data-copy-text="${esc(s.tenant.id)}">Copy</button></details></div>`;
}
const AI_PILOT_PATH = "/sophos/ai-pilot";
const AI_UPLOAD_LABELS = {
  sending: "Upload in progress",
  accepted: "Accepted by XDR",
  uncertain: "Upload outcome unknown",
  rejected: "Rejected by XDR",
};
let aiPilotView = null;

function pilotFacts(selector, rows) {
  updateMarkup($(selector), rows.map(([label, value, detail]) =>
    `<div><dt>${esc(label)}</dt><dd>${esc(value)}${detail ? `<small class="id">${esc(detail)}</small>` : ""}</dd></div>`
  ).join(""));
}
function showPilotEvent(record) {
  const byteCount = new TextEncoder().encode(record.raw).length;
  $("#aiFileSize").textContent = `1 synthetic event · ${byteCount.toLocaleString()} bytes`;
  pilotFacts("#aiEventFacts", [
    ["Application", `ChatGPT · ${record.domain}`],
    ["User", `Maya Brooks · ${record.user}`],
    ["Workstation", `${record.workstation} · ${record.sourceIp}`],
    ["Sensor", "Sophos Firewall (SFOS)"],
    ["Action", record.action],
    ["Event time", localStamp(record.timestamp)],
  ]);
  $("#aiEventRaw").textContent = record.raw;
  const download = $("#downloadAiEvent");
  download.href = `data:text/plain;charset=utf-8,${encodeURIComponent(record.raw)}`;
  download.download = record.filename;
}
async function pilotDigest(raw) {
  try {
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
    return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
  } catch { return ""; }
}
function pilotCanSend(view) {
  return !view.busy && !view.run && view.fresh && view.sendEnabled && view.tenant?.id && view.sha256 && navigator.onLine;
}
function pilotCanCheck(view) {
  return !view.busy && view.fresh && view.sendEnabled && navigator.onLine && ["accepted", "uncertain"].includes(view.run?.status) &&
    view.run.activity?.status !== "matched" && !view.digestMismatch;
}
function pilotActivityLabel(activity) {
  switch (activity?.status) {
    case "matched": return "Matching activity found";
    case "not-found": return "No matching activity found yet";
    case "inconclusive": return "Could not verify a match";
    default: return "Not checked";
  }
}
function renderPilot(view) {
  if (view !== aiPilotView) return;
  const {run, tenant} = view, rows = [];
  if (tenant) rows.push(["Connected Fusion tenant", tenant.name || tenant.id, tenant.name ? tenant.id : ""]);
  const integrationId = run?.integrationId ?? (!run && view.authorization?.integrationId);
  if (integrationId) rows.push(["HTTP Ingest integration", String(integrationId)]);
  if (run?.xdrTenantId) rows.push(["Linked XDR tenant", run.xdrTenantId, run.region]);
  if (run) rows.push(
    ["Upload", AI_UPLOAD_LABELS[run.status]],
    ["Fusion activity", pilotActivityLabel(run.activity), run.activity?.activityId],
  );
  pilotFacts("#aiPilotReceipt", rows);
  const form = $("#aiSendForm");
  const auth = view.authorization || {};
  form.hidden = !(pilotCanSend(view) && auth.status === "ready" && Number.isSafeInteger(auth.integrationId));
  if (form.hidden) form.reset();
  $("#aiPrepare").hidden = !pilotCanSend(view) || auth.status !== "needed";
  $("#aiCheck").hidden = !pilotCanCheck(view);
  $("#aiRefresh").hidden = !navigator.onLine || state.config?.mode !== "real" || !!view.busy ||
    !(view.readError || run?.status === "sending" || view.unconfirmed || auth.status === "incomplete");
  $("#aiSend").disabled = !$("#aiConfirm").checked || !pilotCanSend(view);
  $("#aiEventDetails").hidden = $("#downloadAiEvent").hidden = view.busy === "read" || view.digestMismatch;
  let message = view.message;
  if (view.busy === "read") message = "Reading this tenant’s upload status…";
  else if (view.busy === "configure") message = "Configuring HTTP Ingest in the connected Fusion tenant…";
  else if (view.busy === "send") message = "Uploading one event to XDR…";
  else if (view.busy === "check") message = "Checking Fusion for this event…";
  else if (view.digestMismatch) message = "The saved file differs from its receipt. Refresh upload status before using this file.";
  else if (!navigator.onLine) message = run ? "Offline. Showing the last known receipt." : "Offline. Local preview and download are available.";
  else if (state.config?.mode === "demo") message = "Demo mode. Local preview only. Nothing sent to Fusion.";
  else if (run && view.fresh && !view.sendEnabled && !message) message = "Activity checks are disabled for this connection.";
  else if (!message && !run) {
    if (!view.fresh) message = "Upload status unavailable. You can preview and download the event.";
    else if (!tenant) message = "Connect a Fusion tenant to enable the pilot.";
    else if (!view.sendEnabled) message = "Test uploads are disabled for this connection.";
    else if (!view.sha256) message = "This browser cannot verify the file’s SHA-256. Open LabOps over HTTPS to enable uploads.";
    else if (auth.status === "ready") message = "HTTP Ingest is configured. Review the event and confirm its destination.";
    else if (auth.status === "incomplete") message = "Setup is pending or was interrupted. Refresh its status, then check Configured integrations in Fusion if needed.";
    else message = "Configure HTTP Ingest to create a destination in this tenant. Setup sends no events.";

  }
  $("#aiPilotStatus").textContent = message || "";
  $("#aiPilotStatus").hidden = !message;
}
function validPilotState(data) {
  const run = data?.run;
  return typeof data?.sendEnabled === "boolean" && (data.tenant === null || typeof data.tenant?.id === "string" && data.tenant.id) &&
    (run === null || data.tenant && Object.hasOwn(AI_UPLOAD_LABELS, run?.status) &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(run.timestamp) && /^[a-f0-9]{64}$/.test(run.sha256) &&
      (run.transport === "http-ingest" ? Number.isSafeInteger(run.integrationId) : typeof run.xdrTenantId === "string" && typeof run.region === "string"));
}
async function acceptPilotState(view, data) {
  if (!validPilotState(data)) throw new Error("Upload status unavailable.");
  if (data.tenant?.id !== view.tenant?.id) view.unconfirmed = false;
  if (data.tenant?.id !== view.tenant?.id) $("#aiConfirm").checked = false;
  view.tenant = data.tenant;
  view.authorization = data.authorization;
  if (view.authorization?.status === "ready" && state.sophos?.tenant?.id === data.tenant?.id && state.sophos) {
    state.sophos.httpIngestConfigured = true;
    if ($("#aiAuthorizeTenant")) $("#aiAuthorizeTenant").hidden = true;
  }
  view.sendEnabled = data.sendEnabled;
  // A lost response can precede server reservation. An empty read must never replay that send.
  if (data.run || !view.unconfirmed) view.run = data.run;
  if (data.run) view.unconfirmed = false;
  if (view.run) {
    const record = LabOpsAiEvent.build(view.run.timestamp, view.run);
    if (typeof view.run.raw === "string") record.raw = view.run.raw;
    if (typeof view.run.filename === "string") record.filename = view.run.filename;
    view.event = record;
  }
  view.sha256 = await pilotDigest(view.event.raw);
  view.digestMismatch = Boolean(view.run && view.sha256 && view.run.sha256 !== view.sha256);
  view.fresh = !view.unconfirmed && !view.digestMismatch;
  view.readError = view.digestMismatch;
  if (view === aiPilotView) showPilotEvent(view.event);
}
async function readPilot(view) {
  if (view.busy) return;
  view.busy = "read";
  view.fresh = false;
  view.message = "";
  renderPilot(view);
  try {
    const data = await api(AI_PILOT_PATH, {cache:"no-store", signal:AbortSignal.timeout(15000)});
    await acceptPilotState(view, data);
    if (view.unconfirmed) view.message = "LabOps could not confirm the upload. Refresh its status before continuing.";
  } catch {
    view.readError = true;
    view.message = view.run ? "Could not refresh this receipt. Its latest status is unknown." :
      "Upload status unavailable. You can preview and download the event.";
  } finally { view.busy = ""; renderPilot(view); }
}
async function previewChatGptEvent() {
  const previous = aiPilotView;
  const sameTenant = previous?.run && previous.tenant?.id === state.sophos?.tenant?.id;
  if (!previous?.busy || previous.busy === "read") {
    aiPilotView = {
      event:sameTenant ? previous.event : LabOpsAiEvent.build(), tenant:sameTenant ? previous.tenant : null,
      run:sameTenant ? previous.run : null, unconfirmed:sameTenant && previous.unconfirmed,
      busy:"", message:"", fresh:false, readError:false, digestMismatch:sameTenant && previous.digestMismatch,
    };
  }
  const view = aiPilotView;
  $("#aiSendForm").reset();
  $("#aiSendForm").hidden = true;
  $("#aiEventDetails").open = false;
  showPilotEvent(view.event);
  renderPilot(view);
  $("#aiEventDialog").showModal();
  if (state.role === "owner" && state.config?.mode === "real" && navigator.onLine) await readPilot(view);
  return view;
}
async function configurePilot(fromSettings = false) {
  const selectedTenantId = fromSettings ? state.sophos?.tenant?.id : aiPilotView?.tenant?.id;
  if (fromSettings && $("#aiEventDialog").open) return;
  const view = fromSettings ? await previewChatGptEvent() : aiPilotView;
  if (view !== aiPilotView || !$("#aiEventDialog").open || !pilotCanSend(view)) return;
  if (selectedTenantId !== view.tenant?.id) {
    view.message = "The connected Fusion tenant changed. Review the destination before configuring HTTP Ingest.";
    renderPilot(view);
    return;
  }
  if (view.authorization?.status !== "needed") return;
  view.busy = "configure";
  view.message = "";
  renderPilot(view);
  try {
    const data = await api(AI_PILOT_PATH + "/configure", { method: "POST", body: JSON.stringify({ tenantId: selectedTenantId }) });
    await acceptPilotState(view, data);
  } catch (error) {
    view.busy = "";
    await readPilot(view);
    view.message = error.message || "Could not confirm HTTP Ingest setup. Refresh its status.";
  } finally {
    view.busy = "";
    renderPilot(view);
  }
}
async function sendPilotEvent(event) {
  event.preventDefault();
  const view = aiPilotView, form = $("#aiSendForm");
  if (form.hidden || view.authorization?.status !== "ready" || !pilotCanSend(view) || !form.reportValidity()) return;
  const {timestamp} = view.event;
  const body = JSON.stringify({
    timestamp, sha256:view.sha256, tenantId:view.tenant.id, integrationId:view.authorization.integrationId, confirmTestTenant:$("#aiConfirm").checked,
  });
  view.run = {timestamp, sha256:view.sha256, status:"sending"};
  view.busy = "send";
  view.unconfirmed = true;
  view.fresh = false;
  view.message = "";
  form.reset();
  form.hidden = true;
  $("#aiUploadTitle").focus();
  renderPilot(view);
  try {
    const data = await api(AI_PILOT_PATH + "/send", {method:"POST", body, signal:AbortSignal.timeout(90000)});
    if (!data.run) throw new Error("Missing upload receipt");
    await acceptPilotState(view, data);
  } catch (error) {
    view.run.status = "uncertain";
    // Only a definitive server refusal followed by an empty receipt permits another setup.
    const refused = [400, 403, 409, 412, 422].includes(error.status);
    try {
      const data = await api(AI_PILOT_PATH, {cache:"no-store", signal:AbortSignal.timeout(15000)});
      if (refused && validPilotState(data) && !data.run) view.unconfirmed = false;
      await acceptPilotState(view, data);
    } catch { view.readError = true; }
    if (view.unconfirmed) view.message = "LabOps could not confirm the upload. Refresh its status before continuing.";
    else if (!view.run) view.message = error.message;
  } finally { view.busy = ""; renderPilot(view); }
}
async function checkPilotEvent() {
  const view = aiPilotView;
  if (!pilotCanCheck(view)) return;
  view.busy = "check";
  view.message = "";
  $("#aiUploadTitle").focus();
  renderPilot(view);
  try {
    const data = await api(AI_PILOT_PATH + "/check", {method:"POST", signal:AbortSignal.timeout(90000),
      body:JSON.stringify({tenantId:view.tenant.id, sha256:view.run.sha256})});
    if (!data.run) throw new Error("Missing upload receipt");
    await acceptPilotState(view, data);
  } catch (error) {
    view.message = error.status === 409 ? error.message : "Could not check Fusion activity. Check again when Fusion is available.";
  } finally { view.busy = ""; renderPilot(view); }
}
function openSophosDialog() {
  $("#sophosClientId").value = state.sophos?.clientId || "";
  $("#sophosClientSecret").value = $("#sophosPassword").value = "";
  $("#sophosGroup").value = state.sophos?.groupName || "LabOps";
  $("#sophosTenant").innerHTML = "";
  $("#sophosTenantLabel").classList.add("hidden");
  $("#sophosError").textContent = "";
  $("#sophosDialog").showModal();
  queueMicrotask(() => $("#sophosClientId").focus());
}
async function saveSophos(event) {
  if (event.submitter?.value === "cancel") return $("#sophosDialog").close();
  event.preventDefault();
  const button = $("#saveSophosBtn"), choosing = !$("#sophosTenantLabel").classList.contains("hidden");
  $("#sophosError").textContent = "";
  button.disabled = true;
  try {
    const result = await api("/sophos/connection", { method: "PUT", body: JSON.stringify({
      clientId: $("#sophosClientId").value.trim(), clientSecret: $("#sophosClientSecret").value.trim(), groupName: $("#sophosGroup").value.trim(), password: $("#sophosPassword").value,
      ...(choosing ? { tenantId: $("#sophosTenant").value } : {}),
    }) });
    if (result.needsTenant) {
      // The secret stays in the form until a tenant is chosen; it is cleared as soon as the connection is saved or the dialog closes.
      $("#sophosTenant").innerHTML = result.tenants.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}${t.region ? ` (${esc(t.region)})` : ""}</option>`).join("");
      $("#sophosTenantLabel").classList.remove("hidden");
      $("#sophosError").textContent = result.tenants.length ? "" : "This credential manages no tenants.";
      return;
    }
    $("#sophosClientSecret").value = $("#sophosPassword").value = "";
    $("#sophosDialog").close();
    state.sophosConnectionRequest = null;
    setSophosConnection(result);
    await Promise.all([loadProtection(true), loadSophosInstallers(true)]);
    render();
    notice("Sophos connected. Nothing was changed in Sophos.");
  } catch (error) {
    $("#sophosPassword").value = "";
    $("#sophosError").textContent = error.message;
  } finally { button.disabled = false; }
}
async function disconnectSophos() {
  try { const connection = await api("/sophos/connection", { method: "DELETE" }); state.sophosConnectionRequest = null; setSophosConnection(connection); render(); renderSheet(); notice("Sophos disconnected. Nothing was changed in Sophos."); }
  catch (error) { notice(error.message, "error"); }
}

/* ---------- Guest setup ----------
   Authorization and technical readiness are shown as one short list of what stands between this
   instance and a guest change. Each line that is not done carries the action that resolves it. */
const WINRM_SCRIPT = `Enable-PSRemoting -SkipNetworkProfileCheck -Force
$cert = New-SelfSignedCertificate -DnsName $env:COMPUTERNAME -CertStoreLocation Cert:\\LocalMachine\\My
New-Item -Path WSMan:\\localhost\\Listener -Transport HTTPS -Address * -CertificateThumbPrint $cert.Thumbprint -Force
New-NetFirewallRule -DisplayName "WinRM HTTPS (LabOps)" -Direction Inbound -Protocol TCP -LocalPort 5986 -Action Allow`;
const WINRM_FINGERPRINT = `Get-ChildItem Cert:\\LocalMachine\\My | ForEach-Object { $_.Subject; [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($_.RawData)).Replace("-", ":") }`;
const INSTALLER_FOR = { agent: "agent", "endpoint-provider": "endpoint", browser: "browser" };
const INSTALLER_NAMES = { agent: "Security-test agent", endpoint: "Custom endpoint software", browser: "Custom browser" };
async function loadGuestSetup(id, passive = false) {
  const sheet = state.sheet;
  if (sheet?.type !== "instance" || sheet.id !== id) return;
  const request = Symbol();
  sheet.guestSetupRequest = request;
  let result;
  try { result = await api(`/vms/${id}/guest-setup${passive ? "?passive=1" : ""}`); }
  catch (error) { result = { error: error.message }; }
  if (state.sheet !== sheet || sheet.guestSetupRequest !== request) return;
  state.guestSetup[id] = result;
  refreshSheet();
}
async function guestSetupAction(id, path, options, done) {
  const sheet = state.sheet, image = sheet?.type === "build" && sheet.id === id;
  if (!sheet || sheet.guestAction || sheet.id !== id) return;
  sheet.guestAction = path;
  if (!image) delete sheet.accounts;
  const error = $("#guestSetupError");
  if (error) error.textContent = "";
  try {
    const result = await api(`/${image ? "image-builds" : "vms"}/${id}/guest-setup${path}`, options);
    if (state.sheet !== sheet) return;
    if (image) sheet.userSetup = result;
    else {
      delete sheet.guestSetupRequest;
      state.guestSetup[id] = result;
    }
    delete sheet.guestAction;
    delete sheet.optionsRequest;
    delete sheet.optionsError;
    state.labBenchFor = null;
    const restoreFocus = !image && sheet.tab === "guest" && (document.activeElement === document.body || $("#guestSetupSteps")?.contains(document.activeElement));
    renderSheet();
    if (restoreFocus) {
      const next = path === "/verify" && result.canReadAccounts ? $("#vmAccounts [data-inspect-vm-accounts]") : $("#guestSetupSteps .rows button:not([disabled])");
      next?.focus({preventScroll:true});
    }
    if (done && !image) notice(done(result));
  } catch (failure) {
    if (state.sheet !== sheet) return;
    delete sheet.guestAction;
    if (failure.status === 409 && !image) await loadGuestSetup(id);
    if (state.sheet !== sheet) return;
    renderSheet();
    if ($("#guestSetupError")) $("#guestSetupError").textContent = failure.message;
  }
}
const WINRM_OUTCOMES = {
  trusted: "WinRM is on, and LabOps confirmed its certificate with the guest. Check the connection to try the sign-in.",
  "still-running": "The setup is still running inside Windows. Check the connection again in a moment.",
  "not-listening": "The setup ran, but nothing answers on port 5986 yet. A firewall outside Windows may be in the way. Check again in a moment.",
  "different-certificate": "The setup ran, but the certificate on the network isn’t the one the guest reported, so LabOps did not trust it. Check the connection and compare it yourself.",
  "script-failed": "The setup didn’t finish inside Windows. Use the commands shown to run it yourself and see the error.",
};
function turnOnWinrmModal(id) {
  const sheet = state.sheet, image = sheet?.type === "build" && sheet.id === id;
  showAction({
    title: `Turn on WinRM in ${nameOf(id)}`,
    phrase: `TURN ON WINRM IN ${id}`,
    danger: false,
    confirmLabel: "Turn it on",
    body: `<p>LabOps asks Proxmox to run one fixed setup inside this guest, through the QEMU guest agent. It:</p><ul class="review-list"><li>starts the Windows remote management service</li><li>creates a certificate for this computer and listens on port 5986 with it</li><li>opens port 5986 in Windows Firewall</li></ul><p>The guest tells LabOps which certificate it created, and LabOps trusts the listener only if that is the certificate it sees on the network. Nothing else in the guest is changed.</p>`,
    submit: async (confirmation) => {
      assertVmAction(id, "guestAgent");
      const result = await api(`/${image ? "image-builds" : "vms"}/${id}/guest-setup/winrm`, { method: "POST", body: JSON.stringify({ confirmation }) });
      if (image) sheet.userSetup = result;
      else state.guestSetup[id] = result;
      state.labBenchFor = null;
      state.winrmNotice = WINRM_OUTCOMES[result.winrmSetup] || "Done.";
    },
    successMessage: () => state.winrmNotice || "Done.",
    working: "Running the setup inside the guest, then checking the certificate. This usually takes under a minute. Keep this window open.",
  });
}
function guestStep(id, done, title, detail, action = "", extra = "") {
  return `<div class="row step" data-step="${id}" data-done="${done}"><div class="grow"><strong>${title}</strong>${detail ? `<small>${detail}</small>` : ""}${extra}</div>${action}</div>`;
}
const SSH_SETUP = `sudo apt-get install -y openssh-server || sudo dnf install -y openssh-server
sudo systemctl enable --now ssh || sudo systemctl enable --now sshd`;
function guestCertificate(certificate) {
  if (certificate.ssh) return `<dl class="facts"><div><dt>Host key</dt><dd><code class="fingerprint">${esc(certificate.ssh)}</code></dd></div><div><dt>Type</dt><dd>${esc(certificate.keyType)}</dd></div></dl>`;
  return `<dl class="facts"><div><dt>SHA-256</dt><dd><code class="fingerprint">${esc(fingerprintText(certificate.fingerprint))}</code></dd></div><div><dt>Issued to</dt><dd>${esc(certificate.subject || "No name")}</dd></div><div><dt>Valid until</dt><dd>${certificate.validTo ? esc(new Date(certificate.validTo).toLocaleDateString()) : "Unknown"}</dd></div></dl>`;
}
function guestConnectionStep(v, r) {
  const id = v.vmid, check = r.lastCheck, connection = check?.connection, canCheck = r.running && r.address.state === "resolved";
  const checkButton = (label) => canCheck ? `<button class="btn small" type="button" data-guest-check="${id}">${label}</button>` : "";
  if (r.os?.value === "linux") {
    if (connection?.state === "failed") {
      const where = `${esc(check.address)} on port 22`;
      const [title, detail] = {
        refused: ["Linux isn’t listening for SSH", `${where} refused the connection. The guest is reachable, but no SSH server is running.`],
        timeout: [`No answer from ${where}`, "The guest didn’t answer in time. SSH may be off, or a firewall is dropping the connection."],
        unreachable: [`LabOps can’t reach ${esc(check.address)}`, "There is no network route from the LabOps server to this address."],
        "not-ssh": ["That port answered, but not with SSH", "Something other than an SSH server is on port 22."],
      }[connection.reason] || [`LabOps couldn’t connect to ${where}`, "The connection failed before a host key was presented."];
      return guestStep("connection", false, title, detail, checkButton("Check again"), `<details class="explain"><summary>Turn on SSH in this guest</summary><p>In a terminal inside the guest:</p><pre class="script" tabindex="0" id="sshScript">${esc(SSH_SETUP)}</pre><div class="actions"><button class="btn small" type="button" data-copy-script="sshScript">Copy commands</button></div><p>The sign-in you save must be allowed to sign in with a password and to use sudo.</p></details>`);
    }
    if (connection?.state === "certificate-unconfirmed" || connection?.state === "certificate-changed") {
      const changed = connection.state === "certificate-changed";
      return guestStep("connection", false, changed ? "This guest now presents a different SSH host key" : "Confirm this guest’s SSH host key",
        changed ? "It is not the one you confirmed, so LabOps won’t sign in. That is expected if the guest was reinstalled or cloned; otherwise something else is answering at this address."
          : "SSH is answering. Compare its host key once, and LabOps will accept only this exact key for this instance.",
        "", `<div class="result cert" data-guest-certificate>${guestCertificate(connection.certificate)}<details class="explain"><summary>See the same value in the guest</summary><p>In a terminal inside the guest:</p><pre class="script" tabindex="0">for f in /etc/ssh/ssh_host_*_key.pub; do ssh-keygen -lf "$f"; done</pre></details><div class="actions"><button class="btn btn-primary small" type="button" data-guest-trust="${esc(connection.certificate.fingerprint)}" data-vmid="${id}">${changed ? "Trust the new host key" : "Trust this host key"}</button>${checkButton("Check again")}</div></div>`);
    }
    if (r.trust.mode === "ssh-host-key")
      return guestStep("connection", true, connection?.state === "trusted" ? "SSH is answering with the host key you confirmed" : "SSH host key confirmed",
        `LabOps accepts only that key for this instance${connection?.state === "trusted" ? "" : ". The connection hasn’t been checked since LabOps last started"}. <button class="btn small btn-quiet" type="button" data-guest-forget="${id}">Forget it</button>`, checkButton("Check again"));
    return guestStep("connection", false, "Check the connection to Linux", canCheck ? "LabOps reaches the guest over SSH (port 22). Checking reads its host key and changes nothing." : "LabOps reaches the guest over SSH (port 22). It can check once the steps above are done.", checkButton("Check connection"));
  }
  const agent = vmActionAvailability(id, "guestAgent");
  const auto = r.canEnableWinrm && agent.state === "missing" ? `<div class="locked" id="guestAgentPermission"><div class="grow"><strong>LabOps can turn this on for you, once its Proxmox token is allowed to</strong><small>The token can’t run commands through the guest agent yet. Review the installation-wide token repair in Proxmox before retrying guest setup.</small></div><button class="btn btn-primary small" type="button" data-fix-permissions>Repair LabOps token permissions</button></div>`
    : r.canEnableWinrm && agent.disabled ? vmActionNote(agent, id)
    : r.canEnableWinrm ? `<div class="actions"><button class="btn btn-primary small" type="button" data-guest-winrm="${id}">Set up WinRM</button></div><p class="winrm-method">Uses the QEMU guest agent and confirms the Windows certificate.</p>` : "";
  const windowsVm = state.sheet?.type === "instance" && !state.config.syntheticData;
  const inspect = windowsVm ? "Inspect WinRM certificate" : "Check connection";
  if (r.winrmSetupRunning)
    return guestStep("connection", false, "Windows management setup in progress", "Check the result of the setup you requested.", `<button class="btn small" data-winrm-status="${id}">Check setup result</button>`);
  const enable = auto + `<details class="explain"><summary>${r.canEnableWinrm ? "Or do it yourself in the guest" : "Turn on WinRM over HTTPS in this guest"}</summary><p>Windows doesn’t listen for it until you turn it on. Open this guest’s desktop, start PowerShell as administrator and run:</p><pre class="script" tabindex="0" id="winrmScript">${esc(WINRM_SCRIPT)}</pre><div class="actions"><button class="btn small" type="button" data-copy-script="winrmScript">Copy commands</button>${r.running && consoleReady(id) ? `<button class="btn small" type="button" data-console="${id}">${ICON.screen}Open its desktop</button>` : ""}</div><p>It starts the WinRM service, creates a certificate for this computer, listens on port 5986 and opens that port in Windows Firewall. Then check the connection again.</p></details>`;
  if (connection?.state === "failed") {
    const where = `${esc(check.address)} on port ${esc(r.endpoint?.port || 5986)}`;
    const [title, detail] = {
      refused: ["Windows isn’t listening for WinRM over HTTPS", `${where} refused the connection. The guest is reachable, but nothing is listening there.`],
      timeout: [`No answer from ${where}`, "The guest didn’t answer in time. WinRM may be off, or a firewall is dropping the connection."],
      unreachable: [`LabOps can’t reach ${esc(check.address)}`, "There is no network route from the LabOps server to this address."],
      "tls-trust": ["Windows certificate validation failed", "Inspect the current certificate and check the configured trust policy before trying the sign-in again."],
      "not-https": ["That port answered, but not with HTTPS", "Something other than a WinRM HTTPS listener is on port 5986."],
    }[connection.reason] || [`LabOps couldn’t connect to ${where}`, "The connection failed before a certificate was presented."];
    return guestStep("connection", false, title, detail, checkButton(windowsVm ? "Retry certificate check" : "Check again"), windowsVm
      ? `<details class="explain"><summary>Review WinRM settings</summary><p>In a trusted VM console, check the HTTPS listener, firewall and route to port 5986.</p>${enable}</details>` : enable);
  }
  if (connection?.state === "certificate-unconfirmed" || connection?.state === "certificate-changed") {
    const changed = connection.state === "certificate-changed";
    return guestStep("connection", false, changed ? "This guest now presents a different certificate" : "Confirm this guest’s certificate",
      changed ? "It is not the one you confirmed, so LabOps won’t sign in. That is expected if the certificate was replaced in the guest; otherwise something else is answering at this address."
        : "WinRM is answering. Its certificate is one Windows made for itself, so nothing vouches for it. Compare it once, and LabOps will accept only this exact certificate for this instance.",
      "", `<div class="result cert" data-guest-certificate>${guestCertificate(connection.certificate)}<details class="explain"><summary>See the same value in the guest</summary><p>In PowerShell inside the guest:</p><pre class="script" tabindex="0">${esc(WINRM_FINGERPRINT)}</pre></details><div class="actions"><button class="btn btn-primary small" type="button" data-guest-trust="${esc(connection.certificate.fingerprint)}" data-vmid="${id}">${changed ? "Trust the new certificate" : "Trust this certificate"}</button>${checkButton("Check again")}</div></div>`);
  }
  if (r.trust.mode === "certificate-authority")
    return guestStep("connection", true, "Certificate checked by this server’s certificate authority", "Set in the server’s configuration. LabOps validates the guest’s WinRM certificate against it on every connection.", checkButton(inspect));
  if (r.trust.mode === "confirmed-certificate")
    return guestStep("connection", true, connection?.state === "trusted" ? "WinRM is answering with the certificate you confirmed" : "Certificate confirmed",
      `LabOps accepts only that certificate for this instance${connection?.state === "trusted" ? "" : ". Verify Windows sign-in to check the connection"}. <button class="btn small btn-quiet" type="button" data-guest-forget="${id}">Forget it</button>`, checkButton(windowsVm ? "Inspect certificate" : "Check again"));
  return guestStep("connection", false, "Check the connection to Windows", canCheck ? "LabOps reaches the guest over WinRM (HTTPS, port 5986). Checking reads the certificate it presents and changes nothing." : "LabOps reaches the guest over WinRM (HTTPS, port 5986). It can check once the steps above are done.", checkButton(inspect), auto);
}
function guestSteps(v, r) {
  const id = v.vmid, auth = r.authorization, task = activeTaskFor(id);
  const authorization = {
    authorized: () => guestStep("authorization", true, "Management covers this instance", auth.source === "management" ? "" : "Enabled in the server configuration."),
    "management-off": () => guestStep("authorization", false, "Management is off", "Guest setup is part of management. Turning it on changes nothing in any VM or guest by itself.", '<button class="btn btn-primary small" type="button" data-open-management>Turn on management</button>'),
    "review-needed": () => guestStep("authorization", false, "Management doesn’t cover guest setup yet", "Review management to include guest setup.", '<button class="btn btn-primary small" type="button" data-open-management>Review management</button>'),
    "server-disabled": () => guestStep("authorization", false, "Guest setup is turned off in this server’s configuration", "This connection comes from the server’s configuration file, where LABOPS_GUEST_JOBS_ENABLED is not true. Connect from System instead to control it here."),
    "target-denied": () => guestStep("authorization", false, "This instance isn’t on the server’s guest setup list", "The server’s configuration file lists the instances guest setup may reach (LABOPS_GUEST_JOB_VM_IDS), and this one isn’t there."),
  }[auth.state]();
  const running = r.running ? guestStep("running", true, "Running", "")
    : guestStep("running", false, "Start this instance", "Guest changes need it running.", canMutate() ? `<button class="btn small" type="button" data-power-action="start" data-vmid="${id}" ${gate(!task)}>${ICON.play}Start</button>` : "");
  const a = r.address, sources = { "guest-agent": "Reported by the guest", console: "The address saved for its remote console" };
  const address = a.state === "resolved" ? guestStep("address", true, `Address ${esc(a.value)}`, `${sources[a.source]}.${a.source === "guest-agent" && a.observedAt ? ` Observed ${accountTime(a.observedAt)}.` : ""}${a.candidates.length > 1 ? ` <span class="address-picks">${a.candidates.filter((c) => c.value !== a.value).map((c) => `<button class="btn small btn-quiet" type="button" data-guest-address="${esc(c.value)}" data-vmid="${id}">Use ${esc(c.value)}</button>`).join("")}</span>` : ""}`)
    : a.state === "choose" ? guestStep("address", false, "Review the management address", a.candidates.length === 1 ? "Confirm that the saved desktop address also belongs to this VM before using it for guest management." : "Choose the interface LabOps should use.", "", `<div class="address-picks">${a.candidates.map((c) => `<button class="btn small" type="button" data-guest-address="${esc(c.value)}" data-vmid="${id}">${esc(c.value)} <small>${sources[c.source].toLowerCase()}</small></button>`).join("")}</div>`)
    : a.state === "not-running" ? guestStep("address", false, "Address", "LabOps reads it once the instance is running.")
    : guestStep("address", false, "LabOps doesn’t know this guest’s address", a.discovery === "permission-denied" ? "Proxmox refused permission to read this VM’s guest-agent network interfaces. Review the token’s access for this VM."
      : "The guest agent has not reported a usable IPv4 address. Check the agent and network interface in the VM.", `<button class="btn small" type="button" data-software-refresh-guest>Refresh address</button> <button class="btn small btn-quiet" type="button" data-vm-permissions="${id}">View permissions</button>`);
  const checked = r.lastCheck?.signIn?.state, credentialButton = (label) => `<button class="btn small" type="button" data-credential-kind="vms" data-credential-id="${id}" data-credential-label="${esc(v.name)}">${label}</button>`;
  const linux = r.os?.value === "linux", osName = linux ? "Linux" : "Windows";
  const stateName = r.verification?.state;
  const attempted = linux ? checked === "accepted" : stateName === "verified";
  const title = attempted ? `${osName} sign-in verified` : checked === "rejected" ? `${osName} rejected the saved sign-in` : `${osName} sign-in saved`;
  const detail = attempted ? `Checked ${accountTime(r.lastCheck.at)}.`
    : checked === "rejected" ? "Review the account, domain and remote-login permissions, then verify again."
    : stateName === "stale" ? "The VM or its connection settings changed. Review the destination and verify again."
    : checked === "unreachable" || checked === "unknown" ? esc(r.lastCheck?.signIn?.reason || "LabOps could not verify the sign-in.")
    : linux ? "Use Check connection to verify." : "No current Windows sign-in check is available.";
  const signIn = r.signIn.state === "review-required" ? guestStep("sign-in", false, "Choose a sign-in for this machine",
    "The saved sign-in was bound to a different machine. Select the Windows account for this VM.", credentialButton("Choose sign-in"))
    : r.signIn.state !== "saved" ? guestStep("sign-in", false, `Save a ${osName} sign-in`,
    "Choose a saved Library sign-in or enter one for this VM. Saving it does not sign in.", credentialButton("Choose sign-in"))
    : guestStep("sign-in", attempted, title, detail, credentialButton("Edit sign-in"));
  return { authorization, running, address, connection:guestConnectionStep(v, r), signIn };
}
const ACCOUNT_ACTIONS = {
  create: { label: "Create local user", phrase: "CREATE USER" },
  reset: { label: "Reset password", phrase: "RESET PASSWORD" },
  disable: { label: "Disable account", phrase: "DISABLE USER" },
};
function accountTime(value) {
  const date = new Date(value);
  return value && Number.isFinite(date.getTime()) ? `<time datetime="${esc(value)}">${esc(date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }))}</time>` : "";
}
function lastAccountTask(id) {
  return state.tasks.find(t => t.vmid === id && t.operation.startsWith("vm-account-"));
}
function accountCheckButton(task) {
  return task?.canCheckAccount && state.role === "owner"
    ? `<button type="button" class="btn small" data-check-account-task="${esc(task.id)}">Check current account state</button>` : "";
}
function checkAccountTask(id) {
  const task = state.tasks.find(t => t.id === id);
  if (!accountCheckButton(task)) return;
  let note;
  showAction({
    title: "Check current account state?", kicker: "VM " + task.vmid,
    body: "<p>Read the local accounts on the original VM and record whether the requested state is present.</p>",
    danger: false, phrase: "", confirmLabel: "Check account", working: "Reading accounts…",
    submit: async () => {
      const result = await api(`/vms/${task.vmid}/guest-accounts/recheck`, { method:"POST", body:JSON.stringify({ taskId:id }) });
      if (result.task?.id !== id) throw new Error("The server did not return an account check. Refresh Activity.");
      note = result.task.recoveryNote;
      state.tasks = state.tasks.map(t => t.id === id ? result.task : t);
    },
    successMessage: () => note,
  });
}
function accountTaskResult(task) {
  if (!task) return "";
  const result = taskResult(task);
  const lines = [...new Set([...(task.progress?.lines || []), task.error, task.recoveryNote].filter(Boolean))];
  return `<div class="vm-account-result" role="status"><strong>${esc(opTitle(task))}</strong>
    <small>${accountTime(task.updatedAt || task.createdAt)}</small>
    <span class="chip ${esc(result.statusClass)}">${esc(result.friendly)}</span>
    ${lines.map(line => `<p>${esc(line)}</p>`).join("")}${accountCheckButton(task)}</div>`;
}
function guestAccountsAvailable(v, setup) {
  if (setup.os?.value === "windows") return !state.sheet?.guestAction && !state.config.syntheticData && setup.canReadAccounts === true && setup.verification?.state === "verified" && v.status === "running";
  return !state.config.syntheticData && setup.ready && setup.authorization?.state === "authorized" && v.status === "running"
    && !["failed", "certificate-unconfirmed", "certificate-changed"].includes(setup.lastCheck?.connection?.state)
    && !["rejected", "unreachable", "unknown"].includes(setup.lastCheck?.signIn?.state);
}
function accountContext(v, setup) {
  const last = lastAccountTask(v.vmid);
  return JSON.stringify([v.node, canMutate(), setup.authorization, setup.ready, setup.os?.value,
    setup.address?.value, setup.trust, setup.reviewToken, setup.signIn?.updatedAt, setup.lastCheck?.connection?.state, setup.lastCheck?.signIn?.state,
    last?.id, last?.state, last?.outcome]);
}
function currentAccountPanel(sheet) {
  const v = vmById(sheet.id), setup = state.guestSetup[sheet.id];
  return sheet.type === "instance" && sheet.tab === "guest" && v && setup && guestAccountsAvailable(v, setup) &&
    !activeTaskFor(sheet.id) && sheet.accounts?.context === accountContext(v, setup);
}
function availableAccountActions(read, profile) {
  if (!profile) return [];
  if (profile.accountIndex === null) return read.truncated ? [] : ["create"];
  const account = read.accounts[profile.accountIndex];
  if (!account?.manageable || profile.bindingUncertain) return [];
  return profile.matchesBinding || account.enabled === false ? ["reset"] : ["reset", "disable"];
}
function vmAccountPicker(read, selectedId) {
  if (!canMutate()) return '<p class="hint">Accounts are read-only. This installation has account changes turned off.</p>';
  const profile = read.profiles.find(p => p.id === selectedId);
  const account = profile && read.accounts[profile.accountIndex];
  if (!read.profiles.length) return '<p class="hint">Add a local guest sign-in for this operating system in Library → Guest sign-ins.</p>';
  const actions = availableAccountActions(read, profile);
  let hint = "";
  if (profile && account) {
    hint = `Matches <strong>${esc(account.name)}</strong> on this VM.`;
    if (!account.manageable) hint += " This account is protected.";
    else if (profile.bindingUncertain) hint += " LabOps can’t confirm whether this is its management account. Choose a different management sign-in for this VM to make changes.";
    else if (profile.matchesBinding) hint += " This VM uses the account for its management connection.";
  } else if (profile) {
    hint = read.truncated ? "The partial list can’t confirm whether this user exists." : "The guest didn’t report an account for this sign-in.";
  }
  return `<div class="vm-account-picker"><label>Saved guest sign-in<select id="vmAccountProfile" autocomplete="off">
    <option value="">Choose a saved sign-in</option>${read.profiles.map(p => `<option value="${esc(p.id)}"${p.id === selectedId ? " selected" : ""}>${esc(p.label)}</option>`).join("")}</select></label>
    ${hint ? `<p class="hint">${hint}</p>` : ""}
    ${actions.length ? `<div class="actions">${actions.map(action => `<button class="btn${action === "disable" ? " btn-danger" : ""}" type="button" data-review-vm-account="${action}">${ACCOUNT_ACTIONS[action].label}…</button>`).join("")}</div>` : ""}</div>`;
}
function vmAccountsSection(v, setup) {
  if (state.role !== "owner") return "";
  const sheet = state.sheet, task = lastAccountTask(v.vmid);
  const available = guestAccountsAvailable(v, setup), busy = activeTaskFor(v.vmid);
  const previousFailure = setup.accounts?.state === "denied" ? "Windows accepted the sign-in, but this account lacks permission to read local accounts. Review its Windows privileges and try the read again."
    : setup.accounts?.state === "failed" ? "The last attempt did not return an account list. You can try the read again." : "";
  if (sheet.accounts && !currentAccountPanel(sheet)) delete sheet.accounts;
  const panel = sheet.accounts, read = panel?.read;
  let content;
  if (!available) content = `<p>${state.config.syntheticData ? "The synthetic demo has no guest OS accounts." : "Complete the guest connection steps above to read local accounts."}</p>`;
  else if (busy) content = "<p>A change is in progress on this VM. Read its accounts after the task finishes.</p>";
  else {
    const rows = read?.accounts.map(account => `<li><span><strong>${esc(account.name)}</strong>${account.manageable ? "" : "<small>Protected</small>"}</span>
      <span class="chip ${account.enabled === true ? "ok" : ""}">${account.enabled === true ? "Enabled" : account.enabled === false ? "Disabled" : "Unknown"}</span></li>`).join("");
    content = `<div class="vm-account-workspace"><div><div class="vm-account-read"><span role="status">${read ? `${read.os === "linux" ? "Linux" : "Windows"} reported ${plural(read.accounts.length, "local account")}<small>Checked ${accountTime(read.checkedAt)}</small>` : panel?.loading ? "Reading the guest’s local accounts…" : "Read local accounts through this VM’s management connection."}</span>
      <button type="button" class="btn btn-primary small" data-inspect-vm-accounts ${panel?.loading ? "disabled" : ""}>${read || task || panel?.error ? "Refresh accounts" : "Read accounts"}</button></div>
      ${panel?.error || (!read && previousFailure) ? `<p class="form-error" role="alert">${esc(panel?.error || previousFailure)}</p>` : ""}
      ${rows ? `<ul class="vm-account-list" aria-label="Local accounts" tabindex="0">${rows}</ul>` : ""}
      ${read?.truncated ? '<p class="hint warn">The guest returned a partial list. Creating an account needs a complete list.</p>' : ""}</div>
      ${read ? vmAccountPicker(read, panel.profileId) : ""}</div>`;
  }
  if (setup.os?.value === "windows")
    return `<section class="sheet-section" id="vmAccounts"><h3>Accounts</h3><div class="vm-accounts-body">${accountTaskResult(task)}${content}</div></section>`;
  return `<details class="sheet-section fold" id="vmAccounts"><summary><span class="grow"><h3>Accounts</h3><small>Local users on VM ${v.vmid}</small></span></summary>
    <div class="vm-accounts-body">${accountTaskResult(task)}${content}</div></details>`;
}
async function inspectVmAccounts() {
  const sheet = state.sheet;
  if (sheet?.type !== "instance" || sheet.tab !== "guest" || state.role !== "owner") return;
  const v = vmById(sheet.id), setup = state.guestSetup[sheet.id];
  if (!v || !setup || !guestAccountsAvailable(v, setup) || activeTaskFor(sheet.id) || sheet.accounts?.loading) return;
  const panel = { loading: true, context: accountContext(v, setup) };
  sheet.accounts = panel;
  renderSheet();
  try {
    const read = await api(`/vms/${sheet.id}/guest-accounts/inspect`, { method: "POST", body: "{}" });
    if (read.vmid !== sheet.id || read.os !== setup.os.value || !read.reviewId || !read.checkedAt ||
        !Array.isArray(read.accounts) || !Array.isArray(read.profiles) || typeof read.truncated !== "boolean")
      throw new Error("The guest returned an incomplete account report. Refresh to try again.");
    panel.read = read;
  } catch (error) {
    panel.error = error.message;
    if (error.status === 409 && state.sheet === sheet) await loadGuestSetup(sheet.id);
  }
  panel.loading = false;
  if (state.sheet === sheet && sheet.accounts === panel) renderSheet();
}
function reviewVmAccount(action) {
  const sheet = state.sheet, panel = sheet?.accounts, read = panel?.read;
  const profile = read?.profiles.find(p => p.id === panel.profileId);
  if (!profile || !canMutate() || !currentAccountPanel(sheet) || !availableAccountActions(read, profile).includes(action)) return;
  const account = read.accounts[profile.accountIndex], id = sheet.id;
  const canUpdateBinding = action === "reset" && profile.matchesBinding;
  const copy = {
    create: "Create a standard local user with the username and password from the saved sign-in. An existing user keeps its settings.",
    disable: "Disable local sign-in for this account on this VM. Its files and saved Library sign-in are kept.",
    reset: "Replace this local account’s password with the password from the saved sign-in.",
  };
  const phrase = `${ACCOUNT_ACTIONS[action].phrase} ON VM ${id}`;
  showAction({
    title: `${ACCOUNT_ACTIONS[action].label}?`, phrase, typed: true, danger: action !== "create",
    confirmLabel: ACCOUNT_ACTIONS[action].label, body: `<p>${copy[action]}</p>
      <dl class="facts"><div><dt>Only on</dt><dd>${esc(nameOf(id))} · VM ${id}</dd></div>
      <div><dt>Saved sign-in</dt><dd>${esc(profile.label)}</dd></div>${account ? `<div><dt>Local account</dt><dd>${esc(account.name)}</dd></div>` : ""}</dl>
      ${canUpdateBinding ? `<label class="check-line"><input type="checkbox" id="vmAccountUpdateBinding" aria-describedby="vmAccountCopyNote">Update the management sign-in saved for VM ${id} after the guest confirms the reset.</label>
        <p class="field-help" id="vmAccountCopyNote">If you keep the old password here, you may need to replace the saved sign-in in Guest setup to reconnect.</p>` : ""}`,
    submit: async confirmation => {
      if (state.sheet !== sheet || sheet.accounts !== panel || panel.read !== read || state.role !== "owner" || !canMutate() || !currentAccountPanel(sheet))
        throw new Error("Close this review and read the VM’s accounts again.");
      const updateBinding = canUpdateBinding && $("#vmAccountUpdateBinding")?.checked;
      try {
        const { task } = await api(`/vms/${id}/guest-accounts`, { method: "POST", body: JSON.stringify({
          action, profileId: profile.id, revision: profile.revision, reviewId: read.reviewId, confirmation,
          ...(updateBinding ? { updateBinding: true } : {}),
        }) });
        if (task) state.tasks = [task, ...state.tasks.filter(t => t.id !== task.id)];
      } catch (error) {
        panel.error = error.message;
        delete panel.read;
        delete panel.profileId;
        if (state.sheet === sheet) renderSheet();
        throw error;
      }
      delete sheet.accounts;
      if (state.sheet === sheet) renderSheet();
    },
    successMessage: "Account change submitted. The task will show the guest’s result.",
  });
}
function nextGuestStep(r) {
  if (r.authorization?.state !== "authorized") return "authorization";
  if (!r.running) return "running";
  if (r.address.state !== "resolved") return "address";
  if (r.winrmSetupRunning || r.trust.mode === "none" || ["failed", "certificate-unconfirmed", "certificate-changed"].includes(r.lastCheck?.connection?.state)) return "connection";
  if (r.signIn.state !== "saved") return "signIn";
  if (r.os?.value === "linux" && r.lastCheck?.signIn?.state !== "accepted") return "connection";
  return null;
}
function windowsVerifyStep(v, setup) {
  if (setup.machineIdentified === false) return guestStep("identity", false, "Confirm the VM identity in Proxmox",
    "LabOps needs a readable machine UUID to verify Windows on this VM.", `<button class="btn small" type="button" data-vm-permissions="${v.vmid}">View permissions</button> <button class="btn small" data-software-refresh-guest>Check identity again</button>`);
  const verified = setup.verification?.state === "verified", rejected = setup.verification?.state === "rejected";
  const issue = {
    rejected:"Review the account, domain and remote-login policy.",
    unreachable:setup.lastCheck?.signIn?.reason || "The last check could not reach Windows.",
    unknown:setup.lastCheck?.signIn?.reason || "The last check gave no authentication result.",
    stale:"The connection settings changed since the last check. Review this destination.",
  }[setup.verification?.state];
  const status = verified ? "Windows accepted the saved sign-in" : rejected ? "Windows rejected remote sign-in" : "Verify the saved Windows sign-in";
  const detail = verified ? `Checked ${accountTime(setup.verification.at || setup.lastCheck?.at)}.`
    : `One read-only login to ${esc(setup.address.value)} on port ${esc(setup.endpoint?.port || 5986)}.${issue ? " " + esc(issue) : ""}`;
  const verifying = state.sheet.guestAction === "/verify";
  return `<div class="row step"><div class="grow"><strong>${status}</strong><small>${detail}</small></div>
    <button class="btn ${verified ? "" : "btn-primary"} small" data-verify-windows="${v.vmid}" ${!setup.reviewToken || verifying ? "disabled" : ""}>${verifying ? "Verifying…" : verified ? "Verify again" : "Verify Windows sign-in"}</button>
    ${rejected ? `<button class="btn small" data-credential-kind="vms" data-credential-id="${v.vmid}" data-credential-label="${esc(v.name)}">Edit saved sign-in</button>` : ""}</div>`;
}
/* ---------- Manage tab ----------
   Order: one status card (what to do next, if anything), then Settings, Software, Accounts.
   The checklist is not drawn when everything is fine. Only the step that blocks is shown, and the
   facts behind it sit under "Connection details". */
const STATUS_HEAD = {
  authorization: (r) => ({ "management-off": "Management is off", "review-needed": "Guest setup isn’t allowed yet", "server-disabled": "Guest setup is turned off", "target-denied": "Not on the guest setup list" })[r.authorization?.state] || "Guest setup isn’t available",
  running: () => "Machine is stopped",
  address: () => "No address yet",
  connection: (r) => r.winrmSetupRunning ? "Setting up Windows management"
    : ["certificate-unconfirmed", "certificate-changed"].includes(r.lastCheck?.connection?.state) ? "Certificate needs confirming"
    : r.lastCheck?.connection?.state === "failed" ? "Can’t connect" : "Not connected yet",
  signIn: (r) => r.signIn.state === "review-required" ? "Sign-in needs review" : "No sign-in saved",
};
function guestOsKnown(r) {
  return r?.os?.source === "proxmox" || r?.os?.source === "guest-agent";
}
function guestOsOverrideControl(r, id, kind = "link") {
  if (guestOsKnown(r)) return "";
  const current = r.os?.value === "linux" ? "Linux" : "Windows";
  const other = current === "Linux" ? "windows" : "linux";
  const cls = kind === "quiet" ? "btn small btn-quiet" : "text-link";
  return `<button class="${cls}" type="button" data-guest-os="${other}" data-vmid="${id}">This isn’t ${current}?</button>`;
}
function guestOsLine(r, id) {
  const linux = r.os?.value === "linux";
  const how = linux ? "SSH" : "WinRM", assumed = r.os?.source === "default";
  return `${linux ? "Linux" : "Windows"}${assumed ? " (assumed)" : ""} · reached over ${how}${r.address?.state === "resolved" ? ` · ${esc(r.address.value)}` : ""}
    ${guestOsOverrideControl(r, id)}`;
}
function guestConnectionFacts(v, r, steps) {
  const id = v.vmid, linux = r.os?.value === "linux", a = r.address, canCheck = r.running && a.state === "resolved";
  const quiet = (attrs, label) => `<button class="btn small btn-quiet" type="button" ${attrs}>${label}</button>`;
  const row = (label, value, actions = "") => `<div><dt>${label}</dt><dd>${value}</dd><dd class="conn-actions">${actions}</dd></div>`;
  const osSource = { proxmox: "reported by Proxmox", "guest-agent": "reported by the guest", chosen: "set by you" }[r.os?.source] || "assumed, because Proxmox doesn’t say";
  const sources = { "guest-agent": "reported by the guest", console: "saved for its remote console" };
  const picks = a.state === "resolved" ? a.candidates.filter((c) => c.value !== a.value).map((c) => quiet(`data-guest-address="${esc(c.value)}" data-vmid="${id}"`, `Use ${esc(c.value)}`)).join("") : "";
  const mode = r.trust.mode;
  const trustValue = mode === "none" ? "Not confirmed yet"
    : mode === "certificate-authority" ? "Checked against this server’s certificate authority"
    : `Confirmed ${accountTime(r.trust.confirmedAt)}${r.trust.ssh ? ` · <code class="fingerprint">${esc(r.trust.ssh)}</code>` : r.trust.fingerprint ? ` · <code class="fingerprint">${esc(fingerprintText(r.trust.fingerprint).slice(0, 23))}…</code>` : ""}`;
  const trustActions = (["confirmed-certificate", "ssh-host-key"].includes(mode) ? quiet(`data-guest-forget="${id}"`, linux ? "Forget host key" : "Forget certificate") : "")
    + (canCheck ? quiet(`data-guest-check="${id}"`, "Check connection") : "");
  const verified = linux ? r.lastCheck?.signIn?.state === "accepted" : r.verification?.state === "verified";
  const rejected = linux ? r.lastCheck?.signIn?.state === "rejected" : r.verification?.state === "rejected";
  const signValue = r.signIn.state === "saved" ? `Saved ${accountTime(r.signIn.updatedAt)} · ${verified ? `accepted by ${linux ? "Linux" : "Windows"}` : rejected ? "rejected by the guest" : "not verified yet"}`
    : r.signIn.state === "review-required" ? "Saved for a different machine" : "None saved";
  const signActions = `<button class="btn small btn-quiet" type="button" data-credential-kind="vms" data-credential-id="${id}" data-credential-label="${esc(v.name)}">${r.signIn.state === "saved" ? "Edit sign-in" : "Add sign-in"}</button>`
    + (!linux && r.signIn.state === "saved" && r.reviewToken && r.machineIdentified !== false && r.running ? quiet(`data-verify-windows="${id}"`, verified ? "Verify again" : "Verify sign-in") : "");
  return `<dl class="conn-facts">
    ${row("Management", r.authorization?.state === "authorized" ? "Covers this instance" : "Not turned on for this instance")}
    ${row("System", `${linux ? "Linux" : "Windows"}, ${osSource}. LabOps reaches it over ${linux ? "SSH (port 22)" : "WinRM (HTTPS, port 5986)"}.`, guestOsOverrideControl(r, id, "quiet"))}
    ${row("Address", a.state === "resolved" ? `${esc(a.value)}, ${sources[a.source] || ""}` : "Not known yet", picks)}
    ${row(linux ? "Host key" : "Certificate", trustValue, trustActions)}
    ${row("Sign-in", signValue, signActions)}
  </dl>`;
}
/* What LabOps knows about one setting. It can't read the guest back, so this is the last thing it
   applied or the state it recorded, and "Not checked yet" when it has neither. */
function benchOptionState(option, vmid) {
  if (option.offAction && (option.recorded ?? option.applied)) return option.applied ? { tone: "ok", text: "On" } : { tone: "", text: "Off" };
  if (!option.offAction) {
    const runs = (state.tasks || []).filter((t) => t.operation === "lab-bench-configure" && t.vmid === vmid && t.state === "complete" && (t.selectedOptions || []).includes(option.id));
    runs.sort((x, y) => new Date(y.updatedAt || y.createdAt) - new Date(x.updatedAt || x.createdAt));
    const t = runs[0];
    if (t) return ["ok", "runner-ok"].includes(t.outcome) ? { tone: "ok", text: `Applied ${ago(t.updatedAt || t.createdAt)}` } : { tone: "failed", text: "Last run failed" };
  }
  return { tone: "", text: "Not checked yet" };
}
const BENCH_SECTIONS = {
  "agent-setup": ["setup", "Setup", "Agent, protection and wallpaper"],
  "os-essentials": ["os", "OS settings", "Remote desktop, firewall, Defender and updates"],
  "attack-readiness": ["attack", "Attack readiness", "Lowers defences. For disposable lab machines only."],
  "demo-polish": ["demo", "Demo polish", "Sign-in, power, desktop and browser"],
};
function manageSettings(v, r, data, locked) {
  const optionRow = (option) => {
    const kind = INSTALLER_FOR[option.id];
    let sophos = "";
    if (kind === "endpoint" && state.sophos?.connected) {
      sophos = `<div class="toggle setting needs-installer" data-sophos-row><span class="grow"><strong>Install Sophos protection</strong><small>Uses the connected Sophos tenant and checks that the device enrolls.</small></span><button class="btn small" type="button" data-sheet-tab="protection" ${locked ? "disabled" : ""}>Open Protection</button></div>`;
      if (!state.installers?.installers?.some((item) => item.kind === "endpoint" && item.configured)) return sophos;
    }
    if (option.state === "provider-unconfigured" && kind)
      return sophos + `<div class="toggle setting needs-installer" data-needs-installer="${kind}"><span class="grow"><strong>${esc(option.name)}</strong><small>${esc(option.detail)}</small><em>Needs an installer first.</em></span>${state.installers ? `<button class="btn small" type="button" data-installer="${kind}">Add installer</button>` : ""}</div>`;
    const label = sophos ? "Custom endpoint software" : option.name;
    const reversible = Boolean(option.offAction), known = benchOptionState(option, v.vmid);
    const checked = reversible ? !!state.labBenchDesired[option.id] : state.labBenchOutcomes.has(option.id);
    const off = locked || !option.selectable ? "disabled" : "";
    const input = reversible ? `<input type="checkbox" data-bench-desired="${esc(option.id)}" ${checked ? "checked" : ""} ${off}>` : `<input type="checkbox" data-bench-outcome="${esc(option.id)}" ${checked ? "checked" : ""} ${off}>`;
    return sophos + `<div class="toggle setting${option.highImpact ? " high-impact" : ""}"><label class="toggle-main"><span class="grow"><strong>${esc(label)}</strong>${option.highImpact ? '<span class="tag-risk">Lowers security</span>' : ""}<small>${esc(sophos ? "Uses the separately configured download and checksum." : option.detail)}</small></span><span class="chip setting-state ${known.tone}" data-setting-state="${esc(option.id)}">${esc(known.text)}</span><span class="switch">${input}<i></i></span></label></div>`;
  };
  const section = (group) => {
    const [key, title, note] = BENCH_SECTIONS[group.id] || [group.id, group.name, ""];
    const ids = group.options.map((o) => esc(o.id)).join(" ");
    return `<details class="fold setting-group" data-bench-group="${key}"${state.benchOpen.has(key) ? " open" : ""}><summary><span class="grow"><h4>${esc(title)}</h4><small>${esc(note)}</small></span><span class="fold-count" data-group-count="${ids}"></span></summary>${group.options.map(optionRow).join("")}</details>`;
  };
  return `<div class="fold-group setting-groups${locked ? " locked-settings" : ""}" ${locked ? 'aria-disabled="true"' : ""}>${data.groups.map(section).join("")}</div>
    ${locked ? "" : `<div class="apply-bar" role="group" aria-label="Apply selected settings"><span id="labBenchReviewDetail" class="grow" role="status"></span>
      <div class="seg" role="group" aria-label="Activity label"><span class="seg-label">Label</span>${data.profiles.map((profile) => `<button class="seg-btn${state.labBenchProfile === profile.id ? " active" : ""}" type="button" data-bench-profile="${esc(profile.id)}" aria-pressed="${state.labBenchProfile === profile.id}" title="${esc(profile.summary)}">${esc(profile.name)}</button>`).join("")}</div>${helpButton("runLabelHelp", "About the activity label", "Identifies this run in Activity. The label selects nothing and checks nothing.")}
      <button class="btn btn-quiet small" type="button" data-bench-clear>Clear</button>
      <button id="labBenchDeploy" class="btn btn-primary" type="button" disabled>Apply selected</button></div>`}`;
}
function guestTab(v) {
  const r = state.guestSetup[v.vmid];
  if (!r) { loadGuestSetup(v.vmid); return loading(); }
  if (r.error) return `<div class="sheet-section"><h3>Guest management unavailable</h3><p class="form-error">${esc(r.error)}</p><button type="button" class="btn small" data-software-refresh-guest>Retry guest setup</button></div>` + targetSoftwareSection();
  const linux = r.os?.value === "linux", steps = guestSteps(v, r);
  const next = nextGuestStep(r);
  const rejected = !next && !linux && r.verification?.state === "rejected";
  const verifyNeeded = !next && !linux && r.verification?.state !== "verified";
  const needs = Boolean(next || verifyNeeded), locked = !r.ready || rejected;
  const headline = next ? STATUS_HEAD[next](r) : rejected ? "Sign-in rejected" : verifyNeeded ? "Sign-in not verified" : "Ready to manage";
  const action = next ? steps[next] : verifyNeeded ? windowsVerifyStep(v, r) : "";
  const tone = !needs ? "ok" : (next === "running" || next === "signIn" || next === "address" || verifyNeeded && !rejected) ? "warn" : "bad";
  const verifiedLine = !needs && !linux && r.verification?.state === "verified" ? ` · sign-in verified ${accountTime(r.verification.at || r.lastCheck?.at)}` : "";
  const status = `<section class="manage-status ${tone}" id="guestSetupSteps" data-ready="${r.ready}" data-state="${needs ? "needs" : "ready"}" aria-labelledby="guestStatusTitle">
    <div class="status-head"><span class="status-dot" aria-hidden="true"></span><div class="grow"><h3 id="guestStatusTitle">${headline}</h3><p class="status-line">${guestOsLine(r, v.vmid)}</p></div></div>
    ${action ? `<div class="rows guest-steps status-action">${action}</div>` : ""}
    ${locked ? `<p class="status-lock">Settings and software below unlock once this machine is connected.</p>` : ""}
    <p id="guestSetupError" class="form-error" role="alert"></p>
    <details id="guestConnectionDetails" class="conn-details"><summary>Connection details</summary>${guestConnectionFacts(v, r, steps)}</details></section>`;
  const data = state.labBench;
  let settings;
  if (linux) {
    settings = `<div class="toggle setting"><span class="grow"><strong>Endpoint protection</strong><small>${state.sophos?.connected ? "Install Sophos protection from the Protection tab." : "Connect Sophos under System to install protection on this machine."}</small></span>${state.sophos?.connected ? `<button class="btn small" type="button" data-sheet-tab="protection" ${locked ? "disabled" : ""}>Open Protection</button>` : ""}</div>
      <p class="muted setting-note">The Windows settings (remote desktop, firewall, Defender, demo polish) don’t apply to a Linux machine.</p>`;
  } else if (!data || state.labBenchFor !== v.vmid) {
    if (state.sheet.optionsError) settings = `<p class="form-error">Settings unavailable. ${esc(state.sheet.optionsError)}</p><button class="btn small" data-retry-guest-options>Retry</button>`;
    else { loadLabBenchCapability(state.sheet); settings = '<p class="muted" role="status">Loading settings…</p>'; }
  } else settings = manageSettings(v, r, data, locked);
  return `${status}
    <section class="manage-section" id="guestSettings" aria-labelledby="guestSettingsTitle"><div class="section-head"><h3 id="guestSettingsTitle">Settings</h3>${linux ? "" : "<p>Choose what to change, then apply the selection in one go. LabOps can’t read these back from the guest, so it shows what it last applied.</p>"}</div>${settings}</section>
    ${targetSoftwareSection()}
    ${vmAccountsSection(v, r)}
    ${instanceDangerZone(v)}`;
}
SHEETS.instance.bind = (sheet) => {
  const refresh = $("[data-refresh-vm-permissions]");
  if (refresh) refresh.onclick = refreshVmPermissions;
  if ($("#labBenchDeploy")) {
    $("#labBenchDeploy").onclick = openLabBenchReview;
    updateLabBenchReview();
  }
  const retry = $("[data-retry-snapshots]", $("#sheetBody"));
  if (retry) retry.onclick = () => {
    const loading = loadSnapshots(sheet.id);
    renderSheet(true);
    $("#sheet .sheet-tabs [aria-selected=true]")?.focus({ preventScroll: true });
    return loading;
  };
  const form = $("#snapshotForm");
  if (form) form.onsubmit = async (event) => {
    event.preventDefault();
    const id = sheet.id, name = $("#snapshotName").value, description = $("#snapshotDescription").value;
    $("#snapshotError").textContent = "";
    try {
      await verifyVmAction([id], "snapshot");
      await api(`/vms/${id}/snapshots`, { method: "POST", body: JSON.stringify({ name, description, confirmation: `CREATE SNAPSHOT ${id}` }) });
      state.drafts = {};
      delete state.snapshots[id];
      notice(`Taking snapshot “${name}” of ${nameOf(id)}.`);
      await loadAll();
    } catch (error) {
      if ($("#snapshotError")) $("#snapshotError").textContent = error.message;
      else notice(error.message, "error");
    }
  };
};

function labBenchPendingChanges() {
  if (!state.labBench) return [];
  const out = [];
  for (const option of state.labBench.groups.flatMap(group => group.options)) {
    if (option.offAction) {
      const want = !!state.labBenchDesired[option.id], have = !!option.applied;
      if (want === have) continue;
      out.push(want
        ? { id: option.id, name: option.name, highImpact: option.highImpact }
        : { id: option.offAction, name: option.name + " — turn off", highImpact: option.highImpact });
    } else if (state.labBenchOutcomes.has(option.id)) {
      out.push({ id: option.id, name: option.name, highImpact: option.highImpact });
    }
  }
  return out;
}
function updateLabBenchReview() {
  if (!state.labBench || !$("#labBenchDeploy")) return;
  const vm = vmById(state.sheet?.id);
  const selectedOptions = labBenchPendingChanges();
  const count = selectedOptions.length;
  $("#labBenchReviewDetail").textContent = !state.labBench.deployment.available ? (state.labBench.deployment.reason || "Guest setup is not available.")
    : vm && vm.status !== "running" ? "Start the machine to apply changes."
    : count ? `${plural(count, "setting")} selected` : "Nothing selected yet";
  $("#labBenchDeploy").textContent = count ? `Apply selected (${count})` : "Apply selected";
  const clear = $("[data-bench-clear]");
  if (clear) clear.disabled = !count;
  const pending = new Set(state.labBench.groups.flatMap((g) => g.options).filter((o) => o.offAction ? !!state.labBenchDesired[o.id] !== !!o.applied : state.labBenchOutcomes.has(o.id)).map((o) => o.id));
  $$("[data-group-count]").forEach((el) => {
    const n = el.dataset.groupCount.split(" ").filter((id) => pending.has(id)).length;
    el.textContent = n ? `${n} selected` : "";
    el.classList.toggle("on", n > 0);
  });
  $("#labBenchDeploy").disabled = !(vm && vm.status === "running" && count && state.labBench.deployment.available);
}

function openLabBenchReview() {
  const id = Number(state.sheet?.id);
  if (!id) return notice("Open a running instance first", "error");
  const options = labBenchPendingChanges().map(item => item.id), phrase = `DEPLOY LAB BENCH ${id}`;
  if (!options.length) return notice("Switch on at least one change", "error");
  const selected = state.labBench.groups.flatMap(group => group.options).filter(option => options.includes(option.id));
  showAction({
    title: `Apply ${plural(selected.length, "change")} to ${nameOf(id)}`,
    phrase,
    danger: selected.some(option => option.highImpact),
    typed: true,
    word: "apply", kicker: `VM ${id}`, confirmLabel: "Apply to guest",
    body: `<p>LabOps signs in to this guest over WinRM, after checking its certificate, and applies only these changes:</p><ul class="review-list">${selected.map(option => `<li class="${option.highImpact ? "high-impact" : ""}"><strong>${esc(option.name)}</strong> — ${esc(option.detail)}</li>`).join("")}</ul><p>Nothing else is changed. If the connection drops part-way, LabOps does not retry on its own. When it finishes, LabOps reports whether every step ran; it does not inspect the guest afterwards.</p>`,
    submit: (confirmation) => api(`/lab-bench/vms/${id}/configure`, { method: "POST", body: JSON.stringify({ profile: state.labBenchProfile, options, confirmation }) }),
    successMessage: "Guest changes started. Follow them in Activity.",
  });
}

SHEETS.entry = (sheet) => {
  const entry = entryById(sheet.id);
  if (!entry) return null;
  const valid = entry.validation.state === "available", d = entry.defaults, made = instancesOf(entry.id);
  return sheetHead(hex("template", valid ? "" : "warn"), entry.name, `Template source, version ${esc(entry.version)}`) +
    `<div class="sheet-status"><span class="chip ${valid ? (entry.validation.changedSinceRegistration ? "changed" : "available") : "missing"}">${valid ? (entry.validation.changedSinceRegistration ? "Source changed since it was added" : "Ready to deploy") : "Source template missing"}</span></div>` +
    (valid ? "" : `<p class="hint warn">${esc(entry.validation.detail || "The source template was not found in Proxmox.")}</p>`) + readOnlyHint() +
    `<div class="actions"><button class="btn btn-primary" data-library-deploy="${esc(entry.id)}" ${gate(valid)}>Deploy an instance</button><button class="btn" type="button" data-entry-version="${esc(entry.id)}" ${gate()}>Save a VM as a new version</button><button class="btn btn-quiet" type="button" data-entry-edit="${esc(entry.id)}">Edit</button><button class="btn btn-quiet" type="button" data-entry-remove="${esc(entry.id)}">Remove</button></div>
    <div class="sheet-section"><dl class="facts">
      <div><dt>Source</dt><dd>Proxmox template ${esc(entry.validation.observedName || entry.source.registeredName)} <span class="id">${entry.source.vmid}</span> on ${esc(entry.validation.observedNode || entry.source.registeredNode)}</dd></div>
      <div><dt>New instances get</dt><dd>${d.cores} CPU, ${mib(d.memory)} memory, disks on ${esc(d.storage)}, placed on ${esc(d.node)}, ${d.full ? "full copy" : "linked copy"}</dd></div>
      <div><dt>Added</dt><dd>${esc(new Date(entry.createdAt).toLocaleString())}</dd></div>
      ${entry.changelog ? `<div><dt>What changed</dt><dd class="changelog">${esc(entry.changelog)}</dd></div>` : ""}
      ${credentialRow("templates", entry.source.vmid, entry.name)}
    </dl></div>
    <div class="sheet-section"><h3>Instances made from this source</h3><div id="libraryInstances" class="rows">${made.length ? made.map((i) => { const vm = vmById(i.vmid); return `<div class="row" id="library-instance-${esc(i.id)}"><span class="dot ${i.state === "deploying" ? "deploying" : vm ? esc(vm.status) : i.state === "failed" ? "failed" : ""}"></span><div class="grow"><strong>${esc(i.name)}</strong><small>VM ${i.vmid}, ${esc(ago(i.createdAt))}${vm || i.state !== "ready" ? "" : ", no longer in the lab"}</small></div><span class="chip ${esc(i.state)}">${esc(i.state)}</span>${vm ? `<button class="btn small" data-open-instance="${i.vmid}">Open</button>` : ""}${vm && vm.status === "stopped" ? `<button class="btn small" data-entry-version="${esc(entry.id)}" data-source-vmid="${i.vmid}" ${gate()}>Save as new version</button>` : ""}</div>`; }).join("") : '<p class="muted">None yet.</p>'}</div></div>
    <div class="sheet-section"><h3>Version history</h3><div id="libraryHistory" class="rows">${(entry.history || []).map((h) => `<div class="row" data-history-version="${esc(h.version)}"><div class="grow"><strong>${esc(h.name)} ${esc(h.version)}</strong>${h.current ? ' <span class="chip available">This version</span>' : ""}<small>Template ${h.sourceVmid}, ${esc(new Date(h.createdAt).toLocaleDateString())}${h.madeFromVmid ? `, saved from VM ${h.madeFromVmid}` : ""}</small>${h.changelog ? `<small class="changelog">${esc(h.changelog)}</small>` : ""}</div>${h.current ? "" : `<button class="btn small" type="button" data-open-entry="${esc(h.id)}">Open</button>`}</div>`).join("")}</div></div>
    <p class="footnote">${esc(entry.storage.detail)} Removing an entry forgets only this record.</p>`;
};

// The first free ID in the template ranges this server allows for image builds.
// A server timestamp in the viewer's own time zone, with the zone named. Unparseable values pass through.
function localStamp(value) {
  const d = new Date(value);
  if (!value || Number.isNaN(d.getTime())) return String(value || "");
  // timeStyle "long" names the zone. (Chromium rejects a zone-name option next to dateStyle.)
  try { return d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "long" }); } catch { return d.toLocaleString(); }
}
function suggestBuildVmid() {
  const used = new Set([...vms().map((v) => v.vmid), ...state.templates.map((t) => t.vmid), ...state.imageBuilds.map((b) => b.vmid)]);
  for (const [first, last] of state.config?.templateIdRanges || [])
    for (let id = first; id <= last && id - first < 100000; id++) if (!used.has(id)) return id;
  return "";
}
function suggestVmid() {
  const used = new Set([...vms().map((v) => v.vmid), ...(state.library.instances || []).filter((i) => i.state === "deploying").map((i) => i.vmid)]);
  const range = instanceRange();
  if (range) {
    for (let id = range[0]; id <= range[1]; id++) if (!used.has(id)) return id;
    return "";
  }
  if (!vms().length) return "";
  let id = Math.max(...vms().map((v) => v.vmid)) + 1;
  while (used.has(id)) id++;
  return id;
}
SHEETS.deploy = (sheet) => {
  const entries = (state.library.entries || []).filter((e) => e.validation.state === "available"), registered = registeredTemplateIds();
  const loose = state.templates.filter((t) => !registered.has(t.vmid));
  const head = sheetHead("", "Deploy an instance", "");
  if (!sheet.kind) {
    if (!entries.length && !loose.length) return head + empty("Nothing to deploy from yet", "Add a template or build an image first.", '<button class="btn btn-primary" data-view="library">Open the library</button>');
    return head + readOnlyHint() + `<div class="sheet-section"><h3>Choose a source</h3><div class="list">${entries.map((e) => `<button class="choice" data-pick-source="entry:${esc(e.id)}"><strong>${esc(e.name)} <span class="id">${esc(e.version)}</span></strong><small>${e.defaults.cores} CPU, ${mib(e.defaults.memory)} memory, ${plural(instancesOf(e.id).length, "instance")} made</small></button>`).join("")}${loose.map((t) => `<button class="choice" data-pick-source="template:${t.vmid}"><strong>${esc(t.name)}</strong><small>Proxmox template ${t.vmid}, not in the library yet</small></button>`).join("")}</div></div>`;
  }
  const entry = sheet.kind === "entry" ? entryById(sheet.id) : null, template = sheet.kind === "template" ? state.templates.find((t) => t.vmid === sheet.id) : null;
  if (!entry && !template) return null;
  const nodes = state.inventory.nodes.map((n) => n.node), stores = (state.storage.storages || []).filter((s) => String(s.content).includes("images"));
  const sourceName = entry ? `${entry.name} ${entry.version}` : template.name, suggested = suggestVmid();
  const sizing = entry
    ? `<div class="review-box"><strong>Uses this source’s defaults</strong><p>${entry.defaults.cores} CPU, ${mib(entry.defaults.memory)} memory, disks on ${esc(entry.defaults.storage)}, placed on ${esc(entry.defaults.node)}, ${entry.defaults.full ? "full copy" : "linked copy"}.</p></div>`
    : `<details class="more" open><summary>Size and placement</summary><div class="field-grid two"><label>Host<select id="cloneNode">${nodes.map((n) => `<option>${esc(n)}</option>`).join("")}</select></label><label>Disk storage<select id="cloneStorage">${stores.map((s) => `<option>${esc(s.storage)}</option>`).join("")}</select></label><label>CPU cores<input id="cloneCores" type="number" min="1" max="64" value="2" required></label><label>Memory (MiB)<input id="cloneMemory" type="number" min="512" max="262144" value="4096" required></label></div><label class="check-line"><input id="cloneFull" type="checkbox" checked> Full copy <span class="field-help">independent disks; a linked copy is faster but depends on the template</span></label></details>`;
  return head + `<div class="flow">${hex("template")}<div class="grow"><strong>${esc(sourceName)}</strong><small>Source, stays unchanged</small></div><span class="flow-arrow" aria-hidden="true"></span><span class="dot stopped"></span><div class="grow"><strong id="deployPreview">New instance</strong><small>Created stopped, ready to start</small></div></div>
    <form id="deployForm" class="form sheet-section">${readOnlyHint()}
      <div class="field-grid two"><label>Instance name<input id="libraryInstanceName" pattern="[A-Za-z0-9][A-Za-z0-9._\\-]{0,62}" placeholder="web-test-1" required data-autofocus><span class="field-help">Letters, numbers, dots and dashes</span><span id="deployNameWarning" class="field-warning" role="status" hidden></span></label>
      <label>VM ID<input id="libraryTargetVmid" type="number" min="100" value="${suggested}" required><span class="field-help">${instanceRange() ? (suggested ? `Next free ID in LabOps’s range, ${instanceRange().join(" to ")}` : `LabOps’s range, ${instanceRange().join(" to ")}, is full`) : suggested ? "Suggested: the next ID after your current instances" : "Must be inside the range this server allows"}</span></label></div>
      ${sizing}
      <label class="check-line"><input id="cloneInheritCredential" type="checkbox" disabled data-source-id="${entry ? entry.source.vmid : template.vmid}"> Reuse the template’s guest sign-in</label>
      <p id="cloneCredentialState" class="field-help">Checking the source template…</p>
      <p id="deployError" class="form-error" role="alert"></p>
      <div class="actions"><button id="deploySubmit" class="btn btn-primary" ${gate()}>Deploy instance</button><button type="button" class="btn btn-quiet" data-deploy-change>Choose another source</button></div>
    </form>`;
};
SHEETS.deploy.bind = (sheet) => {
  const form = $("#deployForm");
  if (!form) return;
  const nameInput = $("#libraryInstanceName");
  nameInput.oninput = () => {
    $("#deployPreview").textContent = nameInput.value || "New instance";
    // Proxmox allows two machines with one name, but the Lab then shows two identical rows. Warn, don't block.
    const wanted = nameInput.value.trim().toLowerCase(), clash = wanted && (state.inventory?.vms || []).find((v) => String(v.name || "").toLowerCase() === wanted);
    const warning = $("#deployNameWarning");
    warning.hidden = !clash;
    warning.textContent = clash ? `VM ${clash.vmid} already uses this name. You can still deploy, but a different name is easier to tell apart.` : "";
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    const targetVmid = Number($("#libraryTargetVmid").value), name = nameInput.value, button = $("#deploySubmit");
    $("#deployError").textContent = "";
    button.disabled = true;
    button.textContent = "Deploying…";
    try {
      if (sheet.kind === "entry") {
        const entry = entryById(sheet.id);
        await api(`/library/${entry.id}/deploy`, { method: "POST", body: JSON.stringify({ targetVmid, name, inheritCredential: $("#cloneInheritCredential").checked, confirmation: `DEPLOY ${entry.name}@${entry.version} TO ${targetVmid}` }) });
      } else {
        const id = sheet.id;
        await api(`/templates/${id}/clone`, { method: "POST", body: JSON.stringify({
          targetVmid, name, node: $("#cloneNode").value, storage: $("#cloneStorage").value,
          cores: Number($("#cloneCores").value), memory: Number($("#cloneMemory").value),
          full: $("#cloneFull").checked, inheritCredential: $("#cloneInheritCredential").checked,
          confirmation: `CLONE ${id} TO ${targetVmid}`,
        }) });
      }
      closeSheet();
      state.flashVm = targetVmid;
      state.labFilter = "all";
      state.labQuery = "";
      $("#labSearch").value = "";
      go("lab");
      notice(`Deploying ${name}. It appears in the Lab as soon as the copy finishes.`);
      await loadAll();
    } catch (error) {
      $("#deployError").textContent = error.message;
      button.disabled = false;
      button.textContent = "Deploy instance";
    }
  };
};

SHEETS.addMedia = () => {
  const catalog = state.mediaCatalog || { entries: [] }, blocked = catalog.permissions?.state === "missing";
  const groups = Object.entries(MEDIA_GROUPS).map(([group, title]) => {
    const rows = catalog.entries.filter((e) => e.group === group).map((e) => `<button type="button" class="choice with-tile" data-media-entry="${esc(e.id)}" ${blocked || !mediaTargets(e.content).length ? "disabled" : ""}>
      ${libTile(e.name, group === "windows" || group === "drivers" ? "win" : "lin")}<span><strong>${esc(e.name)}</strong><small>${esc([e.sizeHint, e.evaluation ? `${e.evaluation.days}-day evaluation` : "", e.checksum === "published" ? "Published checksum" : "Fingerprinted on first download"].filter(Boolean).join(" · "))}</small></span></button>`).join("");
    return rows ? `<section class="sheet-section"><h3>${esc(title)}</h3><div class="list">${rows}</div></section>` : "";
  }).join("");
  const noTarget = !mediaTargets("iso").length ? `<div class="locked"><div class="grow"><strong>No storage here holds ISO images</strong><small>Add “ISO image” to the content of an allowlisted storage in Proxmox (Datacenter → Storage), then refresh.</small></div></div>` : "";
  return sheetHead("", "Choose from the catalog", "Add operating system") +
    `<p class="lede">Pick one and LabOps downloads it straight into your Proxmox storage and checks it. You can keep working while it downloads.</p>
    ${blocked ? mediaPermissionHint() : ""}${noTarget}${readOnlyHint()}${groups}
    <p class="footnote">Not listed? <button type="button" class="text-link" data-media-url ${blocked ? "disabled" : ""}>Use a web address</button> or <button type="button" class="text-link" data-media-existing>use a file already in Proxmox</button>.</p>`;
};
SHEETS.mediaReview = (sheet) => {
  const entry = (state.mediaCatalog?.entries || []).find((e) => e.id === sheet.entry);
  if (!entry) return null;
  const checksum = entry.checksum === "published"
    ? "The publisher’s checksum is looked up when you start, and Proxmox verifies the download against it."
    : entry.trusted ? `This source publishes no checksum. LabOps fingerprinted it on ${new Date(entry.trusted.recordedAt).toLocaleDateString()} and Proxmox checks the download against that fingerprint.`
    : "This source publishes no checksum. LabOps downloads it once to record a SHA-256 fingerprint (trust on first use), then Proxmox downloads it and checks it against that fingerprint. Later downloads of the same file reuse it.";
  return sheetHead("", entry.name, "Add operating system") +
    `<p class="lede">${esc(entry.description)}</p>
    <form id="mediaReviewForm" class="form sheet-section">${readOnlyHint()}
      <dl class="facts"><div><dt>Size</dt><dd>${esc(entry.sizeHint || "Unknown")}</dd></div><div><dt>Checksum</dt><dd>${esc(checksum)}</dd></div><div><dt>Source</dt><dd><a href="${esc(entry.homepage)}" target="_blank" rel="noopener noreferrer">${esc(new URL(entry.homepage).hostname)}</a></dd></div></dl>
      ${entry.caveat ? `<p class="hint">${esc(entry.caveat)}</p>` : ""}
      ${entry.evaluation ? `<div class="locked" id="mediaEvaluation"><div class="grow"><strong>Expires ${esc(entry.evaluation.days)} days after installation</strong><small>${esc(entry.evaluation.note)}</small></div></div>
        <label class="check-line"><input type="checkbox" id="mediaAcceptTerms" required> I accept Microsoft’s <a href="${esc(entry.evaluation.termsUrl)}" target="_blank" rel="noopener noreferrer">evaluation terms</a> for ${esc(entry.name)}</label>` : ""}
      ${entry.checksum !== "published" && entry.trusted ? `<label class="check-line"><input type="checkbox" id="mediaFingerprintAgain"> Fingerprint it again (choose this if the publisher replaced the file)</label>` : ""}
      <label>Save to<select id="mediaTarget" required>${mediaTargetOptions(entry.content)}</select></label>
      <p id="mediaError" class="form-error" role="alert"></p>
      <div class="actions"><button id="mediaSubmit" class="btn btn-primary" ${gate()}>Download to Proxmox</button><button type="button" class="btn btn-quiet" data-add-media>Back</button></div>
    </form>`;
};
async function submitMedia(source, label, extra, button) {
  const [node, storage] = $("#mediaTarget").value.split("|");
  $("#mediaError").textContent = "";
  button.disabled = true;
  try {
    const { task } = await api("/media/downloads", { method: "POST", body: JSON.stringify({ source, node, storage, ...extra, confirmation: `ADD MEDIA ${label} TO ${storage}` }) });
    closeSheet();
    notice(`${task.media?.name || label} is downloading to ${storage}. Follow it in Activity.`);
    await loadAll();
  } catch (error) {
    $("#mediaError").textContent = error.message;
    button.disabled = false;
  }
}
SHEETS.mediaReview.bind = (sheet) => {
  $("#mediaReviewForm").onsubmit = (event) => {
    event.preventDefault();
    const extra = {};
    if ($("#mediaAcceptTerms")) extra.acceptEvaluationTerms = $("#mediaAcceptTerms").checked;
    if ($("#mediaFingerprintAgain")?.checked) extra.fingerprintAgain = true;
    submitMedia({ catalog: sheet.entry }, sheet.entry, extra, $("#mediaSubmit"));
  };
};
const MEDIA_CHECKSUM_LENGTH = { md5: 32, sha1: 40, sha224: 56, sha256: 64, sha384: 96, sha512: 128 };
function mediaUrlFilename(url, content, compression) {
  let name = "";
  try { name = decodeURIComponent(new URL(url).pathname.split("/").pop() || ""); } catch { return ""; }
  if (compression) name = name.replace(new RegExp(`\\.${compression}$`), "");
  name = name.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._-]+/, "").slice(0, 160);
  return content === "iso" ? name.replace(/\.(iso|img)$/i, (ext) => ext.toLowerCase()) : name;
}
SHEETS.mediaUrl = () => {
  const c = state.mediaCatalog || {}, features = c.features || {};
  return sheetHead("", "Use a web address", "Add operating system") +
    `<p class="lede">Paste an https link and the file’s SHA-256 checksum from the publisher’s page. Proxmox downloads it and won’t keep it unless the checksum matches.</p>
    <form id="mediaUrlForm" class="form sheet-section" autocomplete="off">${readOnlyHint()}
      <label>File address<input id="mediaUrl" type="url" required maxlength="2048" placeholder="https://example.org/images/installer.iso" spellcheck="false" data-autofocus></label>
      <label>What is it?<select id="mediaContent"><option value="iso">Operating system installer (ISO)</option><option value="import" ${features.importContent ? "" : "disabled"}>Ready-made disk (qcow2, raw, vmdk, OVA)${features.importContent ? "" : " · needs Proxmox 8.4 or later"}</option></select></label>
      <div class="field-grid two"><label>Checksum type<select id="mediaAlgorithm">${(c.custom?.algorithms || ["sha256"]).map((a) => `<option ${a === "sha256" ? "selected" : ""}>${esc(a)}</option>`).join("")}</select></label>
        <label id="mediaCompressionLabel">Compressed as<select id="mediaCompression"><option value="">Not compressed</option>${(c.custom?.compression || []).map((a) => `<option>${esc(a)}</option>`).join("")}</select></label></div>
      <label>Checksum<input id="mediaChecksum" required spellcheck="false" placeholder="Paste the publisher’s SHA-256 checksum"><span class="field-help">Required. It’s usually listed next to the download link. For a compressed file, use the checksum of the download as published.</span></label>
      <label>Save as<input id="mediaFilename" required maxlength="160" spellcheck="false"><span class="field-help">Letters, numbers, dots, dashes and underscores.</span></label>
      <label>Save to<select id="mediaTarget" required></select></label>
      <p id="mediaError" class="form-error" role="alert"></p>
      <div class="actions"><button id="mediaSubmit" class="btn btn-primary" ${gate()}>Download to Proxmox</button><button type="button" class="btn btn-quiet" data-add-media>Back to the catalog</button></div>
    </form>`;
};
// A file someone already put in Proxmox needs no form: say where to upload it and offer a re-check.
SHEETS.mediaExisting = () => {
  const stores = [...new Set((state.storage?.storages || state.storage?.targets || []).filter((t) => String([].concat(t.content || []).join(",")).includes("iso")).map((t) => t.storage))];
  return sheetHead("", "Use a file already in Proxmox", "Add operating system") +
    `<p class="lede">Anything in your Proxmox storage shows up in the Library on its own. There’s nothing to import.</p>
    <ol class="lib-howto sheet-section"><li><strong>Upload the file in Proxmox</strong><small>In Proxmox, open the storage${stores.length ? ` (${esc(stores.join(", "))})` : ""}, choose <em>ISO Images</em> and upload. Ready-made disks go under <em>Import</em>.</small></li>
      <li><strong>Check storage</strong><small>LabOps lists it under Operating systems, ready to build a machine from.</small></li>
      <li><strong>Already a template in Proxmox?</strong><small>It appears under Machine templates as <em>Not saved in LabOps</em>. Choose <em>Set up</em> to name it.</small></li></ol>
    <div class="actions"><button type="button" class="btn btn-primary" data-media-recheck>Check storage now</button><button type="button" class="btn btn-quiet" data-add-media>Back to the catalog</button></div>`;
};
SHEETS.mediaUrl.bind = () => {
  let named = false;
  const sync = () => {
    const content = $("#mediaContent").value;
    $("#mediaCompressionLabel").hidden = content !== "iso";
    if (content !== "iso") $("#mediaCompression").value = "";
    if (!named) $("#mediaFilename").value = mediaUrlFilename($("#mediaUrl").value, content, $("#mediaCompression").value);
    const current = $("#mediaTarget").value;
    $("#mediaTarget").innerHTML = mediaTargetOptions(content) || '<option value="" disabled selected>No allowlisted storage holds this kind of file</option>';
    if ([...$("#mediaTarget").options].some((o) => o.value === current)) $("#mediaTarget").value = current;
  };
  $("#mediaFilename").oninput = () => { named = true; };
  ["#mediaUrl", "#mediaContent", "#mediaCompression"].forEach((id) => { $(id).oninput = sync; $(id).onchange = sync; });
  sync();
  $("#mediaUrlForm").onsubmit = (event) => {
    event.preventDefault();
    const algorithm = $("#mediaAlgorithm").value, checksum = $("#mediaChecksum").value.trim().toLowerCase();
    if (!new RegExp(`^[0-9a-f]{${MEDIA_CHECKSUM_LENGTH[algorithm]}}$`).test(checksum)) {
      $("#mediaError").textContent = `A ${algorithm} checksum is ${MEDIA_CHECKSUM_LENGTH[algorithm]} hexadecimal characters.`;
      return;
    }
    const filename = $("#mediaFilename").value.trim(), compression = $("#mediaCompression").value;
    submitMedia({ url: $("#mediaUrl").value.trim(), filename, content: $("#mediaContent").value, checksum, algorithm, ...(compression ? { compression } : {}) }, filename, {}, $("#mediaSubmit"));
  };
};
SHEETS.diskBuild = (sheet) => {
  const image = (state.storage.images || []).find((i) => i.volid === sheet.volume && i.content === "import");
  if (!image) return null;
  const file = String(image.volid).split("/").pop(), ova = /\.ova$/i.test(file);
  const stores = (state.storage.storages || []).filter((s) => s.node === image.node && String(s.content).includes("images"));
  return sheetHead(hex("build"), "Start from a ready-made disk", "New template, step 1 of 4") +
    `<p class="lede">Proxmox copies <code>${esc(file)}</code> into a new VM’s disk; the file itself stays in storage. Check the machine, then make it a template under Machine templates.</p>
    <form id="diskBuildForm" class="form sheet-section">${readOnlyHint()}
      <div class="field-grid two"><label>Name<input id="diskName" pattern="[A-Za-z0-9][A-Za-z0-9._\\-]{0,62}" value="${esc(file.replace(/\.[^.]+$/, "").replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 63))}" required data-autofocus></label><label>VM ID<input id="diskVmid" type="number" min="100" value="${suggestBuildVmid()}" required></label></div>
      <label>Hardware<select id="diskPreset"><option value="linux-standard">Linux (VirtIO SCSI disk)</option><option value="windows-uefi">Windows (UEFI, TPM 2.0, SATA disk)</option></select><span class="field-help">${ova ? "The appliance’s own OS type, firmware and disks are kept where Proxmox can read them." : "Windows disks boot from SATA so they work before VirtIO drivers are installed."}</span></label>
      ${ova ? "" : '<label class="check-line"><input type="checkbox" id="diskCloudInit"> Add a cloud-init drive (for cloud images; set the user and key in Proxmox)</label>'}
      <details class="more"><summary>Hardware and placement</summary><div class="field-grid two"><label>Disk storage<select id="diskStorage">${stores.map((s) => `<option>${esc(s.storage)}</option>`).join("")}</select></label><label>Network bridge<select id="diskBridge">${state.config.allowedBridges.map((b) => `<option>${esc(b)}</option>`).join("")}</select></label><label>CPU cores<input id="diskCores" type="number" min="1" max="64" value="2" required></label><label>Memory (MiB)<input id="diskMemory" type="number" min="512" max="262144" value="4096" required></label></div></details>
      <p id="diskBuildError" class="form-error" role="alert"></p>
      <div class="actions"><button id="diskBuildSubmit" class="btn btn-primary" ${gate()}>Import and create the build VM</button><button type="button" class="btn btn-quiet" data-close-sheet>Cancel</button></div>
    </form>`;
};
SHEETS.diskBuild.bind = (sheet) => {
  const image = (state.storage.images || []).find((i) => i.volid === sheet.volume), file = String(sheet.volume).split("/").pop();
  $("#diskBuildForm").onsubmit = async (event) => {
    event.preventDefault();
    const vmid = Number($("#diskVmid").value), name = $("#diskName").value.trim(), button = $("#diskBuildSubmit");
    $("#diskBuildError").textContent = "";
    button.disabled = true;
    try {
      await api("/image-builds/from-disk", { method: "POST", body: JSON.stringify({
        vmid, name, node: image.node, volume: sheet.volume, storage: $("#diskStorage").value, bridge: $("#diskBridge").value,
        cores: Number($("#diskCores").value), memory: Number($("#diskMemory").value), preset: $("#diskPreset").value,
        ...($("#diskCloudInit")?.checked ? { cloudInit: true } : {}), confirmation: `IMPORT ${file} AS ${vmid}`,
      }) });
      closeSheet();
      go("library/builds");
      notice(`Importing ${file} as ${name}. Make it a template under Machine templates when it’s ready.`);
      await loadAll();
    } catch (error) {
      $("#diskBuildError").textContent = error.message;
      button.disabled = false;
    }
  };
};
SHEETS.entryEdit = (sheet) => {
  const entry = entryById(sheet.id);
  if (!entry) return null;
  const d = entry.defaults, nodes = state.inventory.nodes.map((n) => n.node), stores = (state.storage.storages || []).filter((s) => String(s.content).includes("images"));
  return sheetHead(hex("template"), `Edit ${entry.name}`, `Version ${esc(entry.version)}`) +
    `<p class="lede">Changes this Library record only. The Proxmox template stays as it is.</p>
    <form id="entryEditForm" class="form sheet-section">
      <div class="field-grid two"><label>Library name<input id="editName" maxlength="80" value="${esc(entry.name)}" required data-autofocus></label><label>Version<input id="editVersion" maxlength="40" value="${esc(entry.version)}" required></label></div>
      <label>What changed <small>optional</small><textarea id="editChangelog" maxlength="1000" rows="3">${esc(entry.changelog || "")}</textarea></label>
      <details class="more" open><summary>Defaults for new instances</summary><div class="field-grid two"><label>Host<select id="editNode">${nodes.map((n) => `<option ${n === d.node ? "selected" : ""}>${esc(n)}</option>`).join("")}</select></label><label>Disk storage<select id="editStorage">${stores.map((s) => `<option value="${esc(s.storage)}" ${s.storage === d.storage ? "selected" : ""}>${esc(s.storage)} (${esc(s.node)})</option>`).join("")}</select></label><label>CPU cores<input id="editCores" type="number" min="1" max="64" value="${d.cores}" required></label><label>Memory (MiB)<input id="editMemory" type="number" min="512" max="262144" value="${d.memory}" required></label></div><label class="check-line"><input id="editFull" type="checkbox" ${d.full ? "checked" : ""}> Full copy by default</label></details>
      <p id="entryEditError" class="form-error" role="alert"></p>
      <div class="actions"><button id="entryEditSubmit" class="btn btn-primary">Save changes</button><button type="button" class="btn btn-quiet" data-open-entry="${esc(entry.id)}">Cancel</button></div>
    </form>`;
};
SHEETS.entryEdit.bind = (sheet) => {
  const entry = entryById(sheet.id);
  $("#entryEditForm").onsubmit = async (event) => {
    event.preventDefault();
    const button = $("#entryEditSubmit");
    $("#entryEditError").textContent = "";
    button.disabled = true;
    try {
      await api(`/library/${entry.id}`, { method: "PUT", body: JSON.stringify({
        name: $("#editName").value.trim(), version: $("#editVersion").value.trim(), changelog: $("#editChangelog").value,
        defaults: { node: $("#editNode").value, storage: $("#editStorage").value, cores: Number($("#editCores").value), memory: Number($("#editMemory").value), full: $("#editFull").checked },
        confirmation: `UPDATE ${entry.name}@${entry.version}`,
      }) });
      await loadAll();
      openSheet({ type: "entry", id: entry.id });
      notice("Library entry saved.");
    } catch (error) {
      $("#entryEditError").textContent = error.message;
      button.disabled = false;
    }
  };
};
SHEETS.entryRemove = (sheet) => {
  const entry = entryById(sheet.id);
  if (!entry) return null;
  const phrase = `REMOVE ${entry.name}@${entry.version}`;
  return sheetHead(hex("template", "warn"), `Remove ${entry.name} ${entry.version}`, "Library entry") +
    `<p class="lede">LabOps forgets this entry. Proxmox keeps template ${entry.source.vmid} and its disks, and instances already made from it keep running.</p>
    <form id="entryRemoveForm" class="form sheet-section" autocomplete="off">
      <label>Type <code>${esc(phrase)}</code> to confirm<input id="entryRemovePhrase" autocapitalize="off" spellcheck="false" required data-autofocus></label>
      <p id="entryRemoveError" class="form-error" role="alert"></p>
      <div class="actions"><button id="entryRemoveSubmit" class="btn btn-danger">Remove from the Library</button><button type="button" class="btn btn-quiet" data-open-entry="${esc(entry.id)}">Cancel</button></div>
    </form>`;
};
SHEETS.entryRemove.bind = (sheet) => {
  const entry = entryById(sheet.id);
  $("#entryRemoveForm").onsubmit = async (event) => {
    event.preventDefault();
    const button = $("#entryRemoveSubmit");
    $("#entryRemoveError").textContent = "";
    button.disabled = true;
    try {
      await api(`/library/${entry.id}`, { method: "DELETE", body: JSON.stringify({ confirmation: $("#entryRemovePhrase").value.trim() }) });
      closeSheet();
      notice(`${entry.name} ${entry.version} was removed from the Library. Template ${entry.source.vmid} is still in Proxmox.`);
      await loadAll();
    } catch (error) {
      $("#entryRemoveError").textContent = error.message;
      button.disabled = false;
    }
  };
};
SHEETS.entryVersion = (sheet) => {
  const entry = entryById(sheet.id);
  if (!entry) return null;
  const candidates = [...vms().filter((v) => !v.template), ...(state.imageBuilds || [])].filter((v, i, all) => all.findIndex((x) => x.vmid === v.vmid) === i);
  const selected = Number(sheet.sourceVmid) || (candidates.find((v) => v.status === "stopped") || candidates[0])?.vmid;
  return sheetHead(hex("template"), `New version of ${entry.name}`, `Currently ${esc(entry.version)}`) +
    `<p class="lede">Proxmox makes a full copy of a stopped VM in the template ID range and turns the copy into a template. The VM itself is left as it is.</p>
    <form id="entryVersionForm" class="form sheet-section">${readOnlyHint()}
      <label>VM to save<select id="versionSource">${candidates.map((v) => `<option value="${v.vmid}" ${v.vmid === selected ? "selected" : ""} ${v.status === "stopped" ? "" : "disabled"}>${esc(v.name || "VM " + v.vmid)} (${v.vmid})${v.status === "stopped" ? "" : ", shut it down first"}</option>`).join("")}</select></label>
      <div class="field-grid two"><label>New version<input id="versionName" maxlength="40" placeholder="${esc(entry.version)}-2" required data-autofocus></label><label>Template ID<input id="versionVmid" type="number" min="100" value="${suggestBuildVmid()}" required></label></div>
      <label>What changed<textarea id="versionChangelog" maxlength="1000" rows="4" required placeholder="Patched to the November updates; added Sysmon"></textarea></label>
      <p id="entryVersionError" class="form-error" role="alert"></p>
      <div class="actions"><button id="entryVersionSubmit" class="btn btn-primary" ${gate()}>Save as a new version</button><button type="button" class="btn btn-quiet" data-open-entry="${esc(entry.id)}">Cancel</button></div>
    </form>`;
};
SHEETS.entryVersion.bind = (sheet) => {
  const entry = entryById(sheet.id);
  $("#entryVersionForm").onsubmit = async (event) => {
    event.preventDefault();
    const button = $("#entryVersionSubmit"), sourceVmid = Number($("#versionSource").value), version = $("#versionName").value.trim();
    $("#entryVersionError").textContent = "";
    button.disabled = true;
    try {
      await api(`/library/${entry.id}/versions`, { method: "POST", body: JSON.stringify({
        sourceVmid, templateVmid: Number($("#versionVmid").value), version, changelog: $("#versionChangelog").value,
        confirmation: `SAVE ${sourceVmid} AS ${entry.name}@${version}`,
      }) });
      closeSheet();
      notice(`Saving VM ${sourceVmid} as ${entry.name} ${version}. Follow it in Activity.`);
      await loadAll();
    } catch (error) {
      $("#entryVersionError").textContent = error.message;
      button.disabled = false;
    }
  };
};
SHEETS.add = () => sheetHead("", "New template", "Machine templates") +
  `<p class="lede">A template is a machine you set up once and deploy copies of.</p>
  <div class="sheet-section list"><button class="choice" data-new-build ${gate()}><strong>Build from an operating system</strong><small>LabOps creates a machine from an installer. You finish the install, then save it as a template.</small></button>
  <button class="choice" data-goto-media ${gate()}><strong>Start from a ready-made disk</strong><small>A qcow2, raw, vmdk or OVA disk you added under Operating systems. LabOps imports it, then you save it as a template.</small></button>
  <button id="addLibraryTemplateBtn" class="choice" data-register="" ${state.templates.length ? "" : "disabled"}><strong>Use a template already in Proxmox</strong><small>${state.templates.length ? "Give it a name, a version and default sizes." : "No templates are visible in Proxmox yet."}</small></button></div>
  <p class="footnote">Need an installer first? Add one under <button type="button" class="text-link" data-goto-media>Operating systems</button>.</p>`;

SHEETS.register = (sheet) => {
  if (!state.templates.length) return null;
  const registered = registeredTemplateIds(), nodes = state.inventory.nodes.map(item => item.node), stores = (state.storage.storages || []).filter(item => String(item.content).includes("images"));
  const selected = sheet.vmid || (state.templates.find((t) => !registered.has(t.vmid)) || state.templates[0]).vmid;
  return sheetHead(hex("template"), "Add a template to the library", "Library entry") +
    `<p class="lede">The library stores deployment defaults. The original template stays in Proxmox.</p>
    <form id="registerForm" class="form sheet-section">
      <label>Proxmox template<select id="libraryTemplate">${state.templates.map(item => `<option value="${item.vmid}" ${item.vmid === selected ? "selected" : ""}>${esc(item.name)} (${item.vmid}, ${esc(item.node)})${registered.has(item.vmid) ? ", already in library" : ""}</option>`).join("")}</select></label>
      <div class="field-grid two"><label>Library name<input id="libraryName" maxlength="80" placeholder="Ubuntu 24.04 base" required data-autofocus></label><label>Version<input id="libraryVersion" maxlength="40" placeholder="1.0" required></label></div>
      <details class="more" open><summary>Defaults for new instances</summary><div class="field-grid two"><label>Host<select id="libraryNode">${nodes.map(value => `<option>${esc(value)}</option>`).join("")}</select></label><label>Disk storage<select id="libraryStorage">${stores.map(item => `<option value="${esc(item.storage)}">${esc(item.storage)} (${esc(item.node)})</option>`).join("")}</select></label><label>CPU cores<input id="libraryCores" type="number" min="1" max="64" value="2" required></label><label>Memory (MiB)<input id="libraryMemory" type="number" min="512" max="262144" value="4096" required></label></div><label class="check-line"><input id="libraryFull" type="checkbox" checked> Full copy by default</label></details>
      <p id="registerError" class="form-error" role="alert"></p>
      <div class="actions"><button id="registerSubmit" class="btn btn-primary">Add to library</button><button type="button" class="btn btn-quiet" data-close-sheet>Cancel</button></div>
    </form>`;
};
SHEETS.register.bind = () => {
  $("#registerForm").onsubmit = async (event) => {
    event.preventDefault();
    const templateVmid = Number($("#libraryTemplate").value), name = $("#libraryName").value.trim(), button = $("#registerSubmit");
    $("#registerError").textContent = "";
    button.disabled = true;
    try {
      await api("/library/templates", { method: "POST", body: JSON.stringify({
        templateVmid, name, version: $("#libraryVersion").value.trim(),
        defaults: { node: $("#libraryNode").value, storage: $("#libraryStorage").value, cores: Number($("#libraryCores").value), memory: Number($("#libraryMemory").value), full: $("#libraryFull").checked },
        confirmation: `REGISTER TEMPLATE ${templateVmid}`,
      }) });
      closeSheet();
      go("library");
      notice(`${name} is in the library and ready to deploy.`);
      await loadAll();
    } catch (error) {
      $("#registerError").textContent = error.message;
      button.disabled = false;
    }
  };
};

SHEETS.newBuild = () => {
  const nodes = state.inventory.nodes.map((n) => n.node);
  return sheetHead(hex("build"), "Build a machine", "New template, step 1 of 4") +
    `<p class="lede">LabOps creates a machine with the installer attached. You finish the install in its console, then save it as a template.</p>
    <form id="buildForm" class="form sheet-section">${readOnlyHint()}
      <div class="field-grid two"><label>Name<input id="imageName" pattern="[A-Za-z0-9][A-Za-z0-9._\\-]{0,62}" placeholder="windows-2025-base" required data-autofocus></label><label>VM ID<input id="imageVmid" type="number" min="100" value="${suggestBuildVmid()}" required><span class="field-help">${(state.config?.templateIdRanges || []).length ? `Next free ID in the template range, ${state.config.templateIdRanges.map(([a, b]) => a === b ? a : `${a} to ${b}`).join(", ")}` : "Inside the template ID range this server allows"}</span></label></div>
      <label>Operating system<select id="imagePreset"><option value="windows-virtio">Windows (UEFI, TPM 2.0, VirtIO)</option><option value="linux-standard">Linux (standard SCSI)</option></select></label>
      <div class="field-grid two"><label>Installer ISO<select id="imageIso" required></select></label><label id="driverIsoLabel">VirtIO driver ISO<select id="imageDriverIso"></select></label></div>
      <details class="more"><summary>Hardware and placement</summary><div class="field-grid two"><label>Host<select id="imageNode">${nodes.map((n) => `<option>${esc(n)}</option>`).join("")}</select></label><label>Disk storage<select id="imageStorage"></select></label><label>Network bridge<select id="imageBridge">${state.config.allowedBridges.map((b) => `<option>${esc(b)}</option>`).join("")}</select></label><label>CPU cores<input id="imageCores" type="number" min="1" max="64" value="4" required></label><label>Memory (MiB)<input id="imageMemory" type="number" min="512" max="262144" value="8192" required></label><label>Disk (GiB)<input id="imageDisk" type="number" min="8" max="2048" value="80" required></label></div></details>
      <p id="buildError" class="form-error" role="alert"></p>
      <div class="actions"><button id="buildSubmit" class="btn btn-primary" ${gate()}>Create machine</button><button type="button" class="btn btn-quiet" data-close-sheet>Cancel</button></div>
    </form>`;
};
SHEETS.newBuild.bind = (sheet) => {
  const allStores = (state.storage.storages || []).filter((s) => String(s.content).includes("images")),
    allIsos = (state.storage.images || []).filter((i) => i.content === "iso" && !i.unavailable);
  const syncResources = () => {
    const selectedNode = $("#imageNode").value,
      stores = allStores.filter((s) => s.node === selectedNode),
      isos = allIsos.filter((i) => i.node === selectedNode);
    $("#imageStorage").innerHTML = stores.map((s) => `<option>${esc(s.storage)}</option>`).join("");
    const options = isos.map(image => {
      const { group, file, title, variant } = describeMedia(image);
      const label = [title, variant, file !== title ? file : "", image.storage].filter(Boolean).join(" · ");
      return { image, group, html: `<option value="${esc(image.volid)}">${esc(label)}</option>` };
    });
    // Installer ISOs: support media (drivers, answer files) never; for a preset, its own OS first.
    const windowsPreset = $("#imagePreset").value === "windows-virtio";
    const isWindows = (o) => /windows|win(10|11|20\d\d)|^win/i.test(o.image.volid.split("/").pop());
    const installers = options.filter(o => o.group !== "support")
      .sort((a, b) => Number(isWindows(b) === windowsPreset) - Number(isWindows(a) === windowsPreset));
    $("#imageIso").innerHTML = installers.length ? installers.map(o => o.html).join("") : '<option value="">No installer ISO on this host</option>';
    // Driver ISOs: the support media only, unless the host has none recognised.
    const support = options.filter(o => o.group === "support");
    $("#imageDriverIso").innerHTML = '<option value="">Select a driver ISO</option>' + (support.length ? support : options).map(o => o.html).join("");
    if (options.some(o => o.image.volid === sheet.iso && o.group !== "support")) $("#imageIso").value = sheet.iso;
    const driver = options.find(o => o.group === "support" && /\/virtio/i.test(o.image.volid));
    if (driver) $("#imageDriverIso").value = driver.image.volid;
  };
  const syncPreset = () => {
    const windows = $("#imagePreset").value === "windows-virtio";
    $("#driverIsoLabel").classList.toggle("hidden", !windows);
    $("#imageDriverIso").required = windows;
    $("#imageCores").value = windows ? "4" : "2";
    $("#imageMemory").value = windows ? "8192" : "4096";
    $("#imageDisk").value = windows ? "80" : "32";
  };
  if (sheet.node && allIsos.some(i => i.node === sheet.node && i.volid === sheet.iso)) $("#imageNode").value = sheet.node;
  $("#imageNode").onchange = syncResources;
  $("#imagePreset").onchange = () => { syncPreset(); syncResources(); };
  syncResources();
  if (sheet.iso && !/win/i.test(sheet.iso)) $("#imagePreset").value = "linux-standard";
  syncPreset();
  $("#buildForm").onsubmit = async (event) => {
    event.preventDefault();
    const vmid = Number($("#imageVmid").value), preset = $("#imagePreset").value, name = $("#imageName").value, button = $("#buildSubmit");
    $("#buildError").textContent = "";
    button.disabled = true;
    try {
      await api("/image-builds", { method: "POST", body: JSON.stringify({
        vmid, name, node: $("#imageNode").value,
        storage: $("#imageStorage").value, iso: $("#imageIso").value,
        driverIso: preset === "windows-virtio" ? $("#imageDriverIso").value : null,
        preset, bridge: $("#imageBridge").value,
        cores: Number($("#imageCores").value), memory: Number($("#imageMemory").value),
        diskGb: Number($("#imageDisk").value), confirmation: `CREATE IMAGE VM ${vmid} USING ${preset}`,
      }) });
      closeSheet();
      go("library/builds");
      notice(`Creating ${name}. Install the operating system in its console next.`);
      await loadAll();
    } catch (error) {
      $("#buildError").textContent = error.message;
      button.disabled = false;
    }
  };
};

async function loadImageAccountSetup(sheet) {
  const request = Symbol();
  sheet.setupRequest = request;
  const build = state.imageBuilds.find(b => b.vmid === sheet.id);
  const [setup, library] = await Promise.allSettled([api(`/image-builds/${sheet.id}/guest-setup`),
    build?.localUserAvailable ? api("/guest-sign-ins?for=image-user") : Promise.resolve({ profiles: [] })]);
  if (state.sheet !== sheet || sheet.setupRequest !== request) return;
  sheet.userSetup = setup.value;
  sheet.setupError = setup.reason?.message;
  sheet.signIns = library.value?.profiles || [];
  sheet.signInsError = library.reason?.message;
  renderSheet();
}
function imageAccountSection(v, sheet) {
  const title = '<h3>Standard local user <small>optional</small></h3>';
  const last = state.tasks.find(t => t.vmid === v.vmid && t.operation === "image-local-user");
  const result = last ? `<p class="hint" role="status"><strong>${esc(taskResult(last).friendly)}</strong> ${esc(last.recoveryNote || last.progress?.lines?.[0] || "")}</p>` : "";
  const reason = !v.localUserAvailable ? (state.config.syntheticData ? "The synthetic demo has no guest OS accounts." : "Guest management must cover a dedicated image build to create users.")
    : v.status !== "running" ? "Start this build after installing its OS to prepare a user." : "";
  const retry = '<button type="button" class="btn small" data-refresh-image-setup>Refresh image setup</button>';
  const r = sheet.userSetup;
  const issue = sheet.setupError || sheet.signInsError;
  if (reason || issue || !r) return `<div class="sheet-section">${title}<p>${esc(reason || issue || "Checking image setup…")}</p>${issue ? retry : ""}${result}</div>`;
  const osName = r.os.value === "linux" ? "Linux" : "Windows", id = v.vmid;
  const matches = (sheet.signIns || []).filter(p => p.platform === osName);
  const rejected = ["rejected", "unreachable", "unknown"].includes(r.lastCheck?.signIn?.state);
  const ready = r.ready && !rejected;
  const address = r.address.value ? esc(r.address.value) : r.address.state === "choose" ? "Choose the image’s address" : "Waiting for the QEMU guest agent to report an address";
  const choices = r.address.candidates.length > 1 ? r.address.candidates.filter(c => c.value !== r.address.value).map(c => `<button class="btn small" type="button" data-guest-address="${esc(c.value)}" data-vmid="${id}">Use ${esc(c.value)}</button>`).join("") : "";
  const busy = state.tasks.some(t => t.vmid === id && (isActive(t) && ["image-local-user", "template-preparation", "template-finalize"].includes(t.operation) || t.operation === "template-preparation" && needsAttention(t)));
  return `<div class="sheet-section" id="imageAccountSetup">${title}
    <p>Create a user for this image and its future clones. An existing username keeps its password and permissions.</p>
    <details class="more" id="imageAccountConnection" ${ready ? "" : "open"}><summary>Image management connection</summary>
    <p>${osName} · ${address} ${guestOsOverrideControl(r, id, "quiet")}</p>${choices}
    <p>${rejected ? "Check or replace the management sign-in." : r.signIn.state === "saved" ? "Management sign-in saved." : "Save an existing administrator or sudo-capable sign-in for this image."}
    <button type="button" class="btn small" data-credential-kind="image-builds" data-credential-id="${id}" data-credential-label="${esc(v.name)}">${r.signIn.state === "saved" ? "Replace sign-in" : "Set sign-in"}</button></p>
    <div class="rows guest-steps">${guestConnectionStep(v,r)}</div>${retry}</details><p id="guestSetupError" class="form-error" role="alert"></p>
    ${matches.length ? `<label class="field"><span>Guest sign-in for the new user</span><select id="imageUserProfile"><option value="">Choose a saved ${osName} sign-in</option>${matches.map(p => `<option value="${esc(p.id)}">${esc(p.label)}</option>`).join("")}</select></label>` : `<p>No eligible local ${osName} sign-ins in the Library.</p>`}
    <div class="actions"><button class="btn" type="button" data-review-image-user ${gate(ready && !busy && matches.some(p => p.id === state.drafts.imageUserProfile))}>Review user creation</button>
    <button class="btn small btn-quiet" type="button" data-new-image-sign-in>Add guest sign-in</button></div>${result}</div>`;
}
function reviewImageUser() {
  const sheet = state.sheet, id = sheet.id;
  const profile = sheet.signIns.find(p => p.id === $("#imageUserProfile")?.value);
  if (!profile) return;
  const image = state.imageBuilds.find(v => v.vmid === id);
  showAction({ title:"Create a standard local user?", phrase:`CREATE USER ON IMAGE ${id}`, typed:true, danger:false,
    confirmLabel:"Create local user", body:`<p>Use <strong>${esc(profile.label)}</strong> on <strong>${esc(image.name)}</strong> (image ${id}). Future clones will include this account and its password.</p><p>If the username exists, LabOps leaves it alone. The management sign-in for this image stays separate.</p>`,
    submit:confirmation => api(`/image-builds/${id}/local-user`, { method:"POST", body:JSON.stringify({ profileId:profile.id, revision:profile.revision, confirmation }) }),
    successMessage:"Account preparation started. Activity will show the guest’s result." });
}
SHEETS.build = (sheet) => {
  const v = state.imageBuilds.find((b) => b.vmid === sheet.id);
  if (!v) return null;
  const p = buildProgress(v), profile = state.prepProfile, managed = profile === "managed", selected = state.templatePreparation[profile];
  const endpoint = state.labBench?.groups?.flatMap(group => group.options).find(option => option.id === "endpoint-provider");
  const prepStatus = p.prep ? (p.prep.state === "complete" ? p.prep.outcome : p.prep.state) : "";
  const creatingUser = state.tasks.some(t => t.vmid === v.vmid && t.operation === "image-local-user" && isActive(t));
  const prepare = v.templatePreparationAvailable
    ? `<div class="choice-row"><button class="choice${managed ? "" : " active"}" type="button" data-prep-profile="unmanaged" aria-pressed="${!managed}"><strong>Base image</strong><small>Generalized Windows with only the changes you pick.</small></button><button class="choice${managed ? " active" : ""}" type="button" data-prep-profile="managed" aria-pressed="${managed}"><strong>Protected endpoint</strong><small>Also installs the configured endpoint provider.</small></button></div>
      <details class="more"${selected.size ? " open" : ""}><summary>Changes to make before Sysprep (${selected.size} selected)</summary>${TEMPLATE_PREP_OPTIONS.filter(([id]) => managed || id !== "endpoint-provider").map(([id, name, detail]) => {
        const unavailable = id === "endpoint-provider" && !endpoint?.selectable;
        return `<label class="toggle${unavailable ? " off" : ""}"><span class="grow"><strong>${esc(name)}${PREP_HIGH_IMPACT.includes(id) ? ' <span class="tag-risk">weakens security</span>' : ""}</strong>${helpButton("prep-tip-" + id, "About " + name, detail)}${unavailable ? "<em>Needs a provider configured on the server</em>" : ""}</span><span class="switch"><input type="checkbox" data-template-option="${profile}:${id}" ${selected.has(id) ? "checked" : ""} ${unavailable ? "disabled" : ""}><i></i></span></label>`;
      }).join("")}</details>
      <div class="actions"><button class="btn" data-prepare-profile="${profile}" ${gate(!creatingUser)}>Review preparation</button></div>`
    : `<p class="hint">${state.management?.guestSetup?.source === "management" ? (canMutate() ? "Guided preparation is part of management, and the management you turned on earlier doesn’t include guest setup yet. Review management to include it." : "Guided preparation is part of management, which is off.") : "Guided preparation isn’t enabled for this image in the server’s configuration."} You can still prepare the guest yourself in its console, shut it down, and make the template.</p>`;
  return sheetHead(hex("build", "muted"), v.name, `Image build, VM ${v.vmid} on ${esc(v.node)}`) +
    `<div class="sheet-status"><span class="chip ${esc(v.status)}">${esc(v.status)}</span></div>${buildSteps(v)}${readOnlyHint()}
    ${targetSoftwareSection()}${imageAccountSection(v, sheet)}
    <div class="sheet-section"><h3>Prepare with Sysprep <small>optional, Windows</small></h3><p>LabOps applies the changes you choose, runs Sysprep to remove this machine’s identity, and shuts the guest down. This can’t be undone.</p>${p.prep ? `<p class="hint${p.prepStuck ? " warn" : ""}">Last preparation: ${esc(prepStatus)}${p.prepStuck ? ". The template can’t be made until this is resolved; see Activity." : ""}</p>` : ""}</div>
    <div class="sheet-section">${prepare}</div>
    <div class="sheet-section"><h3>Make template</h3><p>${v.status === "stopped" ? "Converts this stopped VM into a Proxmox template. After that it can’t be started; add it to the library to deploy from it." : "Shut the build VM down first. A running VM can’t be converted."}</p><div class="actions"><button class="btn btn-primary" data-finalize="${v.vmid}" data-preparation-task="${p.prepReady ? p.prep.id : ""}" ${gate(p.canFinalize)}>Make template</button></div></div>
    <div class="sheet-section"><dl class="facts">${credentialRow("image-builds", v.vmid, v.name)}</dl></div>`;
};
function prepareTemplateModal(profile) {
  const id = Number(state.sheet?.id), options = [...state.templatePreparation[profile]], managed = profile === "managed";
  if (!id) return notice("Open an image build first", "error");
  if (managed && !options.includes("endpoint-provider")) return notice("The protected endpoint profile needs “Install endpoint provider” switched on", "error");
  const build = state.imageBuilds.find(item => item.vmid === id), phrase = `SYSPREP GENERALIZE AND SHUT DOWN TEMPLATE ${id} AS ${profile.toUpperCase()}; IDENTITY CHANGES ARE IRREVERSIBLE; NO AUTOMATIC ROLLBACK`;
  showAction({
    title: `Prepare ${build.name} as ${managed ? "a protected endpoint" : "a base image"}`,
    phrase,
    danger: true,
    word: "prepare", kicker: `Image ${id}`, confirmLabel: "Prepare and shut down",
    body: `<p>Certificate-validated WinRM will apply ${options.length ? "only the listed changes" : "no optional changes"}, then launch built-in Sysprep generalization and shut down the guest. This is not a restart or a hidden power action.</p><p class="warning"><strong>Sysprep generalization has irreversible identity effects.</strong> It removes machine-specific Windows identity and prepares OOBE. LabOps has no automatic rollback for the guest changes, generalization, or shutdown.</p>${options.length ? `<ul class="review-list">${options.map(option => `<li>${esc(TEMPLATE_PREP_OPTIONS.find(item => item[0] === option)?.[1] || option)}</li>`).join("")}</ul>` : ""}<p>A clean exit from the runner is recorded separately from verified Windows outcomes. Making the template always needs its own confirmation after the guest is stopped.</p>`,
    submit: confirmation => api(`/image-builds/${id}/prepare`, { method: "POST", body: JSON.stringify({ profile, options, confirmation }) }),
    successMessage: "Preparation started. Follow it in Activity before making the template.",
  });
}

/* ---------- Actions ---------- */
function reconcileCloneModal(taskId, targetVmid) {
  showAction({
    title: `Check that VM ${targetVmid} was not created`,
    phrase: `RECONCILE CLONE ${targetVmid} ABSENT`,
    danger: false,
    confirmLabel: "Run the check",
    body: `<p>This does not create, delete, or modify a Proxmox guest. LabOps will clear the retry gate only if Proxmox proves there is no target VM configuration, target volume, or in-flight task. Missing permissions or unavailable evidence leave the task unresolved.</p>`,
    submit: (confirmation) => api(`/tasks/${taskId}/reconcile-absent`, { method: "POST", body: JSON.stringify({ confirmation }) }),
    successMessage: "Absence verified. The failed task remains in history and the target ID can be retried.",
  });
}
function labResourceModal(id, action) {
  const resource = state.labResources.resources.find(item => item.id === id);
  const phrase = `${action.toUpperCase()} LAB RESOURCE ${id.toUpperCase()}`;
  showAction({
    title: `${action === "start" ? "Start" : "Stop"} ${resource?.name || id}`,
    phrase,
    danger: false,
    confirmLabel: action === "start" ? "Start" : "Stop",
    body: `<p>The server will request the fixed <strong>${esc(action)}</strong> operation for registered resource <strong>${esc(resource?.name || id)}</strong>. No image, command, URL, or resource identifier comes from this request.</p>`,
    submit: confirmation => api(`/lab-resources/${id}/${action}`, { method: "POST", body: JSON.stringify({ confirmation }) }),
    successMessage: `${resource?.name || id} ${action} accepted by the configured provider. Refreshing status.`,
  });
}
function paintGuestProfiles(profiles) {
  state.guestProfiles = profiles;
  updateMarkup($("#guestProfileList"), profiles.length ? profiles.map(p => `<article class="library-row rowlink">${libTile(p.label, /win/i.test(p.platform) ? "win" : "lin")}
    <div class="library-copy"><span class="library-title">${rowLink(esc(p.label), `data-open-signin="${esc(p.id)}"`)}<span class="chip">${esc(/win/i.test(p.platform) ? "Windows" : /linux/i.test(p.platform) ? "Linux" : p.platform)}</span>${libPill("ok", "Saved")}</span><small>Stored encrypted on this server</small></div>${CHEVRON}</article>`).join("") :
    `<div class="lib-empty"><div><h3>No sign-ins saved yet</h3><p>Save the administrator account you use for Windows or Linux once, and LabOps can set up any machine with it.</p></div><div class="actions"><button type="button" class="btn btn-primary" data-new-signin>Add sign-in</button></div></div>`);
}
async function loadGuestProfiles() {
  const { profiles } = await api("/guest-sign-ins");
  paintGuestProfiles(profiles);
  return profiles;
}
function openGuestProfile(profile = null) {
  $("#profileForm").reset();
  state.editGuestProfile = profile;
  $("#profileTitle").textContent = profile ? "Replace sign-in" : "Add sign-in";
  $("#profileLabel").value = profile?.label || "";
  $("#profilePlatform").value = profile?.platform || "Windows";
  $("#profileDomainField").hidden = $("#profilePlatform").value !== "Windows";
  $("#profileHelp").textContent = profile ? "Applies to future selections. Existing VMs keep their saved sign-in." :
    "Saving a sign-in does not create a guest account.";
  $("#profileError").textContent = "";
  $("#profileDialog").showModal();
}
async function saveGuestProfile(event) {
  event.preventDefault();
  if (event.submitter?.value === "cancel") return $("#profileDialog").close();
  const profile = state.editGuestProfile;
  $("#saveGuestProfile").disabled = true;
  try {
    const data = { label:$("#profileLabel").value, platform:$("#profilePlatform").value,
      revision:profile?.revision, credential:{ username:$("#profileUsername").value, password:$("#profilePassword").value,
        domain:$("#profilePlatform").value === "Windows" ? $("#profileDomain").value : "" } };
    const { profiles } = await api(profile ? "/guest-sign-ins/" + profile.id : "/guest-sign-ins", {
      method:profile ? "PUT" : "POST", body:JSON.stringify(data),
    });
    $("#profilePassword").value = "";
    paintGuestProfiles(profiles);
    $("#profileDialog").close();
    if (state.sheet?.type === "build") loadImageAccountSetup(state.sheet);
    notice("Sign-in saved.");
  } catch (error) { $("#profileError").textContent = error.message; }
  finally { $("#saveGuestProfile").disabled = false; }
}
function removeGuestProfile(id) {
  const profile = state.guestProfiles.find(p => p.id === id);
  if (!profile) return;
  showAction({ title:`Remove ${profile.label}?`, phrase:`REMOVE ${profile.label}`, confirmLabel:"Remove sign-in", danger:true,
    body:"<p>This removes the saved Library sign-in. Copies already assigned to machines and the accounts inside them remain available.</p>",
    submit:async confirmation => {
      const { profiles } = await api("/guest-sign-ins/" + id, { method:"DELETE", body:JSON.stringify({ revision:profile.revision, confirmation }) });
      paintGuestProfiles(profiles);
    }, successMessage:"Sign-in removed." });
}
function syncGuestCredentialSource() {
  const saved = Boolean($("#credentialSource").value);
  $("#credentialManual").hidden = saved;
  $("#credentialManual").disabled = saved;
  if (saved) clearGuestCredentialForm();
}
function clearGuestCredentialForm() {
  $("#credentialUsername").value = "";
  $("#credentialDomain").value = "";
  $("#credentialPassword").value = "";
}
async function openCredentialDialog(kind, id, label) {
  $("#credentialKind").value = kind;
  $("#credentialId").value = String(id);
  $("#credentialTarget").textContent = `${label} · ${kind === "vms" ? "VM" : kind === "templates" ? "Template" : "Image build"} ${id}`;
  clearGuestCredentialForm();
  $("#credentialError").textContent = "";
  const select = $("#credentialSource");
  select.innerHTML = '<option value="">Enter a sign-in for this target</option>';
  $("#credentialSourceField").hidden = true;
  syncGuestCredentialSource();
  const dialogRequest = Symbol();
  state.credentialDialogRequest = dialogRequest;
  state.credentialReviewRevision = null;
  $("#saveCredentialBtn").disabled = true;
  loadGuestProfiles().then(profiles => {
    if (state.credentialDialogRequest !== dialogRequest || !$("#credentialDialog").open) return;
    for (const p of profiles) select.add(new Option(`${p.label} · ${p.platform}`, p.id));
    $("#credentialSourceField").hidden = !profiles.length;
  }).catch(error => {
    if (state.credentialDialogRequest === dialogRequest) $("#credentialError").textContent = `Saved Library sign-ins unavailable. ${error.message}`;
  });
  $("#credentialState").textContent = "Checking status…";
  $("#credentialDialog").showModal();
  // Focus goes to the first field at once. Nothing but the status line changes when the check
  // returns, so typing that has already started is never disturbed.
  $("#credentialUsername").focus();
  try {
    const status = await api(`/guest-credentials/${kind}/${id}`);
    if (state.credentialDialogRequest !== dialogRequest) return;
    state.credentialReviewRevision = status.reviewRevision;
    const unidentified = kind === "vms" && status.machineIdentified === false;
    $("#credentialState").textContent = unidentified ? "LabOps could not confirm this VM’s machine identity. Check its Proxmox configuration, then reopen this form."
      : status.state === "saved" ? "Saved · enter all fields to replace" : "Not configured";
    $("#saveCredentialBtn").disabled = unidentified;
  } catch (error) { if (state.credentialDialogRequest === dialogRequest) { $("#credentialState").textContent = "Unavailable"; $("#credentialError").textContent = error.message; } }
}
async function saveGuestCredential(event) {
  event.preventDefault();
  if (event.submitter?.value === "cancel") return $("#credentialDialog").close();
  const kind = $("#credentialKind").value, id = Number($("#credentialId").value), button = $("#saveCredentialBtn");
  if (button.disabled) return;
  const editor = state.credentialDialogRequest;
  $("#credentialError").textContent = "";
  button.disabled = true;
  try {
    const selected = $("#credentialSource").value;
    const credential = selected ? { profileId:selected } : {
      username:$("#credentialUsername").value, domain:$("#credentialDomain").value, password:$("#credentialPassword").value,
    };
    if (state.credentialReviewRevision) credential.reviewRevision = state.credentialReviewRevision;
    const status = await api(`/guest-credentials/${kind}/${id}`, { method:"PUT", body:JSON.stringify(credential) });
    if (state.credentialDialogRequest !== editor) return;
    clearGuestCredentialForm();
    $("#credentialDialog").close();
    state.credentials[`${kind}:${id}`] = status.state === "saved" ? "saved" : "none";
    paintCredential(kind, id);
    if (kind === "image-builds" && state.sheet?.type === "build" && state.sheet.id === id) loadImageAccountSetup(state.sheet);
    if (kind === "vms" && state.sheet?.type === "instance" && state.sheet.id === id) { state.labBenchFor = null; delete state.sheet.accounts; delete state.guestSetup[id]; if (state.sheet.tab === "guest") renderSheet(); }
    notice(status.state === "saved" ? "Guest sign-in saved. LabOps hasn’t tried it yet." : "Credential status updated.");
  } catch (error) {
    if (state.credentialDialogRequest !== editor) return;
    $("#credentialPassword").value = "";
    $("#credentialError").textContent = error.message;
    button.disabled = error.status === 409 && Boolean(state.credentialReviewRevision);
  }
}
function confirmWord(input, word, error) {
  if (input.value.trim().toLowerCase() === word) return true;
  error.textContent = `Type ${word} to confirm.`;
  input.focus();
  return false;
}
function confirmGuestOs(id, os) {
  const image = state.sheet?.type === "build" && state.sheet.id === id;
  const label = os === "linux" ? "Linux" : "Windows";
  const how = os === "linux" ? "SSH" : "WinRM";
  const name = vmById(id)?.name || state.imageBuilds?.find((b) => b.vmid === id)?.name || `VM ${id}`;
  showAction({
    title: `Treat ${name} as ${label}?`,
    phrase: `USE ${label.toUpperCase()} ON VM ${id}`,
    typed: false,
    danger: false,
    confirmLabel: `Use ${label}`,
    refresh: false,
    body: `<p>LabOps will reach <strong>${esc(name)}</strong> (VM ${id}) as <strong>${label}</strong>, over ${how}.</p>`,
    submit: async () => {
      const result = await api(`/${image ? "image-builds" : "vms"}/${id}/guest-setup/os`, { method: "PUT", body: JSON.stringify({ os }) });
      if (image) {
        if (state.sheet?.type === "build" && state.sheet.id === id) state.sheet.userSetup = result;
      } else {
        state.guestSetup[id] = result;
        if (state.sheet?.type === "instance" && state.sheet.id === id) {
          delete state.sheet.guestSetupRequest;
          delete state.sheet.accounts;
          state.labBenchFor = null;
        }
      }
      renderSheet();
      return result;
    },
    successMessage: `LabOps will reach this guest as ${label}, over ${how}.`,
  });
}
function showAction({
  title,
  kicker = "",
  phrase,
  body,
  submit,
  danger = true,
  typed = danger,
  word = phrase.split(" ", 1)[0].toLowerCase(),
  confirmLabel = "Confirm",
  successMessage = "Started. Follow it in Activity.",
  working = "Working…",
  refresh = true,
}) {
  $("#actionTitle").textContent = title;
  $("#actionKicker").textContent = kicker;
  $("#confirmPhrase").textContent = typed ? word : "";
  $("#actionBody").innerHTML = body;
  $("#confirmation").value = "";
  $("#confirmation").required = typed;
  $("#confirmBox").classList.toggle("hidden", !typed);
  $("#actionError").textContent = "";
  $("#actionProgress").classList.add("hidden");
  $("#confirmAction").className = danger ? "btn btn-danger" : "btn btn-primary";
  $("#confirmAction").textContent = confirmLabel;
  $("#actionDialog").showModal();
  $("#actionForm").onsubmit = async (e) => {
    e.preventDefault();
    if (e.submitter?.value === "cancel") return $("#actionDialog").close();
    if (typed && !confirmWord($("#confirmation"), word, $("#actionError"))) return;
    $("#confirmAction").disabled = true;
    // One request does the whole job, so there are no real stages to report: show that it is
    // running and for how long, not a percentage LabOps would have to invent.
    const began = Date.now(), tick = () => ($("#actionProgressTime").textContent = `${Math.round((Date.now() - began) / 1000)} s`);
    $("#actionError").textContent = "";
    $("#actionProgressText").textContent = working;
    tick();
    $("#actionProgress").classList.remove("hidden");
    const timer = setInterval(tick, 1000);
    try {
      // The API checks the full action and target captured when this review opened.
      await submit(phrase);
      // Refresh first so the page already reflects the change when the dialog closes,
      // unless the submit handler already applied the result (refresh: false).
      if (refresh) await loadAll();
      $("#actionDialog").close();
      notice(typeof successMessage === "function" ? successMessage() : successMessage);
    } catch (error) {
      $("#actionError").textContent = error.message;
    } finally {
      clearInterval(timer);
      $("#actionProgress").classList.add("hidden");
      $("#confirmAction").disabled = false;
    }
  };
}
async function openConsole(id) {
  const popup = window.open("about:blank", `labops-console-${id}`);
  if (!popup) return desktopMessage(id, "Allow pop-ups for this site to open the console.", null, true);
  const targetRevision = state.role === "operator" ? vmById(id)?.targetRevision : state.consoles?.targets[id]?.targetRevision;
  try {
    const { session } = await api(`/vms/${id}/console-sessions`, { method: "POST", body: JSON.stringify({ confirmation: `OPEN CONSOLE ${id}`, targetRevision }) });
    popup.location = session.url;
    desktopMessage(id, `Temporary desktop access issued. ${session.protocol === "rdp" ? "Windows connection" : "Desktop connection"} unconfirmed.`);
  } catch (error) {
    popup.close();
    const action = error.message.includes("Console cleanup") ? "cleanup" :
      error.status >= 500 || error.message.includes("access expired") ? "open" : "review";
    desktopMessage(id, error.message, action, true);
  }
}
function resetModal(id) {
  const snap = state.config.resetSnapshot;
  showAction({
    title: `Reset ${nameOf(id)} to its baseline`,
    phrase: `RESET ${id} TO ${snap}`,
    kicker: `VM ${id}`, confirmLabel: "Reset instance",
    body: `<p class="warning">This rolls the VM back to the server-configured <strong>${esc(snap)}</strong> snapshot and discards newer guest state.</p>`,
    submit: async confirmation => {
      await verifyVmAction([id], "reset");
      return api(`/vms/${id}/reset`, { method: "POST", body: JSON.stringify({ confirmation }) });
    },
  });
}
function deleteModal(ids) {
  const selected = [...ids].sort((a, b) => a - b),
    bulk = selected.length > 1,
    phrase = bulk ? `DELETE VMS ${selected.join(",")}` : `DELETE VM ${selected[0]}`;
  let message = "Deletion started. Check each outcome in Activity before retrying any of them.";
  showAction({
    title: bulk ? `Delete ${selected.length} instances` : `Delete ${nameOf(selected[0])}`,
    phrase,
    kicker: bulk ? "" : `VM ${selected[0]}`, confirmLabel: bulk ? "Delete instances" : "Delete instance",
    body: `<p class="warning">${bulk ? `<strong>${selected.map(id => `${esc(nameOf(id))} (VM ${id})`).join(", ")}</strong> and their disks` : "This VM and its disks"} are removed for good. The sources they were made from stay in the library.</p><p>Only stopped, explicitly deletion-allowlisted QEMU VMs are accepted. Templates and image builds are excluded. Bulk deletion preflights every selected VM before dispatch; inspect every returned task and reconcile uncertain outcomes before retrying.</p>`,
    submit: async (confirmation) => {
      await verifyVmAction(selected, "delete");
      if (!bulk) return api(`/vms/${selected[0]}`, { method: "DELETE", body: JSON.stringify({ confirmation }) });
      const { batch } = await api("/vms/teardown", { method: "POST", body: JSON.stringify({ vmids: selected, confirmation }) });
      const ids = rows => rows.map(item => item.vmid).join(", ");
      message = [`${batch.accepted.length} deletion requests accepted.`,
        batch.uncertain.length && `Check Activity for uncertain VM IDs: ${ids(batch.uncertain)}.`,
        batch.skipped?.length && `Skipped VM IDs: ${ids(batch.skipped)}.`].filter(Boolean).join(" ");
    },
    successMessage: () => message,
  });
}
function finalizeModal(id, preparationTaskId = null) {
  showAction({
    title: `Make a template from ${nameOf(id)}`,
    phrase: `FINALIZE TEMPLATE ${id}`,
    kicker: `Image ${id}`, confirmLabel: "Make template",
    body: `<p class="warning">Confirm only after reviewing preparation progress and verifying the guest is stopped. Proxmox will convert it to a template, and it can’t be started as a VM again.</p>${preparationTaskId ? `<p>Preparation task <code>${esc(preparationTaskId)}</code> will be bound to this finalization request. An ambiguous or superseded task is refused.</p>` : "<p>No guided preparation was run for this build, so LabOps takes the guest as you prepared it.</p>"}`,
    submit: (confirmation) => api(`/image-builds/${id}/finalize`, { method: "POST", body: JSON.stringify({ confirmation, ...(preparationTaskId ? { preparationTaskId } : {}) }) }),
    successMessage: "Making the template. When it finishes, add it to the library from the Templates tab.",
  });
}
async function verifyVmAction(ids, action) {
  try {
    await readInventory(true);
  } catch {
    throw new Error("Couldn’t verify the current inventory. Retry the inventory read before continuing.");
  } finally {
    renderInventoryViews();
  }
  for (const id of ids) {
    if (!vmById(id)) throw new Error(`VM ${id} is no longer in the current inventory.`);
    assertVmAction(id, action);
  }
}
async function power(id, action) {
  await verifyVmAction([id], action);
  await api(`/vms/${id}/actions`, { method: "POST", body: JSON.stringify({ action, confirmation: `${action.toUpperCase()} ${id}` }) });
}
function powerModal(id, action) {
  const name = nameOf(id);
  if (action === "start")
    return power(id, action).then(() => { notice(`Starting ${name}.`); return loadAll(); }).catch((error) => notice(error.message, "error"));
  const copy = {
    shutdown: ["Shut down", `Asks the guest OS to shut down cleanly. Anyone connected to ${esc(name)} is disconnected.`],
    reboot: ["Restart", `Restarts ${esc(name)}. Anyone connected is disconnected and unsaved work in the guest may be lost.`],
    stop: ["Force stop", "Cuts power immediately, like pulling the plug. Use this only when a normal shutdown doesn’t work; unsaved data in the guest can be lost."],
  }[action];
  showAction({
    title: `${copy[0]} ${name}?`,
    phrase: `${action.toUpperCase()} ${id}`,
    danger: action === "stop",
    typed: false,
    confirmLabel: copy[0],
    body: `<p class="${action === "stop" ? "warning" : ""}">${copy[1]}</p>`,
    submit: () => power(id, action),
    successMessage: `${BUSY[action]} ${name}.`,
  });
}
function rollbackModal(id, name) {
  showAction({
    title: `Roll ${nameOf(id)} back to “${name}”`,
    phrase: `ROLLBACK ${id} ${name}`,
    kicker: `VM ${id}`, confirmLabel: "Roll back",
    body: `<p class="warning">This restores <strong>${esc(name)}</strong> and discards newer VM state. The VM may be unavailable during rollback.</p>`,
    submit: async confirmation => {
      await verifyVmAction([id], "rollback");
      return api(`/vms/${id}/snapshots/${encodeURIComponent(name)}/rollback`, {
        method: "POST",
        body: JSON.stringify({ confirmation }),
      });
    },
  });
}

/* ---------- Polling and navigation ---------- */
const taskSignature = () => state.tasks.map((t) => `${t.id}:${t.state}:${t.outcome}`).join();
function startPolling() {
  clearInterval(state.poll);
  const generation = state.workspaceLoad;
  let busy = false, lastTemplateAttempt = Date.now();
  state.poll = setInterval(async () => {
    if (busy || document.hidden || !state.csrf) return;
    busy = true;
    try {
      const due = state.view === "lab" && Date.now() - lastInventoryAttempt >= INVENTORY_INTERVAL;
      const [tasks, library] = await Promise.allSettled([api("/tasks"), api("/library"), due && readInventory()]);
      if (generation !== state.workspaceLoad) return;
      if (tasks.status === "fulfilled") state.tasks = tasks.value.tasks || [];
      if (library.status === "fulfilled") state.library = library.value;
      const running = state.tasks.some(isActive), taskSig = taskSignature();
      const taskChanged = running || taskSig !== state.taskSig;
      const templatesDue = state.view === "library" && state.libTab === "templates" && Date.now() - lastTemplateAttempt >= INVENTORY_INTERVAL;
      if (taskChanged || templatesDue) {
        // A task may have started and finished between ticks.
        lastTemplateAttempt = Date.now();
        // Media downloads change what's on storage, so the Installer media list follows them.
        const mediaChanged = taskChanged && state.tasks.some((t) => ["media-download", "media-delete", "disk-image-import"].includes(t.operation));
        const [builds, templates, , media] = await Promise.allSettled([taskChanged && api("/image-builds"), api("/templates"), taskChanged && !due && readInventory(), mediaChanged && api("/storage")]);
        if (generation !== state.workspaceLoad) return;
        if (mediaChanged && media.status === "fulfilled" && media.value) state.storage = media.value;
        if (taskChanged && builds.status === "fulfilled") state.imageBuilds = builds.value.builds || [];
        if (templates.status === "fulfilled") state.templates = templates.value.templates || [];
        if (taskChanged && !running) state.snapshots = {};
        if (taskSig !== state.taskSig && state.tasks.some(t => t.operation === "sophos-install")) loadProtection(true);
      }
      state.taskSig = taskSig;
      renderInventoryViews();
      renderActivity();
    } finally {
      busy = false;
    }
  }, 2000);
}
function closeAccountMenu() {
  $("#navMenu").hidden = true;
  $("#navBtn").setAttribute("aria-expanded", "false");
}
function loadLibrarySignins() {
  loadGuestProfiles().catch(error => { updateMarkup($("#guestProfileList"), empty("Couldn’t load sign-ins", error.message)); });
}
function instancePath(sheet) {
  return `lab/vm/${sheet.id}/${sheet.tab || "overview"}${sheet.fromSoftware ? "/software" : ""}`;
}
function currentPath() {
  return location.hash.replace(/^#\/?/, "") || "lab";
}
// Only these action identifiers may be persisted in a browser history entry.
const focusScopes = ["sheet", "labOverview", "vms", "attention"];
const focusAttributes = ["data-proxmox-settings", "data-vm-permissions", "data-manage-guest", "data-sheet-tab", "data-open-instance", "data-open-task", "data-software-activity", "data-task-software"];
function rememberRouteFocus() {
  const active = document.activeElement, attr = focusAttributes.find(a => active?.hasAttribute(a));
  if (!attr) return;
  const value = active.getAttribute(attr);
  const scope = active.closest(focusScopes.map(id => "#" + id).join(","));
  const siblings = $$(`[${attr}="${CSS.escape(value)}"]`, scope || document);
  history.replaceState({ ...history.state, focus:{attr, value, scope:scope?.id, index:siblings.indexOf(active)} }, "");
}
function openDestination(target) {
  if (target.type === "instance") {
    if ((target.tab === "permissions" && state.config.syntheticData) || (target.tab === "protection" && !showProtectionTab())) {
      target.tab = "overview";
      history.replaceState(history.state, "", "#/" + instancePath(target));
    }
    const previous = state.sheet;
    if (previous?.type === "instance" && previous.id === target.id) {
      if (previous.tab !== target.tab) {
        if (["guest", "protection"].includes(target.tab)) { delete previous.guestSetupRequest; delete state.guestSetup[target.id]; }
        delete previous.accounts;
        delete previous.fusion;
        state.drafts = Object.fromEntries(Object.entries(state.drafts).filter(([key]) => key === "snapshotName" || key === "snapshotDescription"));
      }
      Object.assign(previous, target);
      renderSheet(true);
    } else {
      openSheet(target);
    }
    if (!target.fromSoftware || target.tab !== "guest") $("#sheet [role=tab][aria-selected=true]")?.focus({preventScroll:true});
  } else if (target.type === "build") {
    if (state.imageBuilds.some(b => b.vmid === target.id)) openSheet(target);
    else notice("This image build is unavailable in the current inventory.", "error");
  } else if (target.type === "task") {
    focusActivityTask(target.id);
  } else if (target.type === "catalog") {
    // Back from a machine's Software tab: reopen Chrome's panel with that machine already chosen.
    openSheet({ type:"software", pkg:"chrome" });
    const picker = $("#softwareTarget");
    if (picker && Array.from(picker.options).some(option => option.value === target.value)) picker.value = target.value;
    picker?.focus();
  }
}
function finishNavigation() {
  if (!state.config || !state.inventory) return;
  const target = state.pendingDestination;
  state.pendingDestination = null;
  if (target) openDestination(target);
  const saved = state.pendingRouteFocus;
  state.pendingRouteFocus = null;
  if (saved && focusAttributes.includes(saved.attr)) {
    const scope = focusScopes.includes(saved.scope) ? document.getElementById(saved.scope) : document;
    const controls = $$(`[${saved.attr}="${CSS.escape(saved.value)}"]`, scope);
    const visible = el => el && !el.closest("[inert]") && el.getClientRects().length;
    (visible(controls[saved.index]) ? controls[saved.index] : controls.find(visible))?.focus({preventScroll:true});
  }
}
function go(route, push = true, keepScroll = false) {
  const previousPath = currentPath();
  if (push) rememberRouteFocus();
  const vmRoute = /^lab\/vm\/([1-9]\d{0,8})(?:\/(overview|permissions|snapshots|guest|protection))?(\/software)?$/.exec(route);
  const systemReport = /^system\/proxmox\/permissions\/([1-9]\d{0,8})$/.exec(route);
  const catalogRoute = /^library\/software\/(vm|image)\/([1-9]\d{0,8})$/.exec(route);
  const buildRoute = /^library\/builds\/([1-9]\d{0,8})\/software$/.exec(route);
  const taskRoute = /^activity\/task\/([^/]{1,400})$/.exec(route);
  let target = null;
  let [view, section] = route.split("/");
  // Library addresses from before 0.9.0 keep working: old tab names land on their new section,
  // and Lab services (now Attack tools) open on the Lab page.
  let attackTools = false;
  if (view === "library" && section === "apps") { view = "lab"; section = undefined; attackTools = true; }
  if (view === "library" && LIBRARY_ALIASES[section]) section = LIBRARY_ALIASES[section];
  if (!VIEWS.includes(view) || (state.role === "operator" && !["lab","activity"].includes(view))) view = "lab";
  if (state.setupConnect) { view = "system"; section = "proxmox"; }
  if (state.setupSophos) { view = "system"; section = "sophos"; }

  let path = view;
  if (view === "lab" && vmRoute && state.role !== "operator") {
    target = {type:"instance", id:Number(vmRoute[1]), tab:vmRoute[2] || "overview", fromSoftware:Boolean(vmRoute[3])};
    target.focusSoftware = target.fromSoftware && target.tab === "guest";
    path = instancePath(target);
  }
  if (view === "activity" && taskRoute) {
    try {
      target = {type:"task", id:decodeURIComponent(taskRoute[1])};
      path = "activity/task/" + encodeURIComponent(target.id);
    } catch { /* Malformed task link. Show the Activity list. */ }
  }
  if (state.sheet && !(target?.type === "instance" && state.sheet.type === "instance" && state.sheet.id === target.id)) closeSheet();
  if (view === "system") {
    const tabs = $$("[data-system-tab]");
    state.systemTab = tabs.some(tab => tab.dataset.systemTab === section) ? section : "overview";
    for (const tab of tabs) {
      const selected = tab.dataset.systemTab === state.systemTab;
      tab.classList.toggle("active", selected);
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
      document.getElementById(tab.getAttribute("aria-controls")).hidden = !selected;
    }
    if (state.systemTab !== "overview") path += "/" + state.systemTab;
    if (systemReport && !state.setupConnect) {
      state.permissionVmid = Number(systemReport[1]);
      path = route;
      renderVmPermissions();
    }
    $("#permissionsSection").open = Boolean(systemReport && !state.setupConnect);
    if (state.systemTab === "people") loadPeople();
  } else if (view === "library") {
    state.libTab = $$("[data-lib-tab]").some(tab => tab.dataset.libTab === section) ? section : "templates";
    if (state.libTab !== "templates") path += "/" + state.libTab;
    if (catalogRoute) { path = route; target = {type:"catalog", value:catalogRoute[1] + ":" + catalogRoute[2]}; }
    if (buildRoute) { path = route; target = {type:"build", id:Number(buildRoute[1]), fromSoftware:true, focusSoftware:true}; }
    renderLibrary();
    if (state.libTab === "signins" && state.csrf) loadLibrarySignins();
  }
  state.view = view;
  // Organization lives on System → Sophos Fusion. Route changes don't go through render(), so load it here;
  // otherwise the card stayed hidden until a full reload.
  if (view === "system" && state.systemTab === "sophos") window.fusionOrganization?.load();
  if (attackTools) requestAnimationFrame(() => $("#labApps")?.scrollIntoView({ block: "start" }));
  if (view === "simulations") {
    const simSections = ["live", "customize", "endpoint", "xdr", "itdr", "ai-defense", "firewall", "email", "ndr", "chains", "setup"];
    const simSection = simSections.includes(section) ? section : "demo"; // Demo data is the landing page
    if (simSection !== "demo") path += "/" + simSection;
    simulationUI.setSection?.(simSection);
    if (simSection === "setup") markSimSetupSeen();
  }
  if (view === "simulations" && state.csrf && state.role === "owner") simulationUI.open();
  if (view !== "simulations") simulationUI.leave();
  if (view === "activity" && state.csrf && state.role === "owner") loadConsoleCleanup();
  const label = view[0].toUpperCase() + view.slice(1);
  $("#currentPlace").textContent = label;
  $$(".nav-link").forEach((item) => { const on = item.dataset.view === view; item.classList.toggle("active", on); on ? item.setAttribute("aria-current", "page") : item.removeAttribute("aria-current"); });
  $$(".view").forEach((item) => item.classList.toggle("active", item.id === view));
  closeAccountMenu();
  document.title = `LabOps — ${label}`;
  if (location.hash !== `#/${path}`) {
    if (push) history.pushState({from:previousPath}, "", "#/" + path);
    else history.replaceState(history.state, "", "#/" + path);
  }
  $("#taskRouteStatus").textContent = "";
  const back = $("#activityReturn"), from = history.state?.from;
  back.hidden = !taskRoute || view !== "activity" || !from;
  back.textContent = from?.startsWith("lab/vm/") ? "Return to VM" : from?.startsWith("library/") ? "Return to Library" : "Return to Lab";
  if (!keepScroll) window.scrollTo(0, 0);
  if (!push && path === "lab" && state.role !== "operator") {
    const filter = history.state?.labFilter;
    state.labFilter = ["running", "stopped"].includes(filter) ? filter : "all";
    if (state.config) renderVms();
  }
  state.pendingRouteFocus = push ? null : history.state?.focus;
  state.pendingDestination = target;
  finishNavigation();
}

// Keep the tab strip directly below the header, including at larger text sizes.
const systemHeaderSize = new ResizeObserver(entries => {
  for (const { target } of entries) {
    const height = target.getBoundingClientRect().height;
    if (height) $("#system").style.setProperty(target.matches(".top") ? "--workspace-header-height" : "--system-tabs-height", height + "px");
  }
});
systemHeaderSize.observe($(".top"));
systemHeaderSize.observe($(".system-index"));
document.addEventListener("change", (event) => {
  const sel = event.target.closest("#updateChannel");
  if (!sel) return;
  api("/updates/channel", { method: "POST", body: JSON.stringify({ channel: sel.value }) })
    .then(() => loadUpdates(true))
    .catch(e => notice(e.message, "error"));
});
document.addEventListener("click", (event) => {
  const hit = (attr) => event.target.closest(`[${attr}]`);
  let el;
  if ((el = hit("data-whats-new"))) { openWhatsNew(el.dataset.whatsNew); return; }
  if ((el = hit("data-update"))) {
    const act = el.dataset.update;
    if (act === "check") { loadUpdates(true); return; }
    if (act === "upgrade") {
      const target = el.dataset.target;
      if (!confirm(`Upgrade LabOps to v${target}? The current version is tagged for rollback and will be restored automatically if the new version fails its health check.`)) return;
      el.disabled = true;
      api("/updates/upgrade", { method: "POST", body: JSON.stringify({ targetVersion: target }) })
        .then(() => { notice("Upgrade requested. The updater is applying it in the background."); return loadUpdates(); })
        .catch(e => { notice(e.message, "error"); el.disabled = false; });
      return;
    }
    if (act === "rollback") {
      if (!confirm("Roll back to the previously running LabOps image?")) return;
      el.disabled = true;
      api("/updates/rollback", { method: "POST", body: JSON.stringify({}) })
        .then(() => { notice("Rollback requested."); return loadUpdates(); })
        .catch(e => { notice(e.message, "error"); el.disabled = false; });
      return;
    }
  }
  if (!$("#navWrap").contains(event.target)) closeAccountMenu();
  if ((el = hit("data-task-software"))) {
    const route = chromeSoftwareRoute(state.tasks.find(t => t.id === el.dataset.taskSoftware));
    if (route) go(route);
    return;
  }
  if (hit("data-return-software")) {
    if (softwareFromActivity()) return history.back();
    const sheet = state.sheet, kind = sheet.type === "instance" ? "vm" : "image";
    const path = `library/software/${kind}/${sheet.id}`;
    return history.state?.from === path ? history.back() : go(path);
  }
  if ((el = hit("data-vm-permissions"))) {
    const id = Number(el.dataset.vmPermissions);
    return go(instancePath({id, tab:"permissions", fromSoftware:state.sheet?.id === id && state.sheet.fromSoftware}));
  }
  if ((el = hit("data-review-permissions")) && vmById(Number(el.dataset.reviewPermissions))) {
    return go(instancePath({id:Number(el.dataset.reviewPermissions), tab:"permissions"}));
  }
  if ((el = hit("data-proxmox-settings") || hit("data-review-permissions"))) {
    go("system/proxmox/permissions/" + (el.dataset.proxmoxSettings || el.dataset.reviewPermissions));
    $("#permissionsTitle").focus({preventScroll:true});
    $("#permissionsTitle").scrollIntoView({block:"start"});
    return;
  }
  if ((el = hit("data-system-tab"))) return go("system/" + el.dataset.systemTab);
  if (hit("data-dismiss-checklist")) return saveOnboarding({ checklistDismissed: true });
  if ((el = hit("data-goto")) && el.dataset.goto === "activity") { closeSheet(); return go("activity"); }
  if ((el = hit("data-goto")) && el.dataset.goto === "simulations") return go("simulations");
  if (hit("data-goto")) {
    closeSheet();
    go("system/proxmox");
    const target = $("#proxmoxEndpoint").getClientRects().length ? $("#proxmoxEndpoint") : $("#changeConnectionBtn").getClientRects().length ? $("#changeConnectionBtn") : $("#settingsTitle");
    target.focus({ preventScroll:true });
    return;
  }
  if ((el = hit("data-confirm-certificate"))) return confirmCertificate(el);
  if ((el = hit("data-view"))) {
    go(el.dataset.view === "library" ? "library/" + state.libTab : el.dataset.view);
    return void $("#main").focus({ preventScroll: true });
  }
  if ((el = hit("data-close-sheet"))) return dismissSheet();
  if ((el = hit("data-fix-permissions"))) return openProxmoxAdmin("repair");
  if ((el = hit("data-admin-certificate"))) { state.proxmoxAdmin.fingerprint = el.dataset.adminCertificate; return void $("#proxmoxAdminForm").requestSubmit($("#proxmoxAdminSubmit")); }
  if (hit("data-open-management")) return openSheet({ type: "management", editing: canMutate() && !guestSetupIncluded() });
  if ((el = hit("data-verify-windows"))) {
    const id = Number(el.dataset.verifyWindows), setup = state.guestSetup[id];
    if (!setup?.reviewToken || el.disabled) return;
    el.disabled = true; el.textContent = "Verifying…";
    return guestSetupAction(id, "/verify", {method:"POST", body:JSON.stringify({reviewToken:setup.reviewToken})});
  }
  if ((el = hit("data-winrm-status"))) return guestSetupAction(Number(el.dataset.winrmStatus), "/winrm-status", {method:"POST"});
  if ((el = hit("data-guest-check"))) {
    const id = Number(el.dataset.guestCheck);
    const inspect = state.sheet?.type === "instance" && state.guestSetup[id]?.os?.value === "windows";
    el.disabled = true; el.textContent = "Checking…";
    if (inspect) return guestSetupAction(id, "/certificate", {method:"POST"});
    return guestSetupAction(id, "/check", {method:"POST"}, r => {
      const platform = r.os?.value === "linux" ? "Linux" : "Windows";
      if (r.lastCheck?.signIn?.state === "accepted") return `${platform} accepted the saved sign-in.`;
      if (r.lastCheck?.signIn?.state === "rejected") return `${platform} rejected the saved sign-in.`;
      return r.lastCheck?.connection?.state === "failed" ? "LabOps could not reach the management endpoint." : "Connection check finished. Review the endpoint details.";
    });
  }
  if ((el = hit("data-guest-trust"))) return guestSetupAction(Number(el.dataset.vmid), "/certificate", { method: "PUT", body: JSON.stringify({ fingerprint: el.dataset.guestTrust, reviewToken: state.sheet?.type === "instance" ? state.guestSetup[Number(el.dataset.vmid)]?.reviewToken : undefined }) }, () => "Endpoint identity confirmed. The saved sign-in can now be verified.");
  if ((el = hit("data-guest-forget"))) return guestSetupAction(Number(el.dataset.guestForget), "/certificate", { method: "DELETE" }, () => "Certificate forgotten. LabOps won’t sign in to this guest until one is confirmed again.");
  if ((el = hit("data-guest-winrm"))) return turnOnWinrmModal(Number(el.dataset.guestWinrm));
  if ((el = hit("data-guest-os"))) return confirmGuestOs(Number(el.dataset.vmid), el.dataset.guestOs);
  if ((el = hit("data-guest-address"))) return guestSetupAction(Number(el.dataset.vmid), "/address", { method: "PUT", body: JSON.stringify({ address: el.dataset.guestAddress }) }, (r) => `LabOps will use ${r.address.value} for this guest.`);
  if (hit("data-sophos-connect")) return openSophosDialog();
  if (hit("data-sophos-disconnect")) return disconnectSophos();
  if (hit("data-sophos-installers-refresh")) return state.sophosInstallers && loadSophosInstallers(true);
  if (hit("data-sophos-catalog")) {
    closeSheet(); go("library/software");
    const title = $("#sophosInstallersTitle") || $("#customInstallersTitle");
    title.scrollIntoView({ block: "start" }); title.focus({ preventScroll: true });
    return;
  }
  if ((el = hit("data-sophos-retry-check"))) return checkSophosRetry(Number(el.dataset.sophosRetryCheck));
  if ((el = hit("data-fusion-action"))) {
    if (el.matches?.("input[type=checkbox]")) event.preventDefault();
    return reviewFusionAction(el);
  }
  if (hit("data-protection-refresh")) {
    if (state.sheet?.fusion) refreshFusionControls();
    return loadProtection(true);
  }
  if ((el = hit("data-sophos-inspect"))) return inspectInstallation(Number(el.dataset.sophosInspect));
  if ((el = hit("data-sophos-register"))) return reviewRegistration(Number(el.dataset.sophosRegister));
  if ((el = hit("data-sophos-install"))) return installSophosModal(Number(el.dataset.sophosInstall));
  if (hit("data-software-reload")) return loadAll();
  if (hit("data-software-retry")) return loadSoftwareCatalog().then(() => { renderSoftwareCatalog(); refreshSheet(); });
  if (hit("data-retry-guest-options") && state.sheet?.type === "instance") { delete state.sheet.optionsError; return renderSheet(); }
  if (hit("data-software-refresh-guest") && state.sheet?.type === "instance") return loadGuestSetup(state.sheet.id);
  if ((el = hit("data-check-account-task"))) return checkAccountTask(el.dataset.checkAccountTask);
  if ((el = hit("data-inspect-chrome"))) return reviewChromeCheck(el.dataset.inspectChrome);
  if (hit("data-review-software")) return reviewChrome();
  if ((el = hit("data-software-activity") || hit("data-open-task")))
    return go("activity/task/" + encodeURIComponent(el.dataset.softwareActivity || el.dataset.openTask));
  if ((el = hit("data-installer"))) return openInstallerDialog(el.dataset.installer);
  if ((el = hit("data-installer-remove"))) return removeInstaller(el.dataset.installerRemove);
  if ((el = hit("data-copy-script"))) return copyScript(el);
  if (hit("data-reload-cleanup")) return loadConsoleCleanup();
  if ((el = hit("data-inspect-cleanup"))) return inspectConsoleCleanup(el);
  if ((el = hit("data-console-setup"))) return openConsoleDialog(Number(el.dataset.consoleSetup), el);
  if ((el = hit("data-console-remove"))) return removeConsoleSettings(Number(el.dataset.consoleRemove));
  if ((el = hit("data-console-address"))) {
    $("#consoleHost").value = el.dataset.consoleAddress;
    $("#consoleAddressSource").textContent = `Selected from the QEMU guest agent’s addresses${consoleEditor?.observed ? " · inventory read " + consoleEditor.observed : ""}.`;
    resetDesktopConsent();
    $("#consoleAddresses").open = false;
    return $("#consoleHost").focus();
  }
  if (hit("data-management-edit")) { state.sheet = { type: "management", editing: true }; return renderSheet(true); }
  if (hit("data-management-view")) { state.sheet = { type: "management" }; return renderSheet(true); }
  if ((el = hit("data-lab-filter"))) {
    state.labFilter = el.dataset.labFilter;
    history.replaceState({...history.state, labFilter:state.labFilter}, "");
    return renderVms();
  }
  if ((el = hit("data-lib-tab"))) return go("library/" + el.dataset.libTab);
  if ((el = hit("data-edit-profile"))) return openGuestProfile(state.guestProfiles.find(p => p.id === el.dataset.editProfile));
  if ((el = hit("data-remove-profile"))) return removeGuestProfile(el.dataset.removeProfile);
  if ((el = hit("data-manage-guest"))) return go(instancePath({id:Number(el.dataset.manageGuest), tab:"guest"}));
  if ((el = hit("data-sheet-tab"))) return go(instancePath({...state.sheet, tab:el.dataset.sheetTab}));
  if ((el = hit("data-console") || hit("data-open-desktop"))) return connectDesktop(Number(el.dataset.console || el.dataset.openDesktop), el);
  if ((el = hit("data-power-action"))) return powerModal(Number(el.dataset.vmid), el.dataset.powerAction);
  if ((el = hit("data-reset"))) return resetModal(Number(el.dataset.reset));
  if ((el = hit("data-delete"))) return deleteModal([Number(el.dataset.delete)]);
  if ((el = hit("data-rollback"))) return rollbackModal(Number(el.dataset.vmid), el.dataset.rollback);
  if ((el = hit("data-finalize"))) return finalizeModal(Number(el.dataset.finalize), el.dataset.preparationTask || null);
  if ((el = hit("data-credential-kind"))) return openCredentialDialog(el.dataset.credentialKind, Number(el.dataset.credentialId), el.dataset.credentialLabel);
  if ((el = hit("data-resource-action"))) return labResourceModal(el.dataset.resourceId, el.dataset.resourceAction);
  if ((el = hit("data-reconcile-task"))) return reconcileCloneModal(el.dataset.reconcileTask, Number(el.dataset.reconcileTarget));
  if ((el = hit("data-library-deploy"))) return openSheet({ type: "deploy", kind: "entry", id: el.dataset.libraryDeploy });
  if ((el = hit("data-clone"))) return openSheet({ type: "deploy", kind: "template", id: Number(el.dataset.clone) });
  if ((el = hit("data-pick-source"))) { const [kind, id] = el.dataset.pickSource.split(":"); return openSheet({ type: "deploy", kind, id: kind === "template" ? Number(id) : id }); }
  if ((el = hit("data-deploy-change")) || (el = hit("data-deploy-open"))) return openSheet({ type: "deploy" });
  if ((el = hit("data-register"))) return openSheet({ type: "register", vmid: Number(el.dataset.register) || null });
  if ((el = hit("data-copy-text"))) {
    navigator.clipboard?.writeText(el.dataset.copyText).then(() => notice("Copied."), () => notice("Copy didn’t work. Select the text instead."));
    return;
  }
  if ((el = hit("data-entry-version"))) return openSheet({ type: "entryVersion", id: el.dataset.entryVersion, sourceVmid: el.dataset.sourceVmid });
  if ((el = hit("data-entry-edit"))) return openSheet({ type: "entryEdit", id: el.dataset.entryEdit });
  if ((el = hit("data-entry-remove"))) return openSheet({ type: "entryRemove", id: el.dataset.entryRemove });
  if ((el = hit("data-disk-build"))) return openSheet({ type: "diskBuild", volume: el.dataset.diskBuild, node: el.dataset.mediaNode });
  if ((el = hit("data-media-entry"))) return openSheet({ type: "mediaReview", entry: el.dataset.mediaEntry });
  if ((el = hit("data-media-url"))) { closeLibraryMenu(); return state.mediaCatalog ? openSheet({ type: "mediaUrl" }) : openAddMedia({ url: true }); }
  if ((el = hit("data-open-media"))) return openSheet({ type: "media", volid: el.dataset.openMedia, node: el.dataset.mediaNode });
  if ((el = hit("data-media-delete-open"))) { const [v, n] = [el.dataset.mediaDeleteOpen.slice(0, el.dataset.mediaDeleteOpen.lastIndexOf("@")), el.dataset.mediaDeleteOpen.slice(el.dataset.mediaDeleteOpen.lastIndexOf("@") + 1)]; return openSheet({ type: "media", volid: v, node: n, confirm: el.dataset.mediaDeleteOpen }); }
  if ((el = hit("data-media-delete-ask"))) { state.sheet.confirm = el.dataset.mediaDeleteAsk; delete state.sheet.deleteError; renderSheet(); return $("[data-media-delete-cancel]")?.focus(); }
  if (hit("data-media-delete-cancel")) { delete state.sheet.confirm; delete state.sheet.deleteError; renderSheet(); return $("[data-media-delete-ask]")?.focus(); }
  if ((el = hit("data-media-delete"))) return deleteMediaFile(el.dataset.mediaDelete);
  if ((el = hit("data-open-template"))) return openSheet({ type: "looseTemplate", id: Number(el.dataset.openTemplate) });
  if ((el = hit("data-open-software"))) return openSheet({ type: "software", pkg: el.dataset.openSoftware });
  if ((el = hit("data-open-installer-item"))) return openSheet({ type: "installerItem", id: el.dataset.openInstallerItem });
  if (hit("data-add-installer")) return openSheet({ type: "installerAdd" });
  if ((el = hit("data-installer-source"))) return setInstallerSource(el.dataset.installerSource);
  if (hit("data-install-go")) return runInstall();
  if (hit("data-install-cancel")) { state.sheet.installConfirm = null; return renderSheet(); }
  if ((el = hit("data-install-retry"))) return retryInstall(el.dataset.installRetry);
  if (hit("data-installer-item-remove-ask")) { state.sheet.confirm = true; delete state.sheet.removeError; renderSheet(); return $("[data-installer-item-remove-cancel]")?.focus(); }
  if (hit("data-installer-item-remove-cancel")) { delete state.sheet.confirm; renderSheet(); return $("[data-installer-item-remove-ask]")?.focus(); }
  if ((el = hit("data-installer-item-remove"))) return removeInstallerItem(el.dataset.installerItemRemove);
  if ((el = hit("data-open-signin"))) return openSheet({ type: "signinPanel", id: el.dataset.openSignin });
  if ((el = hit("data-signin-replace"))) { const p = state.guestProfiles.find((x) => x.id === el.dataset.signinReplace); closeSheet(); return openGuestProfile(p); }
  if (hit("data-signin-remove-ask")) { state.sheet.confirm = true; renderSheet(); return $("[data-signin-remove-cancel]")?.focus(); }
  if (hit("data-signin-remove-cancel")) { delete state.sheet.confirm; renderSheet(); return $("[data-signin-remove-ask]")?.focus(); }
  if ((el = hit("data-signin-remove"))) { const id = el.dataset.signinRemove; closeSheet(); return removeGuestProfile(id); }
  if (hit("data-goto-sophos")) { closeSheet(); go("system/sophos"); requestAnimationFrame(() => $("#sophosLicenses")?.scrollIntoView({ block: "start" })); return; }
  if ((el = hit("data-media-retry"))) return openAddMedia({ entry: el.dataset.mediaRetry });
  if (hit("data-media-existing")) { closeLibraryMenu(); return openSheet({ type: "mediaExisting" }); }
  if (hit("data-media-recheck")) { closeSheet(); go("library/os"); notice("Checking Proxmox storage…"); return loadAll(); }
  if (event.target.closest("#addMediaBtn")) return toggleLibraryMenu();
  if ((el = hit("data-add-media"))) { closeLibraryMenu(); return openAddMedia(); }
  if (hit("data-goto-media")) { closeSheet(); return go("library/os"); }
  if ((el = hit("data-new-build-iso"))) return openSheet({ type: "newBuild", iso: el.dataset.newBuildIso, node: el.dataset.mediaNode });
  if ((el = hit("data-new-build"))) return openSheet({ type: "newBuild" });
  if ((el = hit("data-open-instance"))) return go(instancePath({id:Number(el.dataset.openInstance)}));
  if ((el = hit("data-open-entry"))) return openSheet({ type: "entry", id: el.dataset.openEntry });
  if (hit("data-refresh-image-setup")) return loadImageAccountSetup(state.sheet);
  if (hit("data-inspect-vm-accounts")) return inspectVmAccounts();
  if ((el = hit("data-review-vm-account"))) return reviewVmAccount(el.dataset.reviewVmAccount);
  if (hit("data-review-image-user")) return reviewImageUser();
  if (hit("data-new-image-sign-in")) { openGuestProfile(); $("#profilePlatform").value = state.sheet.userSetup.os.value === "linux" ? "Linux" : "Windows"; $("#profilePlatform").dispatchEvent(new Event("change")); return; }
  if ((el = hit("data-open-build"))) return openSheet({ type: "build", id: Number(el.dataset.openBuild) });
  if ((el = hit("data-bench-profile"))) { state.labBenchProfile = el.dataset.benchProfile; return renderSheet(); }
  if (hit("data-bench-clear")) {
    state.labBenchOutcomes = new Set();
    for (const option of state.labBench?.groups.flatMap((g) => g.options) || []) if (option.offAction) state.labBenchDesired[option.id] = !!option.applied;
    return renderSheet();
  }
  if ((el = hit("data-install-on"))) return openSheet({ type: "installerItem", id: el.dataset.installOn, installDraft: { machine: el.dataset.vmid } });
  if ((el = hit("data-detect-pack-install"))) return installDetectPackOnVm(Number(el.dataset.detectPackInstall));
  if ((el = hit("data-detect-pack-probe"))) return probeDetectPackOnVm(Number(el.dataset.detectPackProbe));
  if ((el = hit("data-prep-profile"))) { state.prepProfile = el.dataset.prepProfile; return renderSheet(); }
  if ((el = hit("data-prepare-profile"))) return prepareTemplateModal(el.dataset.prepareProfile);
});
// A group someone opened stays open while the panel reloads around it.
document.addEventListener("toggle", (event) => {
  const key = event.target.dataset?.benchGroup;
  if (key) event.target.open ? state.benchOpen.add(key) : state.benchOpen.delete(key);
}, true);
document.addEventListener("change", (event) => {
  const el = event.target;
  if (el.id === "vmAccountProfile" && state.sheet?.accounts?.read) {
    state.sheet.accounts.profileId = el.value;
    renderSheet();
    $("#vmAccountProfile")?.focus({ preventScroll: true });
    return;
  }
  if (el.id === "imageUserProfile") { state.drafts.imageUserProfile = el.value; return renderSheet(); }
  if (el.dataset.benchDesired) {
    state.labBenchDesired[el.dataset.benchDesired] = el.checked;
    state.sheetSig = sheetSignature();
    return updateLabBenchReview();
  }
  if (el.dataset.benchOutcome) {
    el.checked ? state.labBenchOutcomes.add(el.dataset.benchOutcome) : state.labBenchOutcomes.delete(el.dataset.benchOutcome);
    state.sheetSig = sheetSignature();
    return updateLabBenchReview();
  }
  if (el.dataset.templateOption) {
    const [profile, option] = el.dataset.templateOption.split(":");
    el.checked ? state.templatePreparation[profile].add(option) : state.templatePreparation[profile].delete(option);
    state.sheetSig = sheetSignature();
    const summary = el.closest("details")?.querySelector("summary");
    if (summary) summary.textContent = `Changes to make before Sysprep (${state.templatePreparation[profile].size} selected)`;
    return;
  }
});
$("#sheet").addEventListener("input", (event) => {
  const el = event.target;
  if (el.id && el.id !== "vmAccountProfile" && el.type !== "checkbox" && el.type !== "password") state.drafts[el.id] = el.value;
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !$("#activityClearConfirm").hidden) { event.preventDefault(); closeActivityConfirm(); $("#activityClearAll").focus(); return; }
  if (event.key === "Escape" && !$("#navMenu").hidden) {
    closeAccountMenu();
    $("#navBtn").focus();
    return;
  }
  const tab = event.target.closest("[role=tab]");
  if (tab && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
    event.preventDefault();
    const tabs = $$("[role=tab]", tab.closest("[role=tablist]"));
    const index = tabs.indexOf(tab), step = event.key === "ArrowRight" ? 1 : -1;
    const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (index + step + tabs.length) % tabs.length;
    tabs[next].focus();
    return tabs[next].click();
  }
  if (event.key === "Escape" && state.sheet && !document.querySelector("dialog[open], details.address-more[open], #labops-tip:not([hidden])")) dismissSheet();
});
function dismissSheet() {
  if (state.sheet?.fromSoftware) {
    if (softwareFromActivity()) return history.back();
    const kind = state.sheet.type === "instance" ? "vm" : "image";
    return go(`library/software/${kind}/${state.sheet.id}`);
  }
  if (state.sheet?.type === "instance") return go("lab");
  closeSheet();
  if (/^lab\/vm\//.test(currentPath())) go(currentPath(), false);
}
window.addEventListener("hashchange", () => go(currentPath(), false));
$("#sheetScrim").onclick = dismissSheet;
$("#activityReturn").onclick = () => history.back();
$(".skip-link").onclick = event => {
  event.preventDefault();
  $("#main").focus();
};
$("#navWrap").addEventListener("focusout", (event) => {
  if (event.relatedTarget && !$("#navWrap").contains(event.relatedTarget)) closeAccountMenu();
});
$("#navBtn").onclick = () => {
  const menu = $("#navMenu"), open = menu.hidden;
  menu.hidden = !open;
  $("#navBtn").setAttribute("aria-expanded", String(open));
};
$("#inventoryRetry").onclick = async () => {
  if (!state.config) return loadAll();
  try { await readInventory(true); } catch { /* The persistent inventory warning stays visible. */ }
  renderInventoryViews();
};
$("#refreshBtn").onclick = () => { state.snapshots = {}; loadAll(); };
$("#deployBtn").onclick = () => openSheet({ type: "deploy" });
$("#sheet").addEventListener("submit", openInstallOnMachine);
for (const tab of $$("[data-lib-tab]")) {
  const label = tab.querySelector("strong").textContent.trim();
  $("#librarySection").add(new Option(label, tab.dataset.libTab));
}
$("#librarySection").onchange = (event) => go("library/" + event.target.value);
$("#addLibraryBtn").onclick = () => openSheet({ type: "add" });
// "Add operating system" opens a small menu of the three ways to add one.
function toggleLibraryMenu(open) {
  const menu = $("#addMediaMenu"), button = $("#addMediaBtn");
  const show = open ?? menu.hidden;
  menu.hidden = !show;
  button.setAttribute("aria-expanded", String(show));
  if (show) menu.querySelector("[role=menuitem]")?.focus();
}
function closeLibraryMenu(returnFocus = false) {
  if ($("#addMediaMenu").hidden) return;
  toggleLibraryMenu(false);
  if (returnFocus) $("#addMediaBtn").focus();
}
document.addEventListener("pointerdown", (event) => { if (!event.target.closest(".lib-add")) closeLibraryMenu(); });
$("#addMediaMenu").addEventListener("keydown", (event) => {
  const items = $$("#addMediaMenu [role=menuitem]"), at = items.indexOf(document.activeElement);
  if (event.key === "Escape") { event.preventDefault(); closeLibraryMenu(true); }
  else if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); items[(at + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length].focus(); }
  else if (event.key === "Tab") closeLibraryMenu();
});
$("#labSearch").oninput = (event) => { state.labQuery = event.target.value; renderVms(); };
$("#lockBtn").onclick = logout;
$("#addPerson").onclick = () => openPerson();
$("#refreshPermissions").onclick = refreshVmPermissions;
$("#permissionSelector").addEventListener("change", event => {
  if (event.target.id !== "permissionMachine") return;
  go("system/proxmox/permissions/" + Number(event.target.value), true, true);
  $("#permissionMachine")?.focus({ preventScroll:true });
});
$("#peopleList").onclick = async event => {
  if (event.target.closest("#retryPeople")) return loadPeople();
  const name = event.target.closest("[data-person]")?.dataset.person;
  if (!name) return;
  if (name === state.username) return openPasswordForm();
  const people = await loadPeople();
  const person = people?.find(p => p.username === name);
  if (person) openPerson(person);
};
$("#personVmChoices").addEventListener("change", event => { if (event.target.matches("input")) checkPersonAssignment(event.target); });
$("#personAssignmentStatus").addEventListener("click", event => {
  const omit = event.target.closest("[data-omit-assignment]");
  if (!omit) return;
  const input = $("#personVmChoices input[value='" + omit.dataset.omitAssignment + "']");
  if (input) { input.checked = false; checkPersonAssignment(input); input.focus(); }
});
$("#personAction").onchange = syncPersonFields;
$("#personRole").onchange = syncPersonFields;
$("#personForm").onsubmit = savePersonForm;
$("#personDialog").addEventListener("close", () => { $("#personForm").reset(); state.editPerson = null; });
$("#changeMyPassword").onclick = openPasswordForm;
$("#ownPasswordForm").onsubmit = saveOwnPassword;
$("#passwordBack").onclick = () => state.mustChangePassword ? logout() : $("#ownPasswordDialog").close();
$("#ownPasswordDialog").addEventListener("close", () => $("#ownPasswordForm").reset());
$("#ownPasswordDialog").addEventListener("cancel", event => { if (state.mustChangePassword) event.preventDefault(); });
$("#authForm").onsubmit = unlock;
$("#pairingForm").onsubmit = pairBrowser;
$("#setupForm").onsubmit = createAdministrator;
$("#credentialForm").onsubmit = saveGuestCredential;
$("#newGuestProfile").onclick = () => openGuestProfile();
document.addEventListener("click", (event) => { if (event.target.closest("[data-new-signin]")) openGuestProfile(); });
// Activity: clear one finished item, or all of them after a confirm popover.
document.addEventListener("click", (event) => {
  const el = event.target.closest?.("[data-clear-activity], [data-activity-clear-all], [data-activity-clear-cancel], #activityClearAll");
  if (!el) { if (!event.target.closest?.("#activityClearConfirm")) closeActivityConfirm(); return; }
  if (el.matches("[data-clear-activity]")) return clearActivity(el.dataset.clearActivity, el);
  if (el.matches("[data-activity-clear-all]")) return clearActivity(null, el);
  if (el.matches("[data-activity-clear-cancel]")) { closeActivityConfirm(); return $("#activityClearAll").focus(); }
  return $("#activityClearConfirm").hidden ? openActivityConfirm() : closeActivityConfirm();
});
$("#sheet").addEventListener("submit", (event) => {
  if (event.target.id === "installRunForm") { event.preventDefault(); askInstall(event.target); return; }
  if (event.target.id === "installerAddForm") { event.preventDefault(); submitInstallerAdd(event.target); }
  else if (event.target.id === "installerUseForm") { event.preventDefault(); submitInstallerUse(event.target); }
});
$("#sheet").addEventListener("change", (event) => { if (event.target.id === "installerFile") chooseInstallerFile(event.target.files?.[0] || null); });
$("#profilePlatform").onchange = () => { $("#profileDomainField").hidden = $("#profilePlatform").value !== "Windows"; };
$("#profileForm").onsubmit = saveGuestProfile;
$("#profileDialog").addEventListener("close", () => { $("#profileForm").reset(); state.editGuestProfile = null; });
$("#credentialSource").onchange = syncGuestCredentialSource;
$("#credentialDialog").addEventListener("cancel", clearGuestCredentialForm);
$("#credentialDialog").addEventListener("close", () => {
  state.credentialDialogRequest = null;
  state.credentialReviewRevision = null;
  clearGuestCredentialForm();
});
$("#proxmoxConnectionForm").onsubmit = saveProxmoxConnection;
$("#testConnectionBtn").onclick = testProxmoxConnection;
$("#scopeForm").onsubmit = saveScope;
$("#activateSettingsBtn").onclick = activateSettings;
$("#skipConnectBtn").onclick = () => { leaveSetupConnect(); enterSetupSophos(); notice("Skipped. You can connect Proxmox any time from Lab or System."); };
for (const id of ["proxmoxEndpoint", "proxmoxTokenId", "proxmoxTokenSecret"])
  $("#" + id).addEventListener("input", () => {
    // Editing the connection clears messages about the previous attempt.
    clearConnectionProblems();
    if (state.diagnostics) { state.diagnostics = null; $("#connectionDiagnostics").innerHTML = ""; $("#scopeCard").classList.add("hidden"); }
  });
$("#skipSophosBtn").onclick = () => { leaveSetupSophos(true); notice("Setup finished. Anything you skipped is on the Getting started list in Lab."); };
$("#finishSetupBtn").onclick = () => { leaveSetupSophos(true); notice("Setup finished."); };
$("#copyTokenScript").onclick = copyTokenScript;
$("#proxmoxAdminBtn").onclick = () => openProxmoxAdmin("connect");
$("#manualTokenRepair").onclick = () => openProxmoxAdmin("repair");
$("#proxmoxHelpBtn").onclick = () => $("#proxmoxHelp").showModal();
$("#permissionsSection").addEventListener("keydown", event => {
  if (event.key !== "Escape" || !event.currentTarget.open) return;
  event.preventDefault();
  event.currentTarget.open = false;
  $("#permissionsTitle").focus();
});
$("#proxmoxAdminForget").onclick = forgetProxmoxAdmin;
$("#changeConnectionBtn").onclick = () => { state.editConnection = !state.editConnection; renderSettings(); if (state.editConnection) $("#proxmoxEndpoint").focus(); };
$("#proxmoxAdminForm").onsubmit = submitProxmoxAdmin;
$("#proxmoxAdminDialog").addEventListener("close", () => { $("#proxmoxAdminPassword").value = ""; $("#proxmoxAdminResult").innerHTML = ""; state.proxmoxAdmin = null; });
$("#managementConfirmForm").onsubmit = confirmManagement;
$("#installerForm").onsubmit = saveInstaller;
$("#sophosForm").onsubmit = saveSophos;
if ($("#previewAiEvent")) $("#previewAiEvent").onclick = previewChatGptEvent;
if ($("#aiAuthorizeTenant")) $("#aiAuthorizeTenant").onclick = () => configurePilot(true);
$("#aiPrepare").onclick = () => configurePilot();
$("#aiConfirm").onchange = () => renderPilot(aiPilotView);
$("#aiSendForm").onsubmit = sendPilotEvent;
$("#aiCheck").onclick = checkPilotEvent;
$("#aiRefresh").onclick = () => readPilot(aiPilotView);
$("#aiDone").onclick = () => $("#aiEventDialog").close();
$("#aiEventDialog").addEventListener("close", () => { $("#aiSendForm").reset(); $("#aiSendForm").hidden = true; });
window.addEventListener("offline", () => {
  if (aiPilotView) { aiPilotView.fresh = false; aiPilotView.readError = true; renderPilot(aiPilotView); }
});
window.addEventListener("online", () => { if (aiPilotView) renderPilot(aiPilotView); });
$("#sophosDialog").addEventListener("close", () => { $("#sophosClientSecret").value = $("#sophosPassword").value = ""; });
document.addEventListener("change", (event) => {
  const select = event.target, view = state.sheet?.fusion;
  if (!view || !select.matches("[data-fusion-policy-type],[data-fusion-policy]")) return;
  if (select.hasAttribute("data-fusion-policy-type")) {
    view.policyType = select.value;
    delete view.policyId;
  } else view.policyId = select.value;
  renderSheet();
  $("#sheet " + (select.hasAttribute("data-fusion-policy-type") ? "[data-fusion-policy-type]" : "[data-fusion-policy]"))?.focus({preventScroll:true});
});
document.addEventListener("change", (event) => { if (event.target.id === "sophosGoldImage" && state.sheet?.type === "instance") state.sheet.sophosGoldImage = event.target.checked; });
$("#consoleForm").onsubmit = saveConsoleSettings;
$("#consoleProtocol").onchange = () => {
  $("#consolePort").value = "";
  $("#consoleAcceptCert").checked = false;
  resetDesktopConsent();
};
$("#consolePort").oninput = $("#consoleAcceptCert").onchange = resetDesktopConsent;
$("#consoleHost").oninput = () => {
  $("#consoleAddressSource").textContent = "Entered desktop destination.";
  resetDesktopConsent();
};
$("#consoleUseSaved").onchange = syncConsoleDialog;
$("#consoleDialog").oncancel = () => $("#consoleForm").reset();
$("#consoleDialog").onclose = () => {
  if ($("#consoleDialog").open) return;
  const editor = consoleEditor;
  consoleEditor = consoleEditorRequest = null;
  $("#consoleForm").reset();
  if (!editor) return;
  const attr = editor.opener?.hasAttribute("data-console-setup") ? "data-console-setup" : "data-console";
  const selector = `[${attr}="${editor.id}"]`;
  const opener = editor.opener?.isConnected ? editor.opener : $$("#sheet " + selector + "," + selector).find(el => !el.closest("[inert]") && el.getClientRects().length);
  opener?.focus({ preventScroll:true });
};
$("#continueToLogin").onclick = showLogin;
const simulationUI = createFusionSimulationsUI(api, esc, () => state.username);
go(currentPath(), false);
initializeAuth();
