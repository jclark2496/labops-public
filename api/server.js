"use strict";
const http = require("http"),
  https = require("https"),
  fs = require("fs"),
  crypto = require("crypto"),
  childProcess = require("child_process"),
  net = require("net"),
  tls = require("tls"),
  dns = require("dns").promises,
  os = require("os"),
  nodePath = require("path");
const requestActor = new (require("node:async_hooks").AsyncLocalStorage)();
function envFlag(raw, defaultOn) {
  if (raw == null || raw === "") return defaultOn;
  return raw === "true";
}
const env = process.env,
  PORT = number(env.PORT || 3000, "PORT", 1, 65535),
  BIND = env.API_BIND_ADDRESS || "127.0.0.1",
  KEY = env.PLATFORM_API_KEY || "",
  SETUP_TOKEN = env.LABOPS_SETUP_TOKEN || (env.NODE_ENV === "test" ? "synthetic-test-setup-token-0000000000000000" : ""),
  NETWORK_INSTALL = ["local", "supplied", "http"].includes(env.LABOPS_INSTALL_MODE),
  BROWSER_SETUP = !NETWORK_INSTALL && env.LABOPS_BROWSER_SETUP_ENABLED === "true",
  DEMO = env.LABOPS_DEMO_MODE === "true",
  // make preview: synthetic Sophos tenant and simulated guest jobs on top of the synthetic inventory.
  PREVIEW = DEMO && env.LABOPS_PREVIEW_SYNTHETIC === "true",
  TEST = env.NODE_ENV === "test",
  MUTATE = env.LABOPS_MUTATIONS_ENABLED === "true";
const ENV_PVE_URL = env.PROXMOX_URL || "",
  ENV_TOKEN_ID = env.PROXMOX_TOKEN_ID || "",
  ENV_TOKEN_SECRET = env.PROXMOX_TOKEN_SECRET || "",
  CONSOLE = env.LABOPS_CONSOLE_ENABLED === "true",
  GUAC_URL = env.GUACAMOLE_INTERNAL_URL || "",
  GUAC_USER = env.GUAC_ADMIN_USER || "",
  GUAC_PASSWORD = env.GUAC_ADMIN_PASSWORD || "",
  GUAC_CA_FILE = env.GUACAMOLE_CA_FILE || "",
  CONSOLE_FILE = env.LABOPS_CONSOLE_CREDENTIALS_FILE || "",
  STATE_FILE = env.LABOPS_STATE_FILE || "./data/labops-state.json",
  AUTH_FILE = env.LABOPS_AUTH_FILE || require("path").join(require("path").dirname(STATE_FILE), "auth.json"),
  SESSION_IDLE_MS = number(env.LABOPS_SESSION_IDLE_MS || 1800000, "LABOPS_SESSION_IDLE_MS", TEST ? 100 : 60000, 86400000),
  SESSION_ABSOLUTE_MS = number(env.LABOPS_SESSION_ABSOLUTE_MS || 28800000, "LABOPS_SESSION_ABSOLUTE_MS", TEST ? 200 : 300000, 604800000),
  SECURE_COOKIES = env.LABOPS_SECURE_COOKIES === "true",
  PUBLIC_ORIGIN = env.LABOPS_PUBLIC_ORIGIN || "",
  SETUP_MODE = env.LABOPS_SETUP_MODE || "local",
  PAIRING_FILE = env.LABOPS_SETUP_PAIRING_FILE || nodePath.join(nodePath.dirname(AUTH_FILE), "setup-pairing.json"),
  SETTINGS_FILE = env.LABOPS_SETTINGS_FILE || nodePath.join(nodePath.dirname(STATE_FILE), "settings.env"),
  GUEST_CREDENTIAL_STORE = env.LABOPS_GUEST_CREDENTIAL_STORE || nodePath.join(nodePath.dirname(STATE_FILE), "guest-credentials.enc.json"),
  GUEST_CREDENTIAL_KEY_FILE = env.LABOPS_GUEST_CREDENTIAL_KEY_FILE || "",
  // With no operator-provided key, LabOps keeps one it generates itself next to its state.
  OWN_CREDENTIAL_KEY_FILE = nodePath.join(nodePath.dirname(STATE_FILE), "guest-credential.key"),
  WINRM_CA_FILE = env.LABOPS_WINRM_CA_FILE || "",
  GUEST_JOBS_ENABLED = envFlag(env.LABOPS_GUEST_JOBS_ENABLED, true),
  GUEST_RUNNER = nodePath.join(__dirname, "../scripts/lab-bench-guest-runner.js"),
  TEST_GUEST_FIXTURE_URL = TEST ? (env.LABOPS_TEST_GUEST_FIXTURE_URL || "") : "",
  AGENT_ARTIFACT_URL = env.LABOPS_AGENT_ARTIFACT_URL || "",
  AGENT_ARTIFACT_SHA256 = env.LABOPS_AGENT_ARTIFACT_SHA256 || "",
  AGENT_SERVER_URL = env.LABOPS_AGENT_SERVER_URL || "",
  ENDPOINT_ARTIFACT_URL = env.LABOPS_ENDPOINT_ARTIFACT_URL || "",
  ENDPOINT_ARTIFACT_SHA256 = env.LABOPS_ENDPOINT_ARTIFACT_SHA256 || "",
  BROWSER_ARTIFACT_URL = env.LABOPS_BROWSER_ARTIFACT_URL || "",
  BROWSER_ARTIFACT_SHA256 = env.LABOPS_BROWSER_ARTIFACT_SHA256 || "",
  RESET_SNAPSHOT = env.LABOPS_RESET_SNAPSHOT || "baseline",
  HEALTH_TIMEOUT_MS = number(env.LABOPS_HEALTH_TIMEOUT_MS || 3000, "LABOPS_HEALTH_TIMEOUT_MS", 100, 15000),
  LAB_RESOURCE_PROVIDER_URL = env.LABOPS_LAB_RESOURCE_PROVIDER_URL || "",
  LAB_RESOURCE_PROVIDER_TOKEN = env.LABOPS_LAB_RESOURCE_PROVIDER_TOKEN || "",
  LAB_RESOURCE_CA_FILE = env.LABOPS_LAB_RESOURCE_CA_FILE || "",
  LAB_RESOURCE_ACTIONS = env.LABOPS_LAB_RESOURCE_ACTIONS_ENABLED === "true",
  LAB_RESOURCE_TIMEOUT_MS = number(env.LABOPS_LAB_RESOURCE_TIMEOUT_MS || 5000, "LABOPS_LAB_RESOURCE_TIMEOUT_MS", 100, 15000);
const LAB_RESOURCE_DEFINITIONS = Object.freeze({
  dvwa: Object.freeze({ name: "DVWA", description: "Damn Vulnerable Web App — classic web attack training.", tags: ["SQLi", "XSS", "CSRF"] }),
  "juice-shop": Object.freeze({ name: "Juice Shop", description: "OWASP Juice Shop — modern app with 100+ challenges.", tags: ["OWASP", "REST API", "JWT"] }),
});
// The loopback address of the web port is always an allowed setup origin, so changing NGINX_PORT
// never leaves first-admin setup refusing its own local address.
const WEB_PORT = !NETWORK_INSTALL && /^\d{1,5}$/.test(env.LABOPS_WEB_PORT || "") && Number(env.LABOPS_WEB_PORT) <= 65535 ? env.LABOPS_WEB_PORT : "";
const ORIGINS = csv(env.ALLOWED_ORIGINS),
  SETUP_ORIGINS = [...new Set([...csv(env.LABOPS_SETUP_ALLOWED_ORIGINS),
    ...(WEB_PORT ? [`http://127.0.0.1:${WEB_PORT}`, `http://localhost:${WEB_PORT}`] : [])])],
  NODES = new Set(csv(env.LABOPS_ALLOWED_NODES || (DEMO ? "lab-a" : ""))),
  STORES = new Set(
    csv(env.LABOPS_ALLOWED_STORAGES || (DEMO ? "fast-lvm,iso-library" : "")),
  ),
  BRIDGES = new Set(csv(env.LABOPS_ALLOWED_BRIDGES || (DEMO ? "vmbr0" : "")));
const HEALTH_ENDPOINTS = healthEndpoints(env.LABOPS_HEALTH_ENDPOINTS || ""),
  LAB_RESOURCES = labResourceRegistrations(env.LABOPS_LAB_RESOURCES || "");
let activeConnection = null, activeSettingsFingerprint = null, runtimeMutations = MUTATE;
// Set when a browser-made connection is installed. Guest setup then follows the one management
// authorization instead of the separate environment switches a server-file install uses.
let browserManagedRuntime = false, guestSetupGranted = false;
const VM_IDS = idPolicy(env.LABOPS_ALLOWED_VM_IDS || (DEMO ? "200-299" : "")),
  GUEST_JOB_VM_IDS = idPolicy(env.LABOPS_GUEST_JOB_VM_IDS || ""),
  TEMPLATE_PREPARATION_VM_IDS = idPolicy(env.LABOPS_TEMPLATE_PREPARATION_VM_IDS || ""),
  TEMPLATE_IDS = idPolicy(
    env.LABOPS_ALLOWED_TEMPLATE_IDS || (DEMO ? "9000-9099" : ""),
  ),
  DELETE_IDS = idPolicy(env.LABOPS_ALLOWED_DELETE_VM_IDS || (DEMO ? "200-299" : "")),
  TASK_POLL_MS = number(
    env.LABOPS_TASK_POLL_MS || 1000,
    "LABOPS_TASK_POLL_MS",
    20,
    60000,
  ),
  TASK_TIMEOUT_MS = number(
    env.LABOPS_TASK_TIMEOUT_MS || 900000,
    "LABOPS_TASK_TIMEOUT_MS",
    1000,
    86400000,
  );
// This image is the LabOps API. It is started by Docker Compose with generated secrets, so a bare
// `docker run` explains how to install instead of failing with a cryptic variable name.
const INSTALL_HINT = "\nThis container is the LabOps API and is started by Docker Compose with generated secrets." +
  "\nInstall LabOps with:\n  git clone https://github.com/jclark2496/labops-public labops && cd labops && python3 scripts/install.py" +
  "\nOr try it without Proxmox: make preview";
if (KEY.length < 32) die("PLATFORM_API_KEY must be at least 32 characters." + INSTALL_HINT);
if (SETUP_TOKEN.length < 32) die("LABOPS_SETUP_TOKEN must be at least 32 characters." + INSTALL_HINT);
if (BROWSER_SETUP && !SETUP_ORIGINS.length)
  die("LABOPS_SETUP_ALLOWED_ORIGINS is required when browser setup is enabled");
for (const origin of SETUP_ORIGINS) {
  let parsed;
  try { parsed = new URL(origin); } catch { die("LABOPS_SETUP_ALLOWED_ORIGINS must contain valid origins"); }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash)
    die("LABOPS_SETUP_ALLOWED_ORIGINS must contain HTTP(S) origins without paths or credentials");
}
if (SESSION_IDLE_MS > SESSION_ABSOLUTE_MS)
  die("LABOPS_SESSION_IDLE_MS cannot exceed LABOPS_SESSION_ABSOLUTE_MS");
if (!["local", "pairing"].includes(SETUP_MODE)) die("LABOPS_SETUP_MODE must be local or pairing");
if (PUBLIC_ORIGIN) {
  let publicUrl;
  try { publicUrl = new URL(PUBLIC_ORIGIN); } catch { die("LABOPS_PUBLIC_ORIGIN must be a valid origin"); }
  if (publicUrl.protocol !== "https:" || publicUrl.username || publicUrl.password || publicUrl.pathname !== "/" || publicUrl.search || publicUrl.hash)
    die("LABOPS_PUBLIC_ORIGIN must be a named HTTPS origin without credentials or a path");
  if (net.isIP(publicUrl.hostname) || ["localhost", "localhost.localdomain"].includes(publicUrl.hostname.toLowerCase()))
    die("LABOPS_PUBLIC_ORIGIN must use a named LAN hostname");
}
if (SETUP_MODE === "pairing" && (!PUBLIC_ORIGIN || !SECURE_COOKIES))
  die("Pairing setup requires LABOPS_PUBLIC_ORIGIN and LABOPS_SECURE_COOKIES=true");
if (DEMO && (ENV_PVE_URL || ENV_TOKEN_ID || ENV_TOKEN_SECRET))
  die("Demo mode cannot be combined with Proxmox connection settings");
if (!DEMO && [ENV_PVE_URL, ENV_TOKEN_ID, ENV_TOKEN_SECRET].some(Boolean)) {
  if (![ENV_PVE_URL, ENV_TOKEN_ID, ENV_TOKEN_SECRET].every(Boolean))
    die("Legacy environment configuration must set all Proxmox connection fields");
  if (!NODES.size || !STORES.size || !BRIDGES.size || !VM_IDS.length || !TEMPLATE_IDS.length)
    die(
      "Real mode requires non-empty node, storage, bridge, VM ID, and template ID allowlists",
    );
  let u;
  try {
    u = new URL(ENV_PVE_URL);
  } catch {
    die("PROXMOX_URL must be a valid HTTPS URL");
  }
  if (u.protocol !== "https:") die("PROXMOX_URL must use HTTPS");
}
const CONSOLE_TTL_MS = number(
  env.LABOPS_CONSOLE_TTL_MS || 300000,
  "LABOPS_CONSOLE_TTL_MS",
  TEST ? 100 : 60000,
  3600000,
);
if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$/.test(RESET_SNAPSHOT) || RESET_SNAPSHOT === "current")
  die("LABOPS_RESET_SNAPSHOT must be a safe snapshot name other than current");
if (env.LABOPS_HEALTH_CA_FILE && !fs.existsSync(env.LABOPS_HEALTH_CA_FILE))
  die("LABOPS_HEALTH_CA_FILE does not exist");
if (LAB_RESOURCE_CA_FILE && !fs.existsSync(LAB_RESOURCE_CA_FILE))
  die("LABOPS_LAB_RESOURCE_CA_FILE does not exist");
if (LAB_RESOURCES.size) {
  let provider;
  try { provider = new URL(LAB_RESOURCE_PROVIDER_URL); } catch { die("LABOPS_LAB_RESOURCE_PROVIDER_URL must be a valid HTTPS origin"); }
  if (provider.protocol !== "https:" || provider.username || provider.password || provider.pathname !== "/" || provider.search || provider.hash)
    die("LABOPS_LAB_RESOURCE_PROVIDER_URL must be an HTTPS origin without credentials or a path");
  if (LAB_RESOURCE_PROVIDER_TOKEN.length < 32)
    die("LABOPS_LAB_RESOURCE_PROVIDER_TOKEN must be at least 32 characters when resources are registered");
}
/* The broker settings are the same whether consoles are switched on in the server file or set up
   per instance from the browser. Returns why the broker cannot be used, or "" when it can. */
function brokerProblem() {
  if (!GUAC_URL || !GUAC_USER || !GUAC_PASSWORD) return "Console mode requires Guacamole URL and broker credentials";
  let g;
  try {
    g = new URL(GUAC_URL);
  } catch {
    return "GUACAMOLE_INTERNAL_URL must be a valid URL";
  }
  if (!["http:", "https:"].includes(g.protocol) || g.username || g.password)
    return "GUACAMOLE_INTERNAL_URL must be HTTP(S) without embedded credentials";
  if (g.protocol === "http:" && !/^(guacamole|localhost|127\.0\.0\.1)$/.test(g.hostname))
    return "Plain HTTP Guacamole is allowed only on the isolated service network or loopback";
  if (GUAC_CA_FILE && !fs.existsSync(GUAC_CA_FILE))
    return "GUACAMOLE_CA_FILE does not exist";
  return "";
}
const BROKER_READY = !brokerProblem();
if (CONSOLE) {
  if (!CONSOLE_FILE) die("Console mode requires Guacamole URL, broker credentials, and a credentials file");
  if (brokerProblem()) die(brokerProblem());
  if (!fs.existsSync(CONSOLE_FILE)) die("Console credentials file does not exist");
}
function die(m) {
  console.error(m);
  process.exit(1);
}
function csv(v = "") {
  return v
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
}
function number(v, n, min, max) {
  v = Number(v);
  if (!Number.isInteger(v) || v < min || v > max)
    die(`${n} must be an integer from ${min} to ${max}`);
  return v;
}
function idPolicy(raw) {
  return csv(raw).map((x) => {
    let m = x.match(/^(\d+)(?:-(\d+))?$/);
    if (!m) die("VM ID allowlists must contain IDs or ranges");
    let a = +m[1],
      b = +(m[2] || m[1]);
    if (a < 100 || b > 999999999 || a > b)
      die("VM ID allowlist contains an invalid range");
    return [a, b];
  });
}
function healthEndpoints(raw) {
  if (!raw.trim()) return [];
  const rows = raw.split(";").map((x) => x.trim()).filter(Boolean);
  if (rows.length > 12) die("LABOPS_HEALTH_ENDPOINTS supports at most 12 checks");
  const names = new Set();
  return rows.map((row) => {
    const split = row.indexOf("="), name = split > 0 ? row.slice(0, split).trim() : "",
      value = split > 0 ? row.slice(split + 1).trim() : "";
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/.test(name) || names.has(name))
      die("Health checks require unique safe names");
    names.add(name);
    let url;
    try { url = new URL(value); } catch { die("Health check endpoints must be valid HTTPS URLs"); }
    if (url.protocol !== "https:" || url.username || url.password || url.hash)
      die("Health check endpoints must use HTTPS without credentials or fragments");
    return { name, url };
  });
}
function labResourceRegistrations(raw) {
  const registrations = new Map();
  if (!raw.trim()) return registrations;
  for (const row of raw.split(";").map(value => value.trim()).filter(Boolean)) {
    const split = row.indexOf("="), id = split > 0 ? row.slice(0, split).trim() : "",
      value = split > 0 ? row.slice(split + 1).trim() : "";
    if (!Object.hasOwn(LAB_RESOURCE_DEFINITIONS, id) || registrations.has(id))
      die("LABOPS_LAB_RESOURCES accepts each known resource ID at most once");
    let openUrl;
    try { openUrl = new URL(value); } catch { die("Registered lab resource URLs must be valid HTTPS URLs"); }
    if (openUrl.protocol !== "https:" || openUrl.username || openUrl.password || openUrl.hash)
      die("Registered lab resource URLs must use HTTPS without credentials or fragments");
    registrations.set(id, { openUrl: openUrl.toString() });
  }
  return registrations;
}
function allowed(id, p) {
  return p.some(([a, b]) => id >= a && id <= b);
}
function equal(v) {
  if (typeof v !== "string" || v.length !== KEY.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(v), Buffer.from(KEY));
  } catch {
    return false;
  }
}
function audit(event, details = {}) {
  console.log(
    JSON.stringify({ ts: new Date().toISOString(), event, ...details }),
  );
}
function clean(e) {
  let message = String(e?.message || "Request failed");
  for (const secret of [KEY, ENV_TOKEN_ID, ENV_TOKEN_SECRET, activeConnection?.tokenId, activeConnection?.tokenSecret, GUAC_USER, GUAC_PASSWORD, LAB_RESOURCE_PROVIDER_TOKEN]) {
    if (secret) message = message.split(secret).join("[redacted]");
  }
  return message
    .replace(/PVEAPIToken=[^\s,;"']+/gi, "PVEAPIToken=[redacted]")
    .replace(
      /\b(authorization|token|secret|password|api[-_ ]?key)\b\s*[:=]\s*[^\s,;"']+/gi,
      "$1=[redacted]",
    )
    .slice(0, 240);
}
function err(status, message) {
  let e = new Error(message);
  e.status = status;
  return e;
}
function upstreamErrorDetail(payload) {
  const parts = [];
  if (typeof payload?.message === "string") parts.push(payload.message);
  if (payload?.errors && typeof payload.errors === "object") {
    for (const [field, value] of Object.entries(payload.errors)) {
      if (typeof value === "string") parts.push(`${field}: ${value}`);
    }
  }
  const detail = clean({ message: parts.join("; ") });
  return detail && detail !== "Request failed" ? detail : "no diagnostic supplied";
}
const STATE_SCHEMA = 1;
function atomicWriteJson(path, value) {
  const directory = require("path").dirname(path);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  fs.chmodSync(directory, 0o700);
  const temporary = `${path}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  const fd = fs.openSync(temporary, "wx", 0o600);
  try {
    fs.writeFileSync(fd, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.chmodSync(temporary, 0o600);
  fs.renameSync(temporary, path);
  fs.chmodSync(path, 0o600);
  const dirfd = fs.openSync(directory, "r");
  try { fs.fsyncSync(dirfd); } finally { fs.closeSync(dirfd); }
}

const GUEST_CREDENTIAL_SCHEMA = 1;
let guestCredentialKey = null, guestCredentialState = { schemaVersion: GUEST_CREDENTIAL_SCHEMA, records: {} };
function loadGuestCredentialStore() {
  const storeExists = fs.existsSync(GUEST_CREDENTIAL_STORE);
  const keyFile = GUEST_CREDENTIAL_KEY_FILE || (fs.existsSync(OWN_CREDENTIAL_KEY_FILE) ? OWN_CREDENTIAL_KEY_FILE : "");
  if (!keyFile) {
    if (storeExists) throw new Error("Guest credential encryption key is unavailable; encrypted credentials cannot be opened");
    // When no key was provided, one is created on first use beside the state file.
    return;
  }
  let stat, key;
  try { stat = fs.statSync(keyFile); key = fs.readFileSync(keyFile); }
  catch { throw new Error("Guest credential encryption key is unavailable"); }
  if ((stat.mode & 0o077) !== 0 || key.length !== 32)
    throw new Error("Guest credential encryption key must be an owner-only 32-byte file");
  guestCredentialKey = key;
  if (!storeExists) return;
  let parsed;
  try { parsed = JSON.parse(fs.readFileSync(GUEST_CREDENTIAL_STORE, "utf8")); }
  catch { throw new Error("Encrypted guest credential store is unreadable or corrupt"); }
  if (!parsed || parsed.schemaVersion !== GUEST_CREDENTIAL_SCHEMA || !parsed.records || typeof parsed.records !== "object" || Array.isArray(parsed.records))
    throw new Error("Encrypted guest credential store has an invalid schema");
  for (const [binding, record] of Object.entries(parsed.records)) {
    if (!/^(vm|template|image|console):\d+$/.test(binding) || !record || typeof record !== "object" ||
        !/^[A-Za-z0-9_-]{16}$/.test(record.nonce || "") || !/^[A-Za-z0-9_-]{22}$/.test(record.tag || "") ||
        typeof record.ciphertext !== "string" || !validTime(record.updatedAt))
      throw new Error("Encrypted guest credential store has an invalid record");
    decryptGuestCredential(binding, record);
  }
  if (parsed.profiles !== undefined) {
    if (!Array.isArray(parsed.profiles) || new Set(parsed.profiles.map(p => p?.id)).size !== parsed.profiles.length)
      throw new Error("Saved guest sign-ins are invalid");
    for (const profile of parsed.profiles) {
      if (!profile || typeof profile.id !== "string" || !/^[a-f0-9-]{36}$/.test(profile.id) ||
          !Number.isSafeInteger(profile.revision) || profile.revision < 1 || !safeCatalogText(profile.label, 80) || !guestProfileKinds.includes(profile.platform) || !validTime(profile.secret?.updatedAt))
        throw new Error("Saved guest sign-in is invalid");
      decryptGuestCredential("profile:" + profile.id, profile.secret);
    }
  }
  fs.chmodSync(GUEST_CREDENTIAL_STORE, 0o600);
  guestCredentialState = parsed;
}
/* Creates the encryption key on first use when the operator has not provided one. The key is
   32 random bytes in an owner-only file beside the state file. It protects saved sign-ins when
   the encrypted store is copied or backed up on its own; it does not protect against someone who
   can read the whole state directory. An operator-provided key file elsewhere is still preferred. */
function ensureGuestCredentialKey() {
  if (guestCredentialKey) return;
  if (GUEST_CREDENTIAL_KEY_FILE || fs.existsSync(GUEST_CREDENTIAL_STORE)) throw err(503, "Guest credential storage is not configured");
  const key = crypto.randomBytes(32), directory = nodePath.dirname(OWN_CREDENTIAL_KEY_FILE);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const fd = fs.openSync(OWN_CREDENTIAL_KEY_FILE, "wx", 0o600);
  try { fs.writeFileSync(fd, key); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.chmodSync(OWN_CREDENTIAL_KEY_FILE, 0o600);
  guestCredentialKey = key;
  audit("guest.credential_key_created", { location: "state-directory" });
}
function encryptGuestCredential(binding, value) {
  ensureGuestCredentialKey();
  const nonce = crypto.randomBytes(12), cipher = crypto.createCipheriv("aes-256-gcm", guestCredentialKey, nonce);
  cipher.setAAD(Buffer.from(`labops-guest-credential:v1:${binding}`));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return { nonce: nonce.toString("base64url"), tag: cipher.getAuthTag().toString("base64url"), ciphertext: ciphertext.toString("base64url"), updatedAt: new Date().toISOString() };
}
function decryptGuestCredential(binding, record) {
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", guestCredentialKey, Buffer.from(record.nonce, "base64url"));
    decipher.setAAD(Buffer.from(`labops-guest-credential:v1:${binding}`));
    decipher.setAuthTag(Buffer.from(record.tag, "base64url"));
    const value = JSON.parse(Buffer.concat([decipher.update(Buffer.from(record.ciphertext, "base64url")), decipher.final()]).toString("utf8"));
    if (binding.startsWith("console:")) {
      if (!value || !["rdp", "vnc"].includes(value.protocol) || typeof value.hostname !== "string" || !Number.isInteger(value.port)) throw new Error("invalid payload");
      return value;
    }
    if (!value || typeof value.username !== "string" || !value.username || typeof value.password !== "string" || !value.password ||
        typeof value.domain !== "string" || value.transport !== "ntlm") throw new Error("invalid payload");
    return value;
  } catch { throw new Error("Encrypted guest credential cannot be authenticated; key or store is invalid"); }
}
function persistGuestCredentials() { atomicWriteJson(GUEST_CREDENTIAL_STORE, guestCredentialState); }
/* Seals one text secret that is not a guest sign-in, with the same server key and its own label. */
function sealSecret(label, text) {
  ensureGuestCredentialKey();
  const nonce = crypto.randomBytes(12), cipher = crypto.createCipheriv("aes-256-gcm", guestCredentialKey, nonce);
  cipher.setAAD(Buffer.from(`labops-secret:v1:${label}`));
  const ciphertext = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return { nonce: nonce.toString("base64url"), tag: cipher.getAuthTag().toString("base64url"), ciphertext: ciphertext.toString("base64url") };
}
function openSecret(label, record) {
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", guestCredentialKey, Buffer.from(record.nonce, "base64url"));
    decipher.setAAD(Buffer.from(`labops-secret:v1:${label}`));
    decipher.setAuthTag(Buffer.from(record.tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(record.ciphertext, "base64url")), decipher.final()]).toString("utf8");
  } catch { throw new Error("A saved secret cannot be opened; the server key or the file is invalid"); }
}
function credentialBinding(kind, id) { return `${kind}:${id}`; }
function credentialStatus(binding) { const record = guestCredentialState.records[binding]; return { state: record ? "saved" : "not-configured", updatedAt: record?.updatedAt || null }; }
function validateGuestCredentialInput(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw err(400, "Invalid guest sign-in");
  const username = typeof value.username === "string" ? value.username.trim() : "", domain = typeof value.domain === "string" ? value.domain.trim() : "";
  if (!username || username.length > 128 || /[\0\r\n]/.test(username)) throw err(400, "Guest username is required and must be at most 128 characters");
  if (domain.length > 128 || /[\0\r\n]/.test(domain)) throw err(400, "Windows domain must be at most 128 characters");
  if (typeof value.password !== "string" || !value.password || value.password.length > 512 || /[\0\r\n]/.test(value.password))
    throw err(400, "Guest password is required and must be at most 512 characters");
  if (Object.keys(value).some((key) => !["username", "domain", "password"].includes(key))) throw err(400, "Credential request contains unsupported fields");
  return { username, domain, password: value.password, transport: "ntlm" };
}
// Named sign-ins and target bindings use independent encryption contexts. Assigning a
// sign-in makes a copy for that target, so rotating one entry cannot change a running lab.
const guestProfileKinds = ["Windows", "Linux", "Other"];
function profileSummary({ id, label, platform, revision, secret }) {
  return { id, label, platform, revision, updatedAt:secret.updatedAt };
}
function profileById(id) {
  const profile = (guestCredentialState.profiles || []).find(item => item.id === id);
  if (!profile) throw err(404, "Saved guest sign-in no longer exists");
  return profile;
}
function updateGuestProfile(req, id, data, remove = false) {
  const owner = ownerSession(req);
  const profiles = guestCredentialState.profiles || [];
  const previous = id ? profileById(id) : null;
  if (previous && data?.revision !== previous.revision)
    throw err(409, "This sign-in changed. Reopen it before saving");
  let next;
  if (remove) {
    confirm(data.confirmation, `REMOVE ${previous.label}`);
    next = profiles.filter(item => item !== previous);
  } else {
    if (!data || typeof data.label !== "string" || !safeCatalogText(data.label.trim(), 80) || !guestProfileKinds.includes(data.platform))
      throw err(400, "Enter a name and choose a guest platform");
    const label = data.label.trim();
    if (profiles.some(item => item !== previous && item.label.toLowerCase() === label.toLowerCase()))
      throw err(409, "A guest sign-in already has that name");
    const credential = validateGuestCredentialInput(data.credential);
    id = previous?.id || crypto.randomUUID();
    const entry = { id, label, platform:data.platform, revision:(previous?.revision || 0) + 1, secret:encryptGuestCredential("profile:" + id, credential) };
    next = previous ? profiles.map(item => item === previous ? entry : item) : [...profiles, entry];
  }
  const changed = { ...guestCredentialState, profiles:next };
  atomicWriteJson(GUEST_CREDENTIAL_STORE, changed);
  guestCredentialState = changed;
  audit(remove ? "guest.profile_removed" : "guest.profile_saved", { actor:owner.username, profileId:id });
  return { profiles:next.map(profileSummary) };
}
/* ---------- Guest setup records ----------
   What LabOps needs to reach a guest, other than its sign-in: the certificate an administrator
   confirmed for that guest's WinRM listener, the address to use when the guest has several, and
   the installers an administrator added. None of it is secret. It lives in its own owner-only
   file so the encrypted sign-in store keeps a single purpose. */
const GUEST_SETUP_FILE = nodePath.join(nodePath.dirname(STATE_FILE), "guest-setup.json");
const INSTALLER_KINDS = ["agent", "endpoint", "browser"];
/* Installer files an administrator uploaded. Each lives in its own folder in the state volume; the guest runner
   copies it to the machine over the connection it already has, so a machine never has to reach back to LabOps. */
const INSTALLERS_DIR = nodePath.join(nodePath.dirname(STATE_FILE), "installers");
const INSTALLER_UPLOAD_MAX = Math.max(1, Math.min(4096, Number(env.LABOPS_INSTALLER_UPLOAD_MAX_MB) || 1024)) * 1024 * 1024;
const INSTALLER_UPLOAD_TTL_MS = 30 * 60 * 1000;
const pendingInstallerUploads = new Map();
const INSTALLER_FILE_TYPES = ["msi", "exe", "ps1", "deb", "rpm", "sh"];
const SSH_HOST_KEY = /^(ssh-ed25519|ecdsa-sha2-nistp(?:256|384|521)|ssh-rsa) ([A-Za-z0-9+/]{40,1200}={0,2})$/;
let guestSetupState = { schemaVersion: 1, targets: {}, installers: {}, customInstallers: [] };
const guestChecks = new Map();
const verificationPending = new Set();
const verificationStates = ["unchecked", "verified", "rejected", "unreachable", "unknown", "stale"];
const connectionStates = ["trusted", "certificate-changed", "certificate-authority", "certificate-unconfirmed", "failed"];
const listenerReasons = ["tls-trust", "failed", "refused", "timeout", "unreachable", "not-https", "certificate-untrusted", "certificate-name", "certificate-expired", "certificate-changed"];
function validWindowsObservation(row) {
  return recordMap(row) && /^[a-f0-9]{64}$/.test(row.binding) && /^[a-f0-9]{64}$/.test(row.machine) &&
    net.isIP(row.address) === 4 && Number.isInteger(row.port) && row.port > 0 && row.port <= 65535 &&
    verificationStates.includes(row.state) && validTime(row.at) && validTime(row.connectionAt) &&
    (row.connection === null || connectionStates.includes(row.connection)) &&
    (row.fingerprint === null || /^[a-f0-9]{64}$/.test(row.fingerprint)) &&
    (row.listenerReason === null || listenerReasons.includes(row.listenerReason)) &&
    (row.reason === null || ["interrupted","credential-reset","certificate-changed","trust-required","listener-failed"].includes(row.reason) || Boolean(diagnosticMessage(row.reason))) &&
    (!row.accounts || row.accounts.version === ACCOUNT_EVIDENCE_VERSION && validTime(row.accounts.at) &&
      ["read","denied","failed"].includes(row.accounts.state) && (row.accounts.diagnostic === null || Boolean(diagnosticMessage(row.accounts.diagnostic))));
}
function saveWindowsObservation(key, observation) {
  const next = { ...guestSetupState, observations:{ ...guestSetupState.observations, [key]:observation } };
  atomicWriteJson(GUEST_SETUP_FILE, next);
  guestSetupState = next;
}
function loadGuestSetup() {
  if (!fs.existsSync(GUEST_SETUP_FILE)) return;
  let parsed;
  try { parsed = JSON.parse(fs.readFileSync(GUEST_SETUP_FILE, "utf8")); }
  catch { throw new Error("Guest setup file is unreadable or corrupt"); }
  const plain = (value) => value && typeof value === "object" && !Array.isArray(value);
  if (!plain(parsed) || parsed.schemaVersion !== 1 || !plain(parsed.targets) || !plain(parsed.installers))
    throw new Error("Guest setup file has an invalid schema");
  if (parsed.observations !== undefined && (!plain(parsed.observations) || Object.entries(parsed.observations).some(([key, value]) =>
      !/^vm:\d+$/.test(key) || !validWindowsObservation(value)))) throw new Error("Invalid Windows verification evidence");
  for (const [key, record] of Object.entries(parsed.targets)) {
    if (!/^(vm|image):\d+$/.test(key) || !plain(record) || Object.keys(record).some((name) => !["certSha256", "confirmedAt", "address", "os", "sshHostKey", "revision", "trustMachine", "trustAddress"].includes(name)) ||
        (record.trustMachine !== undefined && !/^[a-f0-9]{64}$/.test(record.trustMachine)) ||
        (record.trustAddress !== undefined && net.isIP(record.trustAddress) !== 4) ||
        (record.revision !== undefined && !/^[a-f0-9-]{36}$/.test(record.revision)) ||
        (record.os !== undefined && !["windows", "linux"].includes(record.os)) ||
        (record.sshHostKey !== undefined && (!SSH_HOST_KEY.test(record.sshHostKey) || !validTime(record.confirmedAt))) ||
        (record.certSha256 !== undefined && (!/^[0-9a-f]{64}$/.test(record.certSha256) || !validTime(record.confirmedAt))) ||
        (record.address !== undefined && net.isIP(record.address) !== 4))
      throw new Error("Guest setup file has an invalid record");
  }
  for (const [kind, record] of Object.entries(parsed.installers)) {
    if (!INSTALLER_KINDS.includes(kind) || !plain(record) || !validInstaller(kind, record) || !validTime(record.updatedAt))
      throw new Error("Guest setup file has an invalid installer");
  }
  if (parsed.customInstallers !== undefined && (!Array.isArray(parsed.customInstallers) || parsed.customInstallers.some((item) => !validInstallerItem(item))))
    throw new Error("Guest setup file has an invalid installer entry");
  fs.chmodSync(GUEST_SETUP_FILE, 0o600);
  guestSetupState = { ...parsed, customInstallers: parsed.customInstallers || [] };
  if (syncInstallerItems()) persistGuestSetup();
}
function persistGuestSetup() { atomicWriteJson(GUEST_SETUP_FILE, guestSetupState); }

// Applied reversible Manage settings per VM (e.g. Always signed in). Updated when a lab-bench
// configure run completes; the UI shows the toggle as on/off from this, and turning one off
// submits the matching restore action. Holds no secrets.
const GUEST_OPTION_STATE_FILE = nodePath.join(nodePath.dirname(STATE_FILE), "guest-option-state.json");
let guestOptionState = { schemaVersion: 1, byVmid: {} };
function loadGuestOptionState() {
  try {
    const parsed = JSON.parse(fs.readFileSync(GUEST_OPTION_STATE_FILE, "utf8"));
    if (parsed && parsed.schemaVersion === 1 && parsed.byVmid && typeof parsed.byVmid === "object") guestOptionState = parsed;
  } catch {}
}
function persistGuestOptionState() { atomicWriteJson(GUEST_OPTION_STATE_FILE, guestOptionState); }
function guestOptionsApplied(vmid) {
  const row = guestOptionState.byVmid[String(vmid)];
  return row && typeof row === "object" ? row : {};
}
function markGuestOptionsApplied(vmid, options) {
  const key = String(vmid), cur = { ...guestOptionsApplied(vmid) };
  let changed = false;
  for (const id of options || []) {
    if (id === "signed-in") { cur["signed-in"] = true; changed = true; }
    if (id === "signed-in-restore") { cur["signed-in"] = false; changed = true; }
  }
  if (!changed) return;
  guestOptionState = { ...guestOptionState, byVmid: { ...guestOptionState.byVmid, [key]: cur } };
  persistGuestOptionState();
}

function guestSetupRecord(kind, id) { return guestSetupState.targets[`${kind}:${id}`] || {}; }
function updateGuestSetupRecord(kind, id, change) {
  const key = `${kind}:${id}`, next = { ...guestSetupRecord(kind, id), ...change, revision:crypto.randomUUID() };
  for (const name of Object.keys(next)) if (next[name] === undefined) delete next[name];
  const changed = { ...guestSetupState, targets:{ ...guestSetupState.targets, [key]:next } };
  atomicWriteJson(GUEST_SETUP_FILE, changed);
  guestSetupState = changed;
}
const SETTING_KEYS = new Set([
  "PROXMOX_URL", "PROXMOX_TOKEN_ID", "PROXMOX_TOKEN_SECRET",
  "LABOPS_ALLOWED_NODES", "LABOPS_ALLOWED_VM_IDS", "LABOPS_ALLOWED_TEMPLATE_IDS",
  "LABOPS_ALLOWED_STORAGES", "LABOPS_MUTATIONS_ENABLED", "LABOPS_SETTINGS_ACTIVE",
  "PROXMOX_CERT_SHA256", "LABOPS_NEW_VM_IDS", "LABOPS_DELETE_NEW_VMS", "LABOPS_GUEST_SETUP",
]);
function parseSettings(text) {
  const values = {};
  for (const line of String(text || "").split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const split = line.indexOf("=");
    if (split <= 0) throw err(500, "Private settings file is invalid");
    const key = line.slice(0, split).trim(), value = line.slice(split + 1);
    if (!SETTING_KEYS.has(key) || Object.hasOwn(values, key) || /[\0\r\n]/.test(value))
      throw err(500, "Private settings file is invalid");
    values[key] = value;
  }
  return values;
}
function readSettings() {
  if (!fs.existsSync(SETTINGS_FILE)) return {};
  fs.chmodSync(SETTINGS_FILE, 0o600);
  return parseSettings(fs.readFileSync(SETTINGS_FILE, "utf8"));
}
function atomicWriteText(path, content) {
  const directory = nodePath.dirname(path);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  fs.chmodSync(directory, 0o700);
  const temporary = nodePath.join(directory, `.${nodePath.basename(path)}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`);
  const fd = fs.openSync(temporary, "wx", 0o600);
  try { fs.writeFileSync(fd, content, "utf8"); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(temporary, path);
  fs.chmodSync(path, 0o600);
  const dirfd = fs.openSync(directory, "r");
  try { fs.fsyncSync(dirfd); } finally { fs.closeSync(dirfd); }
}
function writeSettings(values) {
  const original = fs.existsSync(SETTINGS_FILE) ? fs.readFileSync(SETTINGS_FILE, "utf8") : "";
  parseSettings(original);
  const backupDirectory = nodePath.join(nodePath.dirname(SETTINGS_FILE), ".labops", "settings-backups");
  fs.mkdirSync(backupDirectory, { recursive: true, mode: 0o700 });
  fs.chmodSync(backupDirectory, 0o700);
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  atomicWriteText(nodePath.join(backupDirectory, `${stamp}-${crypto.randomBytes(6).toString("hex")}.env`), original);
  const content = Object.entries(values).map(([key, value]) => `${key}=${value}`).join("\n") + "\n";
  atomicWriteText(SETTINGS_FILE, content);
}
const AUTH_SCHEMA = 2, SESSION_COOKIE = "labops_session", SETUP_COOKIE = "labops_setup";
const loginBuckets = new Map(), setupGrants = new Map();
/* Easy sign-in: passkeys, remembered devices and Tailscale auto-login (api/easy-signin.js). */
const easy = require("./easy-signin.js");
const REMEMBER_MS = number(env.LABOPS_REMEMBER_MS || easy.REMEMBER_DAYS * 86400000, "LABOPS_REMEMBER_MS", TEST ? 100 : 3600000, 90 * 86400000);
const PASSKEY_RP_ID = String(env.LABOPS_PASSKEY_RP_ID || "").trim().toLowerCase();
if (PASSKEY_RP_ID && !/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(PASSKEY_RP_ID)) die("LABOPS_PASSKEY_RP_ID must be a domain name");
let tailscaleProxies;
try { tailscaleProxies = easy.createTrustedProxies(env.LABOPS_TAILSCALE_TRUSTED_PROXIES || undefined); } catch (error) { die(error.message); }
const passkeyLib = easy.createPasskeys(), passkeyChallenges = easy.createChallengeStore();
const tailscaleStore = easy.createTailscaleStore({ file: nodePath.join(nodePath.dirname(AUTH_FILE), "tailscale-login.json"), atomicWriteJson });
const NO_AUTOLOGIN_COOKIE = "labops_no_autologin", tailscaleNotices = new Map();
function passwordHash(password, salt = crypto.randomBytes(32)) {
  const hash = crypto.scryptSync(password, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return { salt: salt.toString("base64url"), hash: hash.toString("base64url") };
}
function validUsername(value) {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{2,62}$/.test(value);
}
function validPassword(value) {
  return typeof value === "string" && value.length >= 12 && value.length <= 128;
}
function validateAuth(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) || value.schemaVersion !== AUTH_SCHEMA ||
      !Array.isArray(value.users) || !Array.isArray(value.sessions))
    throw new Error("Authentication state has an invalid schema");
  for (const user of value.users) {
    if (!user || typeof user !== "object" || !validUsername(user.username) ||
        !["owner", "operator"].includes(user.role) || typeof user.disabled !== "boolean" ||
        typeof user.mustChangePassword !== "boolean" || !Number.isSafeInteger(user.revision) || user.revision < 1 ||
        !Array.isArray(user.grants) || user.grants.some(g => !g || !Number.isSafeInteger(g.vmid) || !/^[a-f0-9]{64}$/.test(g.key)) ||
        typeof user.passwordSalt !== "string" || typeof user.passwordHash !== "string" ||
        !validTime(user.createdAt) || !Number.isInteger(user.failedAttempts) || user.failedAttempts < 0 ||
        !Number.isInteger(user.lockedUntil) || user.lockedUntil < 0)
      throw new Error("Authentication user state is invalid");
    easy.validatePasskeys(user);
  }
  const passkeyIds = value.users.flatMap(user => (user.passkeys || []).map(key => key.id));
  if (new Set(passkeyIds).size !== passkeyIds.length) throw new Error("Authentication passkey state is invalid");
  if (value.users.length && !value.users.some(u => u.role === "owner" && !u.disabled))
    throw new Error("Authentication state has no active owner");
  if (new Set(value.users.map((user) => user.username.toLowerCase())).size !== value.users.length)
    throw new Error("Authentication usernames must be unique");
  for (const session of value.sessions) {
    if (!session || typeof session !== "object" || !/^[0-9a-f]{64}$/.test(session.tokenHash || "") ||
        !validUsername(session.username) || !Number.isInteger(session.createdAt) ||
        !Number.isInteger(session.lastSeenAt) || !Number.isInteger(session.expiresAt) ||
        (session.remember !== undefined && typeof session.remember !== "boolean"))
      throw new Error("Authentication session state is invalid");
  }
  return value;
}
function loadAuth() {
  if (!fs.existsSync(AUTH_FILE)) {
    const initial = { schemaVersion: AUTH_SCHEMA, users: [], sessions: [] };
    atomicWriteJson(AUTH_FILE, initial);
    return initial;
  }
  let parsed;
  try { parsed = JSON.parse(fs.readFileSync(AUTH_FILE, "utf8")); }
  catch { throw new Error("Authentication state is unreadable or corrupt"); }
  fs.chmodSync(AUTH_FILE, 0o600);
  if (parsed?.schemaVersion === 1 && Array.isArray(parsed.users)) {
    const migrated = { ...parsed, schemaVersion: AUTH_SCHEMA, users: parsed.users.map(u => ({ ...u, ...accountDefaults() })) };
    validateAuth(migrated);
    atomicWriteJson(AUTH_FILE, migrated);
    return migrated;
  }
  return validateAuth(parsed);
}
let authState;
try { authState = loadAuth(); }
catch (error) { die(error.message); }
function persistAuth() {
  validateAuth(authState);
  atomicWriteJson(AUTH_FILE, authState);
}
function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}
function safeEqualText(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}
function cookies(req) {
  const result = {};
  for (const part of String(req.headers.cookie || "").split(";")) {
    const index = part.indexOf("=");
    if (index <= 0) continue;
    const name = part.slice(0, index).trim();
    try { result[name] = decodeURIComponent(part.slice(index + 1).trim()); } catch {}
  }
  return result;
}
function cookie(value, maxAge = 0, name = SESSION_COOKIE, forceSecure = false) {
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.max(0, Math.floor(maxAge / 1000))}${SECURE_COOKIES || forceSecure ? "; Secure" : ""}`;
}
// A long-lived cookie is always Secure when the request came in over HTTPS, even if LABOPS_SECURE_COOKIES is off.
function viaHttps(req) { return String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase() === "https"; }
function sessionCookie(session, rawToken, req) {
  return session.remember ? cookie(rawToken, REMEMBER_MS, SESSION_COOKIE, viaHttps(req)) : cookie(rawToken, SESSION_ABSOLUTE_MS);
}
function csrfFor(rawToken) {
  return crypto.createHash("sha256").update("labops-csrf\0").update(rawToken).digest("base64url");
}
function setupCsrfFor(rawToken) {
  return crypto.createHash("sha256").update("labops-setup-csrf\0").update(rawToken).digest("base64url");
}
function setupProxyTrusted(req) {
  if (SETUP_MODE !== "local" || req.headers["x-labops-local-setup"] !== "1") return false;
  // A network installation creates its first owner via docker compose exec inside this container.
  // The socket peer survives forged HTTP headers. Legacy loopback installs use their local nginx.
  return !NETWORK_INSTALL || ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress);
}
function requestOrigin(req, requireOrigin = false, fixedOrigin = PUBLIC_ORIGIN) {
  const host = String(req.headers.host || "");
  const expected = fixedOrigin || `${String(req.headers["x-forwarded-proto"] || "http")}://${host}`;
  let parsed;
  try { parsed = new URL(expected); } catch { return null; }
  if (!host || host.toLowerCase() !== parsed.host.toLowerCase()) return null;
  const origin = req.headers.origin;
  if ((requireOrigin && origin !== expected) || (origin && origin !== expected)) return null;
  return expected;
}
function setupRequestOrigin(req, requireOrigin = false) {
  // The terminal helper talks to this container even when browser sessions use an external proxy.
  const expected = requestOrigin(req, requireOrigin, NETWORK_INSTALL ? "" : PUBLIC_ORIGIN);
  return expected && SETUP_ORIGINS.includes(expected) ? expected : null;
}
function pairingRecord() {
  if (!fs.existsSync(PAIRING_FILE)) return null;
  let value;
  try { value = JSON.parse(fs.readFileSync(PAIRING_FILE, "utf8")); } catch { return null; }
  try { fs.chmodSync(PAIRING_FILE, 0o600); } catch { return null; }
  if (!value || value.schemaVersion !== 1 || typeof value.salt !== "string" ||
      !/^[0-9a-f]{64}$/.test(value.codeHash || "") || !Number.isInteger(value.expiresAt) || value.expiresAt <= Date.now())
    return null;
  return value;
}
function exchangePairingCode(req, supplied) {
  if (SETUP_MODE !== "pairing" || !setupRequestOrigin(req, true)) return false;
  const record = pairingRecord();
  if (!record || typeof supplied !== "string" || supplied.length > 128) return false;
  const candidate = sha256(`${record.salt}\0${supplied.trim().toUpperCase()}`);
  if (!safeEqualText(candidate, record.codeHash)) return false;
  return true;
}
function issueSetupGrant(res) {
  const raw = crypto.randomBytes(32).toString("base64url"), expiresAt = Date.now() + 10 * 60 * 1000;
  setupGrants.set(sha256(raw), expiresAt);
  for (const [hash, expiry] of setupGrants) if (expiry <= Date.now()) setupGrants.delete(hash);
  res.setHeader("Set-Cookie", cookie(raw, 10 * 60 * 1000, SETUP_COOKIE));
  return setupCsrfFor(raw);
}
function consumeSetupGrant(req) {
  const raw = cookies(req)[SETUP_COOKIE];
  if (!raw || raw.length < 32 || raw.length > 256) return false;
  const hash = sha256(raw), expiresAt = setupGrants.get(hash);
  setupGrants.delete(hash);
  return Boolean(expiresAt && expiresAt > Date.now() && safeEqualText(req.headers["x-csrf-token"], setupCsrfFor(raw)));
}
function cleanSessions(now = Date.now()) {
  const before = authState.sessions.length;
  authState.sessions = authState.sessions.filter((session) =>
    session.expiresAt > now && (session.remember || session.lastSeenAt + SESSION_IDLE_MS > now) &&
    authState.users.some((user) => user.username === session.username && !user.disabled));
  if (authState.sessions.length !== before) persistAuth();
}
function sessionAuth(req) {
  const raw = cookies(req)[SESSION_COOKIE];
  if (!raw || raw.length < 32 || raw.length > 256) return null;
  const now = Date.now(), tokenHash = sha256(raw);
  cleanSessions(now);
  const session = authState.sessions.find((item) => safeEqualText(item.tokenHash, tokenHash));
  if (!session) return null;
  // A remembered device slides: every use pushes its expiry out by the full period again.
  if (now - session.lastSeenAt >= (session.remember ? Math.min(60000, Math.floor(REMEMBER_MS / 4)) : 60000)) {
    session.lastSeenAt = now;
    if (session.remember) session.expiresAt = now + REMEMBER_MS;
    persistAuth();
  }
  return { type: "session", username: session.username, user: authState.users.find(u => u.username === session.username), rawToken: raw, session };
}
function serviceAuth(req) {
  return equal(req.headers["x-api-key"]) ? { type: "service" } : null;
}
function clientAddress(req) {
  return String(req.headers["x-real-ip"] || req.socket.remoteAddress || "unknown").slice(0, 96);
}
function rateLimited(address) {
  const now = Date.now(), bucket = loginBuckets.get(address);
  if (!bucket || now - bucket.startedAt > 15 * 60 * 1000) return false;
  return bucket.blockedUntil > now;
}
function failedLogin(address) {
  const now = Date.now(), current = loginBuckets.get(address);
  const bucket = !current || now - current.startedAt > 15 * 60 * 1000
    ? { startedAt: now, attempts: 0, blockedUntil: 0 } : current;
  bucket.attempts += 1;
  if (bucket.attempts >= 10) bucket.blockedUntil = now + 15 * 60 * 1000;
  loginBuckets.set(address, bucket);
}
function clearLoginFailures(address) {
  loginBuckets.delete(address);
}
function originAllowed(req) {
  return Boolean(requestOrigin(req, Boolean(req.headers.origin)));
}
function requireCsrf(req, auth) {
  if (auth.type === "service") return;
  if (!safeEqualText(req.headers["x-csrf-token"], csrfFor(auth.rawToken)))
    throw err(403, "CSRF validation failed");
}
function loginUser(username, password, address, options = {}) {
  const now = Date.now(), normalized = typeof username === "string" ? username.trim().toLowerCase() : "";
  const user = authState.users.find((item) => item.username.toLowerCase() === normalized);
  const fallback = { salt: Buffer.alloc(32).toString("base64url"), hash: Buffer.alloc(64).toString("base64url") };
  const salt = Buffer.from(user?.passwordSalt || fallback.salt, "base64url");
  const candidate = passwordHash(typeof password === "string" ? password : "", salt).hash;
  const valid = Boolean(user) && !user.disabled && user.lockedUntil <= now && safeEqualText(candidate, user.passwordHash);
  if (!valid) {
    failedLogin(address);
    if (user) {
      user.failedAttempts += 1;
      if (user.failedAttempts >= 5) user.lockedUntil = now + Math.min(15 * 60 * 1000, 30000 * 2 ** Math.min(user.failedAttempts - 5, 5));
      persistAuth();
    }
    return null;
  }
  user.failedAttempts = 0;
  user.lockedUntil = 0;
  clearLoginFailures(address);
  return { user, ...issueSession(user, options) };
}
/* A new password or passkey sign-in (without Remember) replaces the person's ordinary session, as before. Remembered devices and
   Tailscale sign-ins are kept side by side (at most MAX_REMEMBERED each) until revoked or expired, so using LabOps
   on a second device never signs the first one out. A browser signing in again replaces its own entry. */
function issueSession(user, { remember = false, req = null, via = "password" } = {}) {
  const now = Date.now(), rawToken = crypto.randomBytes(32).toString("base64url");
  const presented = req ? cookies(req)[SESSION_COOKIE] : "", presentedHash = presented ? sha256(presented) : "";
  const durable = (item) => item.remember === true || item.via === "tailscale";
  let keep = authState.sessions.filter((item) => (item.username !== user.username || durable(item) || remember || via === "tailscale") &&
    !(presentedHash && item.username === user.username && safeEqualText(item.tokenHash, presentedHash)));
  if (remember || via === "tailscale") {
    const same = (item) => item.username === user.username && (remember ? item.remember === true : item.via === "tailscale");
    const mine = keep.filter(same).sort((a, b) => a.lastSeenAt - b.lastSeenAt);
    const drop = new Set(mine.slice(0, Math.max(0, mine.length - (easy.MAX_REMEMBERED - 1))));
    keep = keep.filter((item) => !drop.has(item));
  }
  const session = {
    tokenHash: sha256(rawToken), id: crypto.randomBytes(9).toString("base64url"), username: user.username, createdAt: now,
    lastSeenAt: now, expiresAt: now + (remember ? REMEMBER_MS : SESSION_ABSOLUTE_MS), via,
    label: easy.deviceLabel(req?.headers?.["user-agent"]), ...(remember ? { remember: true, cookieAt: now } : {}),
  };
  authState.sessions = [...keep, session];
  persistAuth();
  return { rawToken, session };
}
// Keeps a remembered device's browser cookie sliding along with the server-side expiry (at most about once a day).
function refreshRememberCookie(req, res, auth) {
  const session = auth && auth.session;
  if (!session || !session.remember) return;
  const now = Date.now();
  if (now - (session.cookieAt || 0) < Math.min(86400000, Math.floor(REMEMBER_MS / 30))) return;
  session.cookieAt = now;
  persistAuth();
  res.setHeader("Set-Cookie", cookie(auth.rawToken, REMEMBER_MS, SESSION_COOKIE, viaHttps(req)));
}
function passkeyEnv(req) {
  return easy.passkeyEnvironment({ origin: requestOrigin(req), rpIdOverride: PASSKEY_RP_ID, allowLocalhost: DEMO || TEST });
}
function recordAuthChange(actor, action, account) {
  authState.changes = [...(authState.changes || []), { actor, action, account, at: new Date().toISOString() }].slice(-100);
  persistAuth();
}
function updateUser(username, change) {
  authState = { ...authState, users: authState.users.map((item) => item.username === username ? change(item) : item) };
  persistAuth();
  return authState.users.find((item) => item.username === username);
}
function tailscaleNotice(key, event, details) {
  const now = Date.now();
  if (tailscaleNotices.size > 200) tailscaleNotices.clear();
  if (now - (tailscaleNotices.get(key) || 0) < 60000) return;
  tailscaleNotices.set(key, now);
  audit(event, details);
}
/* Sign in from the Tailscale header. Only when the setting is on, the request came from a trusted proxy and
   the tailnet login is on the allow-list; every other case falls through to the normal sign-in. */
async function tailscaleAutoLogin(req, res) {
  if (!tailscaleStore.get().enabled || req.headers["sec-fetch-site"] === "cross-site" || cookies(req)[NO_AUTOLOGIN_COOKIE]) return null;
  const decision = await easy.tailscaleDecision({ settings: tailscaleStore.get(), trusted: tailscaleProxies,
    peer: req.socket.remoteAddress, header: req.headers["tailscale-user-login"], users: authState.users });
  if (decision.status === "untrusted")
    tailscaleNotice("untrusted:" + easy.normalizeAddress(req.socket.remoteAddress), "auth.tailscale_header_ignored", { peer: easy.normalizeAddress(req.socket.remoteAddress), reason: "not a trusted proxy" });
  else if (decision.status === "unmapped" || decision.status === "unavailable")
    tailscaleNotice("unmapped:" + decision.login, "auth.tailscale_login_not_allowed", { tailnetLogin: decision.login, reason: decision.status });
  if (decision.status !== "ok") return null;
  const { rawToken, session } = issueSession(decision.user, { req, via: "tailscale" });
  recordAuthChange("tailscale", "tailscale-login", decision.user.username);
  audit("auth.tailscale_autologin", { username: decision.user.username, tailnetLogin: decision.login });
  res.setHeader("Set-Cookie", cookie(rawToken, SESSION_ABSOLUTE_MS));
  return { type: "session", username: decision.user.username, user: decision.user, rawToken, session };
}
/* Signed-in routes for passkeys, remembered devices and the Tailscale setting (any person, except the last). */
async function easySignInRoute(req, res, path, auth) {
  const username = auth.username, address = clientAddress(req);
  const me = () => authState.users.find((item) => item.username === username);
  const route = path.match(/^\/auth\/(passkeys|devices)(?:\/([A-Za-z0-9_-]{1,1100}|register\/options|register\/verify|revoke-others))?(?:\/(rename))?$/);
  if (route && route[1] === "passkeys") {
    const sub = route[2], keys = () => me().passkeys || [];
    if (!sub && req.method === "GET") {
      const env = passkeyEnv(req);
      return send(res, 200, { passkeys: keys().map((key) => easy.passkeyView(key, env.rpId)), max: easy.MAX_PASSKEYS,
        support: env.available ? { available: true, rpId: env.rpId } : { available: false, reason: env.reason, message: env.message } });
    }
    if (sub === "register/options" && req.method === "POST") {
      const data = await body(req), env = passkeyEnv(req);
      checkAdministratorPassword(username, data.currentPassword, address);
      if (!env.available) throw err(400, env.message);
      const name = easy.cleanPasskeyName(data.name);
      if (keys().length >= easy.MAX_PASSKEYS) throw err(409, `You can keep up to ${easy.MAX_PASSKEYS} passkeys. Remove one first.`);
      const user = me().passkeyUserId ? me() : updateUser(username, (item) => ({ ...item, passkeyUserId: easy.newPasskeyUserId() }));
      const options = await passkeyLib.registrationOptions({ env, user, existing: keys() });
      return send(res, 200, { options, challengeId: passkeyChallenges.put({ kind: "reg", username, name, challenge: options.challenge, rpId: env.rpId, origin: env.origin }) });
    }
    if (sub === "register/verify" && req.method === "POST") {
      const data = await body(req), entry = passkeyChallenges.take(data.challengeId, "reg"), env = passkeyEnv(req);
      if (!entry || entry.username !== username || !env.available || entry.rpId !== env.rpId || entry.origin !== env.origin)
        throw err(400, "Adding the passkey timed out. Try again.");
      const info = await passkeyLib.verifyRegistration({ env, challenge: entry.challenge, response: data.response });
      if (authState.users.some((item) => (item.passkeys || []).some((key) => key.id === info.id))) throw err(409, "That passkey is already registered");
      const record = { ...info, rpId: env.rpId, name: entry.name, createdAt: new Date().toISOString(), lastUsedAt: null };
      updateUser(username, (item) => ({ ...item, passkeys: [...(item.passkeys || []), record] }));
      recordAuthChange(username, "passkey-added", username);
      audit("auth.passkey_added", { username, rpId: env.rpId });
      return send(res, 201, { ok: true, passkey: easy.passkeyView(record, env.rpId) });
    }
    if (sub && !sub.startsWith("register/") && req.method === "POST" && route[3] === "rename") {
      const data = await body(req), name = easy.cleanPasskeyName(data.name);
      if (!keys().some((key) => key.id === sub)) throw err(404, "Passkey not found");
      updateUser(username, (item) => ({ ...item, passkeys: item.passkeys.map((key) => key.id === sub ? { ...key, name } : key) }));
      audit("auth.passkey_renamed", { username });
      return send(res, 200, { ok: true });
    }
    if (sub && !sub.startsWith("register/") && req.method === "DELETE" && !route[3]) {
      if (!keys().some((key) => key.id === sub)) throw err(404, "Passkey not found");
      updateUser(username, (item) => ({ ...item, passkeys: item.passkeys.filter((key) => key.id !== sub) }));
      recordAuthChange(username, "passkey-removed", username);
      audit("auth.passkey_removed", { username });
      return send(res, 200, { ok: true });
    }
    throw err(405, "Unsupported passkey request");
  }
  if (route && route[1] === "devices") {
    const sub = route[2], mine = () => authState.sessions.filter((item) => item.username === username);
    if (!sub && req.method === "GET") {
      const now = Date.now();
      return send(res, 200, { devices: mine().map((item) => ({ id: easy.deviceId(item), label: item.label || "Unknown device", via: item.via || "password",
        remembered: item.remember === true, current: item === auth.session, createdAt: new Date(item.createdAt).toISOString(),
        lastSeenAt: new Date(item.lastSeenAt).toISOString(), expiresAt: new Date(item.expiresAt).toISOString() }))
        .sort((a, b) => Number(b.current) - Number(a.current) || b.lastSeenAt.localeCompare(a.lastSeenAt)), rememberDays: Math.round(REMEMBER_MS / 86400000), now });
    }
    if (sub === "revoke-others" && req.method === "POST") {
      const others = mine().filter((item) => item !== auth.session);
      authState.sessions = authState.sessions.filter((item) => !others.includes(item));
      persistAuth();
      audit("auth.devices_revoked", { username, count: others.length });
      return send(res, 200, { ok: true, revoked: others.length });
    }
    if (sub && req.method === "DELETE") {
      const target = mine().find((item) => easy.deviceId(item) === sub);
      if (!target) throw err(404, "Device not found");
      authState.sessions = authState.sessions.filter((item) => item !== target);
      persistAuth();
      audit("auth.device_revoked", { username, remembered: target.remember === true });
      if (target === auth.session) res.setHeader("Set-Cookie", cookie("", 0));
      return send(res, 200, { ok: true, signedOut: target === auth.session });
    }
    throw err(405, "Unsupported device request");
  }
  if (path === "/auth/tailscale") {
    ownerSession(req);
    if (req.method === "GET") {
      const header = req.headers["tailscale-user-login"], trusted = header !== undefined && await tailscaleProxies.has(req.socket.remoteAddress);
      return send(res, 200, { ...tailscaleStore.get(), trustedProxies: tailscaleProxies.list,
        users: authState.users.filter((item) => !item.disabled).map((item) => item.username),
        header: { present: header !== undefined, trusted, login: trusted && typeof header === "string" ? header.trim().toLowerCase().slice(0, 128) : null } });
    }
    if (req.method === "PUT") {
      const data = await body(req);
      checkAdministratorPassword(username, data.ownerPassword, address);
      const mappings = easy.cleanMappings(data.mappings, authState.users.filter((item) => !item.disabled).map((item) => item.username));
      const enabled = data.enabled === true;
      if (enabled && !mappings.length) throw err(400, "Add at least one tailnet login before turning this on");
      const saved = tailscaleStore.save({ enabled, mappings }, username);
      recordAuthChange(username, enabled ? "tailscale-enabled" : "tailscale-disabled", username);
      audit("auth.tailscale_settings_changed", { username, enabled, mappings: mappings.length });
      return send(res, 200, saved);
    }
    throw err(405, "Unsupported request");
  }
  return undefined;
}
function createFirstAdmin(bodyValue, address) {
  if (authState.users.length) throw err(404, "Not found");
  const username = typeof bodyValue.username === "string" ? bodyValue.username.trim() : "";
  if (!validUsername(username)) throw err(400, "Username must be 3-63 letters, numbers, dots, dashes, or underscores");
  if (!validPassword(bodyValue.password)) throw err(400, "Password must be 12-128 characters");
  if (Object.hasOwn(bodyValue, "confirmPassword") && bodyValue.password !== bodyValue.confirmPassword)
    throw err(400, "Passwords do not match");
  const hashed = passwordHash(bodyValue.password);
  authState.users.push({
    ...accountDefaults(), username, passwordSalt: hashed.salt, passwordHash: hashed.hash,
    createdAt: new Date().toISOString(), failedAttempts: 0, lockedUntil: 0,
  });
  persistAuth();
  clearLoginFailures(address);
  setupGrants.clear();
  if (SETUP_MODE === "pairing") {
    try { fs.unlinkSync(PAIRING_FILE); } catch (error) {
      if (error.code !== "ENOENT") audit("auth.pairing_cleanup_failed");
    }
  }
  audit("auth.admin_created", { username });
  return username;
}
/* People are local to this installation. Access changes and web-session revocation
   are committed together in the private authentication file. */
function accountDefaults() {
  return { role: "owner", disabled: false, mustChangePassword: false, grants: [], revision: 1 };
}
function accountInfo(user) {
  return { username: user.username, role: user.role, disabled: user.disabled,
    mustChangePassword: user.mustChangePassword, vmids: user.grants.map(g => g.vmid), revision: user.revision };
}
function activeSession(req) {
  const auth = sessionAuth(req);
  if (!auth) throw err(401, "Sign in again");
  return auth;
}
const ONBOARDING_FILE = nodePath.join(nodePath.dirname(STATE_FILE), "onboarding.json");
function readOnboarding() {
  try {
    const v = JSON.parse(fs.readFileSync(ONBOARDING_FILE, "utf8"));
    return { wizardDone: v.wizardDone === true, checklistDismissed: v.checklistDismissed === true, simSetupSeen: v.simSetupSeen === true };
  } catch { return { wizardDone: false, checklistDismissed: false, simSetupSeen: false }; }
}
/* Activity: the owner can clear finished items, one at a time or all at once. Anything running,
   queued or still needing a person (manual reconciliation, an ambiguous outcome, a pending clone
   follow-up, a clone the Library is still deploying or checking) is never cleared. Cleared IDs are
   kept beside the LabOps state so they stay cleared after a restart; the task records themselves stay
   for the rest of LabOps (and still age out after TASK_HISTORY_LIMIT), and the audit log is untouched. */
const ACTIVITY_FILE = nodePath.join(nodePath.dirname(STATE_FILE), "activity.json");
const ACTIVITY_CLEARED_LIMIT = 2000;
function readActivityCleared() {
  try {
    const v = JSON.parse(fs.readFileSync(ACTIVITY_FILE, "utf8"));
    return new Set((Array.isArray(v.cleared) ? v.cleared : []).filter(id => typeof id === "string" && id.length > 0 && id.length <= 100));
  } catch { return new Set(); }
}
let activityCleared = readActivityCleared();
function saveActivityCleared() {
  const ids = [...activityCleared].slice(-ACTIVITY_CLEARED_LIMIT);
  activityCleared = new Set(ids);
  atomicWriteJson(ACTIVITY_FILE, { cleared: ids, updatedAt: new Date().toISOString() });
}
function activityClearable(t) {
  if (!t || t.state !== "complete" || t.outcome === "ambiguous" || t.outcome === "unverified") return false;
  if (t.followup && t.followup.phase !== "applied") return false;
  if (t.operation === "clone") {
    const instance = durableState.instances.find(i => i.taskId === t.id || (t.instanceId && i.id === t.instanceId));
    if (instance && ["deploying", "manual-reconciliation"].includes(instance.state)) return false;
  }
  return true;
}
// A cleared item stays hidden only while it is still finished: anything that later needs a person shows again.
const activityHidden = t => activityCleared.has(t.id) && activityClearable(t);
// Every row the Activity page lists, before cleared items are hidden: the tasks, plus finished Light up Fusion
// runs (read-only rows from the Demo data history), oldest first like the task list.
const activitySources = () => [...tasks.values(), ...demoData.activityEntries(demoStore.get().runs)]
  .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
function ownerSession(req) {
  const auth = activeSession(req);
  if (auth.user.role !== "owner" || auth.user.mustChangePassword) throw err(403, "Owner access required");
  return auth;
}
function commitAccount(user, previous, actor, action) {
  const users = previous ? authState.users.map(item => item === previous ? user : item) : [...authState.users, user];
  const next = { ...authState, users, sessions: authState.sessions.filter(s => s.username !== user.username) };
  next.changes = [...(authState.changes || []), { actor, action, account:user.username, at:new Date().toISOString() }].slice(-100);
  validateAuth(next);
  atomicWriteJson(AUTH_FILE, next);
  authState = next;
}
function setPersonPassword(user, password, temporary) {
  if (!validPassword(password)) throw err(400, "Choose a password with 12–128 characters");
  if (user.passwordHash && safeEqualText(passwordHash(password, Buffer.from(user.passwordSalt, "base64url")).hash, user.passwordHash))
    throw err(400, "Choose a different password");
  const hashed = passwordHash(password);
  return { ...user, passwordSalt: hashed.salt, passwordHash: hashed.hash, mustChangePassword: temporary, failedAttempts: 0, lockedUntil: 0 };
}
function checkAccessInput(data) {
  if (!["owner", "operator"].includes(data.role) || !Array.isArray(data.vmids) || data.vmids.length > 128 ||
      data.vmids.some(id => !Number.isSafeInteger(id) || id <= 0) || new Set(data.vmids).size !== data.vmids.length ||
      (data.role === "owner" && data.vmids.length)) throw err(400, "Choose a role and valid assigned machines");
}
function machineUuid(details) {
  return String(details?.smbios1 || "").match(/(?:^|,)uuid=([a-f0-9-]{36})(?:,|$)/i)?.[1] || details?.vmgenid || null;
}
async function machineKey(vm, connection) {
  if (DEMO) return sha256(`demo/${vm.vmid}/${vm.name}/${vm.demoIdentity || "seed"}`);
  const details = await client.request("GET", `/nodes/${encodeURIComponent(vm.node)}/qemu/${vm.vmid}/config`);
  return configMachineKey(details, vm.vmid, connection);
}
function configMachineKey(details, vmid, connection) {
  const uuid = machineUuid(details);
  if (typeof uuid !== "string" || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(uuid)) return null;
  return sha256(`${connection.url.origin}/${vmid}/${uuid.toLowerCase()}`);
}
async function identifyMachines(ids) {
  const machines = new Map();
  if (!ids.length) return machines;
  const connection = activeConnection;
  const vms = DEMO ? client.vms : (await client.request("GET", "/cluster/resources?type=vm")).filter(vm => isAllowedQemu(vm, false));
  if (connection !== activeConnection) throw err(409, "Proxmox connection changed. Refresh and try again");
  await Promise.all(vms.filter(vm => ids.includes(vm.vmid)).map(async vm => {
    const key = await machineKey(vm, connection);
    if (key) machines.set(vm.vmid, { vm, key });
  }));
  if (connection !== activeConnection) throw err(409, "Proxmox connection changed. Refresh and try again");
  return machines;
}
async function readGrants(ids, previous) {
  const retained = new Map(previous?.grants.map(grant => [grant.vmid, grant]) || []);
  const added = await identifyMachines(ids.filter(id => !retained.has(id)));
  return ids.map(id => {
    if (retained.has(id)) return retained.get(id);
    if (!added.has(id)) throw err(409, `VM ${id} is unavailable or has no verifiable machine identity`);
    return { vmid: id, key: added.get(id).key };
  });
}
async function savePerson(req, username, data) {
  const auth = ownerSession(req);
  if (!data || typeof data !== "object") throw err(400, "Invalid account request");
  checkAdministratorPassword(auth.username, data.ownerPassword, clientAddress(req));
  const creating = username === null;
  const name = creating && typeof data.username === "string" ? data.username.trim() : username;
  if (!validUsername(name)) throw err(400, "Choose a valid username of 3–63 characters");
  const lookup = () => authState.users.find(u => u.username.toLowerCase() === name.toLowerCase());
  const previous = lookup();
  if (creating && previous) throw err(409, "That username is already in use");
  if (!creating && !previous) throw err(404, "Account not found");
  if (name.toLowerCase() === auth.username.toLowerCase()) throw err(409, "Use the Account menu for your own account");
  if (!creating && data.revision !== previous.revision) throw err(409, "Account changed. Reopen it before saving");
  let next = previous ? { ...previous, revision: previous.revision + 1 } :
    { ...accountDefaults(), username: name, createdAt: new Date().toISOString() };
  const action = creating ? "create" : data.action;
  switch (action) {
    case "create":
    case "access":
      if ((action === "create") !== creating) throw err(400, "Invalid account action");
      checkAccessInput(data);
      next.role = data.role;
      next.grants = await readGrants(data.vmids, previous);
      if (creating) next = setPersonPassword(next, data.password, true);
      break;
    case "disable": next.disabled = true; break;
    case "enable": next.disabled = false; break;
    case "reset-password": next = setPersonPassword(next, data.password, true); break;
    case "revoke": break;
    default: throw err(400, "Unknown account action");
  }
  // Inventory lookup can yield while another owner signs out or edits this account.
  ownerSession(req);
  if (lookup() !== previous) throw err(409, "Account changed. Reopen it before saving");
  if (previous?.role === "owner" && (next.disabled || next.role !== "owner") &&
      !authState.users.some(u => u !== previous && u.role === "owner" && !u.disabled))
    throw err(409, "Keep at least one active owner");
  commitAccount(next, previous, auth.username, action);
  audit("people." + action, { actor: auth.username, account: next.username });
  return { person: accountInfo(next), ...(previous ? await revokePersonConsoles(next.username) : {}) };
}
async function revokePersonConsoles(username) {
  const consoles = durableState.sessions.filter(s => s.requestedBy === username && s.state === "active");
  await Promise.all(consoles.map(cleanupConsole));
  return { consoleCleanupPending: consoles.some(s => s.state === "manual-reconciliation") };
}

// Operator routes are opt-in. New owner endpoints automatically stay private.
async function assignedMachines(grants) {
  const machines = await identifyMachines(grants.map(g => g.vmid));
  return grants.filter(g => machines.get(g.vmid)?.key === g.key).map(g => machines.get(g.vmid).vm);
}
async function operatorRoute(req, res, path, auth) {
  const user = auth.user;
  if (path === "/inventory" && req.method === "GET") {
    const assigned = await assignedMachines(user.grants);
    const vms = assigned.map(vm => {
      const grant = user.grants.find(item => item.vmid === vm.vmid);
      let consoleReady = false, targetRevision = null;
      if (BROKER_READY) {
        try {
          const desktop = consoleTargetStatus(vm.vmid, { key: grant.key, os: "windows" });
          consoleReady = desktop.state === "saved";
          if (consoleReady) targetRevision = desktop.targetRevision;
        } catch { /* The owner can review an unavailable mapping. */ }
      }
      return { ...vmView(vm), consoleReady, ...(targetRevision ? { targetRevision } : {}) };
    });
    activeSession(req);
    return send(res, 200, { vms, nodes: [], synthetic: DEMO, mutationsEnabled: runtimeMutations });
  }
  if (path === "/tasks" && req.method === "GET") {
    const assignedTasks = [...tasks.values()].filter(t => !activityHidden(t) && t.requestedBy === user.username &&
      user.grants.some(g => g.vmid === t.vmid && g.key === t.assignmentKey));
    const mine = recentAndUnresolved(assignedTasks, 50).reverse();
    const current = await refreshTaskList(mine);
    activeSession(req);
    return send(res, 200, { tasks: current.map(t => ({ id:t.id, vmid:t.vmid, operation:t.operation,
      state:t.state, outcome:t.outcome, requestedBy:t.requestedBy, createdAt:t.createdAt, updatedAt:t.updatedAt, pollUnavailable:t.pollUnavailable })) });
  }
  const target = path.match(/^\/vms\/(\d+)\/(actions|console-sessions)$/);
  if (!target || req.method !== "POST") throw err(403, "Owner access required");
  const id = Number(target[1]), data = await body(req);
  const grant = user.grants.find(g => g.vmid === id);
  if (!grant) throw err(403, "Access to this machine is not available");
  const connection = activeConnection;
  const [vm] = await assignedMachines([grant]);
  if (!vm) throw err(403, "Access to this machine is not available");
  const recheck = () => {
    activeSession(req);
    if (connection !== activeConnection) throw err(409, "Proxmox connection changed. Refresh and try again");
  };
  recheck();
  if (target[2] === "console-sessions")
    return send(res, 201, { session: await openConsole(id, data, auth.username, recheck, grant.key) });
  if (!["start", "shutdown", "reboot"].includes(data.action)) throw err(403, "This action requires an owner");
  return send(res, 202, { task: await power(id, data, auth.username, grant.key, vm) });
}

function validTime(v) {
  return typeof v === "string" && Number.isFinite(Date.parse(v));
}
function validateState(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      value.schemaVersion !== STATE_SCHEMA ||
      typeof value.ownerId !== "string" || !/^[0-9a-f]{16}$/.test(value.ownerId) ||
      !Array.isArray(value.tasks) || !Array.isArray(value.sessions) ||
      !Array.isArray(value.library) || !Array.isArray(value.instances))
    throw new Error("Durable state has an invalid schema");
  if (!value.ownedClones || typeof value.ownedClones !== "object" || Array.isArray(value.ownedClones) ||
      Object.entries(value.ownedClones).some(([slot, proof]) => !/^[a-f0-9]{64}$/.test(slot) ||
        !/^[a-f0-9-]{36}$/.test(proof?.taskId || "") || !/^[a-f0-9]{64}$/.test(proof?.machineKey || "")))
    throw new Error("Durable clone ownership state is invalid");
  for (const t of value.tasks) {
    if (!t || typeof t !== "object" || !/^[0-9a-f-]{36}$/.test(t.id || "") ||
        !["submitting", "running", "complete", "manual-reconciliation"].includes(t.state) ||
        typeof t.operation !== "string" || typeof t.node !== "string" ||
        typeof t.upid !== "string" || !validTime(t.createdAt) || !validTime(t.updatedAt) ||
        !Number.isInteger(t.deadline)) throw new Error("Durable task state is invalid");
    if (t.followup && (!t.followup || typeof t.followup !== "object" ||
        !["pending", "applying", "applied"].includes(t.followup.phase) ||
        typeof t.followup.node !== "string" || !Number.isInteger(t.followup.vmid) ||
        !t.followup.fields || typeof t.followup.fields !== "object"))
      throw new Error("Durable task follow-up state is invalid");
    if (t.credentialInheritance && (!Number.isInteger(t.credentialInheritance.sourceTemplateId) ||
        !Number.isInteger(t.credentialInheritance.targetVmid) || !["pending", "applied"].includes(t.credentialInheritance.phase)))
      throw new Error("Durable task credential inheritance state is invalid");
    if (t.credentialRebinding && (!Number.isInteger(t.credentialRebinding.id) ||
        t.credentialRebinding.sourceType !== "image" || t.credentialRebinding.targetType !== "template" ||
        !["pending", "applied"].includes(t.credentialRebinding.phase)))
      throw new Error("Durable task credential rebinding state is invalid");
    if (t.reconciliation && (!t.reconciliation || typeof t.reconciliation !== "object" ||
        t.reconciliation.kind !== "clone-target-absent" || !validTime(t.reconciliation.verifiedAt) ||
        !validUsername(t.reconciliation.verifiedBy)))
      throw new Error("Durable task reconciliation state is invalid");
    if (t.accountProof && (!["vm-account-create", "vm-account-disable"].includes(t.operation) ||
        ![t.machineKey, t.accountProof.endpoint, t.accountProof.fingerprint].every(key => typeof key === "string" && /^[a-f0-9]{64}$/.test(key))))
      throw new Error("Durable account verification target is invalid");
    if (t.libraryEntryId !== undefined && !/^[0-9a-f-]{36}$/.test(t.libraryEntryId))
      throw new Error("Durable task library linkage is invalid");
    if (t.instanceId !== undefined && !/^[0-9a-f-]{36}$/.test(t.instanceId))
      throw new Error("Durable task instance linkage is invalid");
  }
  if (!validMediaTrust(value.mediaTrust)) throw new Error("Durable media fingerprints are invalid");
  if (value.desktopObservations !== undefined && (!value.desktopObservations || typeof value.desktopObservations !== "object" ||
      Array.isArray(value.desktopObservations) || Object.entries(value.desktopObservations).some(([id, observation]) =>
      !/^\d+$/.test(id) || !/^[a-f0-9]{64}$/.test(observation?.revision || "") || !validTime(observation?.issuedAt))))
    throw new Error("Durable desktop access observations are invalid");
  const prefix = `labops-${value.ownerId}-`;
  for (const s of value.sessions) {
    if (!s || typeof s !== "object" || !/^[0-9a-f-]{36}$/.test(s.id || "") ||
        typeof s.username !== "string" || !s.username.startsWith(prefix) ||
        !["creating", "connection-created", "user-created", "active", "cleanup-pending", "manual-reconciliation"].includes(s.state) ||
        (s.vmid !== undefined && !Number.isInteger(s.vmid)) ||
        typeof s.dataSource !== "string" || !validTime(s.createdAt) || !validTime(s.expiresAt) ||
        (s.connectionId !== null && typeof s.connectionId !== "string"))
      throw new Error("Durable console-session state is invalid");
  }
  for (const entry of value.library) {
    if (!entry || typeof entry !== "object" || !/^[0-9a-f-]{36}$/.test(entry.id || "") ||
        entry.kind !== "proxmox-template" || !safeCatalogText(entry.name, 80) ||
        !safeCatalogText(entry.version, 40) || !Number.isInteger(entry.source?.vmid) ||
        typeof entry.source.node !== "string" || typeof entry.source.name !== "string" ||
        !entry.defaults || !Number.isInteger(entry.defaults.cores) || !Number.isInteger(entry.defaults.memory) ||
        typeof entry.defaults.node !== "string" || typeof entry.defaults.storage !== "string" ||
        typeof entry.defaults.full !== "boolean" || !validTime(entry.createdAt) || !validTime(entry.updatedAt) ||
        !validTime(entry.validatedAt)) throw new Error("Durable library entry is invalid");
    // Version history fields are optional, so entries saved by earlier releases stay valid.
    if ((entry.family !== undefined && !/^[0-9a-f-]{36}$/.test(entry.family)) ||
        (entry.previousEntryId !== undefined && !/^[0-9a-f-]{36}$/.test(entry.previousEntryId)) ||
        (entry.changelog !== undefined && (typeof entry.changelog !== "string" || entry.changelog.length > 1000)) ||
        (entry.madeFrom !== undefined && !Number.isInteger(entry.madeFrom?.vmid)))
      throw new Error("Durable library entry history is invalid");
  }
  if (new Set(value.library.map((entry) => `${entry.name.toLowerCase()}\0${entry.version.toLowerCase()}`)).size !== value.library.length)
    throw new Error("Durable library name and version pairs must be unique");
  for (const instance of value.instances) {
    if (!instance || typeof instance !== "object" || !/^[0-9a-f-]{36}$/.test(instance.id || "") ||
        !/^[0-9a-f-]{36}$/.test(instance.libraryEntryId || "") ||
        (instance.taskId !== null && !/^[0-9a-f-]{36}$/.test(instance.taskId || "")) ||
        !Number.isInteger(instance.vmid) || !safeCatalogText(instance.name, 63) ||
        !["deploying", "ready", "failed", "manual-reconciliation"].includes(instance.state) ||
        !validTime(instance.createdAt) || !validTime(instance.updatedAt))
      throw new Error("Durable library instance is invalid");
  }
  return value;
}
function safeCatalogText(value, max) {
  return typeof value === "string" && value.length >= 1 && value.length <= max &&
    !/[\0\r\n]/.test(value) && value.trim() === value;
}
function loadState() {
  if (!fs.existsSync(STATE_FILE)) {
    const initial = { schemaVersion: STATE_SCHEMA, ownerId: crypto.randomBytes(8).toString("hex"), tasks: [], sessions: [], library: [], instances: [], ownedClones: {} };
    atomicWriteJson(STATE_FILE, initial);
    return initial;
  }
  let parsed;
  try { parsed = JSON.parse(fs.readFileSync(STATE_FILE, "utf8")); }
  catch { throw new Error("Durable state is unreadable or corrupt"); }
  fs.chmodSync(STATE_FILE, 0o600);
  // Schema 1 predates the Library collections. Additive defaults preserve existing task/session state.
  if (parsed?.schemaVersion === STATE_SCHEMA) {
    if (parsed.library === undefined) parsed.library = [];
    if (parsed.instances === undefined) parsed.instances = [];
    if (parsed.ownedClones === undefined) parsed.ownedClones = {};
  }
  return validateState(parsed);
}
let durableState;
try { durableState = loadState(); }
catch (error) { die(error.message); }
function persistState() {
  validateState(durableState);
  atomicWriteJson(STATE_FILE, durableState);
}
class Pve {
  constructor(connection) {
    this.connection = connection;
    this.base = new URL(connection.url.origin.replace(/\/$/, "") + "/api2/json/");
  }
  request(method, path, fields) {
    return new Promise((resolve, reject) => {
      let target;
      try {
        target = new URL(path.replace(/^\//, ""), this.base);
      } catch {
        reject(err(500, "Invalid internal Proxmox request path"));
        return;
      }
      const body = fields
        ? new URLSearchParams(
            Object.entries(fields)
              .filter(([, v]) => v !== undefined)
              // A list is sent as the same field repeated, which is how Proxmox takes array parameters.
              .flatMap(([k, v]) => (Array.isArray(v) ? v : [v]).map((item) => [k, String(item)])),
          ).toString()
        : "";
      let req = https.request(
        target,
        {
          method,
          timeout: 15000,
          ...proxmoxTransport(this.connection, this.connection.ca, 15000),
          headers: {
            Authorization: `PVEAPIToken=${this.connection.tokenId}=${this.connection.tokenSecret}`,
            Accept: "application/json",
            ...(body
              ? {
                  "Content-Type": "application/x-www-form-urlencoded",
                  "Content-Length": Buffer.byteLength(body),
                }
              : {}),
          },
        },
        (res) => {
          let raw = "";
          res.on("data", (c) => {
            if (raw.length < 1048576) raw += c;
          });
          res.on("end", () => {
            let p;
            try {
              p = JSON.parse(raw || "{}");
            } catch {
              return reject(err(502, "Proxmox returned invalid JSON"));
            }
            if (res.statusCode < 200 || res.statusCode >= 300) {
              const failure = err(502, `Proxmox request failed (${res.statusCode}): ${upstreamErrorDetail(p)}`);
              failure.upstreamStatus = res.statusCode;
              return reject(failure);
            }
            resolve(p.data);
          });
        },
      );
      req.on("error", (error) =>
        reject(err(502, `Proxmox connection failed: ${clean(error)}`)),
      );
      req.on("timeout", () =>
        req.destroy(err(502, "Proxmox request timed out")),
      );
      if (body) req.write(body);
      req.end();
    });
  }
}
function ipv4Number(address) {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return null;
  return ((parts[0] * 0x1000000) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}
function ipv6Words(address) {
  let value = address.split("%")[0].toLowerCase(), dotted = null;
  const dottedMatch = value.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (dottedMatch) {
    const n = ipv4Number(dottedMatch[2]);
    if (n === null) return null;
    dotted = [(n >>> 16).toString(16), (n & 0xffff).toString(16)];
    value = dottedMatch[1] + dotted.join(":");
  }
  if ((value.match(/::/g) || []).length > 1) return null;
  const halves = value.split("::"), left = halves[0] ? halves[0].split(":") : [],
    right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  if (halves.length === 1 && left.length !== 8) return null;
  const missing = 8 - left.length - right.length;
  if (missing < (halves.length === 2 ? 1 : 0)) return null;
  const words = [...left, ...Array(missing).fill("0"), ...right];
  if (words.length !== 8 || words.some((word) => !/^[0-9a-f]{1,4}$/.test(word))) return null;
  return words.map((word) => parseInt(word, 16));
}
function prohibitedAddress(address) {
  const normalized = address.split("%")[0].toLowerCase();
  if (TEST && env.LABOPS_TEST_ALLOW_LOOPBACK_PVE === "true" && (normalized === "127.0.0.1" || normalized === "::1")) return false;
  const version = net.isIP(address);
  if (!version) return true;
  const local = new Set(Object.values(os.networkInterfaces()).flat().filter(Boolean).map((item) => item.address.split("%")[0].toLowerCase()));
  if (local.has(normalized)) return true;
  if (version === 4) {
    const n = ipv4Number(normalized);
    return n === 0 || (n >>> 24) === 127 || (n & 0xffff0000) === 0xa9fe0000 ||
      (n & 0xf0000000) === 0xe0000000 || n === 0xffffffff || n === 0xa9fea9fe;
  }
  const words = ipv6Words(normalized);
  if (!words) return true;
  if (words.every((word) => word === 0) || (words.slice(0, 7).every((word) => word === 0) && words[7] === 1)) return true;
  if ((words[0] & 0xffc0) === 0xfe80 || (words[0] & 0xff00) === 0xff00) return true;
  const mapped = words.slice(0, 5).every((word) => word === 0) && words[5] === 0xffff;
  const compatible = words.slice(0, 6).every((word) => word === 0);
  if (mapped || compatible) {
    const embedded = `${words[6] >>> 8}.${words[6] & 255}.${words[7] >>> 8}.${words[7] & 255}`;
    return prohibitedAddress(embedded);
  }
  return false;
}
/* ---------- Proxmox transport: CA verification or an administrator-confirmed certificate ----------
   TLS verification is never switched off for a request that carries the API token. Without a
   confirmed certificate, Node verifies the chain and name as usual. With one, LabOps opens the TLS
   socket itself, compares the presented certificate's SHA-256 with the confirmed value, and only
   then hands the socket to the HTTP client, so nothing is written to an unconfirmed peer. */
const CERTIFICATE_REASONS = new Set(["certificate-untrusted", "certificate-name", "certificate-expired", "certificate-changed"]);
function connectionFailureReason(error) {
  const code = String(error?.code || "");
  if (error?.reason) return error.reason;
  if (["DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
    "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "UNABLE_TO_GET_ISSUER_CERT", "CERT_UNTRUSTED"].includes(code)) return "certificate-untrusted";
  if (code === "ERR_TLS_CERT_ALTNAME_INVALID") return "certificate-name";
  if (["CERT_HAS_EXPIRED", "CERT_NOT_YET_VALID"].includes(code)) return "certificate-expired";
  if (code === "ECONNREFUSED") return "refused";
  if (["ETIMEDOUT", "ESOCKETTIMEDOUT"].includes(code)) return "timeout";
  if (["EHOSTUNREACH", "ENETUNREACH", "EHOSTDOWN", "ENETDOWN", "EADDRNOTAVAIL"].includes(code)) return "unreachable";
  if (["ECONNRESET", "EPROTO", "ERR_SSL_WRONG_VERSION_NUMBER"].includes(code) || code.startsWith("ERR_SSL_") || code.startsWith("ERR_TLS_")) return "not-https";
  return "failed";
}
function transportFailure(reason, message) {
  const failure = err(502, message);
  failure.reason = reason;
  return failure;
}
function normalizeFingerprint(value) {
  if (typeof value !== "string" || value.length > 128) return "";
  const hex = value.replace(/[:\s]/g, "").toLowerCase();
  return /^[0-9a-f]{64}$/.test(hex) ? hex : "";
}
function closeQuietly(socket) {
  // End the TLS session cleanly so the peer does not log a reset, then make sure it is gone.
  socket.on("error", () => {});
  socket.end();
  setTimeout(() => socket.destroy(), 250).unref();
}
function tlsEndpoint(connection) {
  const host = connection.url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return { host: connection.address, port: Number(connection.url.port || 443), servername: net.isIP(host) ? undefined : host };
}
function confirmedCertificateSocket(connection, timeoutMs, callback) {
  const expected = Buffer.from(connection.certSha256, "hex");
  const socket = tls.connect({ ...tlsEndpoint(connection), rejectUnauthorized: false, ALPNProtocols: ["http/1.1"] });
  let settled = false;
  const finish = (failure) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    socket.removeListener("error", onError);
    if (failure) { closeQuietly(socket); return callback(failure); }
    callback(null, socket);
  };
  const onError = (error) => finish(transportFailure(connectionFailureReason(error), `Proxmox connection failed: ${clean(error)}`));
  const timer = setTimeout(() => finish(transportFailure("timeout", "Proxmox connection timed out")), timeoutMs);
  socket.once("error", onError);
  socket.once("secureConnect", () => {
    const raw = socket.getPeerCertificate()?.raw;
    const presented = raw ? crypto.createHash("sha256").update(raw).digest() : Buffer.alloc(0);
    if (presented.length !== expected.length || !crypto.timingSafeEqual(presented, expected))
      return finish(transportFailure("certificate-changed", "Proxmox presented a certificate other than the confirmed one"));
    finish(null);
  });
}
class ConfirmedCertificateAgent extends https.Agent {
  constructor(connection, timeoutMs) { super({ keepAlive: false }); this.connection = connection; this.timeoutMs = timeoutMs; }
  createConnection(_options, callback) { confirmedCertificateSocket(this.connection, this.timeoutMs, callback); }
}
function proxmoxTransport(connection, ca, timeoutMs) {
  if (connection.certSha256) return { agent: new ConfirmedCertificateAgent(connection, timeoutMs) };
  const host = connection.url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return { rejectUnauthorized: true, ca, servername: net.isIP(host) ? undefined : host,
    lookup: pinnedLookup(connection.address, connection.family) };
}
/* Reads the certificate a saved endpoint presents so an administrator can compare it with the one
   Proxmox shows. The handshake sends no token and no request, and the socket is closed at once. */
function probeProxmoxCertificate(endpoint, onFailure) {
  const text = (value) => String(value || "").replace(/[^\x20-\x7e]/g, "").slice(0, 200);
  return new Promise((resolve) => {
    const socket = tls.connect({ ...tlsEndpoint(endpoint), rejectUnauthorized: false });
    let settled = false;
    const finish = (value, reason) => { if (settled) return; settled = true; clearTimeout(timer); closeQuietly(socket); if (!value && onFailure) onFailure(reason); resolve(value); };
    const timer = setTimeout(() => finish(null, "timeout"), 8000);
    socket.once("error", (error) => finish(null, connectionFailureReason(error)));
    socket.once("secureConnect", () => {
      const certificate = socket.getPeerCertificate();
      if (!certificate?.raw) return finish(null);
      const date = (value) => { const parsed = new Date(value); return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString(); };
      finish({
        fingerprint: crypto.createHash("sha256").update(certificate.raw).digest("hex"),
        subject: text(certificate.subject?.CN), issuer: text(certificate.issuer?.CN || certificate.issuer?.O),
        names: text(certificate.subjectaltname), validFrom: date(certificate.valid_from), validTo: date(certificate.valid_to),
      });
    });
  });
}
function pinnedLookup(address, family) {
  return (_hostname, options, callback) => {
    if (options?.all) return callback(null, [{ address, family }]);
    callback(null, address, family);
  };
}
async function validatedProxmoxOrigin(value) {
  let url;
  try { url = new URL(value); } catch { throw err(400, "Proxmox endpoint must be a valid HTTPS origin"); }
  if (url.protocol !== "https:" || url.username || url.password || (url.pathname !== "/" && url.pathname !== "") || url.search || url.hash)
    throw err(400, "Proxmox endpoint must be an HTTPS origin without credentials, path, query, or fragment");
  if (!["443", "8006"].includes(url.port || "443") && !(TEST && env.LABOPS_TEST_ALLOW_LOOPBACK_PVE === "true"))
    throw err(400, "Proxmox endpoint port must be 443 or 8006");
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (["localhost", "localhost.localdomain", "metadata.google.internal"].includes(hostname) || hostname.endsWith(".localhost"))
    throw err(400, "Proxmox endpoint resolves to a prohibited local service");
  let answers;
  try { answers = net.isIP(hostname) ? [{ address: hostname, family: net.isIP(hostname) }] : await dns.lookup(hostname, { all: true, verbatim: true }); }
  catch { throw err(400, "Proxmox endpoint hostname could not be resolved"); }
  if (!answers.length || answers.some((answer) => prohibitedAddress(answer.address)))
    throw err(400, "Proxmox endpoint resolves to a prohibited local or special-purpose address");
  return { url, address: answers[0].address, family: answers[0].family };
}
function onboardingRequest(connection, method, path, options = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(path.replace(/^\//, ""), `${connection.url.origin}/api2/json/`);
    const caFile = env.PROXMOX_CA_FILE || "";
    let ca;
    try { ca = caFile ? fs.readFileSync(caFile) : undefined; }
    catch { return reject(transportFailure("ca-file", "Configured Proxmox CA file could not be read")); }
    const form = options.form ? new URLSearchParams(options.form).toString() : "";
    const request = https.request(target, {
      method, timeout: 10000, ...proxmoxTransport(connection, ca, 10000),
      headers: { ...(options.headers || { Authorization: `PVEAPIToken=${connection.tokenId}=${connection.tokenSecret}` }), Accept: "application/json",
        ...(form ? { "Content-Type": "application/x-www-form-urlencoded", "Content-Length": Buffer.byteLength(form) } : {}) },
    }, (response) => {
      let raw = "", received = 0, oversized = false;
      response.on("data", (chunk) => {
        received += chunk.length;
        if (received > 1048576) { oversized = true; response.destroy(); return; }
        raw += chunk;
      });
      response.on("end", () => {
        if (oversized) return reject(err(502, "Proxmox response exceeded the size limit"));
        let parsed;
        try { parsed = JSON.parse(raw || "{}"); } catch { return reject(err(502, "Proxmox returned invalid JSON")); }
        resolve({ status: response.statusCode, data: parsed.data });
      });
      response.on("error", () => {
        if (oversized) reject(err(502, "Proxmox response exceeded the size limit"));
      });
    });
    request.on("error", (error) => reject(transportFailure(connectionFailureReason(error), `Verified TLS connection failed: ${clean(error)}`)));
    request.on("timeout", () => request.destroy(transportFailure("timeout", "Proxmox connection timed out")));
    if (form) request.write(form);
    request.end();
  });
}
function onboardingStatus() {
  if (DEMO) return { configured: false, endpoint: null, tokenId: null, tokenSecretConfigured: false, certificate: { confirmed: false, fingerprint: null },
    mutationsEnabled: false, activation: "not-applicable", allowlists: { nodes: [], vmIds: [], templateIds: [], storages: [] } };
  const settings = readSettings(), fingerprint = settingsFingerprint(settings);
  return {
    configured: Boolean(settings.PROXMOX_URL && settings.PROXMOX_TOKEN_ID && settings.PROXMOX_TOKEN_SECRET),
    endpoint: settings.PROXMOX_URL || null,
    tokenId: settings.PROXMOX_TOKEN_ID || null,
    tokenSecretConfigured: Boolean(settings.PROXMOX_TOKEN_SECRET),
    adminSignIn: proxmoxAdminStatus(),
    certificate: { confirmed: Boolean(settings.PROXMOX_CERT_SHA256), fingerprint: settings.PROXMOX_CERT_SHA256 || null },
    mutationsEnabled: settings.LABOPS_MUTATIONS_ENABLED === "true",
    activation: activeConnection && !settings.PROXMOX_URL ? "legacy-environment-active" :
      (activeSettingsFingerprint && activeSettingsFingerprint === fingerprint ? "active" : "restart-or-apply-required"),
    allowlists: {
      nodes: csv(settings.LABOPS_ALLOWED_NODES), vmIds: csv(settings.LABOPS_ALLOWED_VM_IDS),
      templateIds: csv(settings.LABOPS_ALLOWED_TEMPLATE_IDS), storages: csv(settings.LABOPS_ALLOWED_STORAGES),
    },
  };
}
function validateTokenId(value) {
  if (typeof value !== "string" || value.length > 200 || !/^[^\s=!]+@[^\s=!]+![A-Za-z0-9._-]+$/.test(value))
    throw err(400, "Use a dedicated Proxmox API token ID such as user@realm!token-name");
  return value;
}
function settingsFingerprint(settings) {
  const values = {};
  for (const key of SETTING_KEYS) if (key !== "LABOPS_SETTINGS_ACTIVE") values[key] = settings[key] || "";
  return sha256(JSON.stringify(values));
}
function confirmedFingerprint(settings) {
  if (!settings.PROXMOX_CERT_SHA256) return "";
  const fingerprint = normalizeFingerprint(settings.PROXMOX_CERT_SHA256);
  if (!fingerprint) throw err(500, "Private settings file is invalid");
  return fingerprint;
}
function connectionFromSettings(settings, endpoint) {
  const caFile = env.PROXMOX_CA_FILE || "";
  let ca;
  try { ca = caFile ? fs.readFileSync(caFile) : undefined; }
  catch { throw err(500, "Configured Proxmox CA file could not be read"); }
  return {
    url: endpoint.url, address: endpoint.address, family: endpoint.family,
    hostname: endpoint.url.hostname.toLowerCase().replace(/^\[|\]$/g, ""), ca,
    certSha256: confirmedFingerprint(settings),
    tokenId: validateTokenId(settings.PROXMOX_TOKEN_ID), tokenSecret: settings.PROXMOX_TOKEN_SECRET,
  };
}
/* Installs a connection. Browser-managed settings (legacyMutations undefined) carry their own
   management switch and the ID range LabOps may create and delete in. The legacy environment path
   passes the process-level switch and keeps the environment's delete allowlist untouched. */
function installSettings(settings, endpoint, legacyMutations) {
  const browserManaged = legacyMutations === undefined;
  if (!settings.PROXMOX_URL || !settings.PROXMOX_TOKEN_SECRET || !["true", "false"].includes(settings.LABOPS_MUTATIONS_ENABLED) ||
      (!browserManaged && settings.LABOPS_MUTATIONS_ENABLED !== "false"))
    throw err(409, "Saved settings are incomplete or invalid");
  const management = browserManaged ? settings.LABOPS_MUTATIONS_ENABLED === "true" : legacyMutations;
  const nodes = csv(settings.LABOPS_ALLOWED_NODES), stores = csv(settings.LABOPS_ALLOWED_STORAGES),
    vmIds = csv(settings.LABOPS_ALLOWED_VM_IDS), templateIds = csv(settings.LABOPS_ALLOWED_TEMPLATE_IDS);
  if (!nodes.length) throw err(409, "Select at least one node before applying settings");
  const toPolicy = (values) => values.map((value) => {
    const match = value.match(/^(\d+)(?:-(\d+))?$/);
    if (!match) throw err(409, "Saved VM allowlist is invalid");
    const first = Number(match[1]), last = Number(match[2] || match[1]);
    if (!Number.isInteger(first) || !Number.isInteger(last) || first < 100 || last > 999999999 || first > last)
      throw err(409, "Saved VM allowlist is invalid");
    return [first, last];
  });
  const connection = connectionFromSettings(settings, endpoint);
  // The range for new instances stays visible when management is switched off, so instances made
  // through LabOps do not vanish from the Lab. Deleting in it needs management on.
  const newRange = browserManaged && settings.LABOPS_NEW_VM_IDS ? toPolicy([settings.LABOPS_NEW_VM_IDS]) : [];
  const fingerprint = settingsFingerprint(settings);
  if (activeConnection && activeSettingsFingerprint !== fingerprint) {
    const next = {...guestSetupState, policyRevision:crypto.randomUUID()};
    atomicWriteJson(GUEST_SETUP_FILE, next);
    guestSetupState = next;
  }
  NODES.clear(); nodes.forEach((value) => NODES.add(value));
  STORES.clear(); stores.forEach((value) => STORES.add(value));
  VM_IDS.splice(0, VM_IDS.length, ...toPolicy(vmIds), ...newRange);
  if (browserManaged) DELETE_IDS.splice(0, DELETE_IDS.length, ...(management && settings.LABOPS_DELETE_NEW_VMS === "true" ? newRange : []));
  TEMPLATE_IDS.splice(0, TEMPLATE_IDS.length, ...toPolicy(templateIds));
  activeConnection = connection;
  activeSettingsFingerprint = fingerprint;
  runtimeMutations = management;
  browserManagedRuntime = browserManaged;
  // An authorization given before guest setup was part of management does not include it.
  guestSetupGranted = browserManaged && management && settings.LABOPS_GUEST_SETUP === "true";
  client = new Pve(connection);
}
/* ---------- One-time Proxmox administrator sign-in ----------
   A Proxmox token cannot give itself permissions; only an administrator can. So instead of asking
   people to paste commands into a Proxmox shell, LabOps can take an administrator sign-in once,
   create (or repair) its own role, user and token with it, and drop the password. The password is
   used for one sign-in request to Proxmox and is never stored, logged or returned. The steps are
   fixed: the role, user and path are constants, and nothing here comes from the request except the
   address, the sign-in and, for a self-signed server, the certificate the person confirmed. */
const LABOPS_ROLE = "LabOps", LABOPS_USER = "labops@pve";
// Everything a LabOps feature asks Proxmox for. Names Proxmox doesn't have in its version are left out.
const LABOPS_PRIVILEGES = ["Sys.Audit", "VM.Audit", "Datastore.Audit", "VM.PowerMgmt", "VM.Snapshot", "VM.Snapshot.Rollback",
  "VM.Clone", "VM.Allocate", "Datastore.AllocateSpace", "VM.Config.CPU", "VM.Config.Memory", "VM.Config.CDROM", "VM.Config.Disk",
  "VM.Config.Network", "VM.Config.Options", "VM.Config.HWType", "SDN.Use", "VM.Monitor", "VM.GuestAgent.Audit", "VM.GuestAgent.Unrestricted",
  // Installer media and disk images: Proxmox's download-url needs both. Where a Proxmox version has no
  // Sys.AccessNetwork, it accepts Sys.Audit with Sys.Modify on / instead (see the Library permission hint).
  "Datastore.AllocateTemplate", "Sys.AccessNetwork"];
/* The administrator sign-in can be kept, sealed with the server's own key like the guest sign-ins,
   so permissions can be fixed later without asking again. It is kept only when the person says
   so, belongs to the one Proxmox address it was given for, is used for nothing but the fixed
   steps below, and is never returned, logged or sent anywhere but that Proxmox server. */
const PROXMOX_ADMIN_FILE = nodePath.join(nodePath.dirname(STATE_FILE), "proxmox-admin.json");
const adminSecretLabel = (endpoint, username) => `proxmox-admin:${endpoint}:${username}`;
function savedProxmoxAdmin() {
  if (DEMO) return null;
  let record;
  try { record = JSON.parse(fs.readFileSync(PROXMOX_ADMIN_FILE, "utf8")); } catch { return null; }
  const plain = (value) => value && typeof value === "object" && !Array.isArray(value);
  if (!plain(record) || record.schemaVersion !== 1 || !plain(record.secret) || !validTime(record.savedAt) ||
      !/^[A-Za-z0-9._-]{1,64}@[A-Za-z0-9._-]{1,32}$/.test(String(record.username)) || record.endpoint !== readSettings().PROXMOX_URL) return null;
  return record;
}
function proxmoxAdminStatus() {
  const record = savedProxmoxAdmin();
  return { saved: Boolean(record), username: record?.username || null, savedAt: record?.savedAt || null };
}
function forgetProxmoxAdmin(auth) {
  fs.rmSync(PROXMOX_ADMIN_FILE, { force: true });
  if (auth) audit("settings.proxmox_admin_forgotten", { username: auth.username });
  return onboardingStatus();
}
async function proxmoxAdminSetup(payload, auth, address) {
  if (DEMO) throw err(403, "Synthetic demo cannot reach a real Proxmox endpoint");
  if (!payload || typeof payload !== "object" || Object.keys(payload).some((key) => !["endpoint", "username", "password", "fingerprint", "keep", "useSaved"].includes(key)))
    throw err(400, "Request contains unsupported fields");
  if (rateLimited(address)) throw err(429, "Too many attempts; try again later");
  if (payload.keep !== undefined && typeof payload.keep !== "boolean") throw err(400, "Say whether to keep the sign-in with true or false");
  const repair = payload.endpoint === undefined, usingSaved = payload.useSaved !== undefined;
  let username, password;
  if (usingSaved) {
    // The kept sign-in only ever repairs the connection it was saved for.
    if (payload.useSaved !== true || Object.keys(payload).length !== 1) throw err(400, "Request contains unsupported fields");
    const saved = savedProxmoxAdmin();
    if (!saved) throw err(409, "No Proxmox administrator sign-in is kept for this connection. Enter it once.");
    ensureGuestCredentialKey();
    try { password = openSecret(adminSecretLabel(saved.endpoint, saved.username), saved.secret); }
    catch { forgetProxmoxAdmin(); throw err(409, "The kept Proxmox administrator sign-in can’t be opened. Enter it again."); }
    username = saved.username;
  } else {
    username = typeof payload.username === "string" && !payload.username.includes("@") ? `${payload.username.trim()}@pam` : String(payload.username || "").trim();
    if (!/^[A-Za-z0-9._-]{1,64}@[A-Za-z0-9._-]{1,32}$/.test(username)) throw err(400, "Use a Proxmox administrator such as root@pam");
    if (typeof payload.password !== "string" || !payload.password || payload.password.length > 512 || /[\0\r\n]/.test(payload.password))
      throw err(400, "Enter that administrator’s password");
    password = payload.password;
  }
  const settings = readSettings();
  let endpoint, fingerprint = "";
  if (repair) {
    if (!settings.PROXMOX_URL || !settings.PROXMOX_TOKEN_ID) throw err(409, "Connect LabOps to Proxmox first");
    if (payload.fingerprint !== undefined) throw err(400, "Request contains unsupported fields");
    endpoint = await validatedProxmoxOrigin(settings.PROXMOX_URL);
    fingerprint = confirmedFingerprint(settings);
  } else {
    endpoint = await validatedProxmoxOrigin(payload.endpoint);
    if (payload.fingerprint !== undefined) {
      fingerprint = normalizeFingerprint(payload.fingerprint);
      if (!fingerprint) throw err(400, "Certificate fingerprint must be a SHA-256 value");
      const presented = await probeProxmoxCertificate(endpoint);
      if (!presented || presented.fingerprint !== fingerprint)
        throw err(409, "Proxmox is presenting a different certificate now. Check the fingerprint again before confirming.");
    }
  }
  const connection = { ...endpoint, certSha256: fingerprint };
  let signIn;
  // An untrusted certificate fails the TLS handshake, so the password is never sent to a server
  // the person hasn't confirmed.
  try { signIn = await onboardingRequest(connection, "POST", "/access/ticket", { headers: {}, form: { username, password } }); }
  catch (error) {
    if (!error.reason) throw error;
    const certificate = !repair && CERTIFICATE_REASONS.has(error.reason) ? await probeProxmoxCertificate(endpoint) : null;
    return certificate ? { state: "certificate", reason: error.reason, certificate } : { state: "unreachable", reason: error.reason };
  }
  if (signIn.status === 401) {
    audit("settings.proxmox_admin_rejected", { endpoint: endpoint.url.origin, administrator: username, kept: usingSaved });
    // A kept sign-in that Proxmox no longer accepts is dropped, so the page asks for it again.
    if (usingSaved) { forgetProxmoxAdmin(); throw err(409, "Proxmox no longer accepts the kept administrator sign-in, so LabOps has forgotten it. Enter it again."); }
    failedLogin(address);
    throw err(403, "Proxmox didn’t accept that sign-in. Check the user name, including the realm (for example root@pam), and the password.");
  }
  const ticket = signIn.data?.ticket;
  if (signIn.status < 200 || signIn.status >= 300 || typeof ticket !== "string" || !ticket) throw err(502, "That address answered, but not like Proxmox");
  if (signIn.data.NeedTFA || ticket.startsWith("PVE:!tfa!"))
    throw err(409, "That account uses two-factor sign-in, which LabOps can’t complete. Use an administrator without it, or create the token yourself with the commands on this page.");
  const headers = { Cookie: `PVEAuthCookie=${ticket}`, CSRFPreventionToken: String(signIn.data.CSRFPreventionToken || "") };
  const ask = async (method, path, form) => {
    const result = await onboardingRequest(connection, method, path, { headers, form });
    if (result.status === 401 || result.status === 403)
      throw err(403, "That account isn’t allowed to manage users and permissions in Proxmox. Sign in as an administrator, such as root@pam.");
    if (result.status < 200 || result.status >= 300) throw err(502, `Proxmox refused a setup step (${result.status}). Nothing was saved in LabOps.`);
    return result.data;
  };
  const list = (value) => (Array.isArray(value) ? value : []), privilegesOf = (role) => String(role?.privs || "").split(/[,\s]+/).filter(Boolean);
  const version = await ask("GET", "/version"), roles = list(await ask("GET", "/access/roles"));
  const administrator = roles.find((role) => role?.roleid === "Administrator");
  const valid = new Set(administrator ? privilegesOf(administrator) : roles.flatMap(privilegesOf));
  const wanted = LABOPS_PRIVILEGES.filter((name) => valid.has(name));
  if (!["Sys.Audit", "VM.Audit", "Datastore.Audit"].every((name) => wanted.includes(name))) throw err(502, "Proxmox didn’t list the privileges LabOps expects. Nothing was changed.");
  // An existing LabOps role only ever gains privileges here, so nothing that works today stops working.
  const existing = roles.find((role) => role?.roleid === LABOPS_ROLE), held = existing ? privilegesOf(existing) : [];
  if (!existing) await ask("POST", "/access/roles", { roleid: LABOPS_ROLE, privs: wanted.join(",") });
  else if (wanted.some((name) => !held.includes(name))) await ask("PUT", `/access/roles/${LABOPS_ROLE}`, { privs: [...new Set([...held, ...wanted])].join(",") });
  let tokenId;
  if (repair) {
    tokenId = validateTokenId(settings.PROXMOX_TOKEN_ID);
    const [user, name] = tokenId.split("!");
    const token = await ask("GET", `/access/users/${encodeURIComponent(user)}/token/${encodeURIComponent(name)}`);
    // In Proxmox a permission set on a more specific path replaces what is inherited from above
    // it. A token that was given a role on /vms or on one VM would never see a role granted only
    // on /, so the role is also added at each path where the identity already has one of its own.
    const acl = list(await ask("GET", "/access/acl"));
    const pathsOf = (type, id) => [...new Set(["/", ...acl.filter((entry) => entry?.type === type && entry.ugid === id && typeof entry.path === "string" && /^\/[A-Za-z0-9._\/-]{0,200}$/.test(entry.path)).map((entry) => entry.path)])].slice(0, 64);
    for (const path of pathsOf("user", user)) await ask("PUT", "/access/acl", { path, roles: LABOPS_ROLE, users: user });
    // A token with separated privileges has only what is granted to the token itself.
    if (Number(token?.privsep) === 1) for (const path of pathsOf("token", tokenId)) await ask("PUT", "/access/acl", { path, roles: LABOPS_ROLE, tokens: tokenId });
  } else {
    if (!list(await ask("GET", "/access/users")).some((user) => user?.userid === LABOPS_USER))
      await ask("POST", "/access/users", { userid: LABOPS_USER, comment: "LabOps" });
    const taken = list(await ask("GET", `/access/users/${encodeURIComponent(LABOPS_USER)}/token`)).map((token) => token?.tokenid);
    // A token that already exists may belong to another LabOps, and its secret can't be read back.
    const name = taken.includes("labops") ? `labops-${crypto.randomBytes(3).toString("hex")}` : "labops";
    const created = await ask("POST", `/access/users/${encodeURIComponent(LABOPS_USER)}/token/${name}`, { privsep: 0, comment: "Created by LabOps" });
    if (typeof created?.value !== "string" || created.value.length < 16 || created.value.length > 512 || /[\0\r\n]/.test(created.value))
      throw err(502, "Proxmox didn’t return a usable token. Nothing was saved in LabOps.");
    await ask("PUT", "/access/acl", { path: "/", roles: LABOPS_ROLE, users: LABOPS_USER });
    tokenId = validateTokenId(`${LABOPS_USER}!${name}`);
    // A new connection starts read-only with nothing selected, exactly as one typed in by hand does.
    writeSettings({ PROXMOX_URL: endpoint.url.origin, PROXMOX_TOKEN_ID: tokenId, PROXMOX_TOKEN_SECRET: created.value,
      LABOPS_ALLOWED_NODES: "", LABOPS_ALLOWED_VM_IDS: "", LABOPS_ALLOWED_TEMPLATE_IDS: "", LABOPS_ALLOWED_STORAGES: "",
      LABOPS_MUTATIONS_ENABLED: "false", LABOPS_SETTINGS_ACTIVE: "false", ...(fingerprint ? { PROXMOX_CERT_SHA256: fingerprint } : {}) });
  }
  if (payload.keep === true) {
    atomicWriteJson(PROXMOX_ADMIN_FILE, { schemaVersion: 1, endpoint: endpoint.url.origin, username,
      secret: sealSecret(adminSecretLabel(endpoint.url.origin, username), password), savedAt: new Date().toISOString() });
    fs.chmodSync(PROXMOX_ADMIN_FILE, 0o600);
  } else if (payload.keep === false) fs.rmSync(PROXMOX_ADMIN_FILE, { force: true });
  audit("settings.proxmox_admin_setup", { mode: repair ? "repair" : "connect", endpoint: endpoint.url.origin, administrator: username,
    username: auth.username, tokenId, role: LABOPS_ROLE, privilegeCount: wanted.length, kept: usingSaved ? "used" : payload.keep === true ? "saved" : "no" });
  return { state: "done", mode: repair ? "repair" : "connect", version: String(version?.version || "").slice(0, 20), role: LABOPS_ROLE,
    privileges: wanted, tokenId, onboarding: onboardingStatus(), ...(repair ? { management: await managementStatus() } : {}) };
}
async function saveProxmoxConnection(payload) {
  if (DEMO) throw err(403, "Synthetic demo cannot store or test real Proxmox credentials");
  const endpoint = await validatedProxmoxOrigin(payload.endpoint);
  const tokenId = validateTokenId(payload.tokenId);
  if (typeof payload.tokenSecret !== "string" || payload.tokenSecret.length < 16 || payload.tokenSecret.length > 512 || /[\0\r\n]/.test(payload.tokenSecret))
    throw err(400, "Proxmox token secret is invalid");
  writeSettings({ PROXMOX_URL: endpoint.url.origin, PROXMOX_TOKEN_ID: tokenId,
    PROXMOX_TOKEN_SECRET: payload.tokenSecret, LABOPS_ALLOWED_NODES: "", LABOPS_ALLOWED_VM_IDS: "",
    LABOPS_ALLOWED_TEMPLATE_IDS: "", LABOPS_ALLOWED_STORAGES: "", LABOPS_MUTATIONS_ENABLED: "false",
    LABOPS_SETTINGS_ACTIVE: "false" });
  audit("settings.proxmox_saved", { endpoint: endpoint.url.origin, tokenId });
  return onboardingStatus();
}
async function testProxmoxConnection() {
  if (DEMO) throw err(403, "Synthetic demo cannot reach a real Proxmox endpoint");
  const settings = readSettings();
  if (!settings.PROXMOX_URL || !settings.PROXMOX_TOKEN_ID || !settings.PROXMOX_TOKEN_SECRET)
    throw err(409, "Save a Proxmox endpoint and dedicated API token first");
  const endpoint = await validatedProxmoxOrigin(settings.PROXMOX_URL);
  const connection = { ...endpoint, tokenId: validateTokenId(settings.PROXMOX_TOKEN_ID), tokenSecret: settings.PROXMOX_TOKEN_SECRET,
    certSha256: confirmedFingerprint(settings) };
  const verified = { state: "verified", trust: connection.certSha256 ? "confirmed-certificate" : "certificate-authority" };
  let version;
  try { version = await onboardingRequest(connection, "GET", "/version"); }
  catch (error) {
    // A transport failure is a diagnostic result, not a server fault: say which kind it was.
    // Only fixed reason codes and the public certificate are returned, never raw error text.
    if (!error.reason) throw error;
    audit("settings.proxmox_test_failed", { endpoint: endpoint.url.origin, reason: error.reason });
    return { tls: { state: "failed", reason: error.reason, certificate: CERTIFICATE_REASONS.has(error.reason) ? await probeProxmoxCertificate(endpoint) : null },
      authentication: { state: "unknown" }, permissions: { state: "unknown", missing: [] }, resources: { nodes: [], vms: [], templates: [], storages: [] } };
  }
  if (version.status === 401 || version.status === 403)
    return { tls: verified, authentication: { state: "failed" }, permissions: { state: "unknown", missing: [] }, resources: { nodes: [], vms: [], templates: [], storages: [] } };
  if (version.status < 200 || version.status >= 300 || !version.data || typeof version.data !== "object")
    return { tls: { state: "failed", reason: "not-proxmox", certificate: null }, authentication: { state: "unknown" },
      permissions: { state: "unknown", missing: [] }, resources: { nodes: [], vms: [], templates: [], storages: [] } };
  const [permissionResult, resourceResult] = await Promise.all([
    onboardingRequest(connection, "GET", "/access/permissions"),
    onboardingRequest(connection, "GET", "/cluster/resources"),
  ]);
  if (permissionResult.status < 200 || permissionResult.status >= 300 || resourceResult.status < 200 || resourceResult.status >= 300 ||
      !recordMap(permissionResult.data) || !Object.values(permissionResult.data).every(validGrantMap) || !Array.isArray(resourceResult.data))
    return { tls: verified, authentication: { state: "accepted" }, permissions: { state: "unknown", missing: [] }, resources: { nodes: [], vms: [], templates: [], storages: [] } };
  const permissions = Object.values(permissionResult.data || {}).filter((value) => value && typeof value === "object");
  const hasPrivilege = (name) => permissions.some((value) => Object.hasOwn(value, name) && grantFlag(value[name]));
  const required = ["Sys.Audit", "VM.Audit", "Datastore.Audit"], missing = required.filter((name) => !hasPrivilege(name));
  const rows = Array.isArray(resourceResult.data) ? resourceResult.data : [];
  const nodes = rows.filter((row) => row?.type === "node" && typeof row.node === "string").map((row) => row.node);
  const vms = rows.filter((row) => row?.type === "qemu" && !row.template && Number.isInteger(row.vmid)).map((row) => ({ vmid: row.vmid, node: row.node || "", name: row.name || `VM ${row.vmid}` }));
  const templates = rows.filter((row) => row?.type === "qemu" && row.template && Number.isInteger(row.vmid)).map((row) => ({ vmid: row.vmid, node: row.node || "", name: row.name || `Template ${row.vmid}` }));
  const storageResults = await Promise.all(nodes.slice(0, 64).map((node) => onboardingRequest(connection, "GET", `/nodes/${encodeURIComponent(node)}/storage`)));
  const storages = [...new Set(storageResults.flatMap((result) => result.status >= 200 && result.status < 300 && Array.isArray(result.data) ? result.data.map((row) => row?.storage).filter((name) => typeof name === "string") : []))];
  return { tls: verified, authentication: { state: "accepted" },
    permissions: { state: missing.length ? "insufficient" : "read-ready", missing },
    resources: { nodes: [...new Set(nodes)], vms, templates, storages } };
}
async function confirmProxmoxCertificate(payload) {
  if (DEMO) throw err(403, "Synthetic demo cannot reach a real Proxmox endpoint");
  const settings = readSettings();
  if (!settings.PROXMOX_URL || !settings.PROXMOX_TOKEN_SECRET) throw err(409, "Save a Proxmox endpoint and dedicated API token first");
  if (!payload || typeof payload !== "object" || Object.keys(payload).some((key) => key !== "fingerprint"))
    throw err(400, "Certificate confirmation contains unsupported fields");
  const fingerprint = normalizeFingerprint(payload.fingerprint);
  if (!fingerprint) throw err(400, "Certificate fingerprint must be a SHA-256 value");
  const endpoint = await validatedProxmoxOrigin(settings.PROXMOX_URL);
  const presented = await probeProxmoxCertificate(endpoint);
  if (!presented) throw err(409, "LabOps could not read a certificate from that address. Check the address and try again.");
  // Confirm only what the server presents right now, so a stale or mistyped value cannot be stored.
  if (presented.fingerprint !== fingerprint)
    throw err(409, "Proxmox is presenting a different certificate now. Check the connection again before confirming.");
  writeSettings({ ...readOnly(settings), PROXMOX_CERT_SHA256: fingerprint, LABOPS_SETTINGS_ACTIVE: "false" });
  audit("settings.proxmox_certificate_confirmed", { endpoint: endpoint.url.origin, fingerprint });
  return onboardingStatus();
}
/* Changing the connection, its certificate or its scope always returns the installation to
   read-only. Management is switched on again explicitly, against the scope that is then in force. */
function readOnly(settings) {
  const { LABOPS_DELETE_NEW_VMS, LABOPS_GUEST_SETUP, ...rest } = settings;
  return { ...rest, LABOPS_MUTATIONS_ENABLED: "false" };
}
/* ---------- Management: the explicit step from "connected" to "able to change things" ---------- */
const MANAGEMENT_PHRASE = "ENABLE MANAGEMENT";
const MANAGEMENT_ACTIONS = [
  { id: "power", privileges: ["VM.PowerMgmt"] },
  { id: "snapshots", privileges: ["VM.Audit", "VM.Snapshot"] },
  { id: "deploy", privileges: ["VM.Clone", "VM.Allocate", "Datastore.AllocateSpace", "VM.Config.CPU", "VM.Config.Memory"] },
  { id: "delete", privileges: ["VM.Allocate"] },
  // Guest setup talks to the guest itself over WinRM, so it asks Proxmox for nothing more.
  { id: "guest", privileges: [] },
  // Turning WinRM on from LabOps goes through the QEMU guest agent. Proxmox renamed the privilege
  // for that in version 9, so the name is filled in once the version is known.
  { id: "guestAgent", privileges: [], guestAgent: true },
  // Library media: storing an ISO or disk image needs Datastore.AllocateTemplate on the storage, and
  // letting Proxmox fetch it from a URL needs Sys.AccessNetwork on the node (or Sys.Audit with
  // Sys.Modify on /, which Proxmox accepts instead).
  { id: "media", privileges: ["Datastore.AllocateTemplate", "Sys.AccessNetwork"], media: true },
];
const MEDIA_NETWORK_FALLBACK = ["Sys.Audit", "Sys.Modify"];
/* Reads which media privileges are missing from grants on storage paths, node paths and /. Returns
   null entries as unknown. Shared by the Fix permissions check and the Library. */
function mediaPermissionState(grants, storagePaths, nodePaths) {
  const missing = [], root = grants.get("/");
  let unknown = !storagePaths.length || !nodePaths.length;
  if (storagePaths.some(path => !grants.get(path)) || nodePaths.some(path => !grants.get(path))) unknown = true;
  if (storagePaths.some(path => grants.get(path) && !grants.get(path).has("Datastore.AllocateTemplate"))) missing.push("Datastore.AllocateTemplate");
  const fallback = Boolean(root && MEDIA_NETWORK_FALLBACK.every(priv => root.has(priv)));
  if (!fallback && nodePaths.some(path => grants.get(path) && !grants.get(path).has("Sys.AccessNetwork"))) missing.push("Sys.AccessNetwork");
  return { missing, unknown, networkVia: fallback && !nodePaths.every(path => grants.get(path)?.has("Sys.AccessNetwork")) ? "sys-modify-fallback" : "sys-access-network" };
}
const proxmoxMajor = (version) => Number.parseInt(String(version?.version || ""), 10) || 0;
function browserManagedActive() {
  if (DEMO || !activeSettingsFingerprint) return false;
  const settings = readSettings();
  return Boolean(settings.PROXMOX_URL) && settings.LABOPS_SETTINGS_ACTIVE === "true" && settingsFingerprint(settings) === activeSettingsFingerprint;
}
/* The path-filtered Proxmox endpoint resolves inheritance, pools and the intersection of
   token and user rights. A value of zero grants the privilege on that path without propagation. */
const recordMap = value => Boolean(value && typeof value === "object" && !Array.isArray(value));
const grantFlag = value => [0, 1, false, true, "0", "1"].includes(value);
const validGrantMap = value => recordMap(value) && Object.values(value).every(grantFlag);
async function effectiveGrants(pve, path) {
  try {
    const data = await pve.request("GET", "/access/permissions?path=" + encodeURIComponent(path));
    if (!recordMap(data)) return null;
    if (!Object.keys(data).length) return new Set();
    const grants = data[path];
    if (!validGrantMap(grants)) return null;
    return new Set(Object.keys(grants));
  } catch { return null; }
}
function permissionCheck(grants, id, requirements) {
  // Each group requires one of its privileges. Separate groups are all required.
  const missing = grants && requirements ? requirements.filter(group => !group.some(priv => grants.has(priv))) : [];
  return { id, requirements: requirements || [], missing, state: !grants || !requirements ? "unknown" : missing.length ? "missing" : "granted" };
}
function machinePermissionRows(vm, grants, major) {
  const check = (id, ...groups) => permissionCheck(grants, id, groups);
  const rows = [check("inspect", ["VM.Audit"])];
  if (vm.kind === "template") return [...rows, check("cloneSource", ["VM.Clone"])];
  const execute = major >= 9 ? "VM.GuestAgent.Unrestricted" : "VM.Monitor";
  const readAgent = major >= 9 ? ["VM.GuestAgent.Audit", "VM.GuestAgent.Unrestricted"] : ["VM.Monitor"];
  rows.push(permissionCheck(grants, "addresses", major ? [readAgent] : null));
  if (vm.kind === "instance") rows.push(check("power", ["VM.PowerMgmt"]), check("snapshot", ["VM.Snapshot"]),
    check("rollback", ["VM.Audit"], ["VM.Snapshot", "VM.Snapshot.Rollback"]), check("delete", ["VM.Allocate"]));
  else rows.push(check("finalize", ["VM.Allocate"]));
  const rollback = rows.find(row => row.id === "rollback");
  if (rollback?.state === "granted" && !grants.has("VM.PowerMgmt")) rollback.conditional = true;
  rows.push(permissionCheck(grants, "guestAgent", major ? [[execute]] : null));
  return rows;
}
function permissionMachines(resources) {
  const found = new Map(), seen = new Set();
  for (const vm of resources) {
    if (!Number.isInteger(vm?.vmid)) continue;
    seen.add(vm.vmid);
    if (vm.type !== "qemu" || !NODES.has(vm.node)) continue;
    const kind = vm.template && allowed(vm.vmid, TEMPLATE_IDS) ? "template" : vm.template ? null :
      allowed(vm.vmid, VM_IDS) ? "instance" : allowed(vm.vmid, TEMPLATE_IDS) ? "image" : null;
    if (kind) found.set(vm.vmid, { vmid: vm.vmid, node: vm.node, name: vm.name || "", kind, visible: true });
  }
  // Only explicitly selected IDs can be named when inventory omits them. A reserved range
  // can contain thousands of unused IDs, which are not machines.
  for (const [kind, policy] of [["instance", VM_IDS], ["template", TEMPLATE_IDS]]) {
    for (const [first, last] of policy) if (first === last && !seen.has(first) && !found.has(first))
      found.set(first, { vmid: first, name: "", node: null, kind, visible: false });
  }
  return [...found.values()].sort((a, b) => a.vmid - b.vmid);
}
function freePermissionTarget(ranges, taken) {
  for (const [first, last] of ranges) {
    let id = first;
    while (id <= last && taken.has(id)) id++;
    if (id <= last) return id;
  }
  return null;
}
async function checkManagementPermissions(status, settings) {
  const pve = client;
  const [resources, version] = await Promise.all([pve.request("GET", "/cluster/resources?type=vm"),
    pve.request("GET", "/version").catch(() => null)]);
  if (!Array.isArray(resources)) return;
  const major = proxmoxMajor(version), machines = permissionMachines(resources), taken = new Set(guestIds(resources));
  if (status.controllable) status.suggestedRange = suggestInstanceRange([...taken]);
  const suggested = status.suggestedRange;
  const ranges = !status.controllable ? VM_IDS : settings.LABOPS_NEW_VM_IDS ? idPolicy(settings.LABOPS_NEW_VM_IDS) :
    suggested ? [[suggested.first, suggested.last]] : [];
  const target = freePermissionTarget(ranges, taken);
  const vmPath = id => "/vms/" + id, storagePaths = [...STORES].map(name => "/storage/" + name);
  const nodePaths = [...NODES].map(name => "/nodes/" + name);
  const paths = [...new Set([...machines.map(m => vmPath(m.vmid)), ...(target ? [vmPath(target)] : []), ...storagePaths, ...nodePaths, "/"])];
  const grants = new Map();
  for (let i = 0; i < paths.length; i += 8) {
    await Promise.all(paths.slice(i, i + 8).map(async path => grants.set(path, await effectiveGrants(pve, path))));
  }
  if (pve !== client) return;
  const policy = guestPolicy();
  for (const vm of machines) {
    vm.path = vmPath(vm.vmid);
    vm.actions = machinePermissionRows(vm, grants.get(vm.path), major);
    vm.deleteInScope = vm.kind === "instance" && await deletionEligible(vm, pve);
    vm.guestInScope = policy.authorized && (vm.kind === "image" ? policy.image(vm.vmid) : policy.instance(vm.vmid));
  }
  if (pve !== client) return;
  status.vmPermissions = { tokenId: pve.connection.tokenId, checkedAt: new Date().toISOString(), machines };
  const instances = machines.filter(m => m.kind === "instance").map(m => m.path);
  const sources = machines.filter(m => m.kind === "template").map(m => m.path);
  const guests = machines.filter(m => m.kind !== "template").map(m => m.path);
  const destinations = target ? [vmPath(target)] : [];
  const deletable = machines.filter(m => m.kind === "instance" && m.deleteInScope).map(m => m.path);
  status.privileges = { state: "known", actions: MANAGEMENT_ACTIONS.map(action => {
    if (action.media) {
      const media = mediaPermissionState(grants, storagePaths, nodePaths);
      return { id:action.id, required:action.privileges, missing:media.missing, networkVia:media.networkVia,
        fallback:{ privileges:MEDIA_NETWORK_FALLBACK, path:"/" }, ...(media.unknown ? { unknown:true } : {}) };
    }
    const required = action.guestAgent ? (major ? [major >= 9 ? "VM.GuestAgent.Unrestricted" : "VM.Monitor"] : []) : action.privileges;
    const missing = [];
    let unknown = Boolean(action.guestAgent && !major);
    for (const priv of required) {
      const relevant = action.id === "delete" ? deletable : action.guestAgent ? guests :
        action.id !== "deploy" ? instances : priv === "VM.Clone" ? sources :
        priv.startsWith("Datastore.") ? storagePaths : destinations;
      if (!relevant.length || relevant.some(path => !grants.get(path))) unknown = true;
      if (relevant.some(path => grants.get(path) && !grants.get(path).has(priv))) missing.push(priv);
    }
    if (action.id === "delete" && !deletable.length) return { id:action.id, required, missing, applicable:false };
    return { id:action.id, required, missing, ...(unknown ? { unknown:true } : {}) };
  }) };
}
async function managementStatus() {
  const settings = DEMO ? {} : readSettings(), controllable = browserManagedActive();
  const status = {
    controllable,
    reason: controllable ? null : DEMO ? "demo" : activeConnection && !settings.PROXMOX_URL ? "server-configuration" : "not-connected",
    enabled: runtimeMutations,
    newInstanceIds: controllable ? settings.LABOPS_NEW_VM_IDS || null : null,
    deleteNewInstances: controllable && settings.LABOPS_MUTATIONS_ENABLED === "true" && settings.LABOPS_DELETE_NEW_VMS === "true",
    confirmation: MANAGEMENT_PHRASE, suggestedRange: null,
    privileges: { state: "unknown", actions: MANAGEMENT_ACTIONS.map((action) => ({ id: action.id, required: action.privileges, missing: [] })) },
    console: { broker: BROKER_READY, serverFile: CONSOLE },
    guestCredentials: { storage: Boolean(guestCredentialKey) || (!GUEST_CREDENTIAL_KEY_FILE && !fs.existsSync(GUEST_CREDENTIAL_STORE)), jobs: guestPolicy().authorized },
    guestSetup: { source: guestPolicy().source, state: guestPolicy().state },
  };
  status.vmPermissions = null;
  if (activeConnection && !DEMO) {
    try { await checkManagementPermissions(status, settings); }
    catch { /* An unavailable inventory or permissions endpoint cannot prove a missing grant. */ }
  }
  return status;
}
function guestIds(resources) {
  return (Array.isArray(resources) ? resources : []).filter((row) => ["qemu", "lxc"].includes(row?.type) && Number.isInteger(row.vmid)).map((row) => row.vmid);
}
function suggestInstanceRange(taken) {
  for (let first = 200; first <= 99900; first += 100)
    if (!taken.some((id) => id >= first && id <= first + 99) && !allowed(first, TEMPLATE_IDS) && !allowed(first + 99, TEMPLATE_IDS)) return { first, last: first + 99 };
  return null;
}
function checkAdministratorPassword(username, password, address) {
  if (rateLimited(address)) throw err(429, "Too many attempts; try again later");
  const user = authState.users.find((item) => item.username === username), now = Date.now();
  const fallback = Buffer.alloc(32).toString("base64url");
  const candidate = passwordHash(typeof password === "string" ? password : "", Buffer.from(user?.passwordSalt || fallback, "base64url")).hash;
  if (user && user.lockedUntil <= now && safeEqualText(candidate, user.passwordHash)) return;
  failedLogin(address);
  audit("settings.management_password_rejected", { username });
  throw err(403, "That password is not correct");
}
async function setManagement(payload, auth, address) {
  if (DEMO) throw err(403, "Synthetic demo has no real connection to manage");
  if (!browserManagedActive()) throw err(409, "Connect LabOps to Proxmox from the browser and apply the connection first");
  if (!payload || typeof payload !== "object" || Object.keys(payload).some((key) => !["enabled", "password", "confirmation", "newInstanceIds", "deleteNewInstances"].includes(key)))
    throw err(400, "Management request contains unsupported fields");
  // The connection in use was already resolved and validated when it was applied. Management
  // changes what LabOps may do over that same connection, so it reuses the address instead of
  // looking the host name up again, which would make the switch depend on DNS at that moment.
  const settings = readSettings(), endpoint = { url: activeConnection.url, address: activeConnection.address, family: activeConnection.family };
  if (payload.enabled === false) {
    const next = { ...readOnly(settings), LABOPS_SETTINGS_ACTIVE: "true" };
    writeSettings(next);
    installSettings(next, endpoint);
    audit("settings.management_disabled", { username: auth.username });
    return managementStatus();
  }
  if (payload.enabled !== true) throw err(400, "Say whether management should be on or off");
  if (payload.confirmation !== MANAGEMENT_PHRASE) throw err(400, `Type ${MANAGEMENT_PHRASE} to confirm`);
  checkAdministratorPassword(auth.username, payload.password, address);
  let range = "";
  if (payload.newInstanceIds != null) {
    const { first, last } = payload.newInstanceIds;
    if (!Number.isInteger(first) || !Number.isInteger(last) || first < 100 || last > 999999999 || first > last || last - first > 9999)
      throw err(400, "The ID range for new instances must be two whole numbers from 100, at most 10,000 IDs wide");
    if (csv(settings.LABOPS_ALLOWED_TEMPLATE_IDS).map(Number).some((id) => id >= first && id <= last))
      throw err(409, "That range includes a template LabOps uses. Choose a range with no templates in it.");
    range = `${first}-${last}`;
    if (range !== settings.LABOPS_NEW_VM_IDS) {
      // A new range must be empty, so everything in it later was made through LabOps.
      const resources = await client.request("GET", "/cluster/resources");
      const taken = guestIds(resources).filter((id) => id >= first && id <= last).sort((a, b) => a - b);
      if (taken.length) throw err(409, `Proxmox already has a guest with ID ${taken[0]} in that range. Choose a range that is not in use.`);
      // Instances made in the previous range stay in scope by ID.
      const previous = settings.LABOPS_NEW_VM_IDS ? settings.LABOPS_NEW_VM_IDS.split("-").map(Number) : null;
      if (previous) {
        const kept = (Array.isArray(resources) ? resources : []).filter((row) => row?.type === "qemu" && !row.template && row.vmid >= previous[0] && row.vmid <= previous[1]).map((row) => String(row.vmid));
        settings.LABOPS_ALLOWED_VM_IDS = [...new Set([...csv(settings.LABOPS_ALLOWED_VM_IDS), ...kept])].sort((a, b) => a - b).join(",");
      }
    }
  } else if (settings.LABOPS_NEW_VM_IDS) range = settings.LABOPS_NEW_VM_IDS;
  if (payload.deleteNewInstances !== undefined && typeof payload.deleteNewInstances !== "boolean") throw err(400, "Delete permission must be true or false");
  if (payload.deleteNewInstances && !range) throw err(400, "Deleting is limited to the range for new instances, so choose that range first");
  const next = { ...readOnly(settings), LABOPS_MUTATIONS_ENABLED: "true", LABOPS_SETTINGS_ACTIVE: "true", LABOPS_GUEST_SETUP: "true",
    ...(range ? { LABOPS_NEW_VM_IDS: range, LABOPS_DELETE_NEW_VMS: payload.deleteNewInstances ? "true" : "false" } : {}) };
  if (!range) delete next.LABOPS_NEW_VM_IDS;
  writeSettings(next);
  installSettings(next, endpoint);
  audit("settings.management_enabled", { username: auth.username, newInstanceIds: range || null, deleteNewInstances: Boolean(payload.deleteNewInstances && range) });
  return managementStatus();
}
function saveAllowlists(payload) {
  const current = readSettings();
  if (!current.PROXMOX_URL || !current.PROXMOX_TOKEN_SECRET) throw err(409, "Save and test the Proxmox connection first");
  const names = (value, label) => {
    if (!Array.isArray(value) || value.length > 256 || value.some((item) => typeof item !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/.test(item)))
      throw err(400, `${label} selection is invalid`);
    return [...new Set(value)].sort();
  };
  const ids = (value, label) => {
    if (!Array.isArray(value) || value.length > 1000 || value.some((item) => !Number.isInteger(item) || item < 100 || item > 999999999))
      throw err(400, `${label} selection is invalid`);
    return [...new Set(value)].sort((a, b) => a - b).map(String);
  };
  const nodes = names(payload.nodes, "Node"), storages = names(payload.storages, "Storage"),
    vmIds = ids(payload.vmIds, "VM"), templateIds = ids(payload.templateIds, "Template");
  if (!nodes.length) throw err(400, "Select at least one node");
  writeSettings({ ...readOnly(current), LABOPS_ALLOWED_NODES: nodes.join(","), LABOPS_ALLOWED_VM_IDS: vmIds.join(","),
    LABOPS_ALLOWED_TEMPLATE_IDS: templateIds.join(","), LABOPS_ALLOWED_STORAGES: storages.join(","),
    LABOPS_MUTATIONS_ENABLED: "false", LABOPS_SETTINGS_ACTIVE: "false" });
  audit("settings.proxmox_scope_saved", { nodeCount: nodes.length, vmCount: vmIds.length, templateCount: templateIds.length, storageCount: storages.length });
  return onboardingStatus();
}
async function activateSavedSettings() {
  if (DEMO) throw err(403, "Synthetic demo cannot activate a Proxmox connection");
  const settings = readSettings(), diagnostics = await testProxmoxConnection();
  if (diagnostics.authentication.state !== "accepted" || diagnostics.permissions.state !== "read-ready")
    throw err(409, "Read-only connection and required audit privileges must validate before activation");
  const selectedNodes = csv(settings.LABOPS_ALLOWED_NODES), selectedVmIds = csv(settings.LABOPS_ALLOWED_VM_IDS).map(Number),
    selectedTemplateIds = csv(settings.LABOPS_ALLOWED_TEMPLATE_IDS).map(Number), selectedStores = csv(settings.LABOPS_ALLOWED_STORAGES);
  const discovered = diagnostics.resources, subset = (selected, available) => selected.every((value) => available.includes(value));
  if (!selectedNodes.length || !subset(selectedNodes, discovered.nodes) ||
      !subset(selectedVmIds, discovered.vms.map((item) => item.vmid)) ||
      !subset(selectedTemplateIds, discovered.templates.map((item) => item.vmid)) ||
      !subset(selectedStores, discovered.storages))
    throw err(409, "Saved resource scope must be a subset of the resources returned by the activation check");
  const endpoint = await validatedProxmoxOrigin(settings.PROXMOX_URL);
  const activated = { ...readOnly(settings), LABOPS_SETTINGS_ACTIVE: "true" };
  writeSettings(activated);
  installSettings(activated, endpoint);
  audit("settings.proxmox_activated", { endpoint: endpoint.url.origin, nodeCount: selectedNodes.length });
  return onboardingStatus();
}
function endpointCheck(check) {
  return new Promise((resolve) => {
    const started = Date.now();
    const agent = env.LABOPS_HEALTH_CA_FILE
      ? new https.Agent({ ca: fs.readFileSync(env.LABOPS_HEALTH_CA_FILE), rejectUnauthorized: true })
      : undefined;
    const request = https.request(check.url, {
      method: "GET", agent, rejectUnauthorized: true, timeout: HEALTH_TIMEOUT_MS,
      headers: { Accept: "application/json,text/plain;q=0.5" },
    }, (response) => {
      response.resume();
      response.on("end", () => resolve({
        name: check.name,
        state: response.statusCode >= 200 && response.statusCode < 400 ? "healthy" : "error",
        statusCode: response.statusCode,
        latencyMs: Date.now() - started,
      }));
    });
    request.on("error", () => resolve({ name: check.name, state: "error", error: "Check failed or timed out" }));
    request.on("timeout", () => request.destroy(new Error("Health check timed out")));
    request.end();
  });
}
async function serviceHealth() {
  if (!HEALTH_ENDPOINTS.length)
    return { status: "unknown", checks: [], note: "No server-configured service checks", timestamp: new Date().toISOString() };
  const checks = await Promise.all(HEALTH_ENDPOINTS.map(endpointCheck));
  const healthy = checks.filter((x) => x.state === "healthy").length;
  return {
    status: healthy === checks.length ? "healthy" : healthy ? "degraded" : "error",
    healthy, total: checks.length, checks, timestamp: new Date().toISOString(),
  };
}
function labResourceProviderRequest(method, id, action = null) {
  return new Promise((resolve, reject) => {
    const provider = new URL(LAB_RESOURCE_PROVIDER_URL), suffix = action ? `/actions/${action}` : "",
      path = `/v1/resources/${encodeURIComponent(id)}${suffix}`;
    const agent = LAB_RESOURCE_CA_FILE
      ? new https.Agent({ ca: fs.readFileSync(LAB_RESOURCE_CA_FILE), rejectUnauthorized: true })
      : undefined;
    const request = https.request(new URL(path, provider), {
      method, agent, rejectUnauthorized: true, timeout: LAB_RESOURCE_TIMEOUT_MS,
      headers: { Accept: "application/json", Authorization: `Bearer ${LAB_RESOURCE_PROVIDER_TOKEN}`, ...(method === "POST" ? { "Content-Length": "0" } : {}) },
    }, response => {
      let raw = "";
      response.setEncoding("utf8");
      response.on("data", chunk => {
        raw += chunk;
        if (raw.length > 32768) request.destroy(new Error("Lab resource provider response is too large"));
      });
      response.on("end", () => {
        if (response.statusCode < 200 || response.statusCode >= 300)
          return reject(err(502, "Lab resource provider rejected the fixed operation"));
        let payload;
        try { payload = JSON.parse(raw); } catch { return reject(err(502, "Lab resource provider returned invalid JSON")); }
        if (payload?.id !== id || !["running", "stopped", "starting", "stopping"].includes(payload?.state))
          return reject(err(502, "Lab resource provider returned an invalid resource status"));
        resolve({ state: payload.state });
      });
    });
    request.on("error", error => reject(err(502, clean(error))));
    request.on("timeout", () => request.destroy(new Error("Lab resource provider timed out")));
    request.end();
  });
}
async function listLabResources() {
  return { actionsEnabled: LAB_RESOURCE_ACTIONS, resources: await Promise.all(Object.entries(LAB_RESOURCE_DEFINITIONS).map(async ([id, definition]) => {
    const registration = LAB_RESOURCES.get(id);
    if (!registration) return { id, ...definition, registered: false, state: "unconfigured", actionsAvailable: false };
    try {
      const status = await labResourceProviderRequest("GET", id);
      return { id, ...definition, registered: true, openUrl: registration.openUrl, state: status.state, actionsAvailable: LAB_RESOURCE_ACTIONS };
    } catch (error) {
      audit("lab_resource.status_failed", { id, error: clean(error) });
      return { id, ...definition, registered: true, openUrl: registration.openUrl, state: "unknown", actionsAvailable: false, error: "Provider status unavailable" };
    }
  })) };
}
async function actOnLabResource(rawId, action, payload) {
  if (!Object.hasOwn(LAB_RESOURCE_DEFINITIONS, rawId) || !LAB_RESOURCES.has(rawId))
    throw err(404, "Registered lab resource not found");
  if (!LAB_RESOURCE_ACTIONS) throw err(403, "Lab resource actions are disabled by configuration");
  if (!payload || Object.keys(payload).some(key => key !== "confirmation"))
    throw err(400, "Lab resource actions accept only the confirmation field");
  confirm(payload.confirmation, `${action.toUpperCase()} LAB RESOURCE ${rawId.toUpperCase()}`);
  const before = await labResourceProviderRequest("GET", rawId);
  if (action === "start" && before.state !== "stopped") throw err(409, "Lab resource must be stopped before start");
  if (action === "stop" && before.state !== "running") throw err(409, "Lab resource must be running before stop");
  audit("lab_resource.action_requested", { id: rawId, action });
  const result = await labResourceProviderRequest("POST", rawId, action);
  audit("lab_resource.action_accepted", { id: rawId, action, state: result.state });
  return { id: rawId, state: result.state };
}
class Demo {
  constructor() {
    this.nodes = [
      {
        node: "lab-a",
        status: "online",
        cpu: 0.18,
        maxcpu: 16,
        mem: 17179869184,
        maxmem: 68719476736,
        uptime: 432900,
      },
    ];
    this.vms = [
      {
        vmid: 201,
        node: "lab-a",
        name: "build-runner",
        status: "running",
        cpu: 0.07,
        maxcpu: 4,
        mem: 3221225472,
        maxmem: 8589934592,
        template: 0,
      },
      {
        vmid: 202,
        node: "lab-a",
        name: "qa-workstation",
        status: "stopped",
        cpu: 0,
        maxcpu: 4,
        mem: 0,
        maxmem: 4294967296,
        template: 0,
      },
    ];
    this.templates = [
      {
        vmid: 9000,
        node: "lab-a",
        name: "ubuntu-24-template",
        status: "stopped",
        maxcpu: 2,
        maxmem: 4294967296,
        template: 1,
      },
      {
        vmid: 9001,
        node: "lab-a",
        name: "windows-2025-template",
        status: "stopped",
        maxcpu: 4,
        maxmem: 8589934592,
        template: 1,
        isos: ["iso-library:iso/virtio-win-0.1.262.iso"],
      },
    ];
    this.builds = [];
    this.storages = [
      {
        node: "lab-a",
        storage: "fast-lvm",
        type: "lvmthin",
        status: "available",
        content: "images,rootdir",
        total: 1099511627776,
        used: 300647710720,
        avail: 798863917056,
      },
      {
        node: "lab-a",
        storage: "iso-library",
        type: "dir",
        status: "available",
        content: "iso,vztmpl,import",
        total: 536870912000,
        used: 128849018880,
        avail: 408021893120,
      },
    ];
    this.images = [
      {
        node: "lab-a",
        storage: "iso-library",
        volid: "iso-library:iso/ubuntu-24.04.1-live-server-amd64.iso",
        content: "iso",
        size: 3120562176,
      },
      {
        node: "lab-a",
        storage: "iso-library",
        volid: "iso-library:iso/virtio-drivers.iso",
        content: "iso",
        size: 734003200,
      },
      { node: "lab-a", storage: "iso-library", volid: "iso-library:iso/virtio-win-0.1.262.iso", content: "iso", size: 725614592 },
      { node: "lab-a", storage: "iso-library", volid: "iso-library:iso/virtio-win.iso", content: "iso", size: 38797312 },
      { node: "lab-a", storage: "iso-library", volid: "iso-library:iso/autounattend.iso", content: "iso", size: 382976 },
      { node: "lab-a", storage: "iso-library", volid: "iso-library:iso/sophos-ndr-202-seed.iso", content: "iso", size: 380928 },
      {
        node: "lab-a",
        storage: "iso-library",
        volid: "iso-library:vztmpl/debian-12-standard.tar.zst",
        content: "vztmpl",
        size: 128974848,
      },
    ];
    this.snaps = new Map([
      [
        201,
        [
          {
            name: "baseline",
            description: "Known-good synthetic baseline",
            snaptime: 1732147200,
          },
        ],
      ],
      [202, []],
    ]);
  }
}
class UnconfiguredPve {
  request() { return Promise.reject(err(503, "Proxmox settings have not been activated")); }
}
let client = DEMO ? new Demo() : new UnconfiguredPve();
const tasks = new Map(durableState.tasks.map((t) => [t.id, { ...t, timer: null, refreshPromise: null }]));
function taskRecord(t) {
  const { timer, refreshPromise, ...record } = t;
  return record;
}
function recentAndUnresolved(rows, limit) {
  return rows.filter((task, index) => index >= rows.length - limit || task.state !== "complete" || task.outcome === "ambiguous");
}
async function refreshTaskList(rows) {
  return Promise.all(rows.map(async task => {
    if (!tasks.has(task.id)) return task; // an Activity row that is not a task (a Light up Fusion run): nothing to refresh
    try { return taskView(await refresh(task)); }
    catch { return { ...taskView(task), pollUnavailable: true }; }
  }));
}
const TASK_HISTORY_LIMIT = 200;
function persistTasks({ recoveringLibrary = false } = {}) {
  const rows = [...tasks.values()];
  const clonesByInstance = new Map();
  for (const task of rows) {
    if (task.operation === "clone" && task.instanceId) clonesByInstance.set(task.instanceId, task);
  }
  for (const instance of durableState.instances) {
    const task = instance.taskId ? tasks.get(instance.taskId) : clonesByInstance.get(instance.id);
    if (!task) {
      if (recoveringLibrary && instance.state === "deploying") {
        // The clone intent was always persisted before dispatch. With a bounded history,
        // an old receipt may already have expired, so its outcome needs inspection.
        instance.state = !instance.taskId && rows.length < TASK_HISTORY_LIMIT ? "failed" : "manual-reconciliation";
        instance.updatedAt = new Date().toISOString();
      }
      continue;
    }
    instance.taskId = task.id;
    const next = task.state === "manual-reconciliation" || task.outcome === "ambiguous" ? "manual-reconciliation" :
      task.state === "complete" ? (task.outcome === "ok" ? "ready" : "failed") : "deploying";
    if (instance.state !== next) {
      instance.state = next;
      instance.updatedAt = task.updatedAt;
    }
  }
  durableState.tasks = recentAndUnresolved(rows, TASK_HISTORY_LIMIT).map(taskRecord);
  persistState();
}
function config() {
  return {
    product: "LabOps",
    mode: DEMO ? "demo" : "real",
    syntheticData: DEMO,
    mutationsEnabled: runtimeMutations,
    resetSnapshot: RESET_SNAPSHOT,
    allowedBridges: [...BRIDGES],
    // ID ranges an image build may use, so the form can suggest a free one.
    templateIdRanges: TEMPLATE_IDS.map(([first, last]) => [first, last]),
    capabilities: {
      inventory: true,
      templates: true,
      storage: true,
      cloneFromTemplate: true,
      power: true,
      snapshots: true,
      resetToBaseline: true,
      imageVmCreate: true,
      imageHardwarePresets: true,
      templateFinalize: true,
      templatePreparation: browserManagedRuntime ? guestPolicy().authorized : GUEST_JOBS_ENABLED && TEMPLATE_PREPARATION_VM_IDS.length > 0,
      guestSetup: guestPolicy().authorized,
      serviceHealth: true,
      labResources: true,
      labResourceActions: LAB_RESOURCE_ACTIONS,
      taskProgress: true,
      console: CONSOLE || BROKER_READY,
      migration: false,
      delete: DELETE_IDS.length > 0,
      bulkTeardown: DELETE_IDS.length > 0,
      arbitraryCommands: false,
      // Library media: LabOps looks up catalog versions and checksums over https; Proxmox downloads the file.
      externalDownloads: true,
      libraryMediaDownload: true,
      library: true,
      libraryTemplateRegistration: true,
      libraryTemplateDeploy: true,
      libraryMediaUpload: false,
      localSettingsWorkflow: true,
      stagedPlatformUpdate: true,
      wslBootstrap: true,
    },
  };
}
/* Who may run guest setup, and on what.
   A connection made in the browser has one authorization: management. With it on, guest setup is
   allowed on the same instances and image builds every other management action covers. A
   connection defined in the server's configuration keeps its own switch and its two ID lists,
   exactly as before, so nothing an operator set there is widened. */
function guestPolicy() {
  if (browserManagedRuntime) return {
    source: "management", authorized: runtimeMutations && guestSetupGranted,
    state: !runtimeMutations ? "management-off" : guestSetupGranted ? "authorized" : "review-needed",
    instance: (id) => allowed(id, VM_IDS), image: (id) => allowed(id, TEMPLATE_IDS),
  };
  return {
    source: "server-configuration", authorized: GUEST_JOBS_ENABLED, state: GUEST_JOBS_ENABLED ? "authorized" : "server-disabled",
    instance: (id) => allowed(id, GUEST_JOB_VM_IDS), image: (id) => allowed(id, TEMPLATE_PREPARATION_VM_IDS),
  };
}
function labBenchOptions(rawTargetVmid) {
  const policy = guestPolicy(), enabled = policy.authorized;
  const targetVmid = Number(rawTargetVmid), targetAllowed = Number.isInteger(targetVmid) &&
    allowed(targetVmid, VM_IDS) && policy.instance(targetVmid);
  const guestReady = Boolean(guestCredentialKey) && (targetAllowed ? guestTrust("vm", targetVmid).mode !== "none" : Boolean(operatorWinrmCa()));
  const targetCredential = targetAllowed && Boolean(guestCredentialState.records[credentialBinding("vm", targetVmid)]);
  const guestState = !enabled ? "disabled" : (!targetAllowed ? "target-denied" : (guestReady && targetCredential ? "available" : "credential-required"));
  const applied = targetAllowed ? guestOptionsApplied(targetVmid) : {};
  return {
    schemaVersion: 3,
    profiles: [
      {
        id: "unmanaged",
        name: "Unmanaged",
        summary: "A note for your records. It selects nothing, and every change starts off.",
      },
      {
        id: "managed",
        name: "Managed",
        summary: "A note for your records. It doesn’t mean protection is installed, and it selects nothing.",
      },
    ],
    groups: [
      {
        id: "agent-setup",
        name: "Agent setup",
        options: [
          option("agent", "Install the security-test agent", "Installs the System-configured agent (checksum-checked); it keeps running after restart.", providerReady("agent"), guestState),
          option("wallpaper", "Set the demo wallpaper", "Sets a plain LabOps wallpaper so lab machines are easy to recognise.", true, guestState),
          option("endpoint-provider", "Install endpoint protection", "Runs the System-configured endpoint installer (checksum-checked); leaves accounts alone.", providerReady("endpoint"), guestState),
        ],
      },
      {
        id: "os-essentials",
        name: "OS essentials",
        options: [
          option("rdp", "Enable RDP", "Turns on Remote Desktop and allows it through Windows Firewall.", true, guestState),
          option("firewall", "Disable Windows Firewall", "Turns Windows Firewall off on every network profile on this lab machine.", true, guestState, true),
          option("defender", "Disable Windows Defender", "Turns off Defender real-time, download, behaviour and script scanning.", true, guestState, true),
          option("windows-update", "Disable Windows Update", "Stops Windows Update and keeps it disabled until you turn it back on.", true, guestState, true),
        ],
      },
      {
        id: "attack-readiness",
        name: "Attack readiness",
        options: [
          option("lsass", "Disable LSASS protection", "Turns off RunAsPPL on the sign-in process. A restart may be needed.", true, guestState, true),
          option("credential-guard", "Disable Credential Guard", "Turns off isolation for sign-in secrets. A restart may be needed.", true, guestState, true),
          option("smb-signing", "Disable SMB signing", "Stops requiring signed SMB traffic, which makes relay attacks possible.", true, guestState, true),
          option("uac", "Disable UAC", "Removes administrator approval prompts. A restart may be needed.", true, guestState, true),
        ],
      },
      {
        id: "demo-polish",
        name: "Demo polish",
        options: [
          option("autologin", "Sign in automatically at startup", "Saves the password in the registry so Windows signs in alone. Lab machines only.", true, guestState, true),
          option("sleep", "Keep the screen awake", "Stops the display sleeping or showing a screensaver during a demo.", true, guestState),
          option("signed-in", "Always signed in for simulations", "Keeps the lab user on the console so simulations can run any time.", true, guestState, false, { offAction: "signed-in-restore", applied: !!applied["signed-in"], recorded: Object.hasOwn(applied, "signed-in") }),
          option("no-auto-reboot", "No automatic restarts while signed in", "Stops Windows Update restarting while someone is signed in.", true, guestState),
          option("browser-quiet", "Quiet browser first-run prompts", "Hides Chrome/Edge welcome, default-browser, sign-in and sync prompts.", true, guestState),
          option("clean-desktop", "Tidy desktop shortcuts", "Moves desktop shortcuts into a dated folder under Public. Deletes nothing.", true, guestState),
          option("browser", "Install a custom browser", "Installs the System-configured browser package after a checksum check.", providerReady("browser"), guestState),
        ],
      },
    ],
    deployment: {
      available: enabled && guestReady && targetAllowed && targetCredential,
      authorization: policy.state, source: policy.source,
      state: !enabled ? "disabled" : (!targetAllowed ? "target-denied" : (guestReady && targetCredential ? "ready" : "credential-required")),
      label: !enabled ? "Guest jobs disabled" : (!targetAllowed ? "Target not approved" : (guestReady && targetCredential ? "Review & deploy" : "Credential required")),
      reason: policy.source === "management"
        ? (!enabled ? (policy.state === "review-needed" ? "Guest setup was not part of the management authorization given earlier." : "Management is off.") : (!targetAllowed ? "This instance is outside what LabOps can see." : (!guestReady ? "LabOps has no confirmed certificate for this guest yet." : "Save a Windows sign-in for this instance.")))
        : (!enabled ? "Guest jobs are disabled. Enable them only after the server encryption key and trusted WinRM CA are installed." : (!targetAllowed ? "Select a VM from the separate guest-job allowlist." : (!guestReady ? "Install the server-side credential encryption key and trusted WinRM CA file." : "Save a Windows credential on this exact VM before deployment."))),
    },
    providers: {
      agent: { configured: providerReady("agent") },
      endpoint: { configured: providerReady("endpoint") },
      browser: { configured: providerReady("browser") },
    },
  };
}
function option(id, name, detail, configured, guestState, highImpact = false, extra = {}) {
  const selectable = configured && guestState === "available";
  // offAction: turning this toggle off submits that allowlisted id instead (no separate Undo row).
  // applied: last known on-VM state for reversible toggles (from guest-option-state.json).
  return { id, name, detail, highImpact, defaultSelected: false, selectable,
    state: !configured ? "provider-unconfigured" : guestState, ...extra };
}
function validHttpsBinding(value) {
  if (typeof value !== "string" || value.length < 1 || value.length > 2048 || /[\r\n'\"]/.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && Boolean(url.hostname);
  } catch { return false; }
}
function validInstaller(kind, record) {
  return validHttpsBinding(record.artifactUrl) && /^[0-9a-f]{64}$/.test(record.sha256 || "") &&
    (kind === "agent" ? validHttpsBinding(record.serverUrl) : record.serverUrl === undefined || record.serverUrl === "");
}
/* The installer a guest job downloads for one kind. Values from the server's configuration win and
   cannot be changed in the browser; otherwise the one an administrator added is used. */
function installer(kind) {
  const fromServer = {
    agent: { artifactUrl: AGENT_ARTIFACT_URL, sha256: AGENT_ARTIFACT_SHA256, serverUrl: AGENT_SERVER_URL },
    endpoint: { artifactUrl: ENDPOINT_ARTIFACT_URL, sha256: ENDPOINT_ARTIFACT_SHA256 },
    browser: { artifactUrl: BROWSER_ARTIFACT_URL, sha256: BROWSER_ARTIFACT_SHA256 },
  }[kind];
  if (!fromServer) return { source: null };
  if (Object.values(fromServer).some(Boolean)) return { ...fromServer, source: "server-configuration" };
  const saved = guestSetupState.installers[kind];
  return saved ? { artifactUrl: saved.artifactUrl, sha256: saved.sha256, ...(kind === "agent" ? { serverUrl: saved.serverUrl } : {}), source: "browser" } : { source: null };
}
function providerReady(kind) {
  const item = installer(kind);
  return Boolean(item.source) && validInstaller(kind, item);
}
function installerBindings(kinds) {
  const binding = (kind) => { const { source, ...rest } = installer(kind); return kinds.includes(kind) ? rest : {}; };
  return { agent: binding("agent"), endpoint: binding("endpoint"), browser: binding("browser") };
}
const INSTALLER_USES = {
  agent: ["Install the security-test agent"], endpoint: ["Install endpoint protection", "Managed image preparation"], browser: ["Install a browser"],
};
/* Installers an administrator added, shown as rows in the Library. An installer may be marked "Use as" the
   security-test agent, endpoint protection or browser; that fills the same slot guest jobs have always read
   (installers[kind]), so nothing about how jobs run changed. Slots saved before rows existed become rows. */
const INSTALLER_OS = ["windows", "linux", "any"];
const INSTALLER_SLOT_NAMES = { agent: "Security-test agent", endpoint: "Endpoint protection installer", browser: "Browser installer" };
/* Either a web address (its checksum is optional) or a file LabOps holds (its checksum is always known). */
function validInstallerSource(item) {
  if (item.upload !== undefined) {
    const u = item.upload;
    return item.artifactUrl === undefined && /^[0-9a-f]{64}$/.test(item.sha256 || "") && u && typeof u === "object" && !Array.isArray(u) &&
      typeof u.filename === "string" && u.filename.length >= 1 && u.filename.length <= 120 && INSTALLER_FILE_TYPES.includes(fileTypeOf(u.filename)) &&
      Number.isInteger(u.size) && u.size >= 0 && u.size <= 4096 * 1024 * 1024;
  }
  return validHttpsBinding(item.artifactUrl) && (item.sha256 === undefined || item.sha256 === "" || /^[0-9a-f]{64}$/.test(item.sha256));
}
function validInstallerItem(item) {
  return item && typeof item === "object" && !Array.isArray(item) && /^[0-9a-f-]{36}$/.test(item.id) && typeof item.name === "string" && item.name.length >= 1 && item.name.length <= 60 &&
    INSTALLER_OS.includes(item.os) && validTime(item.addedAt) && validInstallerSource(item) &&
    (item.useAs === "" || INSTALLER_KINDS.includes(item.useAs)) && (item.args === undefined || installArgsOk(item.args)) && (item.serverUrl === undefined || item.serverUrl === "" || validHttpsBinding(item.serverUrl));
}
function syncInstallerItems() {
  let changed = false;
  for (const kind of INSTALLER_KINDS) {
    const saved = guestSetupState.installers[kind];
    if (saved && !guestSetupState.customInstallers.some((item) => item.useAs === kind)) {
      guestSetupState.customInstallers.push({ id: crypto.randomUUID(), name: INSTALLER_SLOT_NAMES[kind], os: "any", artifactUrl: saved.artifactUrl, sha256: saved.sha256,
        ...(kind === "agent" ? { serverUrl: saved.serverUrl } : {}), useAs: kind, addedAt: saved.updatedAt });
      changed = true;
    }
  }
  return changed;
}
/* Any "Your own" installer can be run on a machine. The type comes from the file name in the web address;
   the arguments are what the installer itself needs to run quietly. */
const INSTALL_KINDS = { windows: ["msi", "exe", "ps1"], linux: ["deb", "rpm", "sh"] };
const installKindOf = (url) => { try { const m = /\.(msi|exe|ps1|deb|rpm|sh)$/i.exec(new URL(url).pathname); return m ? m[1].toLowerCase() : null; } catch { return null; } };
const fileTypeOf = (name) => { const m = /\.(msi|exe|ps1|deb|rpm|sh)$/i.exec(String(name || "")); return m ? m[1].toLowerCase() : null; };
const installKindOfItem = (item) => item.upload ? fileTypeOf(item.upload.filename) : installKindOf(item.artifactUrl);
const installerFilePath = (item) => nodePath.join(INSTALLERS_DIR, item.id, `installer.${fileTypeOf(item.upload.filename)}`);
const installOsOf = (kind) => Object.keys(INSTALL_KINDS).find((os) => INSTALL_KINDS[os].includes(kind)) || null;
// Printable ASCII only, and nothing Ansible would read as a template.
const installArgsOk = (value) => typeof value === "string" && value.length <= 400 && /^[\u0020-\u007e]*$/.test(value) && !/\{[{%#]/.test(value);
function installArgs(value) {
  if (value === undefined || value === null) return "";
  const text = typeof value === "string" ? value.trim() : null;
  if (text === null || !installArgsOk(text)) throw err(400, "Installer arguments can be up to 400 plain characters, with no {{ }} in them");
  return text;
}
function installerItemView(item) {
  return { id: item.id, name: item.name, os: item.os, artifactUrl: item.artifactUrl || null, sha256: item.sha256 || "", verified: Boolean(item.sha256),
    upload: item.upload ? { filename: item.upload.filename, size: item.upload.size } : null, serverUrl: item.serverUrl || null, useAs: item.useAs, addedAt: item.addedAt, source: "browser",
    args: item.args || "", installKind: installKindOfItem(item) };
}
function installerItems() {
  const fromServer = INSTALLER_KINDS.filter((kind) => installer(kind).source === "server-configuration")
    .map((kind) => ({ id: `server:${kind}`, name: INSTALLER_SLOT_NAMES[kind], os: "any", useAs: kind, source: "server-configuration", readOnly: true, configured: providerReady(kind) }));
  return [...guestSetupState.customInstallers.map(installerItemView), ...fromServer];
}
function installersStatus() {
  return { items: installerItems(), uploadMaxBytes: INSTALLER_UPLOAD_MAX, installers: INSTALLER_KINDS.map((kind) => {
    const item = installer(kind), saved = guestSetupState.installers[kind];
    // Values set in the server's configuration are reported as present, never echoed.
    return { kind, configured: providerReady(kind), source: item.source, usedBy: INSTALLER_USES[kind], needsServerUrl: kind === "agent",
      ...(item.source === "browser" ? { artifactUrl: item.artifactUrl, sha256: item.sha256, serverUrl: item.serverUrl || null, updatedAt: saved.updatedAt } : {}) };
  }) };
}
function saveInstaller(kind, payload, auth, address) {
  if (installer(kind).source === "server-configuration") throw err(409, "This installer is set in the server’s configuration, so it can’t be changed here");
  if (!payload || typeof payload !== "object" || Object.keys(payload).some((key) => !["artifactUrl", "sha256", "serverUrl", "password"].includes(key)))
    throw err(400, "Installer settings contain unsupported fields");
  const text = (value) => typeof value === "string" ? value.trim() : "";
  const record = { artifactUrl: text(payload.artifactUrl), sha256: text(payload.sha256).toLowerCase(), ...(kind === "agent" ? { serverUrl: text(payload.serverUrl) } : {}) };
  if (!validHttpsBinding(record.artifactUrl)) throw err(400, "The download address must be an https:// URL with no sign-in in it");
  if (!/^[0-9a-f]{64}$/.test(record.sha256)) throw err(400, "The SHA-256 must be the 64-character checksum of the installer file");
  if (kind === "agent" && !validHttpsBinding(record.serverUrl)) throw err(400, "The agent needs the https:// address of the server it reports to");
  // An installer runs with administrator rights inside guests, so adding one asks for the password again.
  checkAdministratorPassword(auth.username, payload.password, address);
  guestSetupState.installers[kind] = { ...record, updatedAt: new Date().toISOString() };
  guestSetupState.customInstallers = guestSetupState.customInstallers.filter((item) => item.useAs !== kind);
  syncInstallerItems();
  persistGuestSetup();
  audit("guest.installer_saved", { kind, username: auth.username, host: new URL(record.artifactUrl).hostname });
  return installersStatus();
}
function installerItemFields(payload, auth, address, { partial = false } = {}) {
  const allowed = partial ? ["useAs", "serverUrl", "password"] : ["name", "os", "artifactUrl", "uploadId", "sha256", "serverUrl", "useAs", "args", "password"];
  if (!payload || typeof payload !== "object" || Array.isArray(payload) || Object.keys(payload).some((key) => !allowed.includes(key)))
    throw err(400, "Installer settings contain unsupported fields");
  const text = (value) => typeof value === "string" ? value.trim() : "";
  const useAs = text(payload.useAs);
  if (useAs && !INSTALLER_KINDS.includes(useAs)) throw err(400, "Use as must be the security-test agent, endpoint protection or a browser");
  return { text, useAs };
}
function claimInstallerSlot(useAs, exceptId) {
  if (!useAs) return;
  if (installer(useAs).source === "server-configuration") throw err(409, `The ${INSTALLER_SLOT_NAMES[useAs].toLowerCase()} is set in the server’s configuration, so it can’t be replaced here`);
  const other = guestSetupState.customInstallers.find((item) => item.useAs === useAs && item.id !== exceptId);
  if (other) throw err(409, `“${other.name}” is already used as the ${INSTALLER_SLOT_NAMES[useAs].toLowerCase()}. Change or remove it first.`);
}
function fillInstallerSlot(item) {
  if (!item.useAs) return;
  guestSetupState.installers[item.useAs] = { artifactUrl: item.artifactUrl, sha256: item.sha256, ...(item.useAs === "agent" ? { serverUrl: item.serverUrl } : {}), updatedAt: new Date().toISOString() };
}
function addInstallerItem(payload, auth, address) {
  const { text, useAs } = installerItemFields(payload, auth, address);
  const name = text(payload.name), os = text(payload.os) || "any";
  if (!name || name.length > 60 || /[\u0000-\u001f<>]/.test(name)) throw err(400, "Give the installer a short name (up to 60 characters)");
  if (!INSTALLER_OS.includes(os)) throw err(400, "Choose Windows, Linux or Any for the target operating system");
  const uploadId = text(payload.uploadId), pending = uploadId ? pendingInstallerUploads.get(uploadId) : null;
  if (uploadId && payload.artifactUrl) throw err(400, "Add either an uploaded file or a web address, not both");
  if (uploadId && payload.sha256) throw err(400, "LabOps works out the checksum of an uploaded file itself");
  if (uploadId && (!pending || pending.username !== auth.username || !fs.existsSync(pending.path))) throw err(409, "That upload expired. Choose the file again.");
  if (!uploadId && !text(payload.artifactUrl)) throw err(400, "Choose a file to upload or give a web address");
  const record = uploadId ? { sha256: pending.sha256 }
    : { artifactUrl: text(payload.artifactUrl), ...(text(payload.sha256) ? { sha256: text(payload.sha256).toLowerCase() } : {}) };
  if (!uploadId && !validHttpsBinding(record.artifactUrl)) throw err(400, "The web address must start with https:// and have no sign-in in it");
  if (record.sha256 !== undefined && !/^[0-9a-f]{64}$/.test(record.sha256)) throw err(400, "The SHA-256 must be the 64-character checksum of the installer file, or left blank");
  if (useAs && uploadId) throw err(400, "An uploaded file can be installed on a machine, but it can’t replace LabOps’s own agent, endpoint or browser installer. Add it from a web address to do that.");
  if (useAs && !record.sha256) throw err(400, "Add the SHA-256 checksum to use this in place of LabOps’s own installer. A file that isn’t verified can still be installed on a machine.");
  const serverUrl = text(payload.serverUrl);
  if (useAs === "agent" ? !validHttpsBinding(serverUrl) : serverUrl && !validHttpsBinding(serverUrl)) throw err(400, "The server address must start with https://");
  if (guestSetupState.customInstallers.length >= 40) throw err(409, "That’s plenty of installers. Remove one you don’t use first.");
  claimInstallerSlot(useAs);
  // An installer runs with administrator rights inside guests, so adding one asks for the password again.
  checkAdministratorPassword(auth.username, payload.password, address);
  const args = installArgs(payload.args);
  const id = crypto.randomUUID();
  const item = { id, name, os, ...record, ...(uploadId ? { upload: { filename: pending.filename, size: pending.size } } : {}), ...(useAs === "agent" || serverUrl ? { serverUrl } : {}), ...(args ? { args } : {}), useAs, addedAt: new Date().toISOString() };
  if (uploadId) {
    // Move the file into the item's own folder first; if that fails nothing has been recorded.
    const dest = installerFilePath(item);
    fs.mkdirSync(nodePath.dirname(dest), { recursive: true, mode: 0o700 });
    fs.renameSync(pending.path, dest);
    fs.chmodSync(dest, 0o600);
    pendingInstallerUploads.delete(uploadId);
  }
  guestSetupState.customInstallers.push(item);
  fillInstallerSlot(item);
  persistGuestSetup();
  audit("guest.installer_saved", { kind: useAs || "custom", username: auth.username, source: uploadId ? "upload" : "web-address", verified: Boolean(record.sha256), host: item.upload ? "upload" : new URL(record.artifactUrl).hostname });
  return installersStatus();
}
function updateInstallerItem(id, payload, auth, address) {
  const item = guestSetupState.customInstallers.find((entry) => entry.id === id);
  if (!item) throw err(404, "That installer isn’t in the Library any more");
  const { text, useAs } = installerItemFields(payload, auth, address, { partial: true });
  if (payload.useAs === undefined) throw err(400, "Choose what to use it as");
  const serverUrl = payload.serverUrl === undefined ? item.serverUrl || "" : text(payload.serverUrl);
  if (useAs === "agent" ? !validHttpsBinding(serverUrl) : serverUrl && !validHttpsBinding(serverUrl))
    throw err(400, useAs === "agent" ? "The agent needs the https:// address of the server it reports to" : "The server address must start with https://");
  if (useAs && item.upload) throw err(400, "An uploaded file can’t replace LabOps’s own agent, endpoint or browser installer. Add it from a web address to do that.");
  if (useAs && !item.sha256) throw err(400, "This installer has no checksum, so it can’t replace LabOps’s own installer. Add it again with its SHA-256.");
  claimInstallerSlot(useAs, id);
  checkAdministratorPassword(auth.username, payload.password, address);
  if (item.useAs) delete guestSetupState.installers[item.useAs];
  item.useAs = useAs;
  if (serverUrl) item.serverUrl = serverUrl; else delete item.serverUrl;
  fillInstallerSlot(item);
  persistGuestSetup();
  audit("guest.installer_saved", { kind: useAs || "custom", username: auth.username, host: item.upload ? "upload" : new URL(item.artifactUrl).hostname });
  return installersStatus();
}
/* Step one of adding an uploaded installer: the browser sends the file as the raw request body. LabOps writes it to a
   private holding folder as it arrives, working out the SHA-256 on the way, and answers with an id. Step two is the
   normal "add installer" request with that id and the password. A file nobody adds is deleted after half an hour. */
function clearPendingInstallerUploads(all = false) {
  const now = Date.now();
  for (const [id, entry] of pendingInstallerUploads) {
    if (all || now - entry.at > INSTALLER_UPLOAD_TTL_MS) { try { fs.rmSync(entry.path, { force: true }); } catch {} pendingInstallerUploads.delete(id); }
  }
}
function receiveInstallerUpload(req, auth, url) {
  return new Promise((resolve, reject) => {
    let filename;
    try { filename = nodePath.basename(decodeURIComponent(url.searchParams.get("filename") || "")); } catch { return reject(err(400, "The file name isn’t valid")); }
    if (!filename || filename.length > 120 || /[\u0000-\u001f<>"|?*\\\/]/.test(filename) || !fileTypeOf(filename))
      return reject(err(400, "Choose a .msi, .exe, .ps1, .deb, .rpm or .sh file"));
    const declared = Number(req.headers["content-length"]);
    if (!Number.isInteger(declared) || declared < 1) return reject(err(411, "The upload didn’t say how big the file is"));
    if (declared > INSTALLER_UPLOAD_MAX) return reject(err(413, `That file is larger than the ${Math.round(INSTALLER_UPLOAD_MAX / 1048576)} MB LabOps accepts. Add it from a web address instead.`));
    clearPendingInstallerUploads();
    if ([...pendingInstallerUploads.values()].filter((entry) => entry.username === auth.username).length >= 2) return reject(err(429, "Finish or wait out the uploads you already started, then try again"));
    try {
      fs.mkdirSync(nodePath.join(INSTALLERS_DIR, "pending"), { recursive: true, mode: 0o700 });
      const free = fs.statfsSync(INSTALLERS_DIR);
      if (free.bavail * free.bsize < declared + 256 * 1024 * 1024) return reject(err(507, "LabOps doesn’t have room for that file. Free some disk space or add it from a web address."));
    } catch (error) { if (error.status) return reject(error); }
    const uploadId = crypto.randomBytes(16).toString("hex"), dest = nodePath.join(INSTALLERS_DIR, "pending", `${uploadId}.part`);
    const hash = crypto.createHash("sha256");
    let size = 0, done = false;
    const fail = (error) => { if (done) return; done = true; try { out.destroy(); } catch {} try { fs.rmSync(dest, { force: true }); } catch {} req.unpipe?.(); reject(error); };
    const out = fs.createWriteStream(dest, { flags: "wx", mode: 0o600 });
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > declared || size > INSTALLER_UPLOAD_MAX) { req.pause(); return fail(err(413, "The upload was larger than it said")); }
      hash.update(chunk);
    });
    req.on("error", () => fail(err(400, "The upload was interrupted")));
    req.on("aborted", () => fail(err(400, "The upload was interrupted")));
    out.on("error", () => fail(err(500, "LabOps couldn’t save the file")));
    out.on("finish", () => {
      if (done) return;
      if (size !== declared) return fail(err(400, "The upload was cut short"));
      done = true;
      const sha256 = hash.digest("hex");
      pendingInstallerUploads.set(uploadId, { username: auth.username, filename, size, sha256, path: dest, at: Date.now() });
      resolve({ uploadId, filename, size, sha256, kind: fileTypeOf(filename), expiresInMinutes: INSTALLER_UPLOAD_TTL_MS / 60000 });
    });
    req.pipe(out);
  });
}
function sweepInstallerFiles() {
  // At start-up: forget half-finished uploads, and any installer folder no saved installer owns.
  try {
    fs.rmSync(nodePath.join(INSTALLERS_DIR, "pending"), { recursive: true, force: true });
    const owned = new Set(guestSetupState.customInstallers.filter((item) => item.upload).map((item) => item.id));
    for (const entry of fs.existsSync(INSTALLERS_DIR) ? fs.readdirSync(INSTALLERS_DIR) : [])
      if (!owned.has(entry)) fs.rmSync(nodePath.join(INSTALLERS_DIR, entry), { recursive: true, force: true });
  } catch {}
}
function removeInstallerItem(id, auth) {
  const at = guestSetupState.customInstallers.findIndex((entry) => entry.id === id);
  if (at < 0) throw err(404, "That installer isn’t in the Library any more");
  const [item] = guestSetupState.customInstallers.splice(at, 1);
  if (item.useAs) delete guestSetupState.installers[item.useAs];
  persistGuestSetup();
  if (item.upload) try { fs.rmSync(nodePath.join(INSTALLERS_DIR, item.id), { recursive: true, force: true }); } catch {}
  audit("guest.installer_removed", { kind: item.useAs || "custom", username: auth.username });
  return installersStatus();
}
function removeInstaller(kind, auth) {
  if (installer(kind).source === "server-configuration") throw err(409, "This installer is set in the server’s configuration, so it can’t be changed here");
  if (guestSetupState.installers[kind]) {
    delete guestSetupState.installers[kind];
    guestSetupState.customInstallers = guestSetupState.customInstallers.filter((item) => item.useAs !== kind);
    persistGuestSetup();
    audit("guest.installer_removed", { kind, username: auth.username });
  }
  return installersStatus();
}
const measurement = (value) => Number.isFinite(value) && value >= 0 ? value : null;
const nodeView = (n) => ({
    node: n.node,
    status: n.status,
    cpu: n.cpu || 0,
    maxcpu: n.maxcpu || 0,
    mem: n.mem || 0,
    maxmem: n.maxmem || 0,
    uptime: n.uptime || 0,
  }),
  vmView = (v) => ({
    vmid: v.vmid,
    node: v.node,
    name: v.name || `vm-${v.vmid}`,
    status: v.status,
    cpu: measurement(v.cpu),
    maxcpu: measurement(v.maxcpu),
    mem: measurement(v.mem),
    maxmem: measurement(v.maxmem),
    uptime: v.uptime || 0,
    template: v.template ? 1 : 0,
  });
function usefulIp(value) {
  if (typeof value !== "string") return null;
  let address = value.trim().split("%", 1)[0];
  const version = net.isIP(address);
  if (version === 4) {
    const octets = address.split(".").map(Number);
    address = octets.join(".");
    if (octets[0] === 127 || (octets[0] === 169 && octets[1] === 254) || octets.every((x) => x === 0))
      return null;
    return address;
  }
  if (version !== 6) return null;
  address = new URL(`http://[${address}]/`).hostname.slice(1, -1).toLowerCase();
  if (address === "::" || address === "::1") return null;
  const first = Number.parseInt(address.split(":", 1)[0], 16);
  if (first >= 0xfe80 && first <= 0xfebf) return null;
  const mapped = address.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mapped) {
    const high = Number.parseInt(mapped[1], 16), low = Number.parseInt(mapped[2], 16);
    return usefulIp(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
  }
  return address;
}
function agentAddresses(payload) {
  const interfaces = Array.isArray(payload?.result) ? payload.result : [];
  const found = [];
  for (const iface of interfaces) {
    if (!iface || typeof iface !== "object") continue;
    for (const row of Array.isArray(iface["ip-addresses"]) ? iface["ip-addresses"] : []) {
      const address = usefulIp(row?.["ip-address"]);
      if (address && !found.includes(address)) found.push(address);
    }
  }
  return found;
}
const addressObservations = new Map();
async function discoverGuestAddresses(vm, machine) {
  const pve = activeConnection;
  if (machine === undefined && vm.status === "running") machine = await machineKey(vm, pve).catch(() => null);
  let ipAddresses = [], ipDiscovery = "not-running";
  if (vm.status === "running") {
    try {
      const payload = await client.request("GET", `/nodes/${encodeURIComponent(vm.node)}/qemu/${vm.vmid}/agent/network-get-interfaces`);
      ipAddresses = agentAddresses(payload);
      ipDiscovery = ipAddresses.length ? "available" : "no-usable-addresses";
    } catch (error) {
      audit("inventory.guest_agent_unavailable", { vmid: vm.vmid, node: vm.node, error: clean(error) });
      ipDiscovery = error.upstreamStatus === 403 ? "permission-denied" : "unavailable";
    }
  }
  const state = { ipAddresses, ipDiscovery, observedAt:new Date().toISOString() };
  if (pve === activeConnection) addressObservations.set(vm.vmid, { pve, machine, node:vm.node, state });
  return state;
}
function isAllowedQemu(resource, template) {
  return (
    resource.type === "qemu" &&
    Boolean(resource.template) === template &&
    NODES.has(resource.node) &&
    allowed(resource.vmid, template ? TEMPLATE_IDS : VM_IDS)
  );
}
async function inventory() {
  if (DEMO) return {
    nodes: client.nodes,
    vms: client.vms.map((vm) => ({ ...vm, deleteEligible: allowed(vm.vmid, DELETE_IDS) && !allowed(vm.vmid, TEMPLATE_IDS), ipAddresses: [], ipDiscovery: "synthetic" })),
    synthetic: true,
  };
  let [nodes, vms] = await Promise.all([
    client.request("GET", "/cluster/resources?type=node"),
    client.request("GET", "/cluster/resources?type=vm"),
  ]);
  const allowedVms = vms.filter((x) => isAllowedQemu(x, false)).map(vmView);
  const [addressStates, deletionStates] = await Promise.all([
    Promise.all(allowedVms.map(vm => discoverGuestAddresses(vm))),
    Promise.all(allowedVms.map(vm => deletionEligible(vm))),
  ]);
  return {
    nodes: nodes.filter((x) => NODES.has(x.node)).map(nodeView),
    vms: allowedVms.map((vm, index) => ({ ...vm, ...addressStates[index], deleteEligible: deletionStates[index] })),
    synthetic: false,
  };
}
async function templates() {
  if (DEMO) return { templates: client.templates, synthetic: true };
  let v = await client.request("GET", "/cluster/resources?type=vm");
  return {
    templates: v.filter((x) => isAllowedQemu(x, true)).map(vmView),
    synthetic: false,
  };
}
async function imageBuilds() {
  if (DEMO) return { builds: client.builds.map(build => ({
    ...build,
    softwareAvailable: false,
    templatePreparationAvailable: guestPolicy().authorized && guestPolicy().image(build.vmid),
  })), synthetic: true };
  let v = await client.request("GET", "/cluster/resources?type=vm");
  return {
    builds: v
      .filter(
        (x) =>
          x.type === "qemu" &&
          !x.template &&
          NODES.has(x.node) &&
          allowed(x.vmid, TEMPLATE_IDS),
      )
      .map(resource => ({
        ...vmView(resource),
        softwareAvailable: softwareScope("image", resource.vmid),
        templatePreparationAvailable: guestPolicy().authorized && guestPolicy().image(resource.vmid),
        localUserAvailable: runtimeMutations && guestPolicy().authorized && guestPolicy().image(resource.vmid) && !allowed(resource.vmid, VM_IDS),
      })),
    synthetic: false,
  };
}
async function storage() {
  if (DEMO)
    return {
      storages: client.storages,
      images: client.images,
      synthetic: true,
    };
  let storages = [],
    images = [];
  await Promise.all(
    [...NODES].map(async (node) => {
      let rows = await client.request(
        "GET",
        `/nodes/${encodeURIComponent(node)}/storage`,
      );
      for (let s of rows.filter((x) => STORES.has(x.storage))) {
        storages.push({
          node,
          storage: s.storage,
          type: s.type,
          status: s.active === 0 ? "unavailable" : "available",
          content: s.content || "",
          total: measurement(s.total),
          used: measurement(s.used),
          avail: measurement(s.avail),
        });
        if (/\b(iso|vztmpl|import)\b/.test(s.content || ""))
          try {
            let c = await client.request(
              "GET",
              `/nodes/${encodeURIComponent(node)}/storage/${encodeURIComponent(s.storage)}/content`,
            );
            images.push(
              ...c.filter((x) => ["iso", "vztmpl", "import"].includes(x.content)).map((x) => ({
                node,
                storage: s.storage,
                volid: x.volid,
                content: x.content,
                size: measurement(x.size),
              })),
            );
          } catch (e) {
            images.push({
              node,
              storage: s.storage,
              unavailable: true,
              error: clean(e),
            });
          }
      }
    }),
  );
  return { storages, images, synthetic: false };
}
async function findVm(id, template = false) {
  if (DEMO)
    return (
      (template ? client.templates : client.vms).find((x) => x.vmid === id) ||
      null
    );
  let r = await client.request("GET", "/cluster/resources?type=vm");
  return r.find((x) => x.vmid === id && isAllowedQemu(x, template)) || null;
}
function mutation() {
  if (!runtimeMutations) throw err(403, "Mutations are disabled by configuration");
}
function vmid(raw, template = false) {
  let id = Number(raw);
  if (!Number.isInteger(id) || !allowed(id, template ? TEMPLATE_IDS : VM_IDS))
    throw err(
      400,
      `${template ? "Template" : "VM"} ID is outside the configured allowlist`,
    );
  return id;
}
function confirm(actual, expected) {
  if (actual !== expected)
    throw err(409, `Confirmation must exactly match: ${expected}`);
}
function safeName(v, label = "Name") {
  if (typeof v !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$/.test(v))
    throw err(400, `${label} must be 1-63 safe characters`);
  return v;
}
function node(v) {
  if (!NODES.has(v)) throw err(400, "Node is outside the configured allowlist");
  return v;
}
function store(v) {
  if (!STORES.has(v))
    throw err(400, "Storage is outside the configured allowlist");
  return v;
}
function bridge(v) {
  if (!BRIDGES.has(v))
    throw err(400, "Bridge is outside the configured allowlist");
  return v;
}
function isoVolume(v) {
  if (typeof v !== "string" || !/^[A-Za-z0-9._-]+:iso\/[A-Za-z0-9][A-Za-z0-9._+() -]{0,180}\.iso$/i.test(v))
    throw err(400, "ISO must be an existing allowlisted ISO volume");
  let storage = v.split(":", 1)[0];
  store(storage);
  return v;
}
function bounded(v, label, min, max) {
  v = Number(v);
  if (!Number.isInteger(v) || v < min || v > max)
    throw err(400, `${label} must be an integer from ${min} to ${max}`);
  return v;
}
function taskView(t) {
  return {
    id: t.id,
    operation: t.operation,
    ...(["software-chrome", "software-install", "sophos-install", "sophos-control"].includes(t.operation) ? { targetType: t.targetType, targetName: t.targetName, targetNode: t.node } : {}),
    ...(t.operation === "software-install" && t.install ? { install: { installerId: t.install.installerId, name: t.install.name, kind: t.install.kind, os: t.install.os, host: t.install.host,
      exitCode: t.install.exitCode ?? null, reason: t.install.reason || null, rebootRequired: t.install.rebootRequired === true, verified: t.install.unverified !== true } } : {}),
    ...(t.operation === "sophos-control" ? { controlAction: t.controlAction, tenantId: t.tenantId, endpointId: t.endpointId, controlSubject: t.controlSubject || null } : {}),
    ...(t.operation === "sophos-install" ? { tenantId: t.tenantId, groupName: t.groupName, platform: t.platform, reviewedTaskId: t.reviewedTaskId } : {}),
    ...(t.operation === "software-chrome" ? {
      originalIdentityRecorded: Boolean(t.machineKey),
      chromeObservation: t.chromeObservation ? { status: t.chromeObservation.status, at: t.chromeObservation.at,
        by: t.chromeObservation.by, version: t.chromeObservation.version, historical: t.chromeObservation.historical,
        diagnostic: t.chromeObservation.diagnostic, note: t.chromeObservation.note } : null,
    } : {}),
    vmid: t.vmid,
    targetVmid: t.targetVmid,
    state: t.state,
    outcome: ["submitting", "running"].includes(t.state) ? null : t.outcome,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    recoveryNote: t.recoveryNote || null,
    requestedBy: t.requestedBy || null,
    selectedOptions: Array.isArray(t.selectedOptions) ? t.selectedOptions : [],
    profile: t.profile || null,
    libraryEntryId: t.libraryEntryId || null,
    instanceId: t.instanceId || null,
    ...(t.operation === "template-version" && t.templateVersion ? { templateVersion: { phase: t.templateVersion.phase, name: t.templateVersion.name,
      version: t.templateVersion.version, sourceVmid: t.templateVersion.sourceVmid, templateVmid: t.templateVersion.templateVmid,
      entryId: t.templateVersion.entryId, newEntryId: t.templateVersion.newEntryId || null }, error: t.error || null } : {}),
    ...(MEDIA_OPERATIONS.includes(t.operation) ? { media: t.media ? { entryId: t.media.entryId, name: t.media.name, version: t.media.version || null,
      filename: t.media.filename, storage: t.media.storage, content: t.media.content, phase: t.media.phase || null,
      checksumSource: t.media.checksumSource || null, sourceHost: t.media.url ? new URL(t.media.url).hostname : null } : null,
      error: t.error || null } : {}),
    reconciliation: t.reconciliation || null,
    ...(t.accountProof ? { canCheckAccount: t.state === "manual-reconciliation" } : {}),
    canReconcileAbsentClone: t.operation === "clone" && t.state === "manual-reconciliation" && !t.upid,
    progress: t.progress || {
      source: DEMO ? "synthetic-task" : "proxmox-task-log",
      status: DEMO ? "synthetic" : "unknown",
      lines: [],
    },
  };
}
function cleanProgressLine(value) {
  return clean({ message: String(value || "").replace(/[\r\n\t]+/g, " ").trim() });
}
/* ---------- Reaching a guest: trust, address, sign-in ----------
   Three things have to be true before LabOps can change anything inside a guest, and each is
   reported separately so the page can say which one is missing and offer the way to fix it. */
function operatorWinrmCa() {
  if (!WINRM_CA_FILE) return "";
  try {
    const mode = fs.statSync(WINRM_CA_FILE).mode & 0o777;
    return !(mode & 0o022) && fs.readFileSync(WINRM_CA_FILE, "utf8").includes("BEGIN CERTIFICATE") ? WINRM_CA_FILE : "";
  } catch { return ""; }
}
/* How this guest's WinRM certificate is trusted. A certificate an administrator confirmed for
   this exact guest is checked by its SHA-256 on every connection. Otherwise a certificate
   authority file the operator installed is used. With neither, nothing is sent to the guest. */
function guestTrust(kind, id, os, destination) {
  const record = guestSetupRecord(kind, id);
  // A Linux guest is trusted by the SSH host key an administrator confirmed, and nothing else.
  if ((os || record.os) === "linux") return record.sshHostKey ? { mode: "ssh-host-key", hostKey: record.sshHostKey, sha256: sshFingerprint(record.sshHostKey).hex, confirmedAt: record.confirmedAt } : { mode: "none" };
  if (record.certSha256 && destination) {
    const {machine, address} = destination, previous = guestSetupState.observations?.[`${kind}:${id}`];
    const trustedMachine = record.trustMachine || previous?.machine;
    const trustedAddress = record.trustAddress || previous?.address;
    if (trustedMachine && trustedMachine !== machine || trustedAddress && trustedAddress !== address) return {mode:"none"};
  }
  if (record.certSha256) return { mode: "confirmed-certificate", sha256: record.certSha256, confirmedAt: record.confirmedAt };
  const caFile = operatorWinrmCa();
  return caFile ? { mode: "certificate-authority", caFile } : { mode: "none" };
}
function sshFingerprint(hostKey) {
  const digest = crypto.createHash("sha256").update(Buffer.from(hostKey.split(" ")[1], "base64")).digest();
  // "display" is the form OpenSSH prints, so it can be compared with ssh-keygen -lf in the guest.
  return { hex: digest.toString("hex"), display: `SHA256:${digest.toString("base64").replace(/=+$/, "")}`, type: hostKey.split(" ")[0] };
}
/* Whether LabOps reaches a guest as Windows (WinRM) or Linux (SSH). Proxmox ostype or the
   QEMU guest agent wins when either is clear. A stored choice is used only when the OS is still
   unknown, for example ostype "other" and no guest agent. */
const guestOsCache = new Map();
function osFromOstype(type) {
  const t = String(type || "");
  if (/^l2[46]$/.test(t)) return "linux";
  if (/^w/.test(t)) return "windows";
  return null;
}
function osFromGuestAgent(info) {
  const r = info && typeof info === "object" ? (info.result || info) : {};
  const blob = [r.id, r.name, r["pretty-name"], r.pretty_name].filter(Boolean).join(" ").toLowerCase();
  if (/mswindows|windows|win32|win64/.test(blob)) return "windows";
  if (/linux|ubuntu|debian|rhel|centos|fedora|sles|suse|opensuse|rocky|alma|oracle|gentoo|arch|alpine|kali/.test(blob)) return "linux";
  return null;
}
async function deriveGuestOs(vm) {
  let derived = null;
  try {
    const type = String((await client.request("GET", `/nodes/${encodeURIComponent(vm.node)}/qemu/${vm.vmid}/config`))?.ostype || "");
    const fromType = osFromOstype(type);
    if (fromType) derived = { value: fromType, source: "proxmox" };
  } catch { /* Config may be briefly unavailable; try the guest agent next. */ }
  if (vm.status === "running") {
    try {
      const fromAgent = osFromGuestAgent(await client.request("GET", `/nodes/${encodeURIComponent(vm.node)}/qemu/${vm.vmid}/agent/get-osinfo`));
      if (fromAgent) derived = { value: fromAgent, source: "guest-agent" };
    } catch { /* The agent is often not running; ostype or a stored choice still applies. */ }
  }
  return derived;
}
async function guestOs(kind, vm, fresh = false) {
  if (DEMO || TEST_GUEST_FIXTURE_URL) {
    const chosen = guestSetupRecord(kind, vm.vmid).os;
    if (chosen) return { value: chosen, source: "chosen" };
    return { value: "windows", source: "default" };
  }
  const cached = guestOsCache.get(vm.vmid);
  if (!fresh && cached && Date.now() - cached.at < 300000) return cached.os;
  const derived = await deriveGuestOs(vm);
  const chosen = guestSetupRecord(kind, vm.vmid).os;
  const os = derived || (chosen ? { value: chosen, source: "chosen" } : { value: "windows", source: "default" });
  guestOsCache.set(vm.vmid, { at: Date.now(), os });
  return os;
}
/* The trust a guest job is given, in the shape the runner expects. */
function runnerTrust(trust) {
  if (trust.mode === "ssh-host-key") return { mode: "ssh", hostKey: trust.hostKey };
  if (trust.mode === "confirmed-certificate") return { mode: "pin", sha256: trust.sha256 };
  return { mode: "ca", caFile: trust.caFile, ca: fs.readFileSync(trust.caFile, "utf8") };
}
function guestCredentialProviderReady() {
  return Boolean(guestCredentialKey) && Boolean(operatorWinrmCa());
}
function guestEndpoint(address, os = "windows") {
  // The loopback fixture stands in for a guest's WinRM or SSH listener in tests only.
  const url = TEST_GUEST_FIXTURE_URL ? new URL(TEST_GUEST_FIXTURE_URL) : new URL(os === "linux" ? `https://${address}:22` : `https://${address}:5986`);
  return { address: TEST_GUEST_FIXTURE_URL ? "127.0.0.1" : address, port: Number(url.port), url };
}
/* Which address to use for a guest. Only two sources count: what the QEMU guest agent reports for
   this VM, and the address an administrator saved for this instance's remote console. A request
   never carries an address of its own. */
async function guestAddressState(kind, vm, passive = false, machine) {
  if (TEST_GUEST_FIXTURE_URL) return { state: "resolved", value: "127.0.0.1", source: "guest-agent", candidates: [{ value: "127.0.0.1", source: "guest-agent" }], discovery: "available", observedAt:null };
  if (vm.status !== "running") return { state: "not-running", value: null, source: null, candidates: [], discovery: "not-running" };
  const cached = addressObservations.get(vm.vmid);
  const discovered = PREVIEW ? { ipAddresses: [`192.0.2.${10 + (Number(vm.vmid) % 200)}`], ipDiscovery: "available" } : DEMO ? { ipAddresses: [], ipDiscovery: "synthetic" } : !passive ? await discoverGuestAddresses(vm, machine)
    : machine && cached?.pve === activeConnection && cached.machine === machine && cached.node === vm.node ? cached.state : { ipAddresses:[], ipDiscovery:"not-observed" };
  const candidates = discovered.ipAddresses.filter((value) => net.isIP(value) === 4).map((value) => ({ value, source: "guest-agent" }));
  const consoleRecord = kind === "vm" ? guestCredentialState.records[consoleBinding(vm.vmid)] : null;
  if (consoleRecord) {
    const mapping = decryptGuestCredential(consoleBinding(vm.vmid), consoleRecord), host = mapping.hostname;
    if (mapping.machineKey && machine === undefined) machine = await machineKey(vm, activeConnection).catch(() => null);
    if ((!mapping.machineKey || mapping.machineKey === machine) && net.isIP(host) === 4 && !prohibitedAddress(host) && !candidates.some((item) => item.value === host)) candidates.push({ value: host, source: "console" });
  }
  const saved = guestSetupRecord(kind, vm.vmid).address;
  const chosen = candidates.find((item) => item.value === saved) || (candidates.length === 1 && candidates[0].source === "guest-agent" ? candidates[0] : null);
  return { state: chosen ? "resolved" : candidates.length ? "choose" : "missing", value: chosen?.value || null, source: chosen?.source || null, candidates, discovery:discovered.ipDiscovery, observedAt:chosen?.source === "console" ? consoleRecord?.updatedAt || null : discovered.observedAt || null };
}
async function guestTarget(kind, rawId) {
  const id = vmid(rawId, kind === "image");
  const vm = kind === "image" ? (await imageBuilds()).builds.find((item) => item.vmid === id) : await findVm(id);
  if (!vm) throw err(404, kind === "image" ? "Image build not found in the allowed inventory" : "VM not found in the allowed inventory");
  const policy = guestPolicy(), inScope = kind === "image" ? policy.image(id) : policy.instance(id);
  return { kind, id, vm, key: `${kind}:${id}`, policy, authorized: policy.authorized && inScope,
    authorization: { source: policy.source, state: !policy.authorized ? policy.state : inScope ? "authorized" : "target-denied" } };
}
function vmSignInNeedsReview(id, machine, record) {
  if (!record) return false;
  const key = credentialBinding("vm", id), credential = decryptGuestCredential(key, record);
  if (Object.hasOwn(credential, "machineKey")) return credential.machineKey !== machine;
  const observed = guestSetupState.observations?.[key];
  return Boolean(observed && observed.credentialRevision === record.nonce && observed.machine !== machine);
}
async function guestSetupContext(kind, rawId, passive = false) {
  const pve = activeConnection;
  const target = await guestTarget(kind, rawId);
  const { id, key, vm } = target;
  const setup = guestSetupState.targets[key], record = guestCredentialState.records[key], console = guestCredentialState.records[consoleBinding(id)];
  const [os, machine] = await Promise.all([guestOs(kind, vm, true), kind === "vm" ? machineKey(vm, pve).catch(() => null) : null]);
  const address = await guestAddressState(kind, vm, passive, machine);
  if (pve !== activeConnection || setup !== guestSetupState.targets[key] || record !== guestCredentialState.records[key] || console !== guestCredentialState.records[consoleBinding(id)])
    throw err(409, "The VM connection changed. Review its current setup.");
  const windowsVm = kind === "vm" && os.value === "windows";
  const trust = guestTrust(kind, id, os.value, windowsVm ? {machine,address:address.value} : null);
  const signInNeedsReview = windowsVm && vmSignInNeedsReview(id, machine, record);
  const port = address.value ? guestEndpoint(address.value, os.value).port : null;
  const trustRevision = trust.caFile ? sha256(fs.readFileSync(trust.caFile)) : trust.sha256 || null;
  const reviewToken = sha256(JSON.stringify(["guest-setup-v1", kind, id, machine, vm.node, vm.status, address.value, address.source, port,
    os.value, trust.mode, trustRevision, setup?.revision || setup?.confirmedAt || null, record?.nonce || null,
    target.authorization, activeSettingsFingerprint, guestSetupState.policyRevision]));
  return { ...target, address, os, trust, machine, reviewToken, port, record, setup, console, pve, windowsVm, signInNeedsReview };
}
function windowsVerification(ctx) {
  const saved = guestSetupState.observations?.[ctx.key];
  const current = saved && saved.binding === ctx.reviewToken && ctx.machine && ctx.authorized && ctx.vm.status === "running";
  return { state: !saved ? "unchecked" : current ? saved.state : "stale", at:saved?.at || null,
    reason: !saved ? null : current ? saved.reason : !ctx.machine ? "machine-unconfirmed" : "binding-changed" };
}
function guestSetupSummary(ctx) {
  const { kind, id, key, vm, address, os, trust, record, windowsVm, reviewToken } = ctx;
  const running = vm.status === "running";
  const ready = ctx.authorized && running && address.state === "resolved" && Boolean(record) && !ctx.signInNeedsReview && trust.mode !== "none";
  const verification = windowsVm ? windowsVerification(ctx) : null;
  const observation = windowsVm && guestSetupState.observations?.[key];
  const current = observation && observation.binding === reviewToken;
  let last = guestChecks.get(key) || null;
  if ((windowsVm || last?.binding) && last?.binding !== reviewToken) last = null;
  if (current && observation.connection) {
    const cert = last?.connection?.certificate;
    last = { at:observation.at, address:observation.address,
      connection:{state:observation.connection, at:observation.connectionAt, reason:observation.listenerReason,
        certificate:observation.fingerprint ? cert?.fingerprint === observation.fingerprint ? cert : {fingerprint:observation.fingerprint} : null},
      signIn:{ state:({verified:"accepted",rejected:"rejected",unknown:"unknown",unreachable:"unreachable"})[verification.state] || "not-checked",
        reason:diagnosticMessage(verification.reason) || null } };
    if (!["trusted","certificate-authority"].includes(observation.connection)) last.signIn = {state:"not-checked",reason:"no-trusted-connection"};
  }
  if (last?.binding) { const { binding, ...publicCheck } = last; last = publicCheck; }
  return {
    targetType:kind, targetId:id, authorization:ctx.authorization, running, address, os,
    signIn:{state:ctx.signInNeedsReview ? "review-required" : record ? "saved" : "missing", updatedAt:record?.updatedAt || null},
    trust:{mode:trust.mode, fingerprint:trust.sha256 || null, confirmedAt:trust.confirmedAt || null, ...(trust.hostKey ? {ssh:sshFingerprint(trust.hostKey).display} : {})},
    lastCheck:last, winrmSetupRunning:winrmSetups.has(key), reviewToken,
    endpoint:address.value ? {address:address.value, port:ctx.port, protocol:os.value === "windows" ? "winrm-https" : "ssh"} : null,
    ...(windowsVm ? {verification, machineIdentified:Boolean(ctx.machine), accounts:current ? observation.accounts || null : null} : {}),
    canReadAccounts:ready && (!windowsVm || verification.state === "verified" && !verificationPending.has(key)),
    canEnableWinrm:!DEMO && runtimeMutations && (!windowsVm || Boolean(ctx.machine)) && ctx.authorized && running && os.value !== "linux" && address.source === "guest-agent",
    ready, softwareAvailable:ready && softwareScope(kind,id) && os.value === "windows" && os.source !== "default",
  };
}
async function guestReadiness(kind, rawId, passive = false) {
  return guestSetupSummary(await guestSetupContext(kind, rawId, passive));
}
async function guestProbe(address, os = "windows") {
  if (PREVIEW) throw err(409, "Preview mode has no live guest to reach. Connect a real Proxmox host to check guests.");
  const endpoint = guestEndpoint(address, os);
  if (os === "linux") {
    // The runner reads the SSH host key. No sign-in is sent.
    const result = await runGuestRunnerOnce({ jobType: "ssh-host-key", vmid: 100, address: endpoint.address, port: endpoint.port, fixtureUrl: TEST_GUEST_FIXTURE_URL || undefined }, "host-key", 20000);
    if (result?.status !== "found" || !SSH_HOST_KEY.test(result.key || "")) return { certificate: null, reason: ["refused", "timeout", "unreachable", "not-ssh"].includes(result?.status) ? result.status : "failed" };
    const print = sshFingerprint(result.key);
    return { certificate: { fingerprint: print.hex, ssh: print.display, keyType: print.type, subject: null, issuer: null, validTo: null }, hostKey: result.key, reason: null };
  }
  let reason = "failed";
  const certificate = await probeProxmoxCertificate({ address: endpoint.address, url: endpoint.url }, (value) => { reason = value || "failed"; });
  return { certificate, reason: certificate ? null : reason };
}
function observedConnection(probe, trust) {
  if (!probe.certificate) return { state:"failed", reason:probe.reason, certificate:null };
  const state = ["confirmed-certificate","ssh-host-key"].includes(trust.mode)
    ? probe.certificate.fingerprint === trust.sha256 ? "trusted" : "certificate-changed"
    : trust.mode === "certificate-authority" ? "certificate-authority" : "certificate-unconfirmed";
  return { state, reason:null, certificate:probe.certificate };
}
async function currentGuestContext(ctx, req) {
  const current = await guestSetupContext(ctx.kind, ctx.id);
  if (req) ownerSession(req);
  if (current.reviewToken !== ctx.reviewToken || current.pve !== ctx.pve || current.record !== ctx.record || current.setup !== ctx.setup ||
      current.console !== ctx.console)
    throw err(409, "The VM or its connection changed. Review the current destination and sign-in.");
  return current;
}
function verificationObservation(ctx, connection, state, reason, at = new Date().toISOString()) {
  const previous = guestSetupState.observations?.[ctx.key];
  return { ...(previous?.binding === ctx.reviewToken && previous.accounts ? {accounts:previous.accounts} : {}),
    binding:ctx.reviewToken, machine:ctx.machine, credentialRevision:ctx.record?.nonce || null, address:ctx.address.value, port:ctx.port,
    at, state, reason, connectionAt:new Date().toISOString(), connection:connection?.state || null,
    listenerReason:listenerReasons.includes(connection?.reason) ? connection.reason : null, fingerprint:connection?.certificate?.fingerprint || null };
}
async function checkGuest(kind, rawId, req, action, payload = {}) {
  const ctx = await guestSetupContext(kind, rawId);
  const { id, key, vm, os, address, trust, windowsVm } = ctx;
  ownerSession(req);
  if (vm.status !== "running") throw err(409, "Start it first. LabOps can only check a guest that is running.");
  if (address.state !== "resolved") throw err(409, "Review the management address for this guest first.");
  if (action === "verify") {
    if (!windowsVm) throw err(409, "Verify Windows sign-in applies to an existing Windows VM.");
    if (!ctx.machine) throw err(409, "Proxmox could not confirm this VM’s machine identity. Review the VM before sending a sign-in.");
    if (!recordMap(payload) || Object.keys(payload).some(k => k !== "reviewToken") || !safeEqualText(payload.reviewToken, ctx.reviewToken))
      throw err(409, "The reviewed VM, destination, or sign-in changed. Review the current destination before verifying.");
    if (!ctx.authorized) throw err(403, "Guest management does not cover this VM.");
    if (ctx.signInNeedsReview) throw err(409, "Select or save a sign-in for this VM’s current machine identity.");
    if (!ctx.record || trust.mode === "none") throw err(409, "Save the Windows sign-in and review WinRM trust first.");
  }
  if (verificationPending.has(key) || vmAccountChecks.has(id) || [...tasks.values()].some(task => task.vmid === id && task.operation === "vm-account-reset" && ["submitting","running"].includes(task.state))) throw err(409, "A guest connection or Accounts check is in progress.");
  verificationPending.add(key);
  try {
    // A crash after dispatch leaves an inconclusive attempt, never a previous successful login.
    if (action === "verify") saveWindowsObservation(key, verificationObservation(ctx, null, "unknown", "interrupted"));
    let connection = observedConnection(await guestProbe(address.value, os.value), trust);
    await currentGuestContext(ctx, req);
    let trusted = ["trusted","certificate-authority"].includes(connection.state);
    let signIn = { state:"not-checked", reason:!ctx.record ? "no-sign-in" : !ctx.authorized ? "not-authorized" : !trusted ? "no-trusted-connection" : "not-run" };
    const trySignIn = action === "verify" || action === "check" && !windowsVm;
    if (trySignIn && ctx.authorized && trusted && ctx.record) {
      signIn = await runGuestSignInCheck(kind, id, address.value, trust, os.value);
      await currentGuestContext(ctx, req);
      if (signIn.diagnostic === "guest-trust" || signIn.state === "unreachable") {
        trusted = false;
        connection = {state:"failed", reason:signIn.diagnostic === "guest-trust" ? "tls-trust" : "unreachable", certificate:null};
      }
    }
    const at = new Date().toISOString();
    let previous = guestSetupState.observations?.[key];
    if (windowsVm && ctx.machine && (action === "verify" || previous?.binding === ctx.reviewToken)) {
      let observation;
      if (trusted && action !== "verify" && previous.fingerprint === connection.certificate.fingerprint) {
        observation = {...previous, connectionAt:at, connection:connection.state, listenerReason:null};
      } else {
        const state = !trusted ? connection.state === "failed" ? "unreachable" : "stale"
          : ({accepted:"verified", rejected:"rejected", unreachable:"unreachable", unknown:"unknown"})[signIn.state] || "unchecked";
        const reason = signIn.diagnostic || (trusted ? null : connection.state === "failed" ? "listener-failed" :
          connection.state === "certificate-changed" ? "certificate-changed" : "trust-required");
        observation = verificationObservation(ctx, connection, state, reason, at);
      }
      saveWindowsObservation(key, observation);
    }
    guestChecks.set(key, { at, address:address.value, connection, signIn:{state:signIn.state,reason:signIn.reason}, ...(windowsVm ? {binding:ctx.reviewToken} : {}) });
    audit("guest.setup_checked", { targetType:kind, targetId:id, connection:connection.state, reason:connection.reason, signIn:signIn.state });
  } finally { verificationPending.delete(key); }
  return guestReadiness(kind, id);
}
async function confirmGuestCertificate(kind, rawId, payload, req) {
  const ctx = await guestSetupContext(kind, rawId);
  const { id, vm, key, os, address } = ctx;
  if (!recordMap(payload) || Object.keys(payload).some(name => !["fingerprint","reviewToken"].includes(name)))
    throw err(400, "Certificate confirmation contains unsupported fields");
  if (payload.reviewToken !== undefined && !safeEqualText(ctx.reviewToken, payload.reviewToken))
    throw err(409, "The reviewed destination changed. Inspect its certificate again.");
  const fingerprint = normalizeFingerprint(payload.fingerprint);
  if (!fingerprint) throw err(400, "Certificate fingerprint must be a SHA-256 value");
  if (vm.status !== "running" || address.state !== "resolved") throw err(409, "Select a running guest and its management address first.");
  const probe = await guestProbe(address.value, os.value);
  await currentGuestContext(ctx, req);
  if (!probe.certificate) throw err(409, "LabOps could not read a certificate from this guest. Check the connection again.");
  if (probe.certificate.fingerprint !== fingerprint) throw err(409, "This guest is presenting a different certificate now. Check the connection again before trusting it.");
  updateGuestSetupRecord(kind, id, os.value === "linux" ? {os:"linux", sshHostKey:probe.hostKey, certSha256:undefined, confirmedAt:new Date().toISOString()}
    : {certSha256:fingerprint, sshHostKey:undefined, confirmedAt:new Date().toISOString(), trustMachine:ctx.machine || undefined, trustAddress:ctx.windowsVm ? address.value : undefined});
  const updated = guestSetupState.targets[key], current = await guestSetupContext(kind, id);
  if (current.setup !== updated || current.machine !== ctx.machine || current.address.value !== address.value || current.pve !== ctx.pve)
    throw err(409, "The guest destination changed. Review the current certificate.");
  guestChecks.set(key, { at:new Date().toISOString(), address:address.value, connection:{state:"trusted",reason:null,certificate:probe.certificate},
    signIn:{state:"not-checked",reason:"not-run"}, ...(current.windowsVm ? {binding:current.reviewToken} : {}) });
  audit("guest.certificate_confirmed", { targetType:kind, targetId:id, fingerprint });
  return guestSetupSummary(current);
}
async function forgetGuestCertificate(kind, rawId) {
  const { id, key } = await guestTarget(kind, rawId);
  updateGuestSetupRecord(kind, id, { certSha256: undefined, sshHostKey: undefined, confirmedAt: undefined, trustMachine:undefined, trustAddress:undefined });
  guestChecks.delete(key);
  audit("guest.certificate_forgotten", { targetType: kind, targetId: id });
  return guestReadiness(kind, id);
}
/* Says whether a guest is reached as Windows or Linux. What was confirmed for the other kind is
   dropped, since a certificate and a host key are not interchangeable. */
async function chooseGuestOs(kind, rawId, payload) {
  const { id, key, vm } = await guestTarget(kind, rawId);
  if (!payload || typeof payload !== "object" || Object.keys(payload).some((name) => name !== "os") || !["windows", "linux"].includes(payload.os))
    throw err(400, "Choose Windows or Linux");
  if (!DEMO && !TEST_GUEST_FIXTURE_URL) {
    const derived = await deriveGuestOs(vm);
    if (derived) throw err(409, "This machine’s operating system is already known from Proxmox. LabOps uses that.");
  }
  const previous = guestSetupRecord(kind, id).os || null;
  if (previous !== payload.os) {
    updateGuestSetupRecord(kind, id, { os: payload.os, certSha256: undefined, sshHostKey: undefined, confirmedAt: undefined, trustMachine:undefined, trustAddress:undefined });
    guestChecks.delete(key);
    guestOsCache.delete(vm.vmid);
    audit("guest.os_chosen", { targetType: kind, targetId: id, os: payload.os, previous });
  }
  return guestReadiness(kind, id);
}
async function chooseGuestAddress(kind, rawId, payload) {
  const { id, vm, key } = await guestTarget(kind, rawId);
  if (!payload || typeof payload !== "object" || Object.keys(payload).some((name) => name !== "address") || typeof payload.address !== "string")
    throw err(400, "Choose one of the addresses listed for this guest");
  const state = await guestAddressState(kind, vm);
  if (!state.candidates.some((item) => item.value === payload.address)) throw err(409, "That address is not one this guest reported or one saved for its console");
  updateGuestSetupRecord(kind, id, { address: payload.address });
  guestChecks.delete(key);
  audit("guest.address_chosen", { targetType: kind, targetId: id, address: payload.address });
  return guestReadiness(kind, id);
}
/* ---------- Turning WinRM on from LabOps ----------
   A new Windows guest does not listen for WinRM, so there is nothing for LabOps to sign in to.
   The QEMU guest agent is a second way in that Proxmox already provides: LabOps asks Proxmox to
   run one fixed script inside the guest. The script turns WinRM over HTTPS on and prints the
   SHA-256 of the certificate the listener uses. Because that answer comes back through Proxmox,
   LabOps can confirm the certificate itself: it trusts the listener only if what it presents on
   the network is exactly what the guest said it created. The script is fixed; no request can
   change what runs. */
const WINRM_SETUP_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "Enable-PSRemoting -SkipNetworkProfileCheck -Force | Out-Null",
  "$listener = Get-ChildItem WSMan:\\localhost\\Listener | Where-Object { $_.Keys -contains 'Transport=HTTPS' } | Select-Object -First 1",
  "if ($listener) { $thumb = (Get-ChildItem (Join-Path 'WSMan:\\localhost\\Listener' $listener.Name) | Where-Object { $_.Name -eq 'CertificateThumbprint' }).Value; $cert = Get-Item (Join-Path 'Cert:\\LocalMachine\\My' $thumb) }",
  "else { $cert = New-SelfSignedCertificate -DnsName $env:COMPUTERNAME -CertStoreLocation Cert:\\LocalMachine\\My; New-Item -Path WSMan:\\localhost\\Listener -Transport HTTPS -Address * -CertificateThumbPrint $cert.Thumbprint -Force | Out-Null }",
  "if (-not (Get-NetFirewallRule -DisplayName 'WinRM HTTPS (LabOps)' -ErrorAction SilentlyContinue)) { New-NetFirewallRule -DisplayName 'WinRM HTTPS (LabOps)' -Direction Inbound -Protocol TCP -LocalPort 5986 -Action Allow | Out-Null }",
  "$hash = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($cert.RawData)).Replace('-', '').ToLower()",
  "Write-Output ('LABOPS-WINRM ' + $hash)",
].join("\n");
const winrmSetups = new Map();
const pauseFor = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function winrmSetupResult(vm, pid) {
  const status = await client.request("GET", `/nodes/${encodeURIComponent(vm.node)}/qemu/${vm.vmid}/agent/exec-status?pid=${pid}`);
  if (!status || !status.exited) return { state: "running" };
  const reported = (String(status["out-data"] || "").match(/LABOPS-WINRM ([0-9a-f]{64})/) || [])[1];
  return reported && Number(status.exitcode) === 0 ? { state: "finished", fingerprint: reported } : { state: "failed" };
}
/* Takes the fingerprint the guest reported and trusts the listener only if the network agrees. */
async function adoptReportedCertificate(pending, reported, req) {
  const {kind, id, key, address} = pending.ctx;
  let probe = {certificate:null};
  for (let attempt = 0; attempt < 4 && !probe.certificate; attempt++) {
    if (attempt) await pauseFor(TEST ? 50 : 1500);
    probe = await guestProbe(address.value);
  }
  if (!probe.certificate) return "not-listening";
  if (probe.certificate.fingerprint !== reported) return "different-certificate";
  await currentGuestContext(pending.ctx, req);
  updateGuestSetupRecord(kind, id, {certSha256:reported, sshHostKey:undefined, confirmedAt:new Date().toISOString(), trustMachine:pending.ctx.machine || undefined, trustAddress:pending.ctx.windowsVm ? address.value : undefined});
  const updated = guestSetupState.targets[key], current = await guestSetupContext(kind, id);
  if (current.setup === updated && current.machine === pending.ctx.machine && current.address.value === address.value && current.pve === pending.ctx.pve)
    guestChecks.set(key, {at:new Date().toISOString(), address:address.value, connection:{state:"trusted", reason:null, certificate:probe.certificate},
      signIn:{state:"not-checked",reason:"not-run"}, ...(current.windowsVm ? {binding:current.reviewToken} : {})});
  audit("guest.certificate_confirmed", {targetType:kind, targetId:id, fingerprint:reported, by:"guest-agent"});
  return "trusted";
}
async function finishWinrmSetup(pending, waitMs, req) {
  if (pending.checking) throw err(409, "The pending WinRM change is already being checked.");
  pending.checking = true;
  const {key, vm} = pending.ctx;
  try {
    for (const deadline = Date.now() + waitMs; ;) {
      await currentGuestContext(pending.ctx, req);
      let result;
      try { result = await winrmSetupResult(vm, pending.pid); } catch { result = {state:"running"}; }
      if (result.state === "finished") {
        const outcome = await adoptReportedCertificate(pending, result.fingerprint, req);
        winrmSetups.delete(key);
        return outcome;
      }
      if (result.state === "failed" || Date.now() - pending.startedAt > 300000) {
        winrmSetups.delete(key);
        return "script-failed";
      }
      if (Date.now() >= deadline) return "still-running";
      await pauseFor(TEST ? 40 : 1500);
    }
  } catch (failure) {
    // A replaced or reconfigured destination can never inherit this guest-agent result.
    if (failure.status === 409 || failure.status === 404) winrmSetups.delete(key);
    throw failure;
  } finally { pending.checking = false; }
}
async function enableGuestWinrm(kind, rawId, payload, req) {
  const target = await guestSetupContext(kind, rawId), {id, vm, key, address} = target;
  const {username} = ownerSession(req);
  if (DEMO) throw err(403, "Synthetic demo has no guests to change");
  if (!target.authorized || !runtimeMutations) throw err(403, "Management is off, or does not cover guest setup yet");
  if (!recordMap(payload) || Object.keys(payload).some((name) => name !== "confirmation")) throw err(400, "Request contains unsupported fields");
  confirm(payload.confirmation, `TURN ON WINRM IN ${id}`);
  if (vm.status !== "running") throw err(409, "Start it first. LabOps can only do this in a guest that is running.");
  if (target.os.value === "linux") throw err(409, "WinRM is for Windows. This guest is set up as Linux.");
  if (target.windowsVm && !target.machine || address.source !== "guest-agent") throw err(409, "Confirm the VM identity and its guest-agent address before enabling WinRM.");
  if (winrmSetups.has(key)) throw err(409, "LabOps is already turning WinRM on in this guest");
  assertSoftwareIdle(id);
  // Reserve the target until Proxmox returns the guest-agent process ID.
  winrmSetups.set(key, null);
  let started;
  const run = () => client.request("POST", `/nodes/${encodeURIComponent(vm.node)}/qemu/${id}/agent/exec`, {
    command: ["powershell.exe", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(WINRM_SETUP_SCRIPT, "utf16le").toString("base64")] });
  const refused = (failure) => /permission|403/i.test(String(failure.message)) || failure.upstreamStatus === 403;
  try {
    started = await run();
  } catch (failure) {
    audit("guest.winrm_setup_refused", { targetType: kind, targetId: id, error: clean(failure) });
    throw err(409, refused(failure)
      ? "Proxmox refused: LabOps’s API token isn’t allowed to run commands through the guest agent. Review Repair LabOps token permissions in Proxmox settings, then retry guest setup."
      : "Proxmox couldn’t run this through the guest agent. Check that the QEMU guest agent is running in the guest, or run the commands in the guest yourself.");
  } finally { winrmSetups.delete(key); }
  if (!Number.isInteger(started?.pid)) throw err(502, "Proxmox did not confirm that the guest agent started the script");
  const pending = {pid:started.pid, startedAt:Date.now(), ctx:target};
  winrmSetups.set(key, pending);
  audit("guest.winrm_setup_requested", { targetType: kind, targetId: id, username });
  const outcome = await finishWinrmSetup(pending, TEST ? 600 : 40000, req);
  return { ...(await guestReadiness(kind, id)), winrmSetup: outcome };
}
async function reconcileGuestWinrm(kind, rawId, req) {
  const ctx = await guestSetupContext(kind, rawId);
  ownerSession(req);
  if (!ctx.authorized) throw err(403, "Management does not cover this guest.");
  const pending = winrmSetups.get(ctx.key);
  if (!pending) throw err(409, "There is no pending WinRM setup for this guest.");
  const outcome = await finishWinrmSetup(pending, 0, req);
  return { ...await guestReadiness(kind, ctx.id), winrmSetup:outcome };
}
/* What the runner needs to reach one guest. Throws the reason when something is missing. */
async function guestJobConnection(kind, vm, legacyAddressMessage) {
  const id = vm.vmid, address = await guestAddressState(kind, vm);
  if (address.state !== "resolved") throw err(409, address.state === "choose" ? "This guest has more than one address. Choose which one LabOps should use in Guest setup." : legacyAddressMessage);
  const os = (await guestOs(kind, vm, true)).value;
  let destination;
  if (kind === "vm" && os === "windows") {
    const machine = await machineKey(vm, activeConnection).catch(() => null);
    destination = {machine, address:address.value};
    if (!machine || vmSignInNeedsReview(id, machine, guestCredentialState.records[credentialBinding(kind,id)]))
      throw err(409, "Select a Windows sign-in for this VM’s current machine identity.");
  }
  const trust = guestTrust(kind, id, os, destination);
  if (!guestCredentialKey || trust.mode === "none") throw err(409, browserManagedRuntime ? "Check the connection to this guest and confirm its certificate first" : "Guest credential encryption or trusted CA configuration is unavailable");
  const credential = guestCredentialForTarget(kind, id), endpoint = guestEndpoint(address.value, os);
  return { address: endpoint.address, port: endpoint.port, credential, os, trust: runnerTrust(trust) };
}
function guestCredentialForTarget(kind, id) {
  if (!guestCredentialKey) throw err(409, "Guest credential encryption or trusted CA configuration is unavailable");
  const binding = credentialBinding(kind, id), record = guestCredentialState.records[binding];
  if (!record) throw err(409, `Windows credential is not configured for this exact ${kind === "image" ? "image build" : "VM"}`);
  const {username, domain, password, transport} = decryptGuestCredential(binding, record);
  return {username, domain, password, transport};
}
function guestCredentialForVm(id) { return guestCredentialForTarget("vm", id); }
async function credentialTarget(kind, rawId) {
  const id = Number(rawId);
  if (!Number.isInteger(id)) throw err(400, "Credential target is invalid");
  let vm;
  if (kind === "vm") {
    vmid(id);
    vm = await findVm(id, false);
    if (!vm) throw err(404, "VM not found in the allowed inventory");
  } else if (kind === "template") {
    vmid(id, true);
    if (!await findVm(id, true)) throw err(404, "Template not found in the allowed inventory");
  } else if (kind === "image") {
    vmid(id, true);
    if (!(await imageBuilds()).builds.some((item) => item.vmid === id)) throw err(404, "Image build not found in the allowed inventory");
  } else throw err(404, "Not found");
  return { kind, id, vm, binding: credentialBinding(kind, id) };
}
async function credentialEditorContext(kind, rawId) {
  const pve = activeConnection, target = await credentialTarget(kind, rawId);
  if (!target.vm || DEMO) return {...target, machine:target.vm ? await machineKey(target.vm, pve) : null};
  const [machine, os] = await Promise.all([machineKey(target.vm, pve).catch(() => null), guestOs(kind, target.vm, true)]);
  if (pve !== activeConnection) throw err(409, "The VM connection changed. Review the sign-in again.");
  const revision = () => sha256(JSON.stringify(["vm-sign-in-v1", target.id, pve.url.origin, machine, os.value,
    guestCredentialState.records[target.binding]?.nonce, guestSetupState.policyRevision]));
  return {...target, machine, os, revision};
}
async function saveGuestCredential(kind, rawId, data, req) {
  const pve = activeConnection, target = await credentialEditorContext(kind, rawId), {machine} = target;
  let payload = data;
  if (target.revision) {
    if (!recordMap(data)) throw err(400, "Enter a guest sign-in or select a saved profile.");
    if (target.os.value === "windows" && !machine) throw err(409, "Proxmox must identify this VM before a Windows sign-in can be saved.");
    const {reviewRevision, ...fields} = data;
    if ((target.os.value === "windows" || reviewRevision !== undefined) && !safeEqualText(reviewRevision, target.revision()))
      throw err(409, "The VM or saved sign-in changed. Reopen the sign-in editor to review the current VM.");
    payload = fields;
  }
  if (pve !== activeConnection) throw err(409, "The VM connection changed. Review the sign-in again.");
  ownerSession(req);
  let value;
  if (payload && Object.hasOwn(payload, "profileId")) {
    if (Object.keys(payload).length !== 1) throw err(400, "Select a saved sign-in or enter a new one");
    const profile = profileById(payload.profileId);
    value = decryptGuestCredential("profile:" + profile.id, profile.secret);
  } else {
    value = validateGuestCredentialInput(payload);
  }
  const next = { ...guestCredentialState, records:{ ...guestCredentialState.records,
    [target.binding]:encryptGuestCredential(target.binding, kind === "vm" ? {...value, machineKey:machine} : value) } };
  atomicWriteJson(GUEST_CREDENTIAL_STORE, next);
  guestCredentialState = next;
  guestChecks.delete(`${kind}:${target.id}`);
  audit("guest.credential_saved", { targetType: kind, targetId: target.id });
  return { targetType: kind, targetId: target.id, ...credentialStatus(target.binding) };
}
async function guestCredentialTargetStatus(kind, rawId) {
  const target = await credentialEditorContext(kind, rawId);
  return {targetType:kind, targetId:target.id, ...credentialStatus(target.binding),
    ...(target.revision ? {reviewRevision:target.revision(), machineIdentified:Boolean(target.machine)} : {})};

}
function inheritGuestCredential(sourceId, targetId) {
  const source = credentialBinding("template", sourceId), target = credentialBinding("vm", targetId), record = guestCredentialState.records[source];
  if (!record) throw err(409, "Template Windows credential is not configured for inheritance");
  guestCredentialState.records[target] = encryptGuestCredential(target, decryptGuestCredential(source, record));
  persistGuestCredentials();
  audit("guest.credential_inherited", { sourceTemplateId: sourceId, targetVmid: targetId });
}
function rebindGuestCredential(sourceType, targetType, id) {
  const source = credentialBinding(sourceType, id), target = credentialBinding(targetType, id), record = guestCredentialState.records[source];
  if (!record) delete guestCredentialState.records[target];
  else {
    guestCredentialState.records[target] = encryptGuestCredential(target, decryptGuestCredential(source, record));
    delete guestCredentialState.records[source];
  }
  persistGuestCredentials();
  audit("guest.credential_rebound", { sourceType, targetType, targetId: id, inherited: Boolean(record) });
}
const { ACCOUNT_EVIDENCE_VERSION, normalizeAccountEvidence, validAccountDiagnostic, accountReadMessage, validChromeEvidence, validSophosInspectionFacts, beforeDispatch, diagnosticExit, diagnosticFromExit, diagnosticMessage, chromeInspectionReasons, chromeInstallFailures, chromeUnverifiedReasons } = require("../scripts/guest-diagnostics.js");
const LAB_BENCH_OPTION_IDS = new Set(["agent", "wallpaper", "endpoint-provider", "rdp", "firewall", "defender", "windows-update", "lsass", "credential-guard", "smb-signing", "uac", "autologin", "sleep", "clean-desktop", "browser", "signed-in", "signed-in-restore", "no-auto-reboot", "browser-quiet"]);
function spawnGuestRunner(payload) {
  fs.accessSync(GUEST_RUNNER, fs.constants.R_OK);
  const child = childProcess.spawn(process.execPath, [GUEST_RUNNER], { stdio: ["pipe", "pipe", "pipe"], detached: process.platform !== "win32" });
  child.stdin.on("error", () => {});
  child.stdin.end(JSON.stringify(payload));
  return child;
}
function applyGuestDiagnostic(task, code) {
  const key = diagnosticFromExit(code) || (code === null ? "interrupted" : null);
  if (!key) return;
  task.outcome = beforeDispatch.has(key) ? "failed" : "ambiguous";
  task.state = beforeDispatch.has(key) ? "complete" : "manual-reconciliation";
  task.progress.phase = "failed";
  task.progress.status = task.outcome;
  task.progress.lines = [diagnosticMessage(key)];
  task.recoveryNote = diagnosticMessage(key);
}
function startGuestRunner(task, payload) {
  task.state = task.progress.status = "running";
  task.updatedAt = new Date().toISOString();
  persistTasks();
  // Preparation may run a configuration play and a generalization play sequentially.
  const timeout = payload.jobType === "template-preparation" && payload.options.length ? 25 : 13;
  return runGuestRunnerOnce({ ...payload, fixtureUrl: TEST_GUEST_FIXTURE_URL || undefined }, "runner-complete", timeout * 60000, task);
}
const guestProgress = {
  preflight: ["started", "complete"], preparing: ["started", "complete"],
  verifying: ["fixture-accepted", "ansible-exit-zero-guest-shutdown-unverified"],
};
/* Accept only the expected result from a bounded guest job. Never log child output. */
function runGuestRunnerOnce(payload, phase, timeoutMs, progressTask) {
  return new Promise(resolve => {
    let child, buffered = "", size = 0, settled = false, terminal = null;
    const limit = phase === "vm-accounts" ? 256 * 1024 : payload.jobType === "run-detections" ? 32 * 1024 : 16 * 1024;
    let detectReport = null;
    const failure = diagnostic => ({ phase, status: "unverified", diagnostic });
    const finish = value => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const stop = diagnostic => {
      if (settled) return;
      // End the controller and its Ansible/SSH children together on a watchdog timeout.
      if (child?.pid) try {
        if (process.platform !== "win32") process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {}
      finish(failure(diagnostic));
    };
    const timer = setTimeout(() => stop("interrupted"), timeoutMs);
    try { child = spawnGuestRunner(payload); } catch { return finish(failure("runner-start")); }
    // A loader error can identify a damaged package. Retain only a short prefix in memory,
    // never a message from the child in a receipt, API response, audit event or log.
    const errors = [];
    let errorBytes = 0;
    child.stderr.on("data", chunk => {
      const length = Math.min(chunk.length, 4096 - errorBytes);
      if (length > 0) { errors.push(Buffer.from(chunk.subarray(0, length))); errorBytes += length; }
    });
    if (progressTask) { progressTask.upid = `guest:${child.pid}`; persistTasks(); }
    const acceptRow = raw => {
      let row;
      try { row = JSON.parse(raw); } catch { return stop("result-invalid"); }
      if (!row || typeof row.phase !== "string" || typeof row.status !== "string" || terminal) return stop("result-invalid");
      if (row.phase === "detect-report" && ["run-detections", "software-labops-detect", "session-check"].includes(payload.jobType) && typeof row.status === "string" && row.status.length <= 8000 && Object.keys(row).length === 2) {
        detectReport = row.status; return;
      }
      if (Object.hasOwn(guestProgress, row.phase)) {
        // The runner announces preflight/preparing progress before every job, including vm-accounts.
        // Rejecting those lines for an account read killed the job before its listed result arrived,
        // and the Manage tab showed "incomplete or invalid" (result-invalid).
        const allowed = ["sign-in", "image-user", "installer", "runner-complete", "software-install", "vm-accounts"].includes(phase) &&
          (row.phase !== "verifying" || payload.jobType === "template-preparation");
        if (!allowed || Object.keys(row).length !== 2 || !guestProgress[row.phase].includes(row.status)) return stop("result-invalid");
        if (progressTask) {
          progressTask.progress.phase = row.phase;
          progressTask.progress.lines = [phase === "software-install" ? ({ "preflight:started": "Connecting to the machine…", "preflight:complete": "Connected. Starting the install…",
            "preparing:started": "Downloading, checking and running the installer…", "preparing:complete": "Finishing…" })[`${row.phase}:${row.status}`] || "Working…" : `${row.phase}: ${row.status}`];
          progressTask.updatedAt = new Date().toISOString();
          persistTasks();
        }
      } else { terminal = row; }
    };
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => {
      if (settled) return;
      size += Buffer.byteLength(chunk);
      if (size > limit) return stop("result-invalid");
      const rows = (buffered + chunk).split("\n");
      buffered = rows.pop();
      for (const raw of rows) {
        if (settled) return;
        acceptRow(raw);
      }
    });
    child.once("error", () => finish(failure("runner-start")));
    child.once("close", (code, signal) => {
      if (settled) return;
      if (signal) return finish(failure("interrupted"));
      if (buffered) acceptRow(buffered);
      if (settled) return;
      if (!terminal) {
        if (code === 0) return finish(failure("result-invalid"));
        const stderr = Buffer.concat(errors).toString("utf8");
        const loader = /(?:MODULE_NOT_FOUND|SyntaxError:)/.test(stderr) && /node:internal\/modules\/cjs\/loader/.test(stderr);
        return finish(failure(loader ? "runner-load" : "runner-exit"));
      }
      const event = terminal;
      if (phase === "runner-complete" && code === 0) {
        const expected = payload.fixtureUrl ? "fixture-accepted" : "ansible-exit-zero";
        if (!(event.phase === phase && event.status === expected && Object.keys(event).length === 2)) return finish(failure("result-invalid"));
        return finish(detectReport ? { ...event, report: detectReport } : event);
      }
      if (phase === "installer" && code === 0 && event?.phase === "runner-complete" &&
          event.status === (payload.fixtureUrl ? "fixture-accepted" : "ansible-exit-zero") && Object.keys(event).length === 2)
        return finish({ phase, status: "finished" });
      if (event.phase !== phase && !(phase === "runner-complete" && event.phase === "failed" && code !== 0)) return finish(failure("result-invalid"));
      if (phase === "installer" && code === 3 && event.status === "blocked" && Object.keys(event).length === 2)
        return finish({ phase, status: "blocked" });
      if (phase === "vm-accounts") {
        if (event.phase !== phase) return finish(failure("result-invalid"));
        if (code !== 0 || event.diagnostic) {
          const valid = code !== 0 && event.status === "unverified" && Object.keys(event).length === 3 &&
            validAccountDiagnostic(payload.account.action, event.diagnostic) && diagnosticExit(event.diagnostic) === code;
          return finish(failure(valid ? event.diagnostic : "result-invalid"));
        }
        const {phase:receiptPhase, ...fields} = event;
        const account = normalizeAccountEvidence(payload.os, payload.account.action, fields);
        return finish(account ? {phase:receiptPhase, ...account} : failure("result-invalid"));
      }
      if (event.diagnostic || code !== 0) {
        const failed = failure(event.status === "unverified" && code !== 0 && Object.keys(event).length === 3 &&
          diagnosticExit(event.diagnostic) === code ? event.diagnostic : "execution-unknown");
        // A failed Detection Pack job can still carry the pack's own status (for example module-missing).
        return finish(detectReport && ["run-detections", "software-labops-detect", "session-check"].includes(payload.jobType) ? { ...failed, report: detectReport } : failed);
      }
      if (phase === "sign-in" && (Object.keys(event).length !== 2 || !["accepted","rejected","unreachable"].includes(event.status)))
        return finish(failure("result-invalid"));
      if (phase === "installer") return finish(failure("result-invalid"));
      if (phase === "image-user" && (Object.keys(event).length !== 2 || !["created", "exists", "unverified"].includes(event.status)))
        return finish(failure("result-invalid"));
      if (phase === "software-install" && !validInstallEvidence({ status: event.status, exitCode: event.exitCode, reason: event.reason })) return finish(failure("result-invalid"));
      if (phase === "software-chrome" || phase === "software-chrome-inspect") {
        const { phase: resultPhase, ...result } = event;
        if (!validChromeEvidence(resultPhase, result)) return finish(failure("result-invalid"));
      }
      finish(event);
    });
  });
}
async function runGuestSignInCheck(kind, id, address, trust, os = "windows") {
  let payload;
  try {
    const endpoint = guestEndpoint(address, os);
    payload = { jobType: "sign-in-check", vmid: id, options: [], os, address: endpoint.address, port: endpoint.port, credential: guestCredentialForTarget(kind, id),
      trust: runnerTrust(trust), providers: installerBindings([]), fixtureUrl: TEST_GUEST_FIXTURE_URL || undefined };
  } catch { return { state: "unknown", reason: null }; }
  const result = await runGuestRunnerOnce(payload, "sign-in", 60000);
  const state = ["accepted", "rejected", "unreachable"].includes(result?.status) ? result.status :
    result?.diagnostic === "guest-auth" ? "rejected" : result?.diagnostic === "guest-transport" ? "unreachable" : "unknown";
  return { state, reason:diagnosticMessage(result?.diagnostic), diagnostic:diagnosticMessage(result?.diagnostic) ? result.diagnostic : null };
}
const SOFTWARE_PACKAGES = [{ id: "google-chrome", name: "Google Chrome", publisher: "Google", platform: "Windows x64" }];
const chromeChecks = new Set();

function softwareScope(kind, id, inspect = false) {
  const policy = guestPolicy();
  if (DEMO || (!inspect && !runtimeMutations) || !policy.authorized) return false;
  return kind === "image"
    ? allowed(id, TEMPLATE_IDS) && !allowed(id, VM_IDS) && policy.image(id)
    : allowed(id, VM_IDS) && !allowed(id, TEMPLATE_IDS) && policy.instance(id);
}
const sophosInstallChecks = new Set();
function assertSoftwareIdle(id) {
  if (chromeChecks.has(id) || sophosInstallChecks.has(id) || installChecks.has(id) || [...tasks.values()].some(t => t.vmid === id &&
      ["software-chrome", "sophos-install", "software-install"].includes(t.operation) && ["submitting", "running"].includes(t.state)))
    throw err(409, "A software installation is in progress on this guest. Wait for its result.");
}
function finishChrome(task, event) {
  const status = event?.status;
  const version = typeof event?.version === "string" && /^\d{1,5}(?:\.\d{1,5}){3}$/.test(event.version) ? event.version : null;
  let outcome = "ambiguous", line = "LabOps lost the installation result. Check Google Chrome in this guest before retrying.";
  if (diagnosticMessage(event?.diagnostic)) {
    outcome = beforeDispatch.has(event.diagnostic) ? "failed" : "unverified";
    line = diagnosticMessage(event.diagnostic);
    if (outcome === "failed") line += " The Chrome installer did not run.";
  } else if ((status === "installed" || status === "already-installed") && version) {
    outcome = status;
    line = status === "installed" ? `Installed and verified Google Chrome ${version}.` : `Google Chrome ${version} was already installed and verified.`;
  } else if (status === "unsupported") {
    outcome = status;
    line = "The guest does not support the Windows x64 Chrome package.";
  } else if (status === "failed") {
    outcome = status;
    line = Object.hasOwn(chromeInstallFailures, event.reason) ? chromeInstallFailures[event.reason] : "The guest reported that the Chrome installation failed.";
    if (Object.hasOwn(chromeInstallFailures, event.reason) && event.reason !== "installer") line += " The Chrome installer did not run.";
  } else if (status === "unverified" || status === "installed" || status === "already-installed") {
    outcome = "unverified";
    line = Object.hasOwn(chromeUnverifiedReasons, event?.reason) ? chromeUnverifiedReasons[event.reason] : event?.installerFinished === true ? "Windows Installer finished. Check the installed Chrome version to verify the result." : "LabOps could not verify the installed Chrome version. Check the guest before retrying.";
  }
  const uncertain = outcome === "unverified" || outcome === "ambiguous";
  task.state = uncertain ? "manual-reconciliation" : "complete";
  task.outcome = outcome;
  task.progress.status = outcome;
  task.progress.lines = [line];
  if (event?.rebootRequired === true && ["installed", "unverified"].includes(outcome))
    task.progress.lines.push("Windows reported that a restart is required. LabOps did not restart the guest.");
  if (event?.cleanupPending === true)
    task.progress.lines.push("Windows could not remove the LabOps Chrome staging files. Inspect the LabOps-Chrome-* directory under 64-bit Program Files.");
  if (uncertain) task.recoveryNote = line;
  task.updatedAt = new Date().toISOString();
  persistTasks();
  audit("software.chrome_finished", { vmid: task.vmid, targetType: task.targetType, taskId: task.id, outcome });
}
function currentChromeReceipt(task, kind, id) {
  return task?.operation === "software-chrome" && task.targetType === kind && task.vmid === id && task.state === "manual-reconciliation";
}
function recordChromeObservation(task, event, machine, username) {
  const allowed = ["present", "absent", "busy", "unsupported", "different-machine"];
  const validVersion = typeof event?.version === "string" && /^\d{1,5}(?:\.\d{1,5}){3}$/.test(event.version);
  const status = allowed.includes(event?.status) && (event.status !== "present" || validVersion) ? event.status : "inconclusive";
  const at = new Date().toISOString(), historical = machine !== task.machineKey;
  const clear = status === "present" || status === "absent";
  let note;
  if (status === "different-machine") {
    note = "Proxmox identifies a different machine at this ID. The original install is still unknown. No guest command was sent.";
  } else if (clear) {
    note = status === "present" ? `Verified Chrome ${event.version} on the current guest.`
      : "Chrome was absent from both system installation paths. No staged LabOps installer or Windows Installer process was found. You can review a new installation.";
    if (historical) note += " The original request did not record a machine identity, so its result remains unknown.";
  } else {
    note = status === "busy" ? "A LabOps staging directory or Windows Installer process is present. If it persists, inspect Windows Installer and the LabOps-Chrome-* staging directory under 64-bit Program Files in the guest."
      : status === "unsupported" ? "The current guest does not support this Windows x64 package."
      : Object.hasOwn(chromeInspectionReasons, event?.reason) ? chromeInspectionReasons[event.reason] + " Check permissions for that query and run the inspection again."
      : diagnosticMessage(event?.diagnostic) || "The inspection could not verify Chrome. Check the Windows guest, its system installation paths and the saved sign-in, then check again.";
  }
  task.chromeObservation = { status, machineKey: machine, at, by: username, historical, note,
    ...(status === "present" ? { version: event.version } : {}),
    ...(diagnosticMessage(event?.diagnostic) ? { diagnostic: event.diagnostic } : {}) };
  if (clear && !historical) {
    task.state = "complete";
    task.outcome = task.progress.status = `observed-${status}`;
  }
  task.recoveryNote = note;
  task.updatedAt = at;
  persistTasks();
  audit("software.chrome_checked", { taskId: task.id, vmid: task.vmid, status, requestedBy: username });
  return taskView(task);
}
async function chromeRequest(req, kind, raw, data, inspect) {
  const id = vmid(raw, kind === "image");
  if (!inspect) mutation();
  if (DEMO) throw err(409, "Synthetic machines have no guest software to check or install");
  if (!softwareScope(kind, id, inspect)) throw err(403, "Guest management must cover this exact VM or image build");
  const field = inspect ? "taskId" : "confirmation";
  if (!recordMap(data) || Object.keys(data).length !== 1 || !Object.hasOwn(data, field))
    throw err(400, inspect ? "Select the Chrome task to check" : "A Chrome installation accepts only the target confirmation");
  const receipt = inspect ? tasks.get(data.taskId) : null;
  if (inspect && !currentChromeReceipt(receipt, kind, id)) throw err(409, "Select an unresolved Chrome request for this target");
  if (!inspect) confirm(data.confirmation, `INSTALL CHROME ON ${kind === "image" ? "IMAGE" : "VM"} ${id}`);
  assertSoftwareIdle(id);
  chromeChecks.add(id);
  try {
    const pve = activeConnection, binding = credentialBinding(kind, id);
    const context = { id, pve, binding, record: guestCredentialState.records[binding], setup: guestSetupState.targets[binding],
      console: guestCredentialState.records[consoleBinding(id)] };
    const { vm } = await guestTarget(kind, id);
    if (vm.status !== "running") throw err(409, "Start the selected guest before checking or installing Chrome");
    const machine = await machineKey(vm, pve);
    if (!machine) throw err(409, "Proxmox could not confirm the selected guest’s identity");
    if (inspect && receipt.machineKey && receipt.machineKey !== machine) {
      const owner = ownerSession(req);
      if (!softwareScope(kind, id, true) || activeConnection !== pve) throw err(409, "The guest scope or connection changed.");
      return recordChromeObservation(receipt, {status:"different-machine"}, machine, owner.username);
    }
    const os = await guestOs(kind, vm, true);
    if (os.value !== "windows" || os.source === "default") throw err(409, "Confirm Windows in Guest setup before checking or installing Chrome");
    const connection = await guestJobConnection(kind, vm, "Choose a reachable address in Guest setup before checking or installing Chrome");
    const validateTarget = async () => {
      const { vm: current } = await guestTarget(kind, id);
      if (current.status !== "running" || current.node !== vm.node || await machineKey(current, pve) !== machine)
        throw err(409, "The selected guest changed. Refresh and review it again.");
      const address = await guestAddressState(kind, current);
      const owner = ownerSession(req);
      if (!inspect) mutation();
      if (!softwareScope(kind, id, inspect)) throw err(403, "Guest management is no longer authorized for this target");
      const trust = guestTrust(kind, id);
      if (!guestConnectionCurrent(context) || connection.os !== "windows" || address.state !== "resolved" ||
          address.value !== connection.address || !["certificate-authority", "confirmed-certificate"].includes(trust.mode) ||
          JSON.stringify(runnerTrust(trust)) !== JSON.stringify(connection.trust))
        throw err(409, "The guest connection changed. Refresh Guest setup and review the target again.");
      return { current, owner };
    };
    const { current, owner } = await validateTarget();
    const conflicts = [...tasks.values()].some(t => (t.vmid === id || t.targetVmid === id) &&
      (["submitting", "running"].includes(t.state) || t.state === "manual-reconciliation" && ["template-preparation", "template-finalize", "delete", "clone"].includes(t.operation)));
    if (conflicts || vmAccountChecks.has(id) || winrmSetups.has(binding))
      throw err(409, "Another operation on this guest is running or needs review");
    if (inspect) {
      const event = await runGuestRunnerOnce({ jobType: "software-chrome-inspect", vmid: id, options: [], ...connection,
        providers: {}, fixtureUrl: TEST_GUEST_FIXTURE_URL || undefined }, "software-chrome-inspect", 180000);
      await validateTarget();
      return recordChromeObservation(receipt, event, machine, owner.username);
    }
    const unresolved = [...tasks.values()].some(t => currentChromeReceipt(t, kind, id) &&
      (t.machineKey ? t.machineKey === machine : !(t.chromeObservation?.machineKey === machine &&
        ["present", "absent"].includes(t.chromeObservation.status))));
    if (unresolved) throw err(409, "Check the current guest from the unresolved Chrome request in Activity before reviewing another installation.");
    const task = beginSubmission({ operation: "software-chrome", state: "running", vmid: id, targetType: kind, machineKey: machine,
      targetName: safeCatalogText(current.name, 128) ? current.name : `vm-${id}`, node: current.node, requestedBy: owner.username,
      progress: { source: TEST_GUEST_FIXTURE_URL ? "fixture-https" : "winrm-https", phase: "software-chrome", status: "running", lines: [] } });
    audit("software.chrome_requested", { vmid: id, targetType: kind, taskId: task.id, requestedBy: owner.username });
    runGuestRunnerOnce({ jobType: "software-chrome", vmid: id, options: [], ...connection, providers: {},
      fixtureUrl: TEST_GUEST_FIXTURE_URL || undefined }, "software-chrome", 13 * 60 * 1000)
      .then(event => finishChrome(task, event), () => finishChrome(task, null));
    return taskView(task);
  } finally { chromeChecks.delete(id); }
}

/* ---------- Run any "Your own" installer on a running machine ----------
   One bounded guest job: the machine downloads the file over https, checks its SHA-256, runs it and reports the
   exit code. Windows goes through the existing WinRM runner and Linux through its SSH path. 0 is success and 3010
   is success with a restart needed; LabOps never restarts the machine. */
const INSTALL_FAILURES = {
  download: "The machine couldn’t download the installer. Check the web address, and that the machine can reach it over https.",
  checksum: "The downloaded file’s SHA-256 didn’t match the checksum you saved, so nothing was run.",
  start: "The machine couldn’t start the installer.",
  tool: "The machine is missing a tool the installer needs, such as curl or its package manager.",
  unsupported: "This installer type can’t run on this machine’s operating system.",
};
const INSTALL_REASONS = [...Object.keys(INSTALL_FAILURES), "exit-code"];
const installChecks = new Set();
function validInstallEvidence(result) {
  if (!result || typeof result !== "object" || Array.isArray(result)) return false;
  const { status, exitCode, reason } = result, keys = Object.keys(result);
  if (keys.some((key) => !["status", "exitCode", "reason"].includes(key))) return false;
  const code = Number.isInteger(exitCode) && Math.abs(exitCode) <= 4294967295;
  if (status === "installed") return exitCode === 0 && reason === undefined;
  if (status === "reboot-required") return exitCode === 3010 && reason === undefined;
  if (status !== "failed" || !INSTALL_REASONS.includes(reason)) return false;
  if (reason === "exit-code") return code && exitCode !== 0 && exitCode !== 3010;
  return exitCode === undefined || exitCode === null;
}
function finishInstall(task, event) {
  const install = task.install, name = install.name;
  let outcome = "ambiguous", line = `LabOps lost the result of installing ${name}. Check the machine before trying again.`;
  if (diagnosticMessage(event?.diagnostic)) {
    outcome = beforeDispatch.has(event.diagnostic) ? "failed" : "unverified";
    line = diagnosticMessage(event.diagnostic);
    if (outcome === "failed") line += ` ${name} was not installed.`;
  } else if (event?.phase === "software-install" && validInstallEvidence({ status: event.status, exitCode: event.exitCode, reason: event.reason })) {
    if (event.status === "installed") { outcome = "installed"; install.exitCode = 0; line = `Installed ${name}. The installer exited with code 0.`; }
    else if (event.status === "reboot-required") {
      outcome = "installed"; install.exitCode = 3010; install.rebootRequired = true;
      line = `Installed ${name}. The installer exited with code 3010, so the machine needs a restart. LabOps did not restart it.`;
    } else {
      outcome = "failed"; install.reason = event.reason;
      if (event.reason === "exit-code") { install.exitCode = event.exitCode; line = `${name} did not install. The installer exited with code ${event.exitCode}, which isn’t a success code (0 or 3010).`; }
      else if (event.reason === "download" && install.fromUpload) line = `${name} did not install. LabOps couldn’t copy the installer to the machine. Check that it has free disk space, then try again.`;
      else if (event.reason === "checksum" && install.fromUpload) line = `${name} did not install. The file on the machine didn’t match the checksum LabOps recorded when it was uploaded, so nothing was run.`;
      else line = `${name} did not install. ${INSTALL_FAILURES[event.reason]}`;
    }
  }
  if (outcome === "installed" && install.unverified) line += " Its download wasn’t checked, because no checksum was saved.";
  const uncertain = outcome === "unverified" || outcome === "ambiguous";
  task.state = uncertain ? "manual-reconciliation" : "complete";
  task.outcome = outcome;
  task.progress = { ...task.progress, phase: "software-install", status: outcome, lines: [line] };
  if (uncertain) task.recoveryNote = line;
  task.updatedAt = new Date().toISOString();
  persistTasks();
  audit("software.install_finished", { vmid: task.vmid, taskId: task.id, installerId: install.installerId, kind: install.kind, outcome, exitCode: install.exitCode ?? null });
}
// Preview only: the synthetic machines have no guest, so say plainly that nothing ran. The checksum picks the result
// ("ee…" restarts, "ff…" fails, "dd…" fails the checksum) so each state can be seen.
function demoInstall(item, vm, install, username) {
  const task = beginSubmission({ operation: "software-install", state: "running", vmid: vm.vmid, targetType: "vm", targetName: vm.name, node: vm.node, requestedBy: username,
    install, progress: { source: "synthetic-task", phase: "software-install", status: "running", lines: ["Connecting to the machine…"] } });
  const step = (line, ms) => setTimeout(() => { if (task.state === "running") { task.progress.lines = [line]; task.updatedAt = new Date().toISOString(); persistTasks(); } }, ms);
  step("Downloading and checking the installer…", 500); step("Running the installer…", 1400);
  setTimeout(() => {
    const code = (item.sha256 || "00").slice(0, 2);
    finishInstall(task, code === "dd" ? { phase: "software-install", status: "failed", reason: "checksum" }
      : code === "ff" ? { phase: "software-install", status: "failed", reason: "exit-code", exitCode: 1603 }
      : code === "ee" ? { phase: "software-install", status: "reboot-required", exitCode: 3010 } : { phase: "software-install", status: "installed", exitCode: 0 });
    task.progress.lines.push("Preview: this machine is synthetic, so nothing was installed.");
    persistTasks();
  }, 2400);
  return taskView(task);
}
async function installRequest(req, rawId, data) {
  const id = vmid(rawId);
  mutation();
  if (!recordMap(data) || Object.keys(data).some((key) => !["installerId", "kind", "args", "confirmation"].includes(key)) || typeof data.installerId !== "string")
    throw err(400, "An installation takes the installer, its type, its arguments and the confirmation");
  const item = guestSetupState.customInstallers.find((entry) => entry.id === data.installerId);
  if (!item) throw err(404, "That installer isn’t in the Library any more");
  confirm(data.confirmation, `INSTALL ${item.id} ON VM ${id}`);
  const kind = typeof data.kind === "string" ? data.kind : installKindOfItem(item), os = installOsOf(kind);
  if (!os) throw err(400, "Choose the installer type: .msi, .exe or .ps1 for Windows, .deb, .rpm or .sh for Linux");
  if (item.os !== "any" && item.os !== os) throw err(400, `${item.name} is a ${item.os === "windows" ? "Windows" : "Linux"} installer, so it can’t run as a .${kind}`);
  const args = installArgs(data.args);
  if (args && !["exe", "ps1", "sh"].includes(kind)) throw err(400, `A .${kind} is installed with fixed options, so it takes no arguments`);
  if (item.upload && kind !== fileTypeOf(item.upload.filename)) throw err(400, `This is an uploaded .${fileTypeOf(item.upload.filename)} file, so it can only run as one`);
  const url = item.upload ? null : new URL(item.artifactUrl).href;
  if (url && /\{[{%#]|['"`\\\s]/.test(url)) throw err(400, "This installer’s web address has characters LabOps won’t pass to a machine. Add it again with a plain address.");
  const file = item.upload ? installerFilePath(item) : null;
  if (file && !fs.existsSync(file)) throw err(409, "LabOps no longer has this installer’s file. Remove it and upload it again.");
  const install = { installerId: item.id, name: item.name, kind, os, host: item.upload ? "LabOps" : new URL(url).hostname, ...(item.upload ? { fromUpload: true } : {}), ...(item.sha256 ? {} : { unverified: true }) };
  if (DEMO) {
    const vm = (await inventory()).vms.find((entry) => entry.vmid === id && !entry.template);
    if (!vm) throw err(404, "That machine isn’t in the lab");
    if (vm.status !== "running") throw err(409, "Start the machine before installing software on it");
    return demoInstall(item, vm, install, requestActor.getStore()?.username || null);
  }
  if (!softwareScope("vm", id)) throw err(403, "Guest management must cover this exact VM");
  assertSoftwareIdle(id);
  installChecks.add(id);
  try {
    const pve = activeConnection, binding = credentialBinding("vm", id);
    const context = { id, pve, binding, record: guestCredentialState.records[binding], setup: guestSetupState.targets[binding], console: guestCredentialState.records[consoleBinding(id)] };
    const { vm } = await guestTarget("vm", id);
    if (vm.status !== "running") throw err(409, "Start the machine before installing software on it");
    const machine = await machineKey(vm, pve);
    if (!machine) throw err(409, "Proxmox could not confirm the selected guest’s identity");
    const guest = await guestOs("vm", vm, true);
    if (guest.source === "default") throw err(409, "Choose this machine’s operating system in Guest setup before installing software");
    if (guest.value !== os) throw err(409, `This machine is set up as ${guest.value === "windows" ? "Windows" : "Linux"}, so a .${kind} can’t run on it`);
    const connection = await guestJobConnection("vm", vm, "Choose a reachable address in Guest setup before installing software");
    const trustModes = os === "windows" ? ["certificate-authority", "confirmed-certificate"] : ["ssh-host-key"];
    const validateTarget = async () => {
      const { vm: current } = await guestTarget("vm", id);
      if (current.status !== "running" || current.node !== vm.node || await machineKey(current, pve) !== machine) throw err(409, "The selected guest changed. Refresh and review it again.");
      const address = await guestAddressState("vm", current), owner = ownerSession(req);
      mutation();
      if (!softwareScope("vm", id)) throw err(403, "Guest management is no longer authorized for this target");
      const trust = guestTrust("vm", id, os);
      if (!guestConnectionCurrent(context) || connection.os !== os || address.state !== "resolved" || address.value !== connection.address ||
          !trustModes.includes(trust.mode) || JSON.stringify(runnerTrust(trust)) !== JSON.stringify(connection.trust))
        throw err(409, "The guest connection changed. Refresh Guest setup and review the target again.");
      return { current, owner };
    };
    const { current, owner } = await validateTarget();
    const conflicts = [...tasks.values()].some((t) => (t.vmid === id || t.targetVmid === id) &&
      (["submitting", "running"].includes(t.state) || t.state === "manual-reconciliation" && ["template-preparation", "template-finalize", "delete", "clone"].includes(t.operation)));
    if (conflicts || vmAccountChecks.has(id) || winrmSetups.has(binding)) throw err(409, "Another operation on this guest is running or needs review");
    const task = beginSubmission({ operation: "software-install", state: "running", vmid: id, targetType: "vm", machineKey: machine,
      targetName: safeCatalogText(current.name, 128) ? current.name : `vm-${id}`, node: current.node, requestedBy: owner.username, install,
      progress: { source: TEST_GUEST_FIXTURE_URL ? "fixture-https" : os === "windows" ? "winrm-https" : "ssh", phase: "software-install", status: "running", lines: ["Connecting to the machine…"] } });
    audit("software.install_requested", { vmid: id, taskId: task.id, installerId: item.id, kind, requestedBy: owner.username, host: install.host });
    runGuestRunnerOnce({ jobType: "software-install", vmid: id, options: [], ...connection, providers: {}, install: { name: item.name, kind, ...(file ? { file } : { url }), sha256: item.sha256 || "", args },
      fixtureUrl: TEST_GUEST_FIXTURE_URL || undefined }, "software-install", (file ? 40 : 13) * 60 * 1000, task)
      .then((event) => finishInstall(task, event), () => finishInstall(task, null));
    return taskView(task);
  } finally { installChecks.delete(id); }
}

/* ---------- Sophos: glue between Proxmox, the guest runner and the Sophos module ---------- */
const VM_ACCOUNT_OPERATIONS = ["vm-account-create", "vm-account-disable", "vm-account-reset"];
// Library media tasks keep Proxmox's failure reason, worded for people, so Activity can say what went wrong.
const MEDIA_OPERATIONS = ["media-download", "disk-image-import", "media-delete"];
const GUEST_OPERATIONS = ["lab-bench-configure", "template-preparation", "sophos-install", "image-local-user", "software-chrome", "software-install"];

// Detection Pack catalog + the guest dispatcher the simulations pilot uses to run labops-detect on VM 200.
// The pack is the single source of truth: the UI catalog and the run allowlist both come from its manifest.
const detectCatalog = require("./detect-pack-catalog.js");
const { PILOT: DETECT_PILOT } = require("./sim/scenarios/detections-pilot.js");
const containerLogVariety = require("./container-log-variety.js"); // data-driven firewall/M365 log variety (container lane)
const DETECT_PACK_IDS = (() => { try { return detectCatalog.loadManifest().scenarios.map(x => x.id); } catch { return []; } })();
// Detection Pack schedules (category set + targets + simple recurrence), stored next to the state file and
// executed by the api's existing tick loop. See api/detect-schedules.js (pure, unit-tested).
const detectSchedules = require("./detect-schedules.js");
const labopsVersion = require("./version.js");
const labopsUpdates = require("./updates.js");
const simSettings = require("./sim-settings.js").createSimSettings({
  file: nodePath.join(nodePath.dirname(STATE_FILE), "simulation-settings.json"), atomicWriteJson });
// Fusion Organization: owner-edited overlay of the bundled world, saved next to the state file.
const fusionOrganization = require("./sim/world/organization.js").createOrganizationStore({
  file: nodePath.join(nodePath.dirname(STATE_FILE), "fusion-organization.json"), atomicWriteJson });
require("./sim/world/load.js").setOrganizationProvider(fusionOrganization);
const detectScheduleStore = detectSchedules.createStore({
  file: nodePath.join(nodePath.dirname(STATE_FILE), "detect-schedules.json"), atomicWriteJson });
// Simulations → Demo data ("Light up Fusion"): persisted schedule, last run and the Organization hash last
// populated. Pure logic lives in api/demo-data.js. vmBusy enforces one run per VM at a time (Live attacks).
const demoData = require("./demo-data.js");
const demoStore = demoData.createDemoStore({ file: nodePath.join(nodePath.dirname(STATE_FILE), "demo-data.json"), atomicWriteJson });
const vmBusy = demoData.createVmBusy();
// Category ids available to validate schedule/run requests (vm + log lanes).
function detectCategoryIds() {
  try {
    let logVariety = []; try { logVariety = containerLogVariety.varietyCatalog(); } catch {}
    return detectCatalog.buildCategories({ manifest: detectCatalog.loadManifest(), pilot: DETECT_PILOT, logVariety }).map(c => c.id);
  } catch { return []; }
}
// runGuest for the pilot flow ONLY: owner-gated, default-target-only, pack-scenario-only, test-lab acknowledged.
// It calls run-detections through the same sanctioned guest runner the Chrome/Sophos jobs use, so there is
// no new privileged path. Anything it cannot safely resolve degrades to the batch's "prepared" behaviour.
// The default target is a setting (Simulations → Default target, or LABOPS_SIM_TARGET_VMID); there is none
// until the owner picks one.
function defaultDetectVmid() { return simSettings.get().targetVmid; }
// Resolve the guest connection for a target VM, reusing the exact helpers the Chrome/Sophos jobs use.
async function resolveDetectTarget(vmid = defaultDetectVmid()) {
  const kind = "vm", id = vmid;
  if (!activeConnection || !Number.isInteger(id)) return null;
  const { vm } = await guestTarget(kind, id);
  if (!vm || vm.status !== "running") return null;
  if ((await guestOs(kind, vm, true)).value !== "windows") return null;
  const connection = await guestJobConnection(kind, vm, `Choose a reachable address for VM ${id} in Guest setup before running detections`);
  return { id, connection };
}
// Dispatch a validated run-detections job through the shared guest runner. Returns the terminal event,
// or null when the target cannot be safely resolved (caller degrades to the batch's "prepared" behaviour).
// A guest-runner event is a real success only when the runner completed (ansible exit 0). A failed dispatch
// comes back as {phase, status:"unverified", diagnostic}; that must never be recorded as "ran".
function detectEventOk(event) {
  return Boolean(event) && event.phase === "runner-complete" && event.status !== "unverified" && !event.diagnostic;
}
async function dispatchDetectJob(detect, vmid = defaultDetectVmid()) {
  if (PREVIEW && Number.isInteger(vmid)) {
    // make preview: simulate the guest job (a short pause, then a completed run). Nothing executes anywhere.
    await new Promise(resolve => setTimeout(resolve, 400));
    return { phase: "runner-complete", status: "ran", preview: true, vmid };
  }
  const target = await resolveDetectTarget(vmid);
  if (!target) return null;
  return runGuestRunnerOnce(
    { jobType: "run-detections", vmid: target.id, options: [], ...target.connection, providers: {}, detect: { ...detect, vmid: target.id },
      fixtureUrl: TEST_GUEST_FIXTURE_URL || undefined }, "runner-complete", 13 * 60 * 1000);
}
/* ---------- Console session check (read-only) ----------
   Detection Pack scenarios act in the VM's interactive session, so they need someone signed in and the screen
   unlocked. This asks the guest, over the same WinRM path as the other bounded guest jobs, who is signed in at
   the console and whether it is locked. It signs nobody in and changes nothing. The latest answer per VM is kept
   in memory for the Live attacks page; a run asks again first when the answer is more than two minutes old. */
const guestSession = require("./guest-session.js");
const sessionCache = new Map(); // vmid -> view (see guest-session.js)
const sessionChecks = new Map(); // vmid -> in-flight check
const SESSION_FRESH_MS = 2 * 60 * 1000, SESSION_CHECK_TIMEOUT_MS = 90 * 1000;
// make preview: a synthetic console so the page can be shown without a guest. Nothing is contacted.
const previewSessionFor = vmid => vmid === 201 ? { state: "active", user: "BUILD\\runner", domain: "BUILD", locked: false, sessionCount: 1 }
  : vmid === 202 ? { state: "locked", user: "QA\\tester", domain: "QA", locked: true, sessionCount: 1 }
  : { state: "signed-out", user: null, domain: "", locked: false, sessionCount: 0 };
async function runSessionCheck(vmid) {
  const checkedAt = new Date().toISOString();
  if (PREVIEW) { await new Promise(r => setTimeout(r, 400)); return guestSession.sessionView(previewSessionFor(vmid), { checkedAt }); }
  let target = null, reason = null;
  try { target = await resolveDetectTarget(vmid); }
  catch (e) { reason = e.status && e.status < 500 ? e.message : "LabOps could not connect to this VM."; }
  if (!target && !reason) reason = "The VM must be running, set up as Windows, and have a saved sign-in in Guest setup.";
  if (!target) return guestSession.sessionView(null, { checkedAt, reason });
  const event = await runGuestRunnerOnce({ jobType: "session-check", vmid: target.id, options: [], ...target.connection, providers: {},
    fixtureUrl: TEST_GUEST_FIXTURE_URL || undefined }, "runner-complete", SESSION_CHECK_TIMEOUT_MS);
  const classified = detectEventOk(event) ? guestSession.classifySessionReport(parseReportText(event.report)) : null;
  return classified ? guestSession.sessionView(classified, { checkedAt })
    : guestSession.sessionView(null, { checkedAt, reason: "The session check did not finish. Check the VM's sign-in and connection in Guest setup." });
}
// maxAgeMs > 0 reuses a recent answer. Never throws: a failed check is reported as "Not checked" with a reason.
async function checkConsoleSession(vmid, { maxAgeMs = 0 } = {}) {
  const cached = sessionCache.get(vmid);
  if (cached && maxAgeMs > 0 && cached.state !== "unknown" && Date.now() - Date.parse(cached.checkedAt) < maxAgeMs) return cached;
  if (sessionChecks.has(vmid)) return sessionChecks.get(vmid);
  const pending = runSessionCheck(vmid)
    .catch(() => guestSession.sessionView(null, { checkedAt: new Date().toISOString(), reason: "The session check could not run." }))
    .then(view => { sessionCache.set(vmid, view); return view; })
    .finally(() => sessionChecks.delete(vmid));
  sessionChecks.set(vmid, pending);
  return pending;
}
// Before a run: check each target's console and say, per VM, what a person should fix. Non-blocking: the run
// still goes ahead, because some scenarios do not need the desktop. waitMs bounds how long a run waits for it.
async function preRunSessionCheck(vmids, { waitMs = 30000 } = {}) {
  const names = new Map();
  try { for (const t of (await detectTargets()).targets) names.set(t.vmid, t.name); } catch {}
  let timer;
  const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(null), waitMs); });
  try {
    return await Promise.all([...new Set(vmids)].map(async vmid => {
      const view = (await Promise.race([checkConsoleSession(vmid, { maxAgeMs: SESSION_FRESH_MS }), timeout])) || guestSession.sessionView(null, { reason: "The session check took too long." });
      const name = names.get(vmid) || ("VM " + vmid);
      return { vmid, name, state: view.state, label: view.label, user: view.user, checkedAt: view.checkedAt, warning: guestSession.preRunWarning(name, view) };
    }));
  } finally { clearTimeout(timer); }
}
// runGuest for the pilot flow ONLY: owner-gated, default-target-only, pack-scenario-only, test-lab acknowledged.
async function runDetectionsOnGuest(job, { scenario, owner }) {
  try {
    if (!simulationOptions.ownerEligible(owner)) return "blocked";
    if (!DETECT_PACK_IDS.includes(scenario)) return "prepared"; // log-only / non-pack scenario: leave prepared
    const vmid = defaultDetectVmid();
    if (!vmid) return "prepared"; // no default target chosen yet
    const detect = detectCatalog.validateDetectRun(
      { vmid, verb: "run", scenarioId: scenario, testLabAck: true, runId: ("pilot-" + Date.now()).slice(0, 120) },
      DETECT_PACK_IDS);
    const event = await dispatchDetectJob(detect, vmid);
    if (!event) return "prepared";
    return detectCatalog.normalizeStatus(detectEventOk(event) ? "ran" : "error");
  } catch { return "error"; }
}

// ---- Detection Pack install / update / version probe (owner) ----
// Install uses the existing software-labops-detect guest job (the software-deploy role that copies the
// bundled pack to C:\ProgramData\LabOpsDetect). The probe is a run-detections job with verb "version",
// which reports the installed pack version, or module-missing when the pack is not on the VM. Run never
// installs the pack by itself: a run on a VM without it is reported as "pack missing" with an Install action.
const packStatus = require("./detect-pack-install.js").createPackStatusStore({
  file: nodePath.join(nodePath.dirname(STATE_FILE), "detect-pack-status.json"), atomicWriteJson });
const packInstall = require("./detect-pack-install.js");
const packJobs = new Map(); // vmid -> { kind: "install"|"probe", startedAt }
const previewPack = new Map(); // preview only: vmid -> { installed, packVersion }
function bundledPackVersion() { try { return detectCatalog.loadManifest().packVersion || null; } catch { return null; } }
function parseReportText(text) { try { const r = JSON.parse(String(text || "")); return r && typeof r === "object" ? r : null; } catch { return null; } }
function packView(vmid, os) {
  const bundled = bundledPackVersion();
  const record = PREVIEW && previewPack.has(vmid) ? previewPack.get(vmid) : packStatus.get(vmid);
  const view = packInstall.packStateFor({ os, record, bundledVersion: bundled, compare: detectCatalog.comparePackVersions });
  const job = packJobs.get(vmid);
  return { packState: view.state, packVersion: view.installedVersion, bundledPackVersion: bundled,
    packCheckedAt: record?.checkedAt || null, packBusy: job ? job.kind : null,
    packLabel: packInstall.packChipLabel(view.state, view.installedVersion, bundled),
    ...(record?.reason ? { packReason: record.reason } : {}) };
}
function rememberPack(vmid, summary, reason) {
  const patch = { checkedAt: new Date().toISOString() };
  if (summary && typeof summary.installed === "boolean") { patch.installed = summary.installed; patch.packVersion = summary.installed ? summary.packVersion || null : null; patch.reason = null; }
  else if (reason) patch.reason = String(reason).slice(0, 160);
  if (PREVIEW) { previewPack.set(vmid, { ...(previewPack.get(vmid) || {}), ...patch }); return; }
  packStatus.set(vmid, patch);
}
// VMs a Fusion device can be mapped to, with the IPv4 addresses LabOps has observed (guest agent cache or the
// saved console address). Passive: no new guest-agent call is made just to list choices.
async function organizationVmChoices() {
  let vms = [];
  try { vms = DEMO ? client.vms : (await client.request("GET", "/cluster/resources?type=vm")).filter(vm => isAllowedQemu(vm, false)); } catch {}
  const out = [];
  for (const vm of vms) {
    let ips = [];
    try {
      const a = await guestAddressState("vm", vm, true);
      ips = [...new Set([a.value, ...(a.candidates || []).map(c => c.value)].filter(v => v && net.isIP(v) === 4))];
    } catch {}
    let os = "windows"; try { os = await detectTargetOs(vm); } catch {}
    out.push({ vmid: vm.vmid, name: vm.name || ("VM " + vm.vmid), status: vm.status || "unknown", os, observedIps: ips });
  }
  return out.sort((a, b) => a.vmid - b.vmid);
}
async function detectTargetOs(vm) {
  try { return (await guestOs("vm", vm, false)).value; } catch { return "windows"; }
}
// One guest job for install or probe. Returns { ok, installed, packVersion, reason, unreachable }.
function eventReportsPackMissing(event) {
  if (!event || !event.report) return false;
  return detectCatalog.summarizePackReport(parseReportText(event.report), "run-detections").installed === false;
}
function notePackPresentFromEvent(event, vmid) {
  if (!event || !event.report) return;
  const sum = detectCatalog.summarizePackReport(parseReportText(event.report), "run-detections");
  if (sum.installed === true) rememberPack(vmid, sum);
}
async function runPackGuestJob(vmid, kind) {
  if (PREVIEW) {
    await new Promise(r => setTimeout(r, 500));
    const bundled = bundledPackVersion();
    if (kind === "install") { previewPack.set(vmid, { installed: true, packVersion: bundled, checkedAt: new Date().toISOString() }); return { ok: true, installed: true, packVersion: bundled }; }
    const rec = previewPack.get(vmid);
    return { ok: true, installed: rec ? rec.installed : null, packVersion: rec?.packVersion || null };
  }
  let target = null;
  try { target = await resolveDetectTarget(vmid); }
  catch (e) { return { ok: false, unreachable: true, reason: e.status && e.status < 500 ? e.message : "LabOps could not connect to this VM." }; }
  if (!target) return { ok: false, unreachable: true, reason: "The VM must be running, set up as Windows, and have a saved sign-in in Guest setup." };
  const payload = kind === "install"
    ? { jobType: "software-labops-detect", vmid: target.id, options: [], ...target.connection, providers: {}, fixtureUrl: TEST_GUEST_FIXTURE_URL || undefined }
    : { jobType: "run-detections", vmid: target.id, options: [], ...target.connection, providers: {},
        detect: detectCatalog.validateDetectRun({ vmid: target.id, verb: "version" }, DETECT_PACK_IDS), fixtureUrl: TEST_GUEST_FIXTURE_URL || undefined };
  const event = await runGuestRunnerOnce(payload, "runner-complete", 13 * 60 * 1000);
  const report = parseReportText(event?.report);
  const summary = detectCatalog.summarizePackReport(report, payload.jobType);
  if (detectEventOk(event)) return { ok: true, ...summary };
  if (summary.installed === false) return { ok: false, installed: false, packVersion: null };
  return { ok: false, unreachable: true, reason: "The guest job did not finish. Check the VM’s sign-in and connection in Guest setup." };
}
async function packTargetsFromInput(input) {
  const list = Array.isArray(input?.targets) ? input.targets : input?.vmid !== undefined ? [input.vmid] : [];
  const ids = [...new Set(list.map(Number))].filter(n => Number.isInteger(n) && n > 0);
  if (!ids.length) throw err(400, "Choose at least one VM");
  if (ids.length > 20) throw err(400, "Choose 20 VMs or fewer at a time");
  return ids;
}
async function runPackJobs(ids, kind, owner) {
  const results = [];
  for (const id of ids) {
    if (packJobs.has(id)) { results.push({ vmid: id, status: "busy" }); continue; }
    packJobs.set(id, { kind, startedAt: Date.now() });
    try {
      const r = await runPackGuestJob(id, kind);
      if (kind === "install") {
        if (r.ok && r.installed !== false) rememberPack(id, { installed: true, packVersion: r.packVersion || bundledPackVersion() });
        else if (r.installed === false) rememberPack(id, { installed: false });
        results.push({ vmid: id, status: r.ok && r.installed !== false ? "installed" : "error", packVersion: r.packVersion || null, ...(r.reason ? { reason: r.reason } : {}) });
      } else {
        if (typeof r.installed === "boolean") rememberPack(id, { installed: r.installed, packVersion: r.packVersion });
        else rememberPack(id, null, r.reason);
        results.push({ vmid: id, status: typeof r.installed === "boolean" ? (r.installed ? "installed" : "missing") : "unknown", packVersion: r.packVersion || null, ...(r.reason ? { reason: r.reason } : {}) });
      }
    } catch (e) {
      results.push({ vmid: id, status: "error", reason: String(e.message || e).slice(0, 160) });
    } finally { packJobs.delete(id); }
  }
  audit(kind === "install" ? "simulations.detect_pack_install" : "simulations.detect_pack_probe", { username: owner, targets: ids, results: results.map(r => ({ vmid: r.vmid, status: r.status })) });
  return results;
}
// Known pack state for a VM from the saved record (no guest contact).
function knownPackState(vmid) {
  const record = PREVIEW && previewPack.has(vmid) ? previewPack.get(vmid) : packStatus.get(vmid);
  return packInstall.packStateFor({ os: "windows", record, bundledVersion: bundledPackVersion(), compare: detectCatalog.comparePackVersions }).state;
}
const PACK_MISSING_MESSAGE = "The Detection Pack isn’t installed on this VM. Install it, then run again.";

// Candidate targets for the Detection Pack: running VMs from the existing LabOps/Proxmox inventory. The
// pack installs on any of them; the owner's default target (if any) is listed first. VMs report
// installed=null (unknown) until a version probe confirms the pack. No VM is ever invented. Reuses the same cluster listing the
// rest of LabOps uses -- no new inventory source.
const fusionReadback = require("./fusion-readback.js");
const aiDefenseFindings = require("./ai-defense-findings.js");
// Per-sim "Result in Fusion": local run history says when each sim last ran or was sent; one read-only
// Sophos detection search (GraphQL query) covers the time since the earliest of those, and titles are
// compared with the keywords for each sim's expected detection.
// Lab identity for attribution: the hostnames (and optional LAN addresses) LabOps targets show up as in Fusion.
// Fusion shows the Windows computer name (e.g. TARGET1), not the Proxmox VM name, so both are accepted.
function fusionLabIdentity() {
  const hosts = new Set(), ips = new Set();
  const add = (set, v) => { const x = String(v || "").trim(); if (x) set.add(x); };
  try { add(hosts, simSettings.get().targetHost); } catch {}
  try { for (const a of containerLogVariety.loadActors().actors || []) if (a.isTarget1) add(hosts, a.hostname); } catch {}
  for (const v of String(process.env.LABOPS_FUSION_LAB_HOSTS || "").split(",")) add(hosts, v);
  for (const v of String(process.env.LABOPS_FUSION_LAB_IPS || "").split(",")) add(ips, v);
  if (!hosts.size) add(hosts, "TARGET1");
  return { labHosts: [...hosts], labIps: [...ips] };
}
// Extra per-sim markers from the pack's data files (the AI app domains ai-apps browses).
function fusionSignatures() {
  try {
    const data = JSON.parse(fs.readFileSync(detectCatalog.DEFAULT_AI_APPS, "utf8"));
    return { "ai-apps": (data.apps || []).map(a => { try { return new URL(a.url).hostname.replace(/^www\./, ""); } catch { return null; } }).filter(Boolean) };
  } catch { return {}; }
}
async function fusionResultsInputs() {
  const manifest = detectCatalog.loadManifest();
  let logVariety = []; try { logVariety = containerLogVariety.varietyCatalog(); } catch {}
  const products = detectCatalog.buildProducts({ manifest, logVariety }).products;
  const scen = new Map((manifest.scenarios || []).map(x => [x.id, x]));
  const sims = products.flatMap(p => (p.items || []).map(i => ({ id: i.id, product: p.id, name: i.name,
    expectedDetection: i.expectedDetection || null, slaMin: (scen.get(i.id) && scen.get(i.id).expect && scen.get(i.id).expect.slaMin) || null,
    mitre: i.mitre || [] })));
  let chains = []; try { chains = detectCatalog.buildChains({ manifest }); } catch {}
  const chainStepSim = (chainId, stepId) => {
    const c = chains.find(x => x.id === chainId); const st = c && (c.steps || []).find(x => x.id === stepId);
    return st ? (st.scenario || st.logVariant || null) : null;
  };
  let aiRun = null; try { aiRun = aiPilot.snapshot().run || null; } catch {}
  return { sims, chainStepSim, aiRun, runs: detectScheduleStore.runs(), ...fusionLabIdentity(), signatures: fusionSignatures() };
}
// Every Fusion detection since a time (default: 2 hours before the earliest run in the last 24 hours), each
// attributed to the LabOps sim that caused it or marked as another (real) device. Read-only.
async function fusionDetectionsReadback(query = {}) {
  const inp = await fusionResultsInputs();
  const nowMs = Date.now();
  const status = sophos.status();
  const tenant = status.tenant ? { id: status.tenant.id, name: status.tenant.name || null } : null;
  if (!tenant) return { tenant: null, connected: false, queried: false, groups: {}, detections: [] };
  const recent = fusionReadback.activityTimeline(inp.runs, inp).filter(a => a.at >= nowMs - 86400000);
  const asked = Date.parse(query.since || "");
  const sinceMs = Number.isFinite(asked) ? asked : recent.length ? recent[0].at - 2 * 3600000 : nowMs - 86400000;
  const since = new Date(Math.max(sinceMs, nowMs - 7 * 86400000)).toISOString();
  let detections;
  try { detections = await sophos.detectionSearch({ tenantId: tenant.id, since }); }
  catch (e) {
    return { tenant, connected: true, queried: false, groups: {}, detections: [], error: String((e && e.message) || e).slice(0, 400),
      errorCode: (e && e.upstream && e.upstream.code) || null, errorStatus: (e && e.upstream && e.upstream.status) || null };
  }
  const out = fusionReadback.allDetections({ ...inp, detections });
  return { tenant, connected: true, queried: true, window: { since, until: new Date(nowMs).toISOString() },
    labHosts: inp.labHosts, ...out };
}
// Did the AI Defense logs LabOps sent actually land, and did they make a new finding or join an open one?
// Read-only: one AI Defense activity query plus one detection search. Defaults to the newest populate run that sent GenAI logs.
async function fusionAiDefenseReceipt(query = {}) {
  const runs = detectScheduleStore.runs().filter(r => r.kind === "populate-fusion" && (r.results || []).some(x => x.app));
  const run = query.run ? runs.find(r => r.runId === query.run) : runs[0];
  if (!run) return { queried: false, reason: "no-ai-defense-run" };
  const status = sophos.status();
  const tenant = status.tenant ? { id: status.tenant.id, name: status.tenant.name || null } : null;
  if (!tenant || !sophos.aiActivitySearch || !sophos.detectionSearch) return { queried: false, connected: Boolean(tenant), reason: "not-connected" };
  const startMs = Number(run.batchAt || run.startedAt), endMs = Number(run.endedAt || run.startedAt);
  const sent = (run.results || []).filter(x => x.app && ["accepted", "uncertain"].includes(x.status))
    .map(x => ({ id: x.id, app: x.app, user: x.user, vendor: x.vendor }));
  try {
    const act = await sophos.aiActivitySearch({ tenantId: tenant.id, startTime: new Date(startMs - 30000).toISOString(), endTime: new Date(endMs + 30000).toISOString() });
    const detections = await sophos.detectionSearch({ tenantId: tenant.id,
      since: new Date(startMs - (aiDefenseFindings.OPEN_WINDOW_DAYS + 1) * 86400000).toISOString() });
    const out = aiDefenseFindings.aiDefenseReceipts({ sent, batch: { startMs, endMs }, activities: act.rows, detections });
    return { queried: true, tenant, runId: run.runId, sentAt: new Date(startMs).toISOString(), activitiesComplete: act.complete,
      checkedAt: new Date().toISOString(), ...out };
  } catch (e) {
    return { queried: false, connected: true, runId: run.runId, error: String((e && e.message) || e).slice(0, 300) };
  }
}
async function fusionResultsReadback() {
  const manifest = detectCatalog.loadManifest();
  let logVariety = []; try { logVariety = containerLogVariety.varietyCatalog(); } catch {}
  const products = detectCatalog.buildProducts({ manifest, logVariety }).products;
  const sla = new Map((manifest.scenarios || []).map(x => [x.id, x.expect && x.expect.slaMin]));
  const sims = products.flatMap(p => (p.items || []).map(i => ({ id: i.id, product: p.id, name: i.name,
    expectedDetection: i.expectedDetection || null, slaMin: sla.get(i.id) || null, ...(i.trafficOnly ? { trafficOnly: true } : {}) })));
  let chains = []; try { chains = detectCatalog.buildChains({ manifest }); } catch {}
  const chainStepSim = (chainId, stepId) => {
    const c = chains.find(x => x.id === chainId); const st = c && (c.steps || []).find(x => x.id === stepId);
    return st ? (st.scenario || st.logVariant || null) : null;
  };
  let aiRun = null; try { aiRun = aiPilot.snapshot().run || null; } catch {}
  const runs = detectScheduleStore.runs();
  const last = fusionReadback.lastActivityBySim(runs, { aiRun, chainStepSim });
  const nowMs = Date.now();
  const earliest = [...last.values()].reduce((m, x) => Math.min(m, x.at), Infinity);
  const status = sophos.status();
  const tenant = status.tenant ? { id: status.tenant.id, name: status.tenant.name || null } : null;
  const checkedAt = new Date(nowMs).toISOString();
  if (!Number.isFinite(earliest)) return { ...fusionReadback.buildReadback({ sims, runs, detections: [], checkedAt, aiRun, chainStepSim, nowMs }),
    tenant, connected: Boolean(tenant), queried: false };
  if (!tenant) return { ...fusionReadback.buildReadback({ sims, runs, detections: [], checkedAt, aiRun, chainStepSim, nowMs }),
    tenant: null, connected: false, queried: false };
  const since = new Date(Math.max(earliest - 10 * 60000, nowMs - 7 * 86400000)).toISOString();
  let detections = [];
  try {
    detections = sophos.detectionSearch ? await sophos.detectionSearch({ tenantId: tenant.id, since }) : [];
  } catch (e) {
    return { ...fusionReadback.buildReadback({ sims, runs, detections: [], checkedAt, aiRun, chainStepSim, nowMs }),
      tenant, connected: true, queried: false, error: String((e && e.message) || e).slice(0, 400),
      // What Sophos said, already sanitized in sophos.js (status, error code and a short message; never secrets).
      errorCode: (e && e.upstream && e.upstream.code) || null, errorStatus: (e && e.upstream && e.upstream.status) || null };
  }
  const ident = fusionLabIdentity();
  // AI Defense receipt for the newest GenAI log batch from the last 24 hours (read-only; skipped when there is none).
  let aiDefense = null;
  const recentAi = runs.find(r => r.kind === "populate-fusion" && (r.results || []).some(x => x.app));
  if (recentAi && nowMs - Number(recentAi.endedAt || recentAi.startedAt || 0) < 86400000) aiDefense = await fusionAiDefenseReceipt({ run: recentAi.runId });
  return { ...fusionReadback.buildReadback({ sims, runs, detections, checkedAt, window: { since, until: checkedAt }, aiRun, chainStepSim, nowMs,
    labHosts: ident.labHosts, labIps: ident.labIps, signatures: fusionSignatures(), aiDefense }),
    tenant, connected: true, queried: true, detectionCount: detections.length };
}

async function detectTargets() {
  let vms = [];
  try { vms = DEMO ? client.vms : (await client.request("GET", "/cluster/resources?type=vm")).filter(vm => isAllowedQemu(vm, false)); } catch {}
  const settings = simSettings.get(), def = settings.targetVmid;
  const out = [];
  for (const vm of vms) {
    if (vm.status !== "running") continue;
    const os = await detectTargetOs(vm);
    out.push({ vmid: vm.vmid, name: vm.name || ("VM " + vm.vmid), running: true,
      isDefault: vm.vmid === def, os, installed: null, ...packView(vm.vmid, os) });
  }
  out.sort((a, b) => (b.isDefault - a.isDefault) || (a.vmid - b.vmid));
  for (const t of out) t.installed = t.packState === "installed" || t.packState === "outdated" ? true : t.packState === "missing" ? false : null;
  // The default is reported even when it is stopped or missing, so the UI can say so instead of guessing.
  const defaultTarget = def ? { vmid: def, host: settings.targetHost,
    name: (out.find(t => t.vmid === def) || {}).name || settings.targetHost || ("VM " + def),
    running: out.some(t => t.vmid === def) } : null;
  return { targets: out, default: def || null, defaultTarget, settings };
}

// Live attacks: the detect targets plus whether each VM has the Sophos agent and whether it is busy.
// agent: "enrolled" | "missing" | "unknown" (unknown when Sophos is not connected or the VM has no address yet).
async function liveTargets() {
  const base = await detectTargets();
  let report = null; try { report = await sophosProtection(); } catch { report = null; }
  const targets = base.targets.map(t => {
    const state = report && report.instances && report.instances[t.vmid] && report.instances[t.vmid].state;
    const agent = PREVIEW ? "enrolled" /* make preview: synthetic agent */ : state === "enrolled" ? "enrolled" : state === "not-enrolled" ? "missing" : "unknown";
    return { ...t, agent, session: sessionCache.get(t.vmid) || null, busy: vmBusy.get(t.vmid) || (t.packBusy === "install" ? { kind: "pack", label: "install" } : null) }; // a quick pack check does not make a VM busy
  });
  return { targets, default: base.default, defaultTarget: base.defaultTarget, serverNow: Date.now() };
}

// Run one or more categories on one or more targets. Categories are the unit; each VM-lane category maps to
// its pack scenario id(s) via the manifest, then dispatches through the SAME sanctioned per-scenario guest
// runner (owner-gated, test-lab acknowledged). Log-lane categories are telemetry, not VM runs, so they are
// reported as skipped here. Shared by the "Run now" endpoint and the scheduler.
async function runDetectCategories({ categories, targets, owner, scenarios }) {
  if (!simulationOptions.ownerEligible(owner)) throw err(403, "Owner access required");
  const manifest = detectCatalog.loadManifest();
  const cats = detectCatalog.buildCategories({ manifest, pilot: DETECT_PILOT });
  const vmCatIds = new Set(cats.filter(c => c.lane === "vm").map(c => c.id));
  const allCatIds = new Set(cats.map(c => c.id));
  const wanted = [...new Set((categories || []).map(String))].filter(c => allCatIds.has(c));
  // Product pages run individual pack scenarios (IA v2). Only scenarios in the pack manifest are accepted.
  const packIds = new Set((manifest.scenarios || []).map(x => x.id));
  const pickedScenarios = [...new Set((Array.isArray(scenarios) ? scenarios : []).map(String))].filter(id => packIds.has(id));
  if (Array.isArray(scenarios) && scenarios.length && !pickedScenarios.length) throw err(400, "Unknown detection scenario");
  if (!wanted.length && !pickedScenarios.length) throw err(400, "Choose at least one category to run");
  const tgts = [...new Set((targets || []).map(Number))].filter(n => Number.isInteger(n) && n > 0);
  if (!tgts.length) throw err(400, "Choose at least one target");
  const runId = ("run-" + Date.now()).slice(0, 120);
  const results = [];
  const jobs = [];
  for (const cat of wanted) {
    if (!vmCatIds.has(cat)) { jobs.push({ category: cat, scenarioId: null }); continue; }
    for (const scenarioId of detectCatalog.categoryScenarioIds(cat, manifest)) {
      if (!pickedScenarios.includes(scenarioId)) jobs.push({ category: cat, scenarioId });
    }
  }
  const catOf = id => ((manifest.scenarios || []).find(x => x.id === id) || {}).category || null;
  for (const scenarioId of pickedScenarios) jobs.push({ category: catOf(scenarioId), scenarioId });
  // Read-only: is someone signed in and the screen unlocked on each target? Reported, never blocking.
  const session = jobs.some(j => j.scenarioId) ? await preRunSessionCheck(tgts) : [];
  for (const vmid of tgts) {
    for (const { category: cat, scenarioId } of jobs) {
      if (!scenarioId) { results.push({ vmid, category: cat, status: "skipped" }); continue; }
        if (knownPackState(vmid) === "missing") {
          // Known to have no pack: do not dispatch (and never install on the owner's behalf).
          results.push({ vmid, category: cat, scenario: scenarioId, status: "blocked", packMissing: true, message: PACK_MISSING_MESSAGE });
          continue;
        }
        try {
          const detect = detectCatalog.validateDetectRun({ vmid, verb: "run", scenarioId, testLabAck: true, runId }, DETECT_PACK_IDS);
          const event = await dispatchDetectJob(detect, vmid);
          const missing = eventReportsPackMissing(event);
          if (missing) rememberPack(vmid, { installed: false });
          else if (detectEventOk(event)) notePackPresentFromEvent(event, vmid);
          results.push({ vmid, category: cat, scenario: scenarioId,
            status: missing ? "blocked" : detectCatalog.normalizeStatus(event ? (detectEventOk(event) ? "ran" : "error") : "prepared"),
            ...(missing ? { packMissing: true, message: PACK_MISSING_MESSAGE } : {}),
            ...(event && !detectEventOk(event) && !missing ? { diagnostic: String(event.diagnostic || event.status || "runner-failed").slice(0, 120) } : {}) });
        } catch (e) { results.push({ vmid, category: cat, scenario: scenarioId, status: "error", error: e.message }); }
    }
  }
  // Keep a local record so Simulations → Overview can list recent runs. Local state only.
  const ok = results.filter(r => ["ran", "detected"].includes(r.status)).length;
  detectScheduleStore.recordRun({ kind: "vm-run", runId, owner: owner || null, startedAt: Date.now(), endedAt: Date.now(),
    categories: wanted, targets: tgts, status: ok ? (ok < results.filter(r => r.status !== "skipped").length ? "done-with-failures" : "ran") : "error",
    scenarios: [...new Set(results.map(r => r.scenario).filter(Boolean))],
    results: results.map(r => ({ vmid: r.vmid, category: r.category, scenario: r.scenario || null, status: r.status, ...(r.diagnostic ? { diagnostic: r.diagnostic } : {}) })),
    ...(session.some(x => x.warning) ? { sessionWarnings: session.filter(x => x.warning).map(x => ({ vmid: x.vmid, state: x.state })) } : {}) });
  return { runId, targets: tgts, categories: wanted, results, session, sessionWarnings: session.map(x => x.warning).filter(Boolean) };
}
// ---- Attack chains: an ordered, data-driven sequence of pack scenarios (+ optional container-lane log
// steps) run as ONE story on one host. The VM steps run inside a single run-detections guest job (pack
// `run -Chain <id>`: same host, same resolved console user, one runId, per-step delays, per-step ledger).
// Container-lane steps are sent by LabOps at their planned offset via the saved HTTP Ingest grant; with no
// grant they are reported "blocked-no-ingest" (never faked). Data lives in detect-pack/LabOpsDetect/chains.
const { prepareHttpIngest: prepareChainIngest } = require("./ai-http-ingest");
function detectChainIds() { return detectCatalog.chainIds(); }
function detectChains() {
  let logVariants = []; try { logVariants = containerLogVariety.varietyCatalog(); } catch {}
  try { return detectCatalog.buildChains({ manifest: detectCatalog.loadManifest(), logVariants }); } catch { return []; }
}
// Chain runs execute in the background of THIS process. A record still "running"/"queued" that we are not
// executing (api restarted mid-run) is reported as "interrupted" instead of spinning forever.
const activeChainRuns = new Set();
const liveRun = r => (r && (r.status === "running" || r.status === "queued") && !activeChainRuns.has(r.runId) ? { ...r, status: "interrupted" } : r);
function detectChainsView() {
  const runs = detectScheduleStore.runs().filter(r => r.kind === "chain").map(liveRun);
  return { chains: detectChains().map(c => ({ ...c, lastRun: runs.find(r => r.chainId === c.id) || null })), runs: runs.slice(0, 20) };
}
// Latest chain batch (everything started by one Run now click), with per-step state, for the progress panel.
function detectChainRunsView(vmid) {
  const all = detectScheduleStore.runs().filter(r => r.kind === "chain" && (!vmid || r.vmid === vmid));
  const nowMs = Date.now(), byId = new Map(detectChains().map(c => [c.id, c]));
  const newest = all[0];
  const batch = !newest ? [] : newest.batchId ? all.filter(r => r.batchId === newest.batchId).sort((a, b) => (a.seq || 0) - (b.seq || 0)) : [newest];
  const runs = batch.filter(r => byId.has(r.chainId)).map(r => detectCatalog.buildChainRunView(byId.get(r.chainId), r, { nowMs, active: activeChainRuns.has(r.runId) }));
  return { serverNow: nowMs, active: runs.some(v => v.state === "running" || v.state === "queued"), runs };
}

// Use case 1: inject a broad realistic log spread into Fusion via saved HTTP Ingest (no VM).
// Paced posts so we stay under typical ingest rate limits; owner session must already have configured ingest.
let populateJob = null;
const POPULATE_NO_INGEST = "HTTP Ingest is not set up yet. Open System → Sophos Fusion, add HTTP Ingest, then run Populate Fusion again.";
// freshOnly: AI Defense keeps one finding per app for about 8 days, so logs for an app that already has an open
// finding only add to it. With freshOnly, read the open AI Defense findings (read-only) first and send only
// firewall GenAI logs for apps without one. If the findings cannot be read, nothing is sent.
async function populateFusionLogs({ categories, entries, paceMs = 250, owner, onProgress, freshOnly = false } = {}) {
  let grant = null; try { grant = sophos.savedHttpIngest(); } catch { grant = null; }
  if (!grant) return { status: "blocked-no-ingest", results: [], message: POPULATE_NO_INGEST };
  const pace = Math.max(50, Math.min(5000, Number(paceMs) || 250));
  const wantIds = Array.isArray(entries) && entries.length ? entries : undefined;
  const wantCats = Array.isArray(categories) && categories.length ? categories : (freshOnly && !wantIds ? ["genai-logs"] : undefined);
  const batchAt = Date.now();
  let built = containerLogVariety.buildVariety({ nowMs: batchAt, categories: wantCats, ids: wantIds });
  let skipped = [];
  if (freshOnly) {
    const status = sophos.status();
    const tenantId = status.tenant && status.tenant.id;
    let detections = null;
    try { detections = tenantId && sophos.detectionSearch ? await sophos.detectionSearch({ tenantId, since: new Date(Date.now() - (aiDefenseFindings.OPEN_WINDOW_DAYS + 1) * 86400000).toISOString() }) : null; } catch { detections = null; }
    if (!detections) return { status: "blocked-no-findings-read", results: [], freshOnly: true,
      message: "Could not read the open AI Defense findings from Fusion, so nothing was sent. Connect Sophos and try again." };
    const sel = aiDefenseFindings.selectFreshEntries(built, aiDefenseFindings.openFindingApps(detections));
    skipped = sel.skipped;
    built = sel.send.length ? containerLogVariety.buildVariety({ nowMs: Date.now(), ids: sel.send.map(e => e.id) }) : [];
  }
  const results = [];
  const startedAt = Date.now();
  for (let i = 0; i < built.length; i++) {
    const entry = built[i];
    const raw = entry.contentType && entry.contentType.includes("json")
      ? entry.lines.join("\n")
      : entry.lines.join("\n");
    let r;
    try {
      r = await prepareChainIngest({ grant, raw, contentType: entry.contentType || "text/plain" }).send();
    } catch (e) {
      r = { status: "error", error: String(e.message || e).slice(0, 160) };
    }
    const va = aiDefenseFindings.variantApp(entry.id);
    results.push({ id: entry.id, category: entry.category, vendor: entry.vendor, count: entry.count,
      status: r.status, httpStatus: r.httpStatus, ...(r.error ? { error: r.error } : {}),
      ...(va ? { app: va.app, user: (entry.actor && entry.actor.upn) || null } : {}) });
    if (onProgress) onProgress({ sent: i + 1, total: built.length, accepted: results.filter(x => x.status === "accepted").length, id: entry.id });
    if (i + 1 < built.length) await new Promise(res => setTimeout(res, pace));
  }
  const accepted = results.filter(x => x.status === "accepted").length;
  const rejected = results.filter(x => x.status === "rejected").length;
  const endedAt = Date.now();
  if (freshOnly && !built.length) return { status: "completed", freshOnly: true, startedAt, endedAt, paceMs: pace, entryCount: 0, lineCount: 0,
    accepted: 0, rejected: 0, uncertain: 0, results: [], skipped, message: "Every AI app already has an open AI Defense finding, so nothing was sent." };
  detectScheduleStore.recordRun({
    kind: "populate-fusion", runId: "populate-" + startedAt, source: "populate-fusion", owner: owner || null,
    batchAt: built.length ? batchAt : startedAt, ...(freshOnly ? { freshOnly: true, skipped: skipped.slice(0, 80) } : {}),
    startedAt, endedAt, status: rejected && !accepted ? "error" : "ran",
    categories: [...new Set(built.map(e => e.category))], entryCount: built.length, accepted, rejected, results,
  });
  return {
    status: "completed", startedAt, endedAt, paceMs: pace, batchAt, ...(freshOnly ? { freshOnly: true, skipped } : {}),
    entryCount: built.length, lineCount: built.reduce((n, e) => n + e.count, 0),
    accepted, rejected, uncertain: results.filter(x => x.status === "uncertain").length,
    results,
  };
}

// ---- Demo data: "Light up Fusion" ----
// Reuses populateFusionLogs (HTTP Ingest) for the licensed products' log sims. Never runs anything on a VM.
let demoJob = null;
function demoPlan(licenses) {
  let logVariety = []; try { logVariety = containerLogVariety.varietyCatalog(); } catch {}
  let vmSims = []; try { vmSims = (detectCatalog.loadManifest().scenarios || []).map(x => ({ id: x.id, product: x.product })); } catch {}
  return demoData.planIngest({ logVariety, vmSims, licenses });
}
async function demoLicenses() {
  try { return await sophos.railLicenses(); } catch { return null; }
}
function demoOrgSummary() {
  const v = fusionOrganization.view();
  return { hash: v.worldHash, people: (v.people || []).length, devices: (v.devices || []).length, source: v.source };
}
async function runLightUp({ owner, trigger = "manual" } = {}) {
  let grant = null; try { grant = sophos.savedHttpIngest(); } catch { grant = null; }
  if (!grant) throw Object.assign(err(409, POPULATE_NO_INGEST), { code: "blocked-no-ingest" });
  if (demoJob && demoJob.status === "running") throw err(409, "Light up Fusion is already running.");
  if (populateJob && populateJob.status === "running") throw err(409, "Populate Fusion is already running.");
  const job = demoJob = { status: "running", startedAt: Date.now(), trigger, phase: "starting", sent: 0, accepted: 0, failed: 0, product: null, total: null };
  try {
    const plan = demoPlan(await demoLicenses());
    job.total = plan.ids.length;
    const org = { ...demoOrgSummary(), lastHash: demoStore.get().org.hash };
    let base = 0, baseAccepted = 0;
    const productOf = id => (plan.tiles.find(t => (t.ingestIds || []).includes(id)) || {}).label || null;
    const out = await demoData.lightUp({
      plan, org, trigger,
      onProgress: p => Object.assign(job, p, p.phase === "organization" ? { product: "Organization" } : {}),
      send: async (ids) => {
        const r = await populateFusionLogs({ entries: ids, paceMs: 250, owner, onProgress: p => {
          // Live counts for the Demo data page: sent, accepted, not accepted, and the product being sent.
          Object.assign(job, { sent: base + p.sent, accepted: baseAccepted + p.accepted, failed: base + p.sent - (baseAccepted + p.accepted) });
          if (job.phase !== "organization") job.product = productOf(p.id) || job.product;
        } });
        base += ids.length; baseAccepted += Number(r && r.accepted) || 0; return r;
      },
    });
    demoStore.recordRun({ ...out, owner: owner || null });
    if (out.org.state === "applied") demoStore.setOrg({ hash: org.hash, at: Date.now() });
    audit("simulations.light_up_fusion", { username: owner || null, trigger, sims: out.sims, events: out.events, result: out.result, org: out.org.state });
    Object.assign(job, { status: "done", phase: "done", endedAt: out.endedAt, result: out.result });
    return out;
  } catch (e) {
    Object.assign(job, { status: "error", phase: "done", endedAt: Date.now(), error: String((e && e.message) || e).slice(0, 200) });
    throw e;
  }
}
async function demoDataView() {
  const licenses = await demoLicenses();
  const plan = demoPlan(licenses);
  const st = demoStore.get(), org = demoOrgSummary();
  const due = demoData.orgDue({ hash: org.hash, lastHash: st.org.hash, hasIdentitySims: plan.orgIds.length > 0 });
  let grant = null; try { grant = sophos.savedHttpIngest(); } catch { grant = null; }
  return {
    ingestReady: Boolean(grant), connected: sophos.connected(),
    licenses: { status: licenses ? licenses.status : "unknown", checkedAt: licenses ? licenses.checkedAt : null },
    tiles: plan.tiles.map(t => ({ id: t.id, label: t.label, state: t.state, included: t.included, simCount: t.simCount, vmCount: t.vmCount })),
    totals: { sims: plan.ids.length, products: plan.productCount },
    org: { people: org.people, devices: org.devices, due: due.due, reason: due.reason, lastPopulatedAt: st.org.at },
    schedule: { ...st.schedule, summary: demoData.describeSchedule(st.schedule), nextRunAt: st.nextRunAt }, lastMissedAt: st.lastMissedAt,
    lastRun: st.lastRun, job: demoJob ? { ...demoJob } : null, serverNow: Date.now(),
  };
}

async function deliverChainLogStep(variantId) {
  let grant = null; try { grant = sophos.savedHttpIngest(); } catch { grant = null; }
  if (!grant) return { status: "blocked-no-ingest" };
  const entry = containerLogVariety.buildVariety({ nowMs: Date.now() }).find(e => e.id === variantId);
  if (!entry) return { status: "error", error: "unknown log variant" };
  const r = await prepareChainIngest({ grant, raw: entry.lines.join("\n"), contentType: entry.contentType || "text/plain" }).send();
  return { status: r.status, httpStatus: r.httpStatus };
}
// Run one chain on one target. Records a "running" entry first, then updates it with the outcome.
async function runOneDetectChain(chain, vmid, source, pre) {
  // Off-VM orchestration: the server walks the chain and dispatches ONE guest job per endpoint step
  // (verb=run, chainId + step), so the orchestrator lives in the api container and SURVIVES Sophos
  // convicting/killing any single step. Each step is additionally process-isolated inside the pack (its own
  // short-lived child powershell, no on-disk shim), and the guest wrapper self-heals a quarantined pack from
  // its on-disk backup. Container-lane steps are delivered via HTTP Ingest at their planned offset. The
  // server records a per-step outcome and continues regardless; the VM ledger (verb=status) is authoritative
  // for ran vs blocked-by-sophos within a completed job.
  const runId = pre ? pre.runId : ("chain-" + chain.id + "-" + Date.now()).slice(0, 120);
  const base = { kind: "chain", chainId: chain.id, name: chain.name, runId, vmid, source, startedAt: Date.now(),
    status: "running", stepCount: chain.stepCount, isolation: "per-step-exec", steps: [], logSteps: [], currentStep: null };
  activeChainRuns.add(runId);
  if (pre) detectScheduleStore.updateRun(runId, { status: "running", startedAt: base.startedAt, currentStep: null });
  else detectScheduleStore.recordRun(base);
  const steps = [], logSteps = [];
  let fatal;
  try {
    const target = await resolveDetectTarget(vmid);
    if (!target) {
      const patch = { status: "prepared", endedAt: Date.now(), currentStep: null, note: "target not resolvable" };
      detectScheduleStore.updateRun(runId, patch); activeChainRuns.delete(runId); return { ...base, ...patch };
    }
    const t0 = Date.now();
    for (const st of chain.steps) {
      // keep the story window tight but honour each step's planned offset
      const waitMs = Math.max(0, st.offsetSec * 1000 - (Date.now() - t0));
      if (waitMs) await new Promise(r => setTimeout(r, waitMs));
      detectScheduleStore.updateRun(runId, { currentStep: st.n });
      if (st.lane === "container") {
        let r; try { r = await deliverChainLogStep(st.logVariant); }
        catch (e) { r = { status: "error", error: String(e.message || e).slice(0, 160) }; }
        logSteps.push({ step: st.n, stepId: st.id, logVariant: st.logVariant, at: Date.now(), ...r });
        detectScheduleStore.updateRun(runId, { logSteps });
        continue;
      }
      let status = "error", error, diagnostic;
      if (knownPackState(vmid) === "missing") {
        // Known to have no pack: do not dispatch (and never install on the owner's behalf).
        steps.push({ step: st.n, stepId: st.id, phase: st.phase, scenario: st.scenario, at: Date.now(), status: "blocked", diagnostic: "pack-missing" });
        detectScheduleStore.updateRun(runId, { steps });
        continue;
      }
      try {
        const detect = detectCatalog.validateDetectRun(
          { vmid, verb: "run", chainId: chain.id, step: st.n, testLabAck: true, runId },
          DETECT_PACK_IDS, detectChainIds());
        const event = await dispatchDetectJob(detect, vmid);
        // "ran" only when the guest runner really completed (ansible exit 0). The runner reports a failed
        // dispatch as {phase, status:"unverified", diagnostic}; that is a failed step, not a ran one.
        if (eventReportsPackMissing(event)) { rememberPack(vmid, { installed: false }); status = "blocked"; diagnostic = "pack-missing"; }
        else if (!event) status = "prepared";
        else if (detectEventOk(event)) { status = "ran"; notePackPresentFromEvent(event, vmid); }
        else { status = "failed"; diagnostic = String(event.diagnostic || event.status || "runner-failed").slice(0, 120); }
      } catch (e) { status = "error"; error = String(e.message || e).slice(0, 200); }
      steps.push({ step: st.n, stepId: st.id, phase: st.phase, scenario: st.scenario, at: Date.now(),
        status, ...(error ? { error } : {}), ...(diagnostic ? { diagnostic } : {}) });
      detectScheduleStore.updateRun(runId, { steps });
      if (status !== "ran") audit("simulations.detect_chain_step", { runId, chainId: chain.id, step: st.n, status, ...(diagnostic ? { diagnostic } : {}), ...(error ? { error } : {}) });
    }
  } catch (e) { fatal = String(e.message || e).slice(0, 200); }
  const ran = steps.filter(s => s.status === "ran").length;
  const status = fatal ? "error" : (steps.length && ran === 0 ? "error" : "ran");
  const patch = { status, endedAt: Date.now(), currentStep: null, steps, logSteps, ranSteps: ran, ...(fatal ? { error: fatal } : {}) };
  detectScheduleStore.updateRun(runId, patch); activeChainRuns.delete(runId);
  return { ...base, ...patch };
}
async function runDetectChains({ chains, targets, owner, source = "manual" }) {
  if (!simulationOptions.ownerEligible(owner)) throw err(403, "Owner access required");
  const all = detectChains(), byId = new Map(all.map(c => [c.id, c]));
  const wanted = [...new Set((chains || []).map(String))].filter(id => byId.has(id));
  if (!wanted.length) throw err(400, "Choose at least one attack chain");
  const tgts = [...new Set((targets || []).map(Number))].filter(n => Number.isInteger(n) && n > 0);
  if (!tgts.length) throw err(400, "Choose at least one target");
  // Record every chain up front as "queued" so the progress panel shows the whole batch immediately.
  const batchId = "batch-" + Date.now(), plan = [];
  for (const vmid of tgts) for (const id of wanted) {
    const c = byId.get(id), seq = plan.length;
    const runId = ("chain-" + id + "-" + Date.now() + "-" + seq).slice(0, 120);
    detectScheduleStore.recordRun({ kind: "chain", chainId: id, name: c.name, runId, vmid, source, batchId, seq, status: "queued",
      stepCount: c.stepCount, isolation: "per-step-exec", steps: [], logSteps: [], currentStep: null });
    activeChainRuns.add(runId); plan.push({ c, vmid, runId });
  }
  const results = [];
  try { for (const p of plan) results.push(await runOneDetectChain(p.c, p.vmid, source, { runId: p.runId })); }
  finally { plan.forEach(p => activeChainRuns.delete(p.runId)); }
  return { chains: wanted, targets: tgts, results };
}
// One run per VM at a time; different VMs can run in parallel. Every caller (routes and the scheduler) goes
// through these wrappers, so a VM that is busy answers 409 instead of running two things at once.
async function runDetectCategoriesGuarded(args) {
  const release = vmBusy.acquire(args && args.targets, { kind: "vm-run", label: [...((args && args.categories) || []), ...((args && args.scenarios) || [])].join(",").slice(0, 80) });
  try { return await runDetectCategories(args); } finally { release(); }
}
// Background single-sim runs. A long sim (ai-apps dwells for minutes) can outlast a proxy's read timeout, so
// the page asks for { wait: false }, gets 202 with a job id, and polls GET .../detect-pack/run-status.
const detectRunJobs = new Map();
function startDetectRunJob(args) {
  vmBusy.assertFree(args && args.targets); // answer 409 now, not inside the background run
  const jobId = "job-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
  const job = { jobId, status: "running", startedAt: Date.now() };
  detectRunJobs.set(jobId, job);
  for (const [id, j] of detectRunJobs) if (detectRunJobs.size > 50 && j.status !== "running") detectRunJobs.delete(id);
  runDetectCategoriesGuarded(args)
    .then(run => Object.assign(job, { status: "done", endedAt: Date.now(), run }))
    .catch(e => Object.assign(job, { status: "error", endedAt: Date.now(), error: String((e && e.message) || e).slice(0, 300), code: e && e.status || 500 }));
  return job;
}
async function runDetectChainsGuarded(args) {
  const release = vmBusy.acquire(args && args.targets, { kind: "chain", label: ((args && args.chains) || []).join(",").slice(0, 80) });
  try { return await runDetectChains(args); } finally { release(); }
}
const realSophos = require("./sophos.js")({
  stateDir: nodePath.dirname(STATE_FILE), test: TEST, testUrl: TEST ? env.LABOPS_TEST_SOPHOS_URL || "" : "",
  err, audit, seal: sealSecret, open: openSecret, atomicWriteJson, validTime,
});
// make preview swaps in a synthetic tenant (api/preview-sophos.js); real installs never do.
const sophos = PREVIEW ? require("./preview-sophos.js").createPreviewSophos(realSophos) : realSophos;
const simulationOptions = {
  sophos, atomicWriteJson, stateDir: nodePath.dirname(STATE_FILE), enabled: (!DEMO || PREVIEW) && !TEST,
  ownerEligible: username => authState.users.some(user => user.username === username &&
    user.role === "owner" && !user.disabled && !user.mustChangePassword),
  // Guest execution for pilot triggers runs labops-detect on the resolved VM 200 target via the shared
  // guest runner (owner-gated, pack-scenario-only, test-lab acknowledged); see DEPLOY-PILOT.md.
  runGuest: runDetectionsOnGuest,
  simTarget: () => simSettings.target(),
  collectorConfigured: false,
};
const simulations = require("./fusion-simulations")({ ...simulationOptions, reviewKey: KEY });
// Initech legacy simulation jobs (population/history/identity/microsoft365/validation) removed in
// chore/remove-initech-legacy. Only the detections-first pilot host (fusion-simulations) remains above.
const aiPilot = require("./ai-pilot.js")({
  stateDir: nodePath.dirname(STATE_FILE), sophos, atomicWriteJson, enabled: (!DEMO || PREVIEW) && !TEST,
});
const ENROLL_POLL_MS = TEST && env.LABOPS_TEST_SOPHOS_POLL_MS ? Number(env.LABOPS_TEST_SOPHOS_POLL_MS) : 20000,
  ENROLL_WAIT_MS = TEST && env.LABOPS_TEST_SOPHOS_WAIT_MS ? Number(env.LABOPS_TEST_SOPHOS_WAIT_MS) : 20 * 60 * 1000;
const macCache = new Map();
/* The network card addresses Proxmox has in a VM's configuration. This is what ties a VM to its
   Sophos record: it needs nothing inside the guest, a clone gets its own, and a rollback keeps it. */
function configMacs(config) {
  return Object.entries(config || {}).filter(([key]) => /^net\d+$/.test(key))
    .map(([, value]) => (String(value).match(/(?:^|[=,])([0-9A-Fa-f]{2}(?::[0-9A-Fa-f]{2}){5})(?:,|$)/) || [])[1])
    .filter(Boolean).map(mac => mac.toUpperCase()).sort();
}
async function vmMacs(vm, fresh = false) {
  if (DEMO) return [];
  const cached = macCache.get(vm.vmid);
  if (!fresh && cached && cached.pve === activeConnection && cached.node === vm.node && Date.now() - cached.at < 60000) return cached.macs;
  const pve = activeConnection;
  let macs = [];
  try {
    const config = await client.request("GET", `/nodes/${encodeURIComponent(vm.node)}/qemu/${vm.vmid}/config`);
    macs = configMacs(config);
  } catch { /* An unreadable configuration means no address to match on, which is reported as such. */ }
  macCache.set(vm.vmid, { at: Date.now(), node: vm.node, pve, macs });
  return macs;
}
async function sophosProtection(fresh = false) {
  if (!sophos.connected() || DEMO) return sophos.protection([]);
  const resources = await client.request("GET", "/cluster/resources?type=vm");
  const visible = resources.filter((x) => isAllowedQemu(x, false));
  return sophos.protection(await Promise.all(visible.map(async (vm) => ({ vmid: vm.vmid, macs: await vmMacs(vm, fresh) }))), fresh);
}
function sophosConnect(payload, auth, address) {
  if (DEMO) throw err(403, "Synthetic demo cannot connect to Sophos");
  // The credential can change things in Sophos, so saving one asks for the password again.
  checkAdministratorPassword(auth.username, payload?.password, address);
  const { password, ...rest } = payload;
  return sophos.connect(rest, auth.username);
}
/* Capture the hardware used to identify this guest in Central along with the Proxmox
   identity (when available). A VMID alone can be reassigned to a different machine. */
async function sophosTarget(vm, requireMac = true) {
  const config = await client.request("GET", `/nodes/${encodeURIComponent(vm.node)}/qemu/${vm.vmid}/config`);
  const macs = configMacs(config);
  if (requireMac && !macs.length) throw err(409, "Proxmox returned no network-card address for this VM. LabOps needs one to match a Sophos endpoint.");
  return { node: vm.node, uuid: machineUuid(config), macs };
}
// Cloud controls use current Proxmox hardware and Fusion identity. Guest credentials and
// guest agent availability play no part in authorizing a cloud action.
function controlScope(id) {
  return !DEMO && runtimeMutations && allowed(id, VM_IDS) && !allowed(id, TEMPLATE_IDS);
}
async function resolveFusionControlTarget(id, { verifyLocalRegistration = false } = {}) {
  const pve = activeConnection, generation = sophos.connectionKey(), central = sophos.status();
  const ctx = { id, pve, generation, tenantId: central.tenant?.id || null, endpointId: null };
  if (DEMO || !central.connected) return { ...ctx, reason: DEMO ? "Fusion controls require an enrolled VM." : "Connect Sophos first." };
  const resources = await client.request("GET", "/cluster/resources?type=vm");
  const visible = resources.filter(r => isAllowedQemu(r, false));
  const vm = visible.find(r => r.vmid === id);
  if (!vm) throw err(404, "This deployed VM is outside the current scope.");
  const target = await sophosTarget(vm);
  ctx.hardware = target;
  const peers = await Promise.all(visible.filter(r => r.vmid !== id).map(async r => {
    const config = await client.request("GET", `/nodes/${encodeURIComponent(r.node)}/qemu/${r.vmid}/config`).catch(() => null);
    return { vmid: r.vmid, macs: recordMap(config) ? configMacs(config) : null };
  }));
  const unread = peers.find(peer => peer.macs === null);
  if (unread) return { ...ctx, reason: `Proxmox could not read the configuration of VM ${unread.vmid} to check for a shared network card. Refresh inventory and check the token’s permission to read that VM.` };
  const report = await sophos.protection([{ vmid: id, macs: target.macs }, ...peers], true, true);
  const match = report.instances[id], endpoint = match?.endpoint;
  if (report.problem) {
    const reasons = {
      "not-permitted": "The Sophos credential cannot read endpoints in this tenant.",
      "credential-rejected": "Sophos rejected the saved credential. Check the connection in System.",
      "incomplete-list": "Fusion returned incomplete or conflicting endpoint records. Refresh before making changes.",
      "rate-limited": "Sophos is limiting endpoint lookups. Wait a moment and refresh.",
    };
    return { ...ctx, reason: reasons[report.problem] || "Fusion could not verify the endpoint in this tenant. Refresh Protection." };
  }
  if (peers.some(peer => peer.macs.some(mac => target.macs.includes(mac))))
    return { ...ctx, matchState: "shared-hardware", reason: "Another deployed VM matches this hardware. Resolve the duplicate network card before changing protection." };
  if (!endpoint || match.state !== "enrolled")
    return { ...ctx, matchState: match?.state, reason: "No device in the connected Sophos tenant matches this VM’s network cards." };
  // A post-install read may compare the most recent candidate to the live Windows IDs.
  // All cloud controls and recovery submissions still require a single record.
  if (match.superseded !== 0 && !verifyLocalRegistration)
    return { ...ctx, matchState: "duplicate", reason: "Multiple Sophos records match this VM’s network cards. Resolve the duplicate before making changes." };
  if (endpoint.cloned)
    return { ...ctx, reason: "Fusion marks this endpoint as cloned. Verify its device identity in Fusion." };
  if (match.sharedEndpoint)
    return { ...ctx, reason: "Another deployed VM matches this hardware or Fusion device. Resolve the duplicate before using controls." };
  return { ...ctx, node: vm.node, name: safeCatalogText(vm.name, 128) ? vm.name : `VM ${id}`,
    platform: endpoint.platform, edition: endpoint.type, lastSeenAt: endpoint.lastSeenAt, connectivity: endpoint.connectivity?.state, health: endpoint.health,
    endpointId: endpoint.id, mac: match.linkedBy, endpointKey: JSON.stringify([ctx.tenantId, endpoint.id]),
    receiptBinding: sha256(JSON.stringify([pve.url.origin, id, target.uuid || match.linkedBy, ctx.tenantId, endpoint.id])),
    binding: sha256(JSON.stringify([pve.url.origin, vm.node, id, target.uuid, target.macs,
      ctx.tenantId, endpoint.id, match.linkedBy, endpoint.type, endpoint.platform, endpoint.groupId, endpoint.group])) };
}
const fusionControls = require("./fusion-controls.js")({ ownerSession, resolve: resolveFusionControlTarget,
  current: ctx => ctx.pve === activeConnection && ctx.generation === sophos.connectionKey(),
  managed: controlScope, idle: checkSophosConflicts, sophos, state: durableState,
  persistState, beginSubmission, persistTasks, taskView, err, confirm, audit });
function checkSophosConflicts(id, ownTask = null) {
  const conflicts = [...tasks.values()].some(t => t.id !== ownTask && (t.vmid === id || t.targetVmid === id) &&
    (["submitting", "running"].includes(t.state) || t.state === "manual-reconciliation" && ["delete", "clone", "template-finalize"].includes(t.operation)));
  if (conflicts || chromeChecks.has(id) || vmAccountChecks.has(id) || winrmSetups.has(credentialBinding("vm", id)))
    throw err(409, "Another operation on this guest is running or needs review");
}
async function checkSophosRetry(vm, targetName, central, os, macs, reviewedTaskId) {
  const latest = [...tasks.values()].reverse().find(t => t.operation === "sophos-install" && t.vmid === vm.vmid &&
    t.tenantId === central.tenant.id && t.targetName === targetName && t.node === vm.node);
  const uncertain = latest?.state === "manual-reconciliation" || latest?.outcome === "ambiguous";
  if (!uncertain && reviewedTaskId === undefined) return;
  if (!uncertain || reviewedTaskId !== latest.id)
    throw err(409, "Review the latest unverified Sophos installation for this VM before retrying.");
  if (latest.groupName !== central.groupName || latest.platform !== os)
    throw err(409, "The previous install used different guest or Sophos settings. Review its group and platform before retrying.");
  const report = await sophos.protection([{ vmid: vm.vmid, macs }], true);
  if (report.instances[vm.vmid]?.state !== "not-enrolled")
    throw err(409, "Check Protection before retrying. Sophos must confirm this guest has no matching enrolled device.");
}
// One short-lived inspection per VM. Only the inspecting owner session can use it.
const sophosRecoveryReviews = new Map();
async function resolveRecoveryEndpoint(id, inspect) {
  try { return await resolveFusionControlTarget(id); }
  catch (failure) {
    if (!inspect) throw failure;
    return { reason: "Fusion identity could not be verified. Refresh Protection after checking the connection and VM inventory." };
  }
}
function incompleteSophosChecks(facts) {
  const labels = { hardware: "network card", components: "component search", services: "services", tenant: "tenant ID",
    endpoint: "endpoint ID", installer: "installer activity", edition: "Windows edition", tamper: "tamper setting" };
  return Object.keys(labels).filter(key => ["failed", "inaccessible", "unknown"].includes(facts[key])).map(key => labels[key]);
}
function oldSophosRecord(cloud) {
  return ["offline", "stale"].includes(cloud.connectivity) && Date.parse(cloud.lastSeenAt) < Date.now() - 86400000;
}
function windowsRecovery(f, cloud, matchProblem) {
  const finding = (headline, nextStep = null, action = null) => ({ headline, nextStep, action });
  if (f.hardware !== "matches") return finding("Guest identity unverified", "Check the VM address and network card in Guest setup.");
  const foreign = f.tenant === "different";
  const title = foreign ? "Registered to a different Fusion tenant" : "Windows inspection incomplete";
  const missing = incompleteSophosChecks(f);
  if (missing.length) return finding(title, "Windows could not verify " + missing.join(", ") + ". Check the saved Windows sign-in in Guest setup and inspect again.");
  if (f.installer === "busy") return finding("An installer is running", "Wait for it to finish, then inspect again.");
  const absent = f.components === "none-found" && f.services === "missing" && f.tenant === "missing" &&
    f.endpoint === "missing" && f.tamper === "missing";
  if (absent) {
    if (cloud.matchState === "not-enrolled") return finding("Sophos Endpoint is absent");
    if (matchProblem) return finding("Sophos Endpoint is absent", matchProblem);
    if (oldSophosRecord(cloud) && f.edition === cloud.edition)
      return finding("Sophos Endpoint is absent", null, "reinstall");
    return finding("Windows and Fusion disagree", "Check the Fusion device match before installing on this VM.");
  }
  if (matchProblem) return finding(foreign ? title : "Fusion device match unverified", matchProblem);
  if (f.edition !== cloud.edition) return finding("Windows edition differs from Fusion", "Verify that the matched device is the intended computer or server.");
  if (f.components !== "detected" || f.services !== "running")
    return finding(foreign ? title : "Sophos services need attention", "Check the Sophos communication services in Windows, then inspect again.");
  if (foreign && f.endpoint !== "different" || !foreign && (f.tenant !== "matches" || f.endpoint !== "matches"))
    return finding(foreign ? title : "Registration does not match the Fusion device", "Verify the device identity before registering it.");
  if (f.tamper !== "off") return finding(foreign ? title : "Registration unavailable",
    f.tamper === "on" ? "Tamper protection is enabled. A Sophos administrator must authorize recovery in the managing tenant." : "Windows could not verify the local tamper setting.");
  if (foreign) {
    if (!oldSophosRecord(cloud) || !f.registrationHash) return finding(title, "The destination record or local registration could not be verified for a move.");
    return finding(title, null, "move");
  }
  return finding("Registered to this Fusion tenant", null, "register");
}
const recoveryConfirmations = { register: "REGISTER SOPHOS ON", move: "MOVE SOPHOS ON", reinstall: "REINSTALL SOPHOS ON" };
async function submitSophosInstall(req, rawId, b, mode = "install") {
  ownerSession(req);
  const id = vmid(rawId);
  if (!softwareScope("vm", id)) throw err(403, "Guest management must cover this deployed VM");
  const inspect = mode === "inspect", recovery = mode !== "install";
  const fields = inspect ? ["tenantId", "endpointId"] : recovery ? ["confirmation", "reviewKey", "tenantId", "endpointId"] :
    ["confirmation", "goldImage", "platform", "tenantId", "groupName", "reviewedTypes", "reviewedTaskId"];
  if (!recordMap(b) || Object.keys(b).some(key => !fields.includes(key)) ||
      (recovery && (typeof b.tenantId !== "string" || (b.endpointId !== undefined || !inspect) && typeof b.endpointId !== "string" ||
        !inspect && typeof b.reviewKey !== "string")) ||
      (b.goldImage !== undefined && typeof b.goldImage !== "boolean") ||
      (b.reviewedTypes !== undefined && (!Array.isArray(b.reviewedTypes) || !b.reviewedTypes.length || b.reviewedTypes.length > 2 ||
        new Set(b.reviewedTypes).size !== b.reviewedTypes.length || b.reviewedTypes.some(type => !["computer", "server"].includes(type)))) ||
      ["platform", "tenantId", "groupName", "reviewedTaskId"].some(key => Object.hasOwn(b, key) && typeof b[key] !== "string"))
    throw err(400, "Sophos install request contains unsupported fields");
  if (!inspect) confirm(b.confirmation, `${recovery ? recoveryConfirmations[mode] : "INSTALL SOPHOS ON"} ${id}`);
  const central = sophos.status(), centralKey = sophos.connectionKey();
  if (!central.connected) throw err(409, "Connect Sophos first");
  if (b.tenantId !== undefined && b.tenantId !== central.tenant.id || b.groupName !== undefined && b.groupName !== central.groupName)
    throw err(409, "The reviewed Sophos tenant or group changed. Refresh and review it again.");
  assertSoftwareIdle(id);
  checkSophosConflicts(id);
  sophosInstallChecks.add(id);
  try {
    const binding = credentialBinding("vm", id), context = { id, pve: activeConnection, binding,
      record: guestCredentialState.records[binding], setup: guestSetupState.targets[binding], console: guestCredentialState.records[consoleBinding(id)] };
    const { vm } = await guestTarget("vm", id);
    if (vm.status !== "running") throw err(409, "The instance must be running");
    const target = await sophosTarget(vm, !inspect), os = await guestOs("vm", vm, true);
    if (os.source === "default") throw err(409, "Confirm this VM’s operating system in Guest setup first");
    if (b.platform !== undefined && b.platform !== os.value) throw err(409, "The reviewed guest operating system changed. Review this VM again.");
    const targetName = safeCatalogText(vm.name, 128) ? vm.name : `vm-${id}`;
    if (!recovery) await checkSophosRetry(vm, targetName, central, os.value, target.macs, b.reviewedTaskId);
    const addressMessage = "Choose a reachable address in Guest setup first";
    const connection = await guestJobConnection("vm", vm, addressMessage);
    let cloud, recoveryTarget, reviewBinding, evidence, matchProblem;
    if (recovery) {
      if (os.value !== "windows") throw err(409, "Registration recovery requires a Windows computer or server.");
      cloud = target.macs.length ? await resolveRecoveryEndpoint(id, inspect) :
        { reason: "Proxmox returned no network card for comparison. Check the VM hardware before reviewing registration." };
      matchProblem = cloud.reason || (cloud.endpointId !== b.endpointId || cloud.tenantId !== b.tenantId ||
        cloud.platform !== "windows" || !["computer", "server"].includes(cloud.edition)
        ? "A single Windows endpoint was not verified against the reviewed record. Refresh Protection and inspect again." : null);
      if (matchProblem) {
        if (!inspect) throw err(409, matchProblem);
      } else {
        recoveryTarget = { tenant: cloud.tenantId, endpoint: cloud.endpointId, edition: cloud.edition,
          mac: cloud.mac.toLowerCase().replace(/[:.\-]/g, "") };
        reviewBinding = sha256(JSON.stringify([cloud.binding, centralKey, context.record, connection.trust, connection.address, connection.port, targetName]));
      }
      if (inspect) {
        sophosRecoveryReviews.delete(id);
        if (!guestConnectionCurrent(context) || centralKey !== sophos.connectionKey() || !softwareScope("vm", id))
          throw err(409, "The guest connection changed. Inspect again.");
        ownerSession(req);
        evidence = await runGuestRunnerOnce({ jobType: "sophos-inspect", vmid: id, options: [], ...connection,
          ...(recoveryTarget ? { recovery: recoveryTarget } : { inspection: { tenant: central.tenant.id, macs: target.macs.map(mac => mac.replace(/:/g, "")) } }),
          fixtureUrl: TEST_GUEST_FIXTURE_URL || undefined }, "sophos-inspect", 175000);
        if (evidence?.status !== "inspected" || Object.keys(evidence).length !== 3 ||
            !validSophosInspectionFacts(evidence.facts, !recoveryTarget, target.macs.length > 0))
          throw err(409, evidence?.diagnostic === "execution-unknown"
            ? "LabOps lost the Windows inspection result. Test the saved WinRM connection in Guest setup, then inspect again."
            : diagnosticMessage(evidence?.diagnostic) || diagnosticMessage("result-invalid"));
      }
    }
    let installers;
    try { if (!inspect) installers = await sophos.installers(os.value); }
    catch (failure) {
      if (failure.sophos === "not-permitted") throw err(409, "The Sophos credential cannot fetch installers. Check its read/write role in this tenant.");
      throw failure;
    }
    if (b.reviewedTypes) {
      if (!b.reviewedTypes.includes("computer")) installers.computerUrl = "";
      if (!b.reviewedTypes.includes("server")) installers.serverUrl = "";
      if (!installers.computerUrl && !installers.serverUrl)
        throw err(409, "Sophos no longer offers a reviewed installer for this VM. Refresh the installer list and review it again.");
    }
    if (recoveryTarget) {
      const fresh = await resolveRecoveryEndpoint(id, inspect);
      if (!fresh.binding || fresh.binding !== cloud.binding) {
        matchProblem = fresh.reason || "The matched endpoint changed. Refresh Protection and inspect again.";
        if (!inspect) throw err(409, matchProblem);
        recoveryTarget = null;
        // The guest supplied an ID, but Fusion no longer verifies the comparison.
        if (["matches", "different"].includes(evidence.facts.endpoint)) evidence.facts.endpoint = "present";
      } else cloud = fresh;
    } else if (!inspect) {
      const fresh = await resolveFusionControlTarget(id);
      if (fresh.matchState !== "not-enrolled" || JSON.stringify(fresh.hardware) !== JSON.stringify(target))
        throw err(409, fresh.reason || "A fresh check must show no matching endpoint for a new installation. For a matched Windows endpoint use Inspect installation.");
    }
    const { vm: current } = await guestTarget("vm", id);
    const hardware = await sophosTarget(current, !inspect), currentOs = await guestOs("vm", current, true);
    const address = await guestAddressState("vm", current);
    const owner = ownerSession(req);
    if (!softwareScope("vm", id)) throw err(403, "Guest management is no longer authorized for this VM");
    const trust = guestTrust("vm", id), linux = os.value === "linux";
    if (centralKey !== sophos.connectionKey() || !inspect && installers.group !== central.groupName)
      throw err(409, "The Sophos connection changed. Review the tenant and group again.");
    if (!guestConnectionCurrent(context) || current.status !== "running" || current.name !== vm.name || JSON.stringify(hardware) !== JSON.stringify(target) ||
        currentOs.value !== os.value || currentOs.source !== os.source || connection.os !== os.value ||
        address.state !== "resolved" || connection.address !== address.value ||
        !(linux ? trust.mode === "ssh-host-key" : ["certificate-authority", "confirmed-certificate"].includes(trust.mode)) ||
        JSON.stringify(runnerTrust(trust)) !== JSON.stringify(connection.trust))
      throw err(409, "The selected VM or its guest connection changed. Refresh Guest setup and review it again.");
    checkSophosConflicts(id);
    if (inspect) {
      const diagnosis = windowsRecovery(evidence.facts, cloud, matchProblem);
      const action = recoveryTarget && diagnosis.action;
      const reviewKey = action ? crypto.randomUUID() : null;
      const { registrationHash, ...facts } = evidence.facts;
      if (reviewKey) sophosRecoveryReviews.set(id, { key: reviewKey, action, registrationHash, binding: reviewBinding,
        lastSeenAt: cloud.lastSeenAt, session: owner.session.tokenHash, expires: Date.now() + 600000 });
      return { vmid: id, tenantId: central.tenant.id, endpointId: recoveryTarget?.endpoint || null, checkedAt: new Date().toISOString(),
        facts, license: "unverified", reviewKey, action: action || null, headline: diagnosis.headline,
        reason: action ? null : matchProblem || diagnosis.nextStep, nextStep: diagnosis.nextStep };
    }
    if (recovery) {
      const review = sophosRecoveryReviews.get(id);
      if (!review || review.key !== b.reviewKey || review.action !== mode || review.session !== owner.session.tokenHash ||
          review.expires <= Date.now() || review.binding !== reviewBinding ||
          mode !== "register" && (!oldSophosRecord(cloud) || cloud.lastSeenAt !== review.lastSeenAt))
        throw err(409, "The guest inspection changed or expired. Inspect this installation again.");
      if (mode === "move") recoveryTarget.reviewedSource = review.registrationHash;
      if (!installers[cloud.edition + "Url"]) throw err(409, "The tenant does not offer an installer for this Windows edition. Check Library → Software.");
      // Limit the installer to the edition confirmed during the review, including a fresh reinstall.
      if (cloud.edition === "server") installers.computerUrl = "";
      else installers.serverUrl = "";
      sophosRecoveryReviews.delete(id);
    }
    const registration = mode === "register" || mode === "move";
    const goldImage = b.goldImage === true;
    const task = beginSubmission({ operation: "sophos-install", vmid: id, node: vm.node, targetType: "vm",
      targetName, reviewedTaskId: b.reviewedTaskId, ...(recovery ? { registrationEndpoint: cloud.endpointId } : {}),
      requestedBy: owner.username, credentialBinding: binding, tenantId: central.tenant.id, groupName: registration ? null : central.groupName, platform: os.value,
      selectedOptions: [...(registration ? ["register-only"] : []), ...(["move", "reinstall"].includes(mode) ? [mode] : []), ...(linux ? ["linux"] : []), ...(goldImage ? ["gold-image"] : [])],
      progress: { source: TEST_GUEST_FIXTURE_URL ? "fixture-https" : linux ? "ssh" : "winrm-https", status: "queued", phase: "queued",
        health: null, lastSeenAt: null, lines: [] } });
    const startedAt = Date.now();
    task.state = task.progress.status = "running";
    persistTasks();
    runGuestRunnerOnce({ jobType: "sophos-install", vmid: id, options: [], ...connection, providers: {}, ...(registration ? { recovery: recoveryTarget } : {}),
      sophos: { ...installers, goldImage, ...(!linux && !registration ? { macs: target.macs.map(mac => mac.replace(/:/g, "")) } : {}) }, fixtureUrl: TEST_GUEST_FIXTURE_URL || undefined }, "installer", 13 * 60 * 1000).then(event => {
      if (task.state !== "running") return;
      const diagnostic = event.diagnostic;
      if (diagnostic) {
        if (diagnostic === "sophos-installer-exit") return finishSophos(task, "failed", "installer-failed", "failed", diagnosticMessage(diagnostic));
        if (diagnostic === "sophos-deregistration") return finishSophos(task, "ambiguous", "deregistration-unverified", "installer-finished", diagnosticMessage(diagnostic));
        const skipped = beforeDispatch.has(diagnostic);
        return finishSophos(task, skipped ? "failed" : "ambiguous", skipped ? "installer-blocked" : "installer-unverified",
          skipped ? "blocked" : "installer-unverified", diagnosticMessage(diagnostic) + (skipped ? " The Sophos installer did not run." : ""));
      }
      if (event.status === "blocked") return finishSophos(task, "failed", "installer-blocked", "blocked", "The installer did not run. Guest prerequisites changed or Sophos is already present. Inspect the installation in Protection before retrying.");
      if (event.status !== "finished") return finishSophosUnverified(task);
      if (linux && goldImage) return finishSophos(task, "ok", "installed-deregistered", "installed", "Installed and deregistered for use as a template. It will not appear in Sophos until a clone made from it starts.");
      // A move or reinstall can produce a new endpoint ID. Verify the running guest against
      // the destination before attributing a subsequent cloud check-in to this job.
      const verifyGuest = ["move","reinstall"].includes(mode) ? async observed => {
        if (!guestConnectionCurrent(context) || !softwareScope("vm", id)) return false;
        const { vm: live } = await guestTarget("vm", id);
        if (live.status !== "running" || JSON.stringify(await sophosTarget(live)) !== JSON.stringify(target)) return false;
        const currentConnection = await guestJobConnection("vm", live, addressMessage);
        if (!guestConnectionCurrent(context) || currentConnection.address !== connection.address ||
            JSON.stringify(currentConnection.trust) !== JSON.stringify(connection.trust) || currentConnection.port !== connection.port) return false;
        const report = await runGuestRunnerOnce({ jobType: "sophos-inspect", vmid: id, options: [], ...currentConnection,
          recovery: { tenant: observed.tenantId, endpoint: observed.endpointId, edition: cloud.edition, mac: recoveryTarget.mac },
          fixtureUrl: TEST_GUEST_FIXTURE_URL || undefined }, "sophos-inspect", 175000);
        const f = report.facts;
        return guestConnectionCurrent(context) && centralKey === sophos.connectionKey() && report.status === "inspected" &&
          validSophosInspectionFacts(f, false, true) && f.tenant === "matches" && f.endpoint === "matches" &&
          f.hardware === "matches" && f.edition === cloud.edition && f.components === "detected" && f.services === "running";
      } : null;
      watchSophosEnrollment(task, { centralKey, pve: context.pve, target, startedAt, registration: cloud, verifyGuest });
    });
    audit("sophos.install.requested", { taskId: task.id, vmid: id, mode, goldImage, reviewedTaskId: b.reviewedTaskId, requestedBy: owner.username });
    return taskView(task);
  } finally { sophosInstallChecks.delete(id); }
}
function finishSophos(task, outcome, status, phase, note) {
  task.state = outcome === "ambiguous" ? "manual-reconciliation" : "complete";
  task.outcome = outcome; task.progress.status = status; task.progress.phase = phase;
  task.progress.lines = note ? [note] : ["Sophos confirmed enrollment and reported good health."];
  task.recoveryNote = note || null; task.updatedAt = new Date().toISOString();
  persistTasks();
  audit("sophos.install.completed", { taskId: task.id, vmid: task.vmid, outcome, status });
}
function finishSophosUnverified(task) {
  finishSophos(task, "ambiguous", "installer-unverified", "installer-unverified", "LabOps could not verify the installer result. Check the guest before trying again.");
}
function watchSophosEnrollment(task, { centralKey, pve, target, startedAt, registration, verifyGuest }) {
  task.progress.phase = "awaiting-enrollment"; task.progress.status = "installer-finished";
  task.progress.lines = ["The installer finished in the guest. Waiting for the device to check in with Sophos."];
  task.updatedAt = new Date().toISOString(); persistTasks();
  const deadline = Date.now() + ENROLL_WAIT_MS;
  const hardwareKey = JSON.stringify(target);
  const unknown = (reason) => finishSophos(task, "enrollment-unknown", "installer-finished-enrollment-unknown", "enrollment-unknown", reason);
  const changed = () => unknown("The installer finished. The Sophos connection changed before LabOps could confirm enrollment in the reviewed tenant.");
  const changedTarget = () => unknown("The installer finished. The Proxmox connection or VM hardware changed before LabOps could confirm enrollment.");
  const check = async () => {
    if (task.state !== "running") return;
    let current;
    try {
      if (pve === activeConnection && centralKey === sophos.connectionKey()) {
        const observed = await resolveFusionControlTarget(task.vmid, { verifyLocalRegistration: !!verifyGuest });
        if (observed.hardware && JSON.stringify(observed.hardware) !== hardwareKey) return changedTarget();
        // A VMID can be reused while Fusion is answering the endpoint query.
        if (observed.endpointId && JSON.stringify(await sophosTarget(task)) !== hardwareKey) return changedTarget();
        current = observed;
      }
    } catch { /* Retry until the observation deadline. */ }
    if (centralKey !== sophos.connectionKey()) return changed();
    if (pve !== activeConnection) return changedTarget();
    if (registration && !verifyGuest && (current?.matchState === "duplicate" || current?.endpointId && current.endpointId !== registration.endpointId))
      return unknown(`Fusion now matches a different or additional endpoint record. The reviewed record was ${task.registrationEndpoint}. Compare the records and their policy assignments in Fusion. Device licensing is unverified.`);
    const seenAt = Date.parse(current?.lastSeenAt);
    if (current?.endpointId && current.tenantId === task.tenantId && current.platform === task.platform &&
        seenAt > startedAt && seenAt <= Date.now() &&
        (!registration || (verifyGuest || current.binding === registration.binding) && seenAt > (Date.parse(registration.lastSeenAt) || 0))) {
      if (verifyGuest) {
        let verified = false;
        try {
          verified = await verifyGuest(current);
          if (verified) {
            const fresh = await resolveFusionControlTarget(task.vmid, { verifyLocalRegistration: true });
            verified = fresh.binding === current.binding && fresh.tenantId === task.tenantId &&
              JSON.stringify(await sophosTarget(task)) === hardwareKey && pve === activeConnection && centralKey === sophos.connectionKey();
          }
        } catch { /* A missing local readback leaves enrollment unverified. */ }
        if (!verified) return unknown("The installer finished. A Fusion check-in was found, but Windows could not confirm the same destination device. Inspect the guest before retrying.");
      }
      task.progress.health = ["good", "suspicious", "bad", "unknown"].includes(current.health) ? current.health : null;
      task.progress.lastSeenAt = current.lastSeenAt;
      return finishSophos(task, "ok", task.progress.health === "good" ? "enrolled-healthy" : "enrolled", "enrolled",
        verifyGuest ? "Windows registration and a new check-in agree on the destination Fusion device." : registration ? "The reviewed Fusion endpoint checked in after registration. Device licensing is unverified." : task.progress.health === "good" ? null : "The device is enrolled. Check its reported health in Sophos.");
    }
    if (Date.now() >= deadline) {
      if (verifyGuest) return unknown("The installer finished, but Windows registration and a new Fusion check-in have not both been confirmed. Inspect the guest before retrying.");
      if (!registration && current?.matchState === "not-enrolled") return finishSophos(task, "not-enrolled", "installer-finished-not-enrolled", "not-enrolled",
        "The installer finished, but no device with this instance’s network address has appeared in Sophos. Check Protection again later.");
      return unknown("The installer finished. LabOps could not confirm a current check-in with Sophos. Check Protection again later.");
    }
    setTimeout(check, ENROLL_POLL_MS).unref();
  };
  setTimeout(check, TEST ? ENROLL_POLL_MS : 30000).unref();
}
async function submitLabBench(rawId, b, username) {
  const policy = guestPolicy();
  if (!policy.authorized) {
    if (policy.source !== "management") throw err(409, "Lab Bench guest jobs are disabled");
    throw err(403, policy.state === "review-needed" ? "Guest setup was not part of the management authorization given earlier. Review management to include it." : "Management is off, so LabOps cannot change this guest");
  }
  if (!b || !["unmanaged", "managed"].includes(b.profile) || !Array.isArray(b.options) || !b.options.length || b.options.length > LAB_BENCH_OPTION_IDS.size ||
      new Set(b.options).size !== b.options.length || b.options.some(item => !LAB_BENCH_OPTION_IDS.has(item)) ||
      Object.keys(b).some(k => !["profile", "options", "confirmation"].includes(k))) throw err(400, "Only the original allowlisted Lab Bench controls are accepted");
  const id = vmid(rawId), options = [...b.options];
  if (options.includes("signed-in") && options.includes("signed-in-restore")) throw err(400, "Always signed in cannot be turned on and off in the same run");
  if (!policy.instance(id)) throw err(403, "VM is outside the separate guest-job allowlist");
  confirm(b.confirmation, `DEPLOY LAB BENCH ${id}`);
  if (options.includes("agent") && !providerReady("agent")) throw err(409, "Security-test agent provider binding is not configured");
  if (options.includes("endpoint-provider") && !providerReady("endpoint")) throw err(409, "Endpoint provider binding is not configured");
  if (options.includes("browser") && !providerReady("browser")) throw err(409, "Browser provider binding is not configured");
  const vm = await findVm(id);
  if (!vm || vm.status !== "running") throw err(409, "The exact allowlisted target must be running");
  if ([...tasks.values()].some(t => t.operation === "lab-bench-configure" && t.vmid === id && ["submitting", "running", "manual-reconciliation"].includes(t.state))) throw err(409, "This target already has an active or ambiguous Lab Bench job");
  if ((await guestOs("vm", vm)).value === "linux") throw err(409, "These guest changes are for Windows. This instance is set up as Linux.");
  const connection = await guestJobConnection("vm", vm, "LabOps doesn’t know this guest’s address. The QEMU guest agent must report one, or the remote console must be set up with it.");
  assertSoftwareIdle(id);
  const task = beginSubmission({ operation: "lab-bench-configure", vmid: id, node: vm.node, upid: "", requestedBy: username, credentialBinding: credentialBinding("vm", id), selectedOptions: options, profile: b.profile,
    progress: { source: TEST_GUEST_FIXTURE_URL ? "fixture-https" : "winrm-https", trust: connection.trust.mode === "pin" ? "confirmed-certificate" : "certificate-authority", status: "queued", phase: "queued", lines: [] } });
  startGuestRunner(task, { vmid: id, profile: b.profile, options, ...connection, providers: installerBindings(["agent", "endpoint", "browser"]) }).then(event => {
    if (task.state !== "running") return;
    if (event.diagnostic) applyGuestDiagnostic(task, diagnosticExit(event.diagnostic));
    else {
      task.state = "complete"; task.outcome = "ok"; task.progress.status = event.status; task.progress.phase = "runner-complete";
      // A completed play is evidence of execution, not a separate reading of the resulting state.
      if (!TEST_GUEST_FIXTURE_URL) task.recoveryNote = "Every step ran without an error. LabOps did not inspect the guest afterwards, so confirm the settings you rely on inside Windows.";
      markGuestOptionsApplied(id, options);
    }
    task.updatedAt = new Date().toISOString(); persistTasks();
    audit("guest.lab_bench.completed", { taskId: task.id, vmid: id, optionCount: options.length, outcome: task.outcome });
  });
  audit("guest.lab_bench.requested", { taskId: task.id, vmid: id, profile: b.profile, options, requestedBy: username });
  return taskView(task);
}
const TEMPLATE_PREPARATION_OPTIONS = new Set(["endpoint-provider", "rdp", "firewall", "defender", "windows-update", "lsass", "credential-guard", "smb-signing", "uac"]);
async function submitTemplatePreparation(rawId, b, username) {
  mutation();
  const policy = guestPolicy();
  if (!policy.authorized) {
    if (policy.source !== "management") throw err(409, "Guest preparation jobs are disabled");
    throw err(403, "Guest setup was not part of the management authorization given earlier. Review management to include it.");
  }
  if (!b || !["unmanaged", "managed"].includes(b.profile) || !Array.isArray(b.options) || b.options.length > TEMPLATE_PREPARATION_OPTIONS.size ||
      new Set(b.options).size !== b.options.length || b.options.some(item => !TEMPLATE_PREPARATION_OPTIONS.has(item)) ||
      Object.keys(b).some(k => !["profile", "options", "confirmation"].includes(k))) throw err(400, "Only the reviewed template preparation controls are accepted");
  const id = vmid(rawId, true), options = [...b.options];
  if (!policy.image(id)) throw err(403, "Image VM is outside the separate template-preparation execution allowlist");
  confirm(b.confirmation, `SYSPREP GENERALIZE AND SHUT DOWN TEMPLATE ${id} AS ${b.profile.toUpperCase()}; IDENTITY CHANGES ARE IRREVERSIBLE; NO AUTOMATIC ROLLBACK`);
  if (b.profile === "managed" && !options.includes("endpoint-provider")) throw err(409, "Managed preparation requires explicit endpoint provider installation");
  if (options.includes("endpoint-provider") && !providerReady("endpoint")) throw err(409, "Endpoint provider binding is not configured");
  const build = (await imageBuilds()).builds.find(item => item.vmid === id);
  if (!build) throw err(404, "Image VM not found in the template build allowlist");
  if (!TEST_GUEST_FIXTURE_URL && build.status !== "running") throw err(409, "Image VM must be running for guest preparation; LabOps will not start or reboot it");
  if ([...tasks.values()].some(t => t.operation === "template-preparation" && t.vmid === id && ["submitting", "running", "manual-reconciliation"].includes(t.state)))
    throw err(409, "This image has an active or ambiguous preparation job");
  const connection = await guestJobConnection("image", build, "LabOps doesn’t know this image VM’s address. The QEMU guest agent must report one before preparation can run.");
  if (imageUserJobRunning(id)) throw err(409, "Wait for local user preparation to finish");
  assertSoftwareIdle(id);
  const task = beginSubmission({ operation: "template-preparation", vmid: id, node: build.node, upid: "", requestedBy: username,
    credentialBinding: credentialBinding("image", id), selectedOptions: options, profile: b.profile,
    progress: { source: TEST_GUEST_FIXTURE_URL ? "fixture-https" : "winrm-https", status: "queued", phase: "queued", lines: [] } });
  startGuestRunner(task, { jobType: "template-preparation", vmid: id, profile: b.profile, options, ...connection, providers: installerBindings(["endpoint"]) }).then(event => {
    if (task.state !== "running") return;
    if (event.diagnostic) applyGuestDiagnostic(task, diagnosticExit(event.diagnostic));
    else {
      task.state = "complete"; task.outcome = "runner-ok";
      task.progress.status = TEST_GUEST_FIXTURE_URL ? "fixture-accepted" : "ansible-exit-zero-guest-outcome-unverified";
      task.progress.phase = "awaiting-owner-finalization";
      task.recoveryNote = TEST_GUEST_FIXTURE_URL ? null : "Ansible exited zero. Confirm the guest shut down and review its state before finalizing; exit zero is not proof of every Windows outcome.";
    }
    task.updatedAt = new Date().toISOString(); persistTasks();
    audit("image.template_preparation.completed", { taskId: task.id, vmid: id, optionCount: options.length, outcome: task.outcome });
  });
  audit("image.template_preparation.requested", { taskId: task.id, vmid: id, profile: b.profile, options, requestedBy: username });
  return taskView(task);
}
async function taskProgress(t) {
  if (DEMO || !t.upid || GUEST_OPERATIONS.includes(t.operation)) return;
  try {
    const rows = await client.request(
      "GET",
      // A long download logs a progress line per chunk, so read far enough to show the latest ones.
      `/nodes/${encodeURIComponent(t.node)}/tasks/${encodeURIComponent(t.upid)}/log?start=0&limit=${MEDIA_OPERATIONS.includes(t.operation) ? 5000 : 50}`,
    );
    t.progress = {
      source: "proxmox-task-log", status: "available",
      lines: (Array.isArray(rows) ? rows : []).slice(-40).map((x) => cleanProgressLine(x?.t)).filter(Boolean),
    };
  } catch (error) {
    t.progress = { source: "proxmox-task-log", status: "unavailable", lines: [], error: clean(error) };
  }
}
function register(p) {
  const now = new Date().toISOString();
  let t = {
    id: crypto.randomUUID(),
    state: "running",
    outcome: null,
    createdAt: now,
    updatedAt: now,
    deadline: Date.now() + TASK_TIMEOUT_MS,
    refreshPromise: null,
    timer: null,
    requestedBy: requestActor.getStore()?.username || null,
    ...p,
  };
  tasks.set(t.id, t);
  persistTasks();
  if (!DEMO) scheduleRefresh(t, 0);
  return taskView(t);
}
function beginSubmission(p) {
  const now = new Date().toISOString();
  const t = {
    id: crypto.randomUUID(), state: "submitting", outcome: null,
    createdAt: now, updatedAt: now, deadline: Date.now() + TASK_TIMEOUT_MS,
    upid: "", timer: null, refreshPromise: null, requestedBy: requestActor.getStore()?.username || null, ...p,
  };
  tasks.set(t.id, t);
  persistTasks();
  return t;
}
function acceptSubmission(t, upid, followup) {
  t.upid = String(upid);
  t.followup = followup;
  t.state = "running";
  t.updatedAt = new Date().toISOString();
  persistTasks();
  scheduleRefresh(t, 0);
  return taskView(t);
}
function scheduleRefresh(task, delay = TASK_POLL_MS) {
  if (DEMO || task.state !== "running" || task.timer) return;
  task.timer = setTimeout(async () => {
    task.timer = null;
    try {
      await refresh(task);
    } catch (error) {
      audit("task.poll.failed", { taskId: task.id, error: clean(error) });
    }
    if (task.state === "running") scheduleRefresh(task);
  }, delay);
  task.timer.unref();
}
function demoTask(p, onSuccess) {
  let t = register({ ...p, upid: `DEMO:${crypto.randomUUID()}`, progress: {
    source: "synthetic-task", status: "synthetic",
    lines: ["Synthetic task accepted; no Proxmox task log exists in demo mode."],
  } }),
    fail = TEST && csv(env.LABOPS_TEST_FAIL_OPERATIONS).includes(p.operation);
  setTimeout(() => {
    let s = tasks.get(t.id);
    s.state = "complete";
    s.outcome = fail ? "failed" : "ok";
    s.updatedAt = new Date().toISOString();
    s.progress.lines.push(fail ? "Synthetic operation completed with a configured failure." : "Synthetic operation completed successfully.");
    if (!fail && onSuccess) onSuccess();
    persistTasks();
  }, 80);
  return t;
}
async function refreshOnce(t) {
  if (DEMO || t.state !== "running" || GUEST_OPERATIONS.includes(t.operation) || VM_ACCOUNT_OPERATIONS.includes(t.operation)) return t;
  if (Date.now() >= t.deadline) {
    t.state = "manual-reconciliation";
    t.outcome = "ambiguous";
    t.updatedAt = new Date().toISOString();
    t.recoveryNote = "Polling expired before Proxmox confirmed the outcome. Check the upstream task and VM before retrying.";
    persistTasks();
    audit("task.timed_out", { taskId: t.id, operation: t.operation });
    return t;
  }
  await taskProgress(t);
  const s = await client.request(
    "GET",
    `/nodes/${encodeURIComponent(t.node)}/tasks/${encodeURIComponent(t.upid)}/status`,
  );
  if (s.status !== "stopped") return t;
  if (s.exitstatus !== "OK") {
    t.state = "complete";
    t.outcome = "failed";
    if (t.operation === "media-delete") t.error = `Proxmox couldn't delete the file: ${clean({ message: String(s.exitstatus || "").slice(0, 300) }) || "unknown error"}`;
    else if (MEDIA_OPERATIONS.includes(t.operation)) t.error = mediaTaskError(s.exitstatus);
    if (t.operation === "template-version") t.error = `${t.templateVersion?.phase === "converting" ? `Proxmox copied the VM to ${t.templateVersion.templateVmid} but couldn't make it a template` : "Proxmox couldn't copy the VM"}: ${clean({ message: String(s.exitstatus || "") })}. LabOps didn't add a version.`;
    t.updatedAt = new Date().toISOString();
    persistTasks();
    return t;
  }
  if (t.cloneOwnerSlot && !(await recordCloneIdentity(t))) {
    t.state = "manual-reconciliation";
    t.outcome = "ambiguous";
    t.updatedAt = new Date().toISOString();
    t.recoveryNote = "The clone task finished, but its target identity could not be verified. Inspect the VM before making changes.";
    persistTasks();
    return t;
  }
  if (t.deleteOwnerSlot && durableState.ownedClones[t.deleteOwnerSlot]?.taskId === t.deleteOwnerTask)
    delete durableState.ownedClones[t.deleteOwnerSlot];
  if (t.followup && t.followup.phase !== "applied") {
    if (t.followup.phase === "applying") {
      t.state = "manual-reconciliation";
      t.outcome = "ambiguous";
      t.updatedAt = new Date().toISOString();
      t.recoveryNote = "The API restarted while clone configuration may have been applied. Inspect the VM; the follow-up was not repeated.";
      persistTasks();
      return t;
    }
    t.followup.phase = "applying";
    t.updatedAt = new Date().toISOString();
    persistTasks();
    await client.request(
      "PUT",
      `/nodes/${encodeURIComponent(t.followup.node)}/qemu/${t.followup.vmid}/config`,
      t.followup.fields,
    );
    t.followup.phase = "applied";
    t.updatedAt = new Date().toISOString();
    persistTasks();
  }
  if (t.credentialInheritance && t.credentialInheritance.phase !== "applied") {
    inheritGuestCredential(t.credentialInheritance.sourceTemplateId, t.credentialInheritance.targetVmid);
    t.credentialInheritance.phase = "applied";
    t.updatedAt = new Date().toISOString();
    persistTasks();
  }
  if (t.templateVersion && t.templateVersion.phase !== "registered") {
    if (await advanceTemplateVersion(t)) return t;
  }
  if (t.credentialRebinding && t.credentialRebinding.phase !== "applied") {
    rebindGuestCredential(t.credentialRebinding.sourceType, t.credentialRebinding.targetType, t.credentialRebinding.id);
    t.credentialRebinding.phase = "applied";
    t.updatedAt = new Date().toISOString();
    persistTasks();
  }
  t.state = "complete";
  t.outcome = "ok";
  t.updatedAt = new Date().toISOString();
  persistTasks();
  return t;
}
async function refresh(t) {
  if (DEMO || t.state !== "running") return t;
  if (!t.refreshPromise) {
    t.refreshPromise = refreshOnce(t)
      .catch((error) => {
        if (t.followup?.phase === "applying") {
          t.state = "manual-reconciliation";
          t.outcome = "ambiguous";
          t.updatedAt = new Date().toISOString();
          t.recoveryNote = "Clone configuration returned an ambiguous result. Inspect the VM; the follow-up will not be repeated.";
          persistTasks();
          audit("task.followup.failed", { taskId: t.id, error: clean(error) });
          return t;
        }
        throw error;
      })
      .finally(() => {
        t.refreshPromise = null;
      });
  }
  return t.refreshPromise;
}
async function power(raw, b, requestedBy = null, assignmentKey = null, checkedVm = null) {
  mutation();
  let id = vmid(raw),
    action = b.action;
  if (!["start", "shutdown", "stop", "reboot"].includes(action))
    throw err(400, "Unsupported VM action");
  confirm(b.confirmation, `${action.toUpperCase()} ${id}`);
  let vm = checkedVm || await findVm(id);
  if (!vm) throw err(404, "VM not found in the allowed inventory");
  node(vm.node);
  audit("vm.action.requested", { vmid: id, action, requestedBy });
  if (DEMO)
    return demoTask(
      { node: vm.node, operation: action, vmid: id, requestedBy, assignmentKey },
      () =>
        (vm.status = ["start", "reboot"].includes(action)
          ? "running"
          : "stopped"),
    );
  let upid = await client.request(
    "POST",
    `/nodes/${encodeURIComponent(vm.node)}/qemu/${id}/status/${action}`,
  );
  return register({ upid, node: vm.node, operation: action, vmid: id, requestedBy, assignmentKey });
}
function cloneSlot(connection, id) {
  return sha256(`${connection.url.origin}/${id}`);
}
function cloneMarker(taskId) {
  return `LabOps clone ${taskId}`;
}
async function readCloneIdentity(pve, node, vmid, taskId) {
  const details = await pve.request("GET", `/nodes/${encodeURIComponent(node)}/qemu/${vmid}/config`);
  if (details.template || !String(details.description || "").split(/\r?\n/).includes(cloneMarker(taskId))) return null;
  return configMachineKey(details, vmid, pve.connection);
}
async function deletionEligible(vm, pve = client) {
  if (pve !== client || !allowed(vm.vmid, DELETE_IDS) || allowed(vm.vmid, TEMPLATE_IDS)) return false;
  if (!browserManagedRuntime) return true;
  const connection = pve.connection;
  const proof = durableState.ownedClones[cloneSlot(connection, vm.vmid)];
  if (!proof) return false;
  try {
    const key = await readCloneIdentity(pve, vm.node, vm.vmid, proof.taskId);
    return pve === client && key === proof.machineKey;
  } catch {
    return false;
  }
}
async function recordCloneIdentity(task) {
  const pve = client, id = task.targetVmid;
  if (!pve.connection || cloneSlot(pve.connection, id) !== task.cloneOwnerSlot) return false;
  const key = await readCloneIdentity(pve, task.followup.node, id, task.id);
  const previous = durableState.ownedClones[task.cloneOwnerSlot];
  if (pve !== client || !key || (previous?.taskId === task.id && previous.machineKey !== key)) return false;
  durableState.ownedClones[task.cloneOwnerSlot] = { taskId: task.id, machineKey: key };
  persistTasks();
  return true;
}
async function deletionInventory(rawIds) {
  if (!DELETE_IDS.length) throw err(403, "VM deletion is not configured");
  const ids = rawIds.map((raw) => {
    const id = Number(raw);
    if (!Number.isInteger(id) || id < 100 || id > 999999999)
      throw err(400, "Deletion VM IDs must be valid integers");
    return id;
  });
  if (!ids.length || ids.length > 50 || new Set(ids).size !== ids.length)
    throw err(400, "Deletion requires 1 to 50 unique VM IDs");
  const pve = client;
  const resources = DEMO
    ? [...pve.vms, ...pve.templates, ...pve.builds]
    : await pve.request("GET", "/cluster/resources?type=vm");
  return Promise.all(ids.map(async (id) => {
    if (allowed(id, TEMPLATE_IDS)) throw err(403, `VM ${id} is reserved for templates or image builds`);
    if (!allowed(id, DELETE_IDS)) throw err(403, `VM ${id} is outside the deletion allowlist`);
    const resource = resources.find((item) => Number(item.vmid) === id);
    if (!resource || resource.type !== "qemu" || resource.template || !NODES.has(resource.node) || !allowed(id, VM_IDS))
      throw err(404, `VM ${id} is not a deletable allowlisted QEMU VM`);
    if (resource.status !== "stopped") throw err(409, `VM ${id} must be stopped before deletion`);
    if (!(await deletionEligible(resource, pve)))
      throw err(403, `VM ${id} has no verified LabOps creation record for this machine`);
    return { id, resource, pve };
  }));
}
async function dispatchDelete(entry) {
  const { id, resource, pve } = entry;
  mutation();
  if (!(await deletionEligible(resource, pve)) || pve !== client)
    throw err(403, `VM ${id} is no longer eligible for deletion`);
  audit("vm.delete.requested", { vmid: id, node: resource.node });
  if (DEMO)
    return demoTask({ node: resource.node, operation: "delete", vmid: id }, () => {
      client.vms = client.vms.filter((item) => item.vmid !== id);
      client.snaps.delete(id);
    });
  const slot = browserManagedRuntime ? cloneSlot(pve.connection, id) : null;
  const pending = beginSubmission({ node: resource.node, operation: "delete", vmid: id,
    ...(slot ? { deleteOwnerSlot: slot, deleteOwnerTask: durableState.ownedClones[slot].taskId } : {}) });
  try {
    const upid = await pve.request("DELETE", `/nodes/${encodeURIComponent(resource.node)}/qemu/${id}`);
    return acceptSubmission(pending, upid);
  } catch (error) {
    pending.state = "manual-reconciliation";
    pending.outcome = "ambiguous";
    pending.updatedAt = new Date().toISOString();
    pending.recoveryNote = "Deletion submission did not return a reliable task ID. Verify whether the VM still exists before retrying.";
    persistTasks();
    audit("vm.delete.submission_uncertain", { vmid: id, taskId: pending.id, error: clean(error) });
    error.deleteTask = pending;
    throw error;
  }
}
async function deleteVm(raw, b) {
  mutation();
  if (Object.keys(b).some((key) => key !== "confirmation"))
    throw err(400, "Deletion accepts only the confirmation field");
  const id = Number(raw);
  confirm(b.confirmation, `DELETE VM ${id}`);
  const [entry] = await deletionInventory([id]);
  return dispatchDelete(entry);
}
async function bulkDelete(b) {
  mutation();
  if (Object.keys(b).some((key) => !["vmids", "confirmation"].includes(key)))
    throw err(400, "Bulk deletion accepts only vmids and confirmation");
  if (!Array.isArray(b.vmids)) throw err(400, "vmids must be an array");
  const entries = await deletionInventory(b.vmids);
  const canonical = entries.map((entry) => entry.id).sort((a, z) => a - z);
  confirm(b.confirmation, `DELETE VMS ${canonical.join(",")}`);
  const accepted = [], uncertain = [], skipped = [];
  for (const entry of entries) {
    try {
      accepted.push(await dispatchDelete(entry));
    } catch (error) {
      if (error.deleteTask) uncertain.push({ vmid: entry.id, task: taskView(error.deleteTask), error: "Submission outcome is uncertain; reconcile before retrying." });
      else skipped.push({ vmid: entry.id, error: "Deletion was not submitted. Refresh the VM and check its eligibility." });
    }
  }
  return { accepted, uncertain, skipped, requested: canonical };
}
function libraryEntryView(entry, observed = null) {
  const available = Boolean(observed);
  return {
    id: entry.id, kind: entry.kind, name: entry.name, version: entry.version,
    source: { type: "proxmox-template", vmid: entry.source.vmid, registeredNode: entry.source.node,
      registeredName: entry.source.name, lifecycle: "external-source-retained" },
    defaults: { ...entry.defaults }, createdAt: entry.createdAt, updatedAt: entry.updatedAt,
    validatedAt: new Date().toISOString(),
    validation: { state: available ? "available" : "missing", ...(available ? {
      observedNode: observed.node, observedName: observed.name || `Template ${observed.vmid}`,
      changedSinceRegistration: observed.node !== entry.source.node || (observed.name || `Template ${observed.vmid}`) !== entry.source.name,
    } : { detail: "The allowlisted Proxmox template was not found. The catalog entry was retained." }) },
    storage: { state: "catalog-metadata-only", detail: "LabOps stores this catalog record; Proxmox retains the source template and disks." },
    family: libraryFamily(entry), changelog: entry.changelog || null, previousEntryId: entry.previousEntryId || null,
    madeFromVmid: entry.madeFrom?.vmid ?? null, history: libraryHistory(entry),
  };
}
/* ---------- Library lifecycle: edit, remove, and new versions ----------
   Entries are LabOps's catalog records. Editing changes only that record; removing it forgets the
   record and never touches the Proxmox template or its disks. A new version is made from a stopped
   VM: Proxmox makes a full copy into the template ID range, converts the copy to a template, and
   LabOps records it as the next version of the same entry family with its changelog. */
const LIBRARY_CHANGELOG_MAX = 1000;
function validChangelog(value) {
  return typeof value === "string" && value.length <= LIBRARY_CHANGELOG_MAX && !/[\0]/.test(value);
}
const libraryFamily = (entry) => entry.family || entry.id;
function libraryHistory(entry) {
  return durableState.library.filter((item) => libraryFamily(item) === libraryFamily(entry))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((item) => ({ id: item.id, version: item.version, name: item.name, createdAt: item.createdAt, changelog: item.changelog || null,
      sourceVmid: item.source.vmid, current: item.id === entry.id, madeFromVmid: item.madeFrom?.vmid ?? null }));
}
function libraryEntryOf(id) {
  const entry = durableState.library.find((item) => item.id === id);
  if (!entry) throw err(404, "Library entry not found");
  return entry;
}
function normalizedDefaults(defaults) {
  if (!defaults || typeof defaults !== "object" || Object.keys(defaults).some((key) => !["node", "storage", "cores", "memory", "full"].includes(key)))
    throw err(400, "Resource defaults are invalid");
  const normalized = { node: node(defaults.node), storage: store(defaults.storage),
    cores: bounded(defaults.cores, "Cores", 1, 64), memory: bounded(defaults.memory, "Memory", 512, 262144), full: defaults.full };
  if (typeof normalized.full !== "boolean") throw err(400, "full must be a boolean");
  return normalized;
}
async function updateLibraryEntry(id, b) {
  const entry = libraryEntryOf(id);
  if (!b || typeof b !== "object" || Object.keys(b).some((key) => !["name", "version", "defaults", "changelog", "confirmation"].includes(key)))
    throw err(400, "An entry update accepts name, version, defaults, changelog and confirmation");
  confirm(b.confirmation, `UPDATE ${entry.name}@${entry.version}`);
  const name = b.name === undefined ? entry.name : b.name, version = b.version === undefined ? entry.version : b.version;
  if (!safeCatalogText(name, 80) || !safeCatalogText(version, 40)) throw err(400, "Library name and version are required and cannot contain line breaks");
  if (b.changelog !== undefined && !validChangelog(b.changelog)) throw err(400, `The changelog is limited to ${LIBRARY_CHANGELOG_MAX} characters`);
  if (durableState.library.some((item) => item.id !== entry.id && item.name.toLowerCase() === name.toLowerCase() && item.version.toLowerCase() === version.toLowerCase()))
    throw err(409, "That library name and version already exists");
  const defaults = b.defaults === undefined ? entry.defaults : normalizedDefaults(b.defaults);
  Object.assign(entry, { name, version, defaults, updatedAt: new Date().toISOString() });
  if (b.changelog !== undefined) {
    if (b.changelog.trim()) entry.changelog = b.changelog.trim();
    else delete entry.changelog;
  }
  persistState();
  audit("library.entry_updated", { libraryEntryId: entry.id });
  return libraryEntryView(entry, await findVm(entry.source.vmid, true));
}
function removeLibraryEntry(id, b) {
  const entry = libraryEntryOf(id);
  if (!b || typeof b !== "object" || Object.keys(b).some((key) => key !== "confirmation")) throw err(400, "Removing an entry accepts only its confirmation");
  confirm(b.confirmation, `REMOVE ${entry.name}@${entry.version}`);
  if (durableState.instances.some((instance) => instance.libraryEntryId === entry.id && instance.state === "deploying"))
    throw err(409, "An instance is still deploying from this entry; wait for it to finish");
  if ([...tasks.values()].some((t) => t.templateVersion?.entryId === entry.id && ["submitting", "running"].includes(t.state)))
    throw err(409, "A new version of this entry is still being made");
  durableState.library = durableState.library.filter((item) => item.id !== entry.id);
  persistState();
  audit("library.entry_removed", { libraryEntryId: entry.id, templateVmid: entry.source.vmid });
  return { removed: entry.id, templateRetained: { vmid: entry.source.vmid, node: entry.source.node } };
}
async function saveLibraryVersion(id, b) {
  mutation();
  const entry = libraryEntryOf(id);
  const keys = ["sourceVmid", "templateVmid", "version", "changelog", "confirmation"];
  if (!b || typeof b !== "object" || Object.keys(b).some((key) => !keys.includes(key))) throw err(400, `A new version accepts ${keys.join(", ")}`);
  const sourceId = Number(b.sourceVmid), templateId = vmid(b.templateVmid, true);
  if (!Number.isInteger(sourceId) || !(allowed(sourceId, VM_IDS) || allowed(sourceId, TEMPLATE_IDS))) throw err(400, "Choose a VM LabOps can see");
  if (!safeCatalogText(b.version, 40)) throw err(400, "A version is required and cannot contain line breaks");
  const changelog = b.changelog === undefined ? "" : b.changelog;
  if (!validChangelog(changelog) || !changelog.trim()) throw err(400, `Say what changed in this version (up to ${LIBRARY_CHANGELOG_MAX} characters)`);
  if (durableState.library.some((item) => item.name.toLowerCase() === entry.name.toLowerCase() && item.version.toLowerCase() === b.version.toLowerCase()))
    throw err(409, `${entry.name}@${b.version} already exists`);
  confirm(b.confirmation, `SAVE ${sourceId} AS ${entry.name}@${b.version}`);
  const resources = DEMO ? [...client.vms, ...client.templates, ...client.builds] : await client.request("GET", "/cluster/resources?type=vm");
  const source = resources.find((x) => x.vmid === sourceId && (DEMO || x.type === "qemu") && !x.template && NODES.has(x.node));
  if (!source) throw err(404, "That VM isn't in the allowlisted inventory");
  if (source.status !== "stopped") throw err(409, "Shut the VM down first so the new version is a clean copy");
  if (resources.some((x) => x.vmid === templateId)) throw err(409, `ID ${templateId} is already in use`);
  if ([...tasks.values()].some((t) => [t.vmid, t.targetVmid].some((v) => v === sourceId || v === templateId) && ["submitting", "running", "manual-reconciliation"].includes(t.state)))
    throw err(409, "Another job is active or needs checking on one of these VMs");
  const templateName = `${entry.name}-${b.version}`.replace(/[^A-Za-z0-9.-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 63) || `template-${templateId}`;
  const plan = { phase: "cloning", entryId: entry.id, family: libraryFamily(entry), name: entry.name, version: b.version, changelog: changelog.trim(),
    sourceVmid: sourceId, templateVmid: templateId, node: source.node, templateName };
  audit("library.version_requested", { libraryEntryId: entry.id, sourceVmid: sourceId, templateVmid: templateId });
  if (DEMO)
    return demoTask({ node: source.node, operation: "template-version", vmid: sourceId, targetVmid: templateId, templateVersion: plan }, () => {
      client.templates.push({ vmid: templateId, node: source.node, name: templateName, status: "stopped", template: 1, maxcpu: source.maxcpu, maxmem: source.maxmem });
      const made = recordLibraryVersion(plan, { node: source.node, name: templateName });
      plan.phase = "registered";
      plan.newEntryId = made.id;
    });
  const upid = await client.request("POST", `/nodes/${encodeURIComponent(source.node)}/qemu/${sourceId}/clone`,
    { newid: templateId, name: templateName, target: source.node, full: 1, storage: entry.defaults.storage });
  return register({ upid, node: source.node, operation: "template-version", vmid: sourceId, targetVmid: templateId, templateVersion: plan,
    deadline: Date.now() + Math.max(TASK_TIMEOUT_MS, 3 * 3600 * 1000) });
}
function recordLibraryVersion(plan, observed) {
  const previous = durableState.library.find((item) => item.id === plan.entryId);
  const base = previous || durableState.library.find((item) => libraryFamily(item) === plan.family);
  const now = new Date().toISOString(), entry = {
    id: crypto.randomUUID(), kind: "proxmox-template", name: plan.name, version: plan.version,
    source: { vmid: plan.templateVmid, node: observed.node, name: observed.name || `Template ${plan.templateVmid}` },
    defaults: base ? { ...base.defaults } : { node: observed.node, storage: [...STORES][0], cores: 2, memory: 4096, full: true },
    createdAt: now, updatedAt: now, validatedAt: now,
    family: plan.family, previousEntryId: plan.entryId, changelog: plan.changelog, madeFrom: { vmid: plan.sourceVmid },
  };
  durableState.library.push(entry);
  if (previous && !previous.family) previous.family = plan.family;
  persistState();
  audit("library.version_registered", { libraryEntryId: entry.id, previousEntryId: plan.entryId, templateVmid: plan.templateVmid });
  return entry;
}
/* Called from task polling after each Proxmox step of a new version succeeds. Returns true while
   there is another step to wait for. */
async function advanceTemplateVersion(t) {
  const plan = t.templateVersion;
  if (plan.phase === "cloning") {
    plan.phase = "convert-submitting";
    t.updatedAt = new Date().toISOString();
    persistTasks();
    let upid;
    try { upid = await client.request("POST", `/nodes/${encodeURIComponent(plan.node)}/qemu/${plan.templateVmid}/template`); }
    catch (error) {
      t.state = error.upstreamStatus >= 400 && error.upstreamStatus < 500 ? "complete" : "manual-reconciliation";
      t.outcome = t.state === "complete" ? "failed" : "ambiguous";
      t.error = `The copy was made as VM ${plan.templateVmid}, but Proxmox didn't make it a template. Check it in Proxmox; LabOps didn't add a version.`;
      t.updatedAt = new Date().toISOString();
      persistTasks();
      return true;
    }
    t.upid = String(upid);
    plan.phase = "converting";
    t.updatedAt = new Date().toISOString();
    persistTasks();
    return true;
  }
  if (plan.phase === "converting") {
    const observed = await findVm(plan.templateVmid, true).catch(() => null);
    const entry = recordLibraryVersion(plan, observed || { node: plan.node, name: plan.templateName });
    plan.phase = "registered";
    plan.newEntryId = entry.id;
    t.libraryEntryId = entry.id;
    t.updatedAt = new Date().toISOString();
    persistTasks();
  }
  return false;
}
/* ---------- Library media: download installer ISOs and disk images into Proxmox storage ----------
   Proxmox fetches the file itself (download-url) and verifies the checksum LabOps passes. LabOps
   only looks up the version, the exact URL and the checksum, or, for a source that publishes none,
   fingerprints the file once and remembers that fingerprint for the next download of the same URL.
   Every download is a durable task in Activity. */
const media = require("./media.js");
const MEDIA_TASK_MS = 6 * 3600 * 1000;
function mediaFetcher() {
  // Tests answer lookups from a fixture file instead of the internet. Never read outside tests.
  if (!TEST || !env.LABOPS_TEST_MEDIA_FIXTURES) return undefined;
  const fixtures = JSON.parse(fs.readFileSync(env.LABOPS_TEST_MEDIA_FIXTURES, "utf8"));
  return async (url, { method = "GET", onData } = {}) => {
    const row = fixtures[url];
    if (!row) return { status: 404, headers: {}, body: "" };
    const body = Buffer.from(row.body || "", "utf8");
    if (onData && method !== "HEAD" && (row.status || 200) === 200) { onData(body); return { status: 200, headers: row.headers || {}, body: "", bytes: body.length }; }
    return { status: row.status || 200, headers: row.headers || {}, body: method === "HEAD" ? "" : body.toString("utf8") };
  };
}
const mediaTrustKey = (url) => sha256(`media-trust:${url}`);
function mediaTrust(url) {
  return durableState.mediaTrust?.[mediaTrustKey(url)] || null;
}
function validMediaTrust(value) {
  // Runs while durable state loads, before the shared helpers further down are defined.
  const plainObject = (item) => Boolean(item && typeof item === "object" && !Array.isArray(item));
  return value === undefined || plainObject(value) && Object.entries(value).every(([key, row]) => /^[a-f0-9]{64}$/.test(key) &&
    plainObject(row) && typeof row.url === "string" && row.url.startsWith("https://") && /^[a-f0-9]{64}$/.test(row.sha256 || "") &&
    Number.isInteger(row.bytes) && row.bytes > 0 && validTime(row.recordedAt) && typeof row.entryId === "string");
}
let pveFeatureCache = null;
async function pveFeatures() {
  if (DEMO) return { version: "9.0 (synthetic)", importContent: true, ova: true, diskImport: true };
  if (pveFeatureCache && pveFeatureCache.client === client && Date.now() - pveFeatureCache.at < 300000) return pveFeatureCache.value;
  const pve = client, raw = await pve.request("GET", "/version").catch(() => null);
  const [major, minor] = String(raw?.version || "").split(".").map((part) => Number.parseInt(part, 10) || 0);
  const atLeast = (a, b) => major > a || major === a && minor >= b;
  // 8.3 imports OVAs from storage with "import" content; 8.4 also downloads disk images into it.
  const value = { version: raw?.version || null, importContent: atLeast(8, 4), ova: atLeast(8, 3), diskImport: atLeast(8, 4) };
  if (pve === client && raw) pveFeatureCache = { client: pve, at: Date.now(), value };
  return value;
}
async function mediaTargets() {
  const { storages, images } = await storage();
  const targets = storages.filter((s) => s.status === "available").map((s) => ({
    node: s.node, storage: s.storage, content: ["iso", "import"].filter((kind) => s.content.split(",").includes(kind)), avail: s.avail,
  })).filter((t) => t.content.length);
  return { targets, images };
}
function mediaPermissionError(permissions) {
  const help = { "Datastore.AllocateTemplate": "Datastore.AllocateTemplate on the storage", "Sys.AccessNetwork": "Sys.AccessNetwork on the node (or Sys.Audit with Sys.Modify on /)" };
  return media.mediaError(`LabOps's Proxmox token can't add media yet. It needs ${permissions.missing.map((p) => help[p] || p).join(" and ")}. Open Settings → Management and choose Repair LabOps token permissions.`, 403);
}
function mediaTaskError(exitstatus) {
  const text = String(exitstatus || "").slice(0, 300);
  if (/checksum mismatch/i.test(text)) return "The downloaded file didn't match its checksum, so Proxmox discarded it. If the publisher replaced the file, add it again; for a trust-on-first-use entry choose Fingerprint again.";
  if (/refusing to override|already exists/i.test(text)) return "A file with this name is already on that storage.";
  if (/permission|not allowed|403/i.test(text)) return "Proxmox refused the download: the LabOps token is missing a permission. Open Settings → Management.";
  if (/no space|disk full|quota/i.test(text)) return "The storage ran out of space during the download.";
  return `Proxmox couldn't finish the download: ${clean({ message: text }) || "unknown error"}`;
}
async function mediaCatalog() {
  const [permissions, features, { targets, images }] = await Promise.all([
    mediaPermissions().catch(() => ({ state: "unknown", missing: [] })),
    pveFeatures(),
    mediaTargets().catch(() => ({ targets: [], images: [] })),
  ]);
  return {
    entries: media.CATALOG.map((entry) => ({ ...media.catalogView(entry),
      trusted: Object.values(durableState.mediaTrust || {}).filter((row) => row.entryId === entry.id)
        .sort((a, b) => b.recordedAt.localeCompare(a.recordedAt)).slice(0, 1).map((row) => ({ sha256: row.sha256, recordedAt: row.recordedAt, bytes: row.bytes }))[0] || null })),
    custom: { algorithms: Object.keys(media.ALGORITHMS), compression: media.ISO_COMPRESSION, importExtensions: media.IMPORT_EXTENSIONS, httpsOnly: true },
    targets, features, permissions,
    onStorage: images.filter((image) => ["iso", "import"].includes(image.content)).length,
  };
}
function demoMediaFilename(entry) {
  return entry.id === "kali-installer" ? "kali-linux-2026.3-installer-amd64.iso" : `${entry.id}.iso`;
}
async function submitMediaDownload(t) {
  const m = t.media;
  t.media.phase = "submitting";
  t.updatedAt = new Date().toISOString();
  persistTasks();
  const fields = { url: m.url, filename: m.filename, content: m.content, checksum: m.checksum.value, "checksum-algorithm": m.checksum.algorithm,
    ...(m.compression ? { compression: m.compression } : {}) };
  let upid;
  try {
    upid = await client.request("POST", `/nodes/${encodeURIComponent(t.node)}/storage/${encodeURIComponent(m.storage)}/download-url`, fields);
  } catch (error) {
    if (error.upstreamStatus === 403) throw mediaPermissionError({ missing: ["Datastore.AllocateTemplate", "Sys.AccessNetwork"] });
    if (error.upstreamStatus >= 400 && error.upstreamStatus < 500) throw media.mediaError(`Proxmox refused the download: ${clean(error).replace(/^Proxmox request failed \(\d+\): /, "")}`, 400);
    throw error;
  }
  t.media.phase = "downloading";
  return upid;
}
async function fingerprintThenDownload(t, hosts) {
  try {
    t.progress = { source: "labops-fingerprint", status: "available", lines: [`Fingerprinting ${t.media.filename} before Proxmox downloads it (this source publishes no checksum).`] };
    persistTasks();
    const print = await media.fingerprint(t.media.url, { hosts, fetcher: mediaFetcher(), onProgress: (bytes) => {
      t.progress.lines.push(`Fingerprinted ${(bytes / 1024 ** 3).toFixed(1)} GB`);
      t.progress.lines = t.progress.lines.slice(-40);
      t.updatedAt = new Date().toISOString();
    } });
    durableState.mediaTrust = { ...(durableState.mediaTrust || {}), [mediaTrustKey(t.media.url)]: {
      entryId: t.media.entryId || "custom", url: t.media.url, sha256: print.sha256, bytes: print.bytes, recordedAt: new Date().toISOString() } };
    persistState();
    t.media.checksum = { algorithm: "sha256", value: print.sha256, source: "trust-on-first-use" };
    t.progress.lines.push(`Recorded SHA-256 ${print.sha256} (${print.bytes} bytes). Proxmox will verify the download against it.`);
    audit("media.fingerprint.recorded", { taskId: t.id, entryId: t.media.entryId, sha256: print.sha256, bytes: print.bytes });
  } catch (error) {
    t.state = "complete"; t.outcome = "failed"; t.updatedAt = new Date().toISOString();
    t.error = error.publicMessage || "LabOps couldn't fingerprint the file. Nothing was sent to Proxmox.";
    t.progress.lines.push(t.error);
    persistTasks();
    return;
  }
  try {
    acceptSubmission(t, await submitMediaDownload(t));
  } catch (error) {
    const definite = Boolean(error.publicMessage);
    t.state = definite ? "complete" : "manual-reconciliation";
    t.outcome = definite ? "failed" : "ambiguous";
    t.error = definite ? error.publicMessage : null;
    t.recoveryNote = definite ? null : "LabOps lost contact with Proxmox while starting the download. Check the storage and Proxmox's task list before trying again.";
    t.updatedAt = new Date().toISOString();
    persistTasks();
  }
}
async function startMediaDownload(b) {
  mutation();
  if (!b || typeof b !== "object" || Object.keys(b).some((key) => !["source", "node", "storage", "acceptEvaluationTerms", "fingerprintAgain", "confirmation"].includes(key)))
    throw err(400, "A media download accepts source, node, storage, acceptEvaluationTerms, fingerprintAgain and confirmation");
  const n = node(b.node), s = store(b.storage);
  let entry = null, custom = null;
  if (b.source && typeof b.source === "object" && b.source.catalog !== undefined) {
    if (Object.keys(b.source).length !== 1) throw err(400, "A catalog download names only the catalog entry");
    entry = media.catalogEntry(b.source.catalog);
    if (!entry) throw err(404, "That catalog entry doesn't exist");
    if (entry.evaluation && b.acceptEvaluationTerms !== true)
      throw err(400, `Accept Microsoft's evaluation terms for ${entry.name} first. Evaluation media expires ${entry.evaluation.days} days after installation.`);
  } else custom = media.validateCustom(b.source);
  if (b.fingerprintAgain !== undefined && typeof b.fingerprintAgain !== "boolean") throw err(400, "fingerprintAgain must be true or false");
  const label = entry ? entry.id : custom.filename;
  confirm(b.confirmation, `ADD MEDIA ${label} TO ${s}`);
  const content = entry ? entry.content : custom.content;
  const [permissions, features, { targets, images }] = await Promise.all([mediaPermissions(), pveFeatures(), mediaTargets()]);
  if (permissions.state === "missing") throw mediaPermissionError(permissions);
  const target = targets.find((row) => row.node === n && row.storage === s);
  if (!target || !target.content.includes(content))
    throw err(409, content === "iso" ? `Storage ${s} on ${n} doesn't hold ISO images. Choose another, or add "ISO image" to its content in Proxmox.`
      : `Storage ${s} on ${n} doesn't hold disk images for import. Add "Import" to its content in Proxmox (Datacenter → Storage).`);
  if (content === "import" && !features.importContent) throw err(409, `Downloading disk images needs Proxmox 8.4 or later (this server reports ${features.version || "an unknown version"}).`);
  audit("media.download.requested", { node: n, storage: s, entryId: entry?.id || null, custom: Boolean(custom) });
  if (DEMO) {
    const filename = entry ? demoMediaFilename(entry) : custom.filename;
    const volid = `${s}:${content}/${filename}`;
    if (images.some((image) => image.volid === volid)) throw err(409, `${filename} is already on ${s}`);
    return demoTask({ node: n, operation: "media-download", media: { entryId: entry?.id || null, name: entry?.name || filename, filename, storage: s, content, checksumSource: entry ? media.catalogView(entry).checksum : "pasted" }, deadline: Date.now() + MEDIA_TASK_MS },
      () => client.images.push({ node: n, storage: s, volid, content, size: entry?.id === "virtio-win" ? 876609536 : 4294967296 }));
  }
  let resolved;
  try { resolved = entry ? await media.resolveEntry(entry, { fetcher: mediaFetcher() }) : custom; }
  catch (error) { throw error.publicMessage ? error : media.mediaError(`LabOps couldn't look up ${entry?.name || "the file"}`); }
  const volid = `${s}:${content}/${resolved.filename}`;
  if (images.some((image) => image.node === n && image.volid === volid)) throw err(409, `${resolved.filename} is already on ${s}. Remove it in Proxmox first if you want to download it again.`);
  if ([...tasks.values()].some((t) => t.operation === "media-download" && t.node === n && t.media?.storage === s && t.media?.filename === resolved.filename && ["submitting", "running"].includes(t.state)))
    throw err(409, `${resolved.filename} is already downloading to ${s}`);
  const base = { node: n, operation: "media-download", deadline: Date.now() + MEDIA_TASK_MS,
    media: { entryId: entry?.id || null, name: entry?.name || resolved.filename, version: resolved.version || null, url: resolved.url, filename: resolved.filename,
      storage: s, content, compression: resolved.compression || null, checksum: resolved.checksum, checksumSource: resolved.checksum?.source || "trust-on-first-use", phase: "resolved" } };
  if (!resolved.checksum) {
    const trusted = b.fingerprintAgain ? null : mediaTrust(resolved.url);
    if (trusted) base.media.checksum = { algorithm: "sha256", value: trusted.sha256, source: "trusted" };
  }
  if (base.media.checksum) {
    base.media.checksumSource = base.media.checksum.source;
    const t = beginSubmission(base);
    try { return acceptSubmission(t, await submitMediaDownload(t)); }
    catch (error) {
      if (!error.publicMessage) {
        t.state = "manual-reconciliation"; t.outcome = "ambiguous"; t.updatedAt = new Date().toISOString();
        t.recoveryNote = "LabOps lost contact with Proxmox while starting the download. Check the storage and Proxmox's task list before trying again.";
        persistTasks();
        throw error;
      }
      tasks.delete(t.id); persistTasks();
      throw error;
    }
  }
  base.media.phase = "fingerprinting";
  base.media.checksumSource = "trust-on-first-use";
  const t = beginSubmission(base);
  const hosts = entry?.resolve.version.hosts || null;
  fingerprintThenDownload(t, entry?.id === "virtio-win" ? ["fedorapeople.org"] : hosts);
  return taskView(t);
}
/* Which machines attach a given installer or helper disk. Every QEMU machine on the allowed nodes is read,
   not only the ones LabOps manages, because Proxmox would happily delete a disk another machine boots from. */
const MEDIA_VOLUME = /^([A-Za-z0-9._-]+):(iso|import|vztmpl)\/([A-Za-z0-9][A-Za-z0-9._+() -]{0,180})$/;
const DISK_SLOT = /^(ide|sata|scsi|virtio)\d+$/;
async function mediaUsage() {
  const usage = {}, unreadable = [];
  const add = (volid, row) => { (usage[volid] ||= []).push(row); };
  if (DEMO) {
    for (const [list, template] of [[client.vms, false], [client.templates, true], [client.builds, false]])
      for (const vm of list) for (const volid of vm.isos || []) add(volid, { vmid: vm.vmid, name: vm.name, node: vm.node, template: template || Boolean(vm.template) });
    return { usage, unreadable };
  }
  const resources = (await client.request("GET", "/cluster/resources?type=vm")).filter((r) => r.type === "qemu" && NODES.has(r.node));
  await Promise.all(resources.map(async (r) => {
    const config = await client.request("GET", `/nodes/${encodeURIComponent(r.node)}/qemu/${r.vmid}/config`).catch(() => null);
    if (!recordMap(config)) return unreadable.push(r.vmid);
    for (const [key, value] of Object.entries(config))
      if (DISK_SLOT.test(key) && typeof value === "string") add(value.split(",")[0], { vmid: r.vmid, name: r.name || `VM ${r.vmid}`, node: r.node, template: Boolean(r.template) });
  }));
  return { usage, unreadable };
}
async function deleteMedia(b, username) {
  mutation();
  if (!b || typeof b !== "object" || Object.keys(b).some((key) => !["node", "volid", "confirmation"].includes(key)))
    throw err(400, "Deleting media takes node, volid and confirmation");
  const n = node(b.node), match = typeof b.volid === "string" ? MEDIA_VOLUME.exec(b.volid) : null;
  if (!match || match[2] === "vztmpl") throw err(400, "Choose an installer ISO or a disk image from storage");
  const [, storageName, content, file] = match;
  store(storageName);
  confirm(b.confirmation, `DELETE MEDIA ${b.volid}`);
  const { images } = await storage();
  if (!images.some((image) => image.node === n && image.volid === b.volid && !image.unavailable)) throw err(404, "That file isn't on this storage any more. Refresh the Library.");
  if ([...tasks.values()].some((t) => ["submitting", "running"].includes(t.state) && JSON.stringify(taskRecord(t)).includes(b.volid)))
    throw err(409, `${file} is being used by a task that's still running. Wait for it to finish.`);
  const { usage, unreadable } = await mediaUsage();
  if (unreadable.length) throw err(409, `LabOps couldn't read machine ${unreadable[0]}'s configuration, so it can't tell whether ${file} is in use. Nothing was deleted.`);
  const users = usage[b.volid] || [];
  if (users.length) throw err(409, `${file} is in use by ${users.map((u) => u.name).join(", ")}. Detach it there first. Nothing was deleted.`);
  audit("media.delete.requested", { node: n, volid: b.volid, username });
  const detail = { entryId: null, name: file, filename: file, storage: storageName, content };
  if (DEMO) return demoTask({ node: n, operation: "media-delete", media: detail }, () => { client.images = client.images.filter((image) => !(image.node === n && image.volid === b.volid)); });
  const t = beginSubmission({ node: n, operation: "media-delete", media: detail });
  try {
    const upid = await client.request("DELETE", `/nodes/${encodeURIComponent(n)}/storage/${encodeURIComponent(storageName)}/content/${encodeURIComponent(b.volid)}`);
    return acceptSubmission(t, upid);
  } catch (error) {
    if (error.upstreamStatus >= 400 && error.upstreamStatus < 500) {
      tasks.delete(t.id); persistTasks();
      if (error.upstreamStatus === 403) throw media.mediaError("LabOps's Proxmox token isn't allowed to delete files from this storage. It needs Datastore.AllocateTemplate. Open Settings → Management and choose Repair LabOps token permissions.", 403);
      throw media.mediaError(`Proxmox refused to delete it: ${clean(error).replace(/^Proxmox request failed \(\d+\): /, "")}`, 400);
    }
    t.state = "manual-reconciliation"; t.outcome = "ambiguous"; t.updatedAt = new Date().toISOString();
    t.recoveryNote = "LabOps lost contact with Proxmox while deleting the file. Check the storage before trying again.";
    persistTasks();
    throw error;
  }
}
/* What the Library's media actions can do with the current token. Cached briefly because the Library
   page is refreshed often; a repair clears it. */
let mediaPermissionCache = null;
async function mediaPermissions(fresh = false) {
  if (DEMO) return { state: "granted", missing: [], networkVia: "sys-access-network" };
  if (!activeConnection) return { state: "unknown", missing: [], reason: "not-connected" };
  if (!fresh && mediaPermissionCache && mediaPermissionCache.client === client && Date.now() - mediaPermissionCache.at < 60000) return mediaPermissionCache.value;
  const pve = client, storagePaths = [...STORES].map(name => "/storage/" + name), nodePaths = [...NODES].map(name => "/nodes/" + name);
  const grants = new Map();
  await Promise.all([...storagePaths, ...nodePaths, "/"].map(async path => grants.set(path, await effectiveGrants(pve, path))));
  const result = mediaPermissionState(grants, storagePaths, nodePaths);
  const value = { state: result.missing.length ? "missing" : result.unknown ? "unknown" : "granted", missing: result.missing,
    networkVia: result.networkVia, fallback: { privileges: MEDIA_NETWORK_FALLBACK, path: "/" } };
  if (pve === client) mediaPermissionCache = { client: pve, at: Date.now(), value };
  return value;
}
async function listLibrary() {
  const entries = await Promise.all(durableState.library.map(async entry =>
    libraryEntryView(entry, await findVm(entry.source.vmid, true))));
  const instances = durableState.instances.slice().reverse().map(instance => ({ ...instance }));
  return { entries, instances, mediaUploadAvailable: false, mediaPermissions: await mediaPermissions().catch(() => ({ state: "unknown", missing: [] })),
    sourcePolicy: "Registered templates remain on their existing allowlisted Proxmox node/storage. LabOps never deletes them automatically." };
}
async function registerLibraryTemplate(b) {
  if (!b || Object.keys(b).some(key => !["templateVmid", "name", "version", "defaults", "confirmation"].includes(key)))
    throw err(400, "Template registration accepts only catalog metadata, resource defaults, and confirmation");
  const sourceId = vmid(b.templateVmid, true);
  confirm(b.confirmation, `REGISTER TEMPLATE ${sourceId}`);
  if (!safeCatalogText(b.name, 80) || !safeCatalogText(b.version, 40))
    throw err(400, "Library name and version are required and cannot contain line breaks");
  const defaults = b.defaults;
  if (!defaults || Object.keys(defaults).some(key => !["node", "storage", "cores", "memory", "full"].includes(key)))
    throw err(400, "Resource defaults are invalid");
  const normalized = { node: node(defaults.node), storage: store(defaults.storage),
    cores: bounded(defaults.cores, "Cores", 1, 64), memory: bounded(defaults.memory, "Memory", 512, 262144),
    full: defaults.full };
  if (typeof normalized.full !== "boolean") throw err(400, "full must be a boolean");
  const source = await findVm(sourceId, true);
  if (!source) throw err(404, "Template was not found in the current allowlisted Proxmox inventory");
  if (durableState.library.some(entry => entry.name.toLowerCase() === b.name.toLowerCase() && entry.version.toLowerCase() === b.version.toLowerCase()))
    throw err(409, "That library name and version already exists");
  const now = new Date().toISOString(), entry = {
    id: crypto.randomUUID(), kind: "proxmox-template", name: b.name, version: b.version,
    source: { vmid: sourceId, node: source.node, name: source.name || `Template ${sourceId}` },
    defaults: normalized, createdAt: now, updatedAt: now, validatedAt: now,
  };
  durableState.library.push(entry);
  persistState();
  audit("library.template_registered", { libraryEntryId: entry.id, templateVmid: sourceId });
  return libraryEntryView(entry, source);
}
async function deployLibraryEntry(entryId, b) {
  mutation();
  if (!b || Object.keys(b).some(key => !["targetVmid", "name", "confirmation", "inheritCredential"].includes(key)))
    throw err(400, "Library deployment accepts a target VM ID, name, sign-in choice, and confirmation");
  const entry = durableState.library.find(item => item.id === entryId);
  if (!entry) throw err(404, "Library entry not found");
  const target = vmid(b.targetVmid), name = safeName(b.name, "VM name");
  confirm(b.confirmation, `DEPLOY ${entry.name}@${entry.version} TO ${target}`);
  const source = await findVm(entry.source.vmid, true);
  if (!source) throw err(409, "Registered source template is no longer available; the catalog entry was retained");
  checkCredentialInheritance(entry.source.vmid, b.inheritCredential);
  const now = new Date().toISOString(), instance = {
    id: crypto.randomUUID(), libraryEntryId: entry.id, taskId: null, vmid: target, name,
    state: "deploying", createdAt: now, updatedAt: now,
  };
  durableState.instances.push(instance);
  persistState();
  try {
    const task = await clone(entry.source.vmid, {
      targetVmid: target, name, ...entry.defaults, inheritCredential: b.inheritCredential,
      confirmation: `CLONE ${entry.source.vmid} TO ${target}`,
    }, { libraryEntryId: entry.id, instanceId: instance.id });
    audit("library.instance_deploy_requested", { libraryEntryId: entry.id, instanceId: instance.id, targetVmid: target, taskId: task.id });
    return { entry: libraryEntryView(entry, source), instance: { ...instance }, task };
  } catch (error) {
    if (!instance.taskId) {
      // Validation failed before a clone submission was recorded.
      instance.state = "failed";
      instance.updatedAt = new Date().toISOString();
      persistState();
    }
    throw error;
  }
}
function checkCredentialInheritance(source, inherit) {
  if (inherit !== undefined && typeof inherit !== "boolean") throw err(400, "inheritCredential must be a boolean");
  if (inherit && !guestCredentialState.records[credentialBinding("template", source)])
    throw err(409, "Save a guest sign-in on this template before choosing to reuse it");
  return inherit === true;
}
async function clone(raw, b, linkage = {}) {
  mutation();
  let source = vmid(raw, true),
    target = vmid(b.targetVmid);
  confirm(b.confirmation, `CLONE ${source} TO ${target}`);
  let name = safeName(b.name, "VM name"),
    targetNode = node(b.node),
    targetStore = store(b.storage),
    cores = bounded(b.cores, "Cores", 1, 64),
    memory = bounded(b.memory, "Memory", 512, 262144);
  if (typeof b.full !== "boolean") throw err(400, "full must be a boolean");
  const inheritCredential = checkCredentialInheritance(source, b.inheritCredential);
  const pve = client;
  let template = await findVm(source, true);
  if (!template) throw err(404, "Template not found in the allowed inventory");
  if ([...tasks.values()].some((task) => task.operation === "clone" &&
      task.targetVmid === target && task.state === "manual-reconciliation"))
    throw err(409, "Target VM ID has an unresolved clone task; reconcile it before retrying");
  if (await findVm(target)) throw err(409, "Target VM ID already exists");
  audit("vm.clone.requested", {
    source,
    target,
    node: targetNode,
    storage: targetStore,
    full: b.full,
    cores,
    memory,
  });
  if (DEMO)
    return demoTask(
      {
        node: targetNode,
        operation: "clone",
        vmid: source,
        targetVmid: target, ...linkage,
      },
      () => {
        client.vms.push({
          demoIdentity: crypto.randomUUID(),
          vmid: target,
          node: targetNode,
          name,
          status: "stopped",
          cpu: 0,
          maxcpu: cores,
          mem: 0,
          maxmem: memory * 1048576,
          template: 0,
        });
        client.snaps.set(target, []);
        if (inheritCredential) inheritGuestCredential(source, target);
      },
    );
  if (pve !== client) throw err(409, "Proxmox connection changed. Refresh and try again");
  // Carry the receipt in the clone request itself so a later occupant cannot be adopted by VM ID.
  const ownerSlot = browserManagedRuntime ? cloneSlot(pve.connection, target) : null;
  const sourceConfig = ownerSlot ? await pve.request("GET", `/nodes/${encodeURIComponent(template.node)}/qemu/${source}/config`) : null;
  if (pve !== client) throw err(409, "Proxmox connection changed. Refresh and try again");
  const pending = beginSubmission({
    ...(ownerSlot ? { cloneOwnerSlot: ownerSlot } : {}),
    node: template.node, operation: "clone", vmid: source, targetVmid: target, ...linkage,
    ...(inheritCredential ? { credentialInheritance: { sourceTemplateId: source, targetVmid: target, phase: "pending" } } : {}),
  });
  try {
    const cloneFields = { newid: target, name, target: targetNode, full: b.full ? 1 : 0 };
    if (b.full) cloneFields.storage = targetStore;
    if (ownerSlot) cloneFields.description = [sourceConfig.description, cloneMarker(pending.id)].filter(Boolean).join("\n\n");
    const upid = await pve.request(
      "POST",
      `/nodes/${encodeURIComponent(template.node)}/qemu/${source}/clone`,
      cloneFields,
    );
    return acceptSubmission(pending, upid, {
      node: targetNode, vmid: target, fields: { cores, memory }, phase: "pending",
    });
  } catch (error) {
    pending.state = "manual-reconciliation";
    pending.outcome = "ambiguous";
    pending.updatedAt = new Date().toISOString();
    pending.recoveryNote = "Clone submission did not return a reliable task ID. Inspect the target VM; the request will not be repeated.";
    persistTasks();
    throw error;
  }
}

async function reconcileAbsentClone(taskId, b, username) {
  const task = tasks.get(taskId);
  if (!task) throw err(404, "Task not found");
  if (task.operation !== "clone" || task.state !== "manual-reconciliation" || !Number.isInteger(task.targetVmid))
    throw err(409, "Only an unresolved clone task can be reconciled as absent");
  if (task.upid)
    throw err(409, "This clone received an upstream task ID and cannot use absent-submission recovery");
  if (!b || Object.keys(b).some((key) => key !== "confirmation"))
    throw err(400, "Reconciliation accepts only the confirmation field");
  const target = task.targetVmid;
  confirm(b.confirmation, `RECONCILE CLONE ${target} ABSENT`);

  let resources, recentTasks;
  try {
    resources = await client.request("GET", "/cluster/resources?type=vm");
    recentTasks = await client.request("GET", "/cluster/tasks");
  } catch (error) {
    audit("task.reconciliation.blocked", { taskId, targetVmid: target, reason: "inventory-or-task-evidence-unavailable", error: clean(error) });
    throw err(409, "Reconciliation evidence is unavailable; the task remains unresolved");
  }
  if (!Array.isArray(resources) || !Array.isArray(recentTasks))
    throw err(409, "Reconciliation evidence is unavailable; the task remains unresolved");
  if (resources.some((item) => Number(item?.vmid) === target))
    throw err(409, "Target VM exists; the task remains unresolved");
  if (recentTasks.some((item) => Number(item?.id) === target && !item?.endtime))
    throw err(409, "An upstream task for the target VM is still in flight");

  for (const allowedNode of NODES) {
    let guests;
    try {
      guests = await client.request("GET", `/nodes/${encodeURIComponent(allowedNode)}/qemu`);
    } catch (error) {
      audit("task.reconciliation.blocked", { taskId, targetVmid: target, node: allowedNode, reason: "config-evidence-unavailable", error: clean(error) });
      throw err(409, "Target configuration evidence is unavailable; the task remains unresolved");
    }
    if (!Array.isArray(guests))
      throw err(409, "Target configuration evidence is unavailable; the task remains unresolved");
    if (guests.some((guest) => Number(guest?.vmid) === target))
      throw err(409, "Target VM configuration exists; the task remains unresolved");

    for (const allowedStore of STORES) {
      let volumes;
      try {
        volumes = await client.request("GET", `/nodes/${encodeURIComponent(allowedNode)}/storage/${encodeURIComponent(allowedStore)}/content?vmid=${target}`);
      } catch (error) {
        if (error.upstreamStatus === 404) continue;
        audit("task.reconciliation.blocked", { taskId, targetVmid: target, node: allowedNode, storage: allowedStore, reason: "volume-evidence-unavailable", error: clean(error) });
        throw err(409, "Target volume evidence is unavailable; the task remains unresolved");
      }
      if (!Array.isArray(volumes))
        throw err(409, "Target volume evidence is unavailable; the task remains unresolved");
      if (volumes.length)
        throw err(409, "Target VM volumes exist; the task remains unresolved");
    }
  }

  const now = new Date().toISOString();
  task.state = "complete";
  task.outcome = "failed";
  task.updatedAt = now;
  task.recoveryNote = "An administrator verified through Proxmox that the rejected clone created no target configuration, volumes, or in-flight task. The original failed task remains in history.";
  task.reconciliation = { kind: "clone-target-absent", verifiedAt: now, verifiedBy: username };
  persistTasks();
  audit("task.reconciled.absent", { taskId, targetVmid: target, verifiedBy: username });
  return taskView(task);
}

async function createImageVm(b) {
  mutation();
  const id = vmid(b.vmid, true),
    vmName = safeName(b.name, "Image VM name"),
    targetNode = node(b.node),
    targetStore = store(b.storage),
    targetBridge = bridge(b.bridge),
    iso = isoVolume(b.iso),
    cores = bounded(b.cores, "Cores", 1, 64),
    memory = bounded(b.memory, "Memory", 512, 262144),
    diskGb = bounded(b.diskGb, "Disk size", 8, 2048),
    preset = ["linux-standard", "windows-virtio"].includes(b.preset) ? b.preset : null,
    osType = preset === "windows-virtio" ? "win11" : preset === "linux-standard" ? "l26" : null,
    driverIso = b.driverIso ? isoVolume(b.driverIso) : null;
  if (!osType) throw err(400, "A supported hardware preset is required");
  if (preset === "windows-virtio" && !driverIso)
    throw err(400, "The Windows VirtIO preset requires a second driver ISO");
  if (preset === "linux-standard" && driverIso)
    throw err(400, "The Linux preset does not accept a second driver ISO");
  if (driverIso === iso) throw err(400, "Installer and driver ISOs must be different volumes");
  confirm(b.confirmation, `CREATE IMAGE VM ${id} USING ${preset}`);
  const visible = await storage();
  const visibleIso = (volume) => visible.images.some((x) =>
    x.node === targetNode && x.volid === volume && x.content === "iso" && !x.unavailable);
  if (!visibleIso(iso))
    throw err(404, "Installer ISO was not found in allowlisted storage on the selected node");
  if (driverIso && !visibleIso(driverIso))
    throw err(404, "Driver ISO was not found in allowlisted storage on the selected node");
  if (!visible.storages.some((x) => x.node === targetNode && x.storage === targetStore && x.status === "available" && /\bimages\b/.test(x.content)))
    throw err(409, "Disk storage is unavailable or does not accept VM images on the selected node");
  const existing = DEMO
    ? [...client.vms, ...client.templates, ...client.builds].find((x) => x.vmid === id)
    : (await client.request("GET", "/cluster/resources?type=vm")).find((x) => x.vmid === id);
  if (existing) throw err(409, "Image VM ID already exists");
  audit("image.vm.create.requested", {
    vmid: id, node: targetNode, storage: targetStore, preset, hasDriverIso: Boolean(driverIso),
  });
  if (DEMO)
    return demoTask(
      { node: targetNode, operation: "image-vm-create", vmid: id },
      () => client.builds.push({ vmid: id, node: targetNode, name: vmName, status: "stopped", maxcpu: cores, maxmem: memory * 1048576, template: 0, isos: [iso, driverIso].filter(Boolean) }),
    );
  const fields = {
    vmid: id, name: vmName, ostype: osType, cores, memory,
    scsihw: preset === "windows-virtio" ? "virtio-scsi-single" : "virtio-scsi-pci",
    scsi0: `${targetStore}:${diskGb}${preset === "windows-virtio" ? ",iothread=1" : ""}`,
    ide2: `${iso},media=cdrom`,
    net0: `virtio,bridge=${targetBridge}`,
    boot: "order=ide2;scsi0", agent: 1, onboot: 0,
    ...(preset === "windows-virtio" ? {
      ide0: `${driverIso},media=cdrom`, machine: "q35", cpu: "host", bios: "ovmf",
      efidisk0: `${targetStore}:1,efitype=4m,pre-enrolled-keys=1`,
      tpmstate0: `${targetStore}:1,version=v2.0`,
    } : {}),
  };
  const upid = await client.request("POST", `/nodes/${encodeURIComponent(targetNode)}/qemu`, fields);
  return register({ upid, node: targetNode, operation: "image-vm-create", vmid: id });
}
/* ---------- Disk image to template ----------
   A qcow2, raw or vmdk disk image (or an OVA appliance) already in storage with "import" content
   becomes an image build: Proxmox copies the disk into the chosen VM storage with import-from, so
   the source file stays where it is. The build then follows the same path as any other image build
   (start it, check it, Make it a template). Proxmox 8.3 imports OVAs; 8.4 also imports plain disk
   images from import storage, which is what the version check below follows. */
const DISK_IMAGE_PRESETS = ["linux-standard", "windows-uefi"];
function importVolume(volume) {
  const m = typeof volume === "string" ? /^([A-Za-z0-9][A-Za-z0-9_.-]{0,63}):import\/([A-Za-z0-9][A-Za-z0-9._-]{0,159}\.(ova|qcow2|raw|vmdk))$/.exec(volume) : null;
  if (!m) throw err(400, "Choose a disk image (qcow2, raw, vmdk or OVA) from storage with import content");
  store(m[1]);
  return { volume, storage: m[1], file: m[2], format: m[3] };
}
// The parts of an OVA's own settings LabOps carries over. Everything else comes from LabOps's form.
const OVA_ARGS = { ostype: /^(l24|l26|other|solaris|w2k|w2k3|w2k8|win7|win8|win10|win11|wvista|wxp)$/, bios: /^(seabios|ovmf)$/,
  scsihw: /^(lsi|lsi53c810|megasas|pvscsi|virtio-scsi-pci|virtio-scsi-single)$/, sockets: /^[1-4]$/ };
async function ovaPlan(nodeName, source, targetStore) {
  const meta = await client.request("GET", `/nodes/${encodeURIComponent(nodeName)}/storage/${encodeURIComponent(source.storage)}/import-metadata?volume=${encodeURIComponent(source.volume)}`);
  if (!meta || typeof meta !== "object" || meta.type !== "vm" || !meta.disks || typeof meta.disks !== "object")
    throw media.mediaError("Proxmox couldn't read that OVA's settings, so nothing was created", 409);
  const args = meta["create-args"] && typeof meta["create-args"] === "object" ? meta["create-args"] : {};
  const carried = Object.fromEntries(Object.entries(OVA_ARGS).filter(([key, pattern]) => args[key] !== undefined && pattern.test(String(args[key]))).map(([key]) => [key, String(args[key])]));
  const prefix = `${source.storage}:import/${source.file}/`;
  const disks = Object.entries(meta.disks).filter(([key]) => /^(scsi|sata|ide|virtio)\d{1,2}$/.test(key));
  if (!disks.length || disks.length > 8) throw media.mediaError("That OVA has no disks LabOps can import (or more than 8)", 409);
  const fields = {};
  for (const [key, volume] of disks) {
    if (typeof volume !== "string" || !volume.startsWith(prefix) || /[,=\s]/.test(volume.slice(prefix.length)))
      throw media.mediaError("That OVA lists a disk outside the appliance file, so nothing was created", 409);
    fields[key] = `${targetStore}:0,import-from=${volume}`;
  }
  const warnings = (Array.isArray(meta.warnings) ? meta.warnings : []).slice(0, 10).map((row) => clean({ message: `${row?.type || "warning"}${row?.key ? ` (${row.key})` : ""}` }));
  return { carried, fields, boot: disks[0][0], warnings };
}
async function createDiskImageVm(b) {
  mutation();
  const keys = ["vmid", "name", "node", "volume", "storage", "bridge", "cores", "memory", "preset", "cloudInit", "confirmation"];
  if (!b || typeof b !== "object" || Object.keys(b).some((key) => !keys.includes(key))) throw err(400, `A disk image build accepts ${keys.join(", ")}`);
  const id = vmid(b.vmid, true), vmName = safeName(b.name, "Image VM name"), targetNode = node(b.node), targetStore = store(b.storage),
    targetBridge = bridge(b.bridge), source = importVolume(b.volume),
    cores = bounded(b.cores, "Cores", 1, 64), memory = bounded(b.memory, "Memory", 512, 262144),
    preset = DISK_IMAGE_PRESETS.includes(b.preset) ? b.preset : null;
  if (!preset) throw err(400, `Preset must be one of ${DISK_IMAGE_PRESETS.join(", ")}`);
  if (b.cloudInit !== undefined && typeof b.cloudInit !== "boolean") throw err(400, "cloudInit must be true or false");
  if (b.cloudInit && source.format === "ova") throw err(400, "Cloud-init is for plain disk images, not OVA appliances");
  confirm(b.confirmation, `IMPORT ${source.file} AS ${id}`);
  const features = await pveFeatures();
  if (source.format === "ova" ? !features.ova : !features.diskImport)
    throw err(409, `${source.format === "ova" ? "Importing an OVA needs Proxmox 8.3" : "Importing a disk image needs Proxmox 8.4"} or later (this server reports ${features.version || "an unknown version"}).`);
  const visible = await storage();
  if (!visible.images.some((x) => x.node === targetNode && x.volid === source.volume && x.content === "import" && !x.unavailable))
    throw err(404, "That disk image isn't on allowlisted storage on the selected node");
  if (!visible.storages.some((x) => x.node === targetNode && x.storage === targetStore && x.status === "available" && /\bimages\b/.test(x.content)))
    throw err(409, "Disk storage is unavailable or does not accept VM images on the selected node");
  const existing = DEMO
    ? [...client.vms, ...client.templates, ...client.builds].find((x) => x.vmid === id)
    : (await client.request("GET", "/cluster/resources?type=vm")).find((x) => x.vmid === id);
  if (existing) throw err(409, "Image VM ID already exists");
  if ([...tasks.values()].some((t) => t.operation === "disk-image-import" && t.vmid === id && ["submitting", "running"].includes(t.state)))
    throw err(409, "An import into this ID is already running");
  audit("image.disk_import.requested", { vmid: id, node: targetNode, storage: targetStore, source: source.volume, format: source.format, preset });
  const detail = { media: { name: source.file, filename: source.file, storage: source.storage, content: "import", phase: null, checksumSource: null } };
  if (DEMO)
    return demoTask({ node: targetNode, operation: "disk-image-import", vmid: id, ...detail },
      () => client.builds.push({ vmid: id, node: targetNode, name: vmName, status: "stopped", maxcpu: cores, maxmem: memory * 1048576, template: 0 }));
  const windows = preset === "windows-uefi";
  let fields = {
    vmid: id, name: vmName, cores, memory, agent: 1, onboot: 0,
    net0: `virtio,bridge=${targetBridge}`,
    ostype: windows ? "win11" : "l26", scsihw: "virtio-scsi-single",
    ...(windows ? { machine: "q35", bios: "ovmf", efidisk0: `${targetStore}:1,efitype=4m,pre-enrolled-keys=1`, tpmstate0: `${targetStore}:1,version=v2.0` } : {}),
  };
  let warnings = [];
  if (source.format === "ova") {
    const plan = await ovaPlan(targetNode, source, targetStore);
    warnings = plan.warnings;
    fields = { ...fields, ...plan.carried, ...plan.fields, boot: `order=${plan.boot}` };
    if (fields.bios === "ovmf" && !fields.efidisk0) fields.efidisk0 = `${targetStore}:1,efitype=4m`;
  } else {
    // Windows disks usually lack VirtIO storage drivers, so they boot from SATA until those are added.
    const bus = windows ? "sata0" : "scsi0";
    fields[bus] = `${targetStore}:0,import-from=${source.volume}`;
    fields.boot = `order=${bus}`;
    if (b.cloudInit) fields.ide2 = `${targetStore}:cloudinit`;
  }
  const upid = await client.request("POST", `/nodes/${encodeURIComponent(targetNode)}/qemu`, fields);
  const view = register({ upid, node: targetNode, operation: "disk-image-import", vmid: id, ...detail });
  if (warnings.length) {
    const t = tasks.get(view.id);
    t.progress = { source: "proxmox-task-log", status: "unknown", lines: [`Proxmox noted while reading the OVA: ${warnings.join(", ")}`] };
    persistTasks();
    return taskView(t);
  }
  return view;
}
function localImageUserName(platform, username, domain) {
  const format = platform === "Linux" ? /^[a-z][a-z0-9_-]{0,31}$/ : /^[A-Za-z][A-Za-z0-9_-]{0,19}$/;
  return ["Linux", "Windows"].includes(platform) && (!domain || domain === ".") && format.test(username) &&
    !/^(root|administrator|administrators|guest|system|defaultaccount|wdagutilityaccount|krbtgt|con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(username);
}
/* Account inventory is a short-lived review for one owner session and one deployed VM.
   Keep guest usernames and local SIDs/UIDs out of durable tasks and the audit log. */
const vmAccountReviews = new Map(), vmAccountChecks = new Set();
const accountPhrases = { create: "CREATE USER", disable: "DISABLE USER", reset: "RESET PASSWORD" };
const accountResults = {
  created: ["account-created", "The guest reported the new local user enabled."],
  exists: ["account-exists", "The local user already exists. Its password and permissions were preserved."],
  disabled: ["account-disabled", "The guest reported that the local account is disabled."],
  "password-reset": ["password-reset", "The guest confirmed the password reset."],
  protected: ["account-protected", "The guest’s local account policy prevented this change."],
  absent: ["account-absent", "The guest could no longer find the reviewed account."],
  changed: ["account-changed", "The account’s identity changed after review. Read the accounts again."],
};
function accountNameKey(name, os) { return os === "windows" ? name.toLowerCase() : name; }
function vmLocalUsername(credential, os) {
  if (credential.domain && !(os === "windows" && credential.domain === ".")) return null;
  const name = os === "windows" ? credential.username.replace(/^\.\\/, "") : credential.username;
  const valid = os === "windows" ? /^[A-Za-z][A-Za-z0-9 ._-]{0,19}$/.test(name) && !/[ .]$/.test(name) : /^[a-z_][a-z0-9._-]{0,31}$/.test(name);
  return valid && !/^(root|administrator|administrators|guest|system|defaultaccount|wdagutilityaccount|krbtgt|con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(name) ? name : null;
}
function matchesAccountBinding(binding, username, os) {
  if (os === "linux") return binding.username === username;
  return (!binding.domain || binding.domain === ".") && accountNameKey(binding.username.replace(/^\.\\/, ""), os) === accountNameKey(username, os);
}
function checkAccountScope(id) {
  const policy = guestPolicy();
  if (!policy.authorized || !policy.instance(id) || !allowed(id, VM_IDS) || allowed(id, TEMPLATE_IDS))
    throw err(403, "Guest management must cover this deployed VM. Images and templates have their own preparation workflow.");
}
function guestConnectionCurrent(context) {
  return context.pve === activeConnection && context.record === guestCredentialState.records[context.binding] &&
    context.setup === guestSetupState.targets[context.binding] && context.console === guestCredentialState.records[consoleBinding(context.id)];
}
async function withAccountTarget(req, raw, operation) {
  ownerSession(req);
  const id = vmid(raw);
  if (DEMO) throw err(409, "The synthetic demo has no guest OS accounts to inspect");
  checkAccountScope(id);
  if (verificationPending.has(credentialBinding("vm", id)) || vmAccountChecks.has(id) || [...tasks.values()].some(t => t.vmid === id && VM_ACCOUNT_OPERATIONS.includes(t.operation) && ["submitting", "running"].includes(t.state)))
    throw err(409, "An account operation is already running for this VM. Wait for its result.");
  assertSoftwareIdle(id);
  vmAccountChecks.add(id);
  try {
    const setup = await guestSetupContext("vm", id);
    const {pve, vm, record, key:binding, machine, os, trust, address} = setup;
    if (vm.status !== "running") throw err(409, "Start this VM before reading or changing guest accounts");
    if (!machine) throw err(409, "The VM identity could not be confirmed. Review this guest in Proxmox.");
    if (!record || setup.signInNeedsReview || address.state !== "resolved" || trust.mode === "none") throw err(409, "Review the VM’s address, trust and saved sign-in first.");
    const owner = ownerSession(req);
    checkAccountScope(id);
    if (setup.windowsVm && windowsVerification(setup).state !== "verified")
      throw err(409, "Verify Windows sign-in for this VM and destination before reading accounts.");
    const endpointInfo = guestEndpoint(address.value, os.value);
    const target = {os:os.value, address:endpointInfo.address, port:endpointInfo.port, trust:runnerTrust(trust), credential:guestCredentialForTarget("vm", id)};
    const endpoint = sha256(JSON.stringify([target.os, target.address, target.port, target.trust]));
    return await operation({id, vm, pve, binding, record, setup:setup.setup, console:setup.console, guest:setup,
      req, target, machine, endpoint, session:owner.session.tokenHash});
  } finally { vmAccountChecks.delete(id); }
}
function runAccountOperation(context, account) {
  return runGuestRunnerOnce({ jobType:"vm-accounts", vmid:context.id, options:[], ...context.target, account,
    providers:{}, fixtureUrl:TEST_GUEST_FIXTURE_URL || undefined }, "vm-accounts", 180000);
}
function accountProfiles(target, accounts) {
  const result = [];
  for (const profile of guestCredentialState.profiles || []) {
    if (profile.platform.toLowerCase() !== target.os) continue;
    const username = vmLocalUsername(decryptGuestCredential("profile:" + profile.id, profile.secret), target.os);
    if (!username) continue;
    const index = accounts.findIndex(row => accountNameKey(row.name, target.os) === accountNameKey(username, target.os));
    const matchesBinding = matchesAccountBinding(target.credential, username, target.os);
    // A hostname-qualified Windows login can refer to a local or a directory user.
    // Comparing just the leaf would risk either locking out the manager or overwriting its password.
    const leaf = target.credential.username.split("\\").pop().split("@")[0];
    const uncertain = target.os === "windows" && !matchesBinding && accountNameKey(leaf, target.os) === accountNameKey(username, target.os);
    result.push({ id:profile.id, label:profile.label, revision:profile.revision, accountIndex:index < 0 ? null : index,
      matchesBinding, ...(uncertain ? { bindingUncertain:true } : {}) });
  }
  return result;
}
function forgetAccountReviews(id) {
  for (const [key, value] of vmAccountReviews) if (value.id === id || value.expires <= Date.now()) vmAccountReviews.delete(key);
}
async function readVmAccountRows(context) {
  const result = await runAccountOperation(context, { action:"list" });
  const current = await currentGuestContext(context.guest, context.req);
  checkAccountScope(context.id);
  const listed = result.status === "listed";
  const diagnostic = listed ? null : diagnosticMessage(result.diagnostic) ? result.diagnostic : "result-invalid";
  if (current.windowsVm) {
    const checked = guestSetupState.observations?.[context.binding];
    if (windowsVerification(current).state !== "verified") throw err(409, "The verified Windows sign-in changed during the Accounts read.");
    const at = new Date().toISOString();
    const denial = {"guest-auth":"rejected","guest-transport":"unreachable","guest-trust":"stale"}[diagnostic];
    const failedListener = diagnostic === "guest-transport" || diagnostic === "guest-trust";
    saveWindowsObservation(context.binding, { ...checked, ...(denial ? {state:denial, at, reason:diagnostic} : {}),
      ...(failedListener ? {connection:"failed", connectionAt:at, listenerReason:diagnostic === "guest-trust" ? "tls-trust" : "unreachable", fingerprint:null} : {}),
      accounts:{version:ACCOUNT_EVIDENCE_VERSION, at, state:listed ? "read" : diagnostic === "account-read-denied" ? "denied" : "failed", diagnostic} });
  }
  if (!listed) {
    const error = err(409, accountReadMessage(diagnostic, context.target.os));
    error.accountDiagnostic = diagnostic;
    throw error;
  }
  return result;
}
async function inspectVmAccounts(context, data) {
  if (!recordMap(data) || Object.keys(data).length) throw err(400, "Reading guest accounts only accepts the selected VM");
  const result = await readVmAccountRows(context);
  // The runner already validates OS-specific identity and read-back; only public fields leave this endpoint.
  const profiles = accountProfiles(context.target, result.accounts);
  const reviewId = crypto.randomUUID(), now = Date.now();
  for (const [key, r] of vmAccountReviews) if (r.expires <= now || r.id === context.id && r.session === context.session) vmAccountReviews.delete(key);
  if (vmAccountReviews.size >= 128) vmAccountReviews.delete(vmAccountReviews.keys().next().value);
  vmAccountReviews.set(reviewId, { id:context.id, machine:context.machine, endpoint:context.endpoint, record:context.record,
    session:context.session, accounts:result.accounts, profiles, truncated:result.truncated, expires:now + 10 * 60 * 1000 });
  return { vmid:context.id, os:context.target.os, checkedAt:new Date(now).toISOString(), reviewId, truncated:result.truncated,
    accounts:result.accounts.map(({ name, enabled, manageable }) => ({ name, enabled, manageable })), profiles };
}
// A keyed digest permits a later equality check without keeping the local username or SID/UID.
function accountFingerprint(context, username, identity) {
  const values = ["vm-account-evidence-v1", context.machine, context.endpoint, accountNameKey(username, context.target.os), identity];
  return crypto.createHmac("sha256", guestCredentialKey).update(JSON.stringify(values)).digest("hex");
}
async function recheckAccountTask(context, data) {
  if (!recordMap(data) || typeof data.taskId !== "string" || Object.keys(data).length !== 1)
    throw err(400, "Select the original account task to check");
  const task = tasks.get(data.taskId);
  if (task?.vmid !== context.id || task.state !== "manual-reconciliation" || !task.accountProof ||
      !["vm-account-create", "vm-account-disable"].includes(task.operation))
    throw err(409, "This task has no pending account state that LabOps can verify");
  if (task.machineKey !== context.machine || task.accountProof.endpoint !== context.endpoint)
    throw err(409, "The VM identity or guest connection differs from the original request. No account check was sent.");
  const result = await readVmAccountRows(context);
  const creation = task.operation === "vm-account-create";
  const matches = result.accounts.filter(row =>
    accountFingerprint(context, row.name, creation ? null : row.identity) === task.accountProof.fingerprint);
  const observed = !result.truncated && matches.length === 1 && matches[0].manageable && matches[0].enabled === creation;
  const at = new Date().toISOString(), by = ownerSession(context.req).username;
  const note = observed
    ? (creation ? "The selected standard user is currently enabled." : "The originally reviewed standard user is currently disabled.") +
      " The original command outcome is unknown. No password was tested."
    : result.truncated ? "The account list is partial. The original outcome is still unknown."
    : "The requested state was not observed for the reviewed account. The original outcome is still unknown.";
  if (!task.accountObservation && task.recoveryNote && !task.progress.lines.includes(task.recoveryNote))
    task.progress.lines.push(task.recoveryNote);
  task.recoveryNote = note;
  task.updatedAt = at;
  task.accountObservation = { at, by };
  if (observed) {
    task.state = "complete";
    task.outcome = "account-state-observed";
    task.progress.status = task.outcome;
  }
  persistTasks();
  audit("guest.account_rechecked", { taskId:task.id, vmid:context.id, by, observed });
  return { task:taskView(task) };
}
async function updateResetBinding(context, credential) {
  const sameVm = (await identifyMachines([context.id])).get(context.id);
  if (sameVm?.key !== context.machine || !guestConnectionCurrent(context))
    return false;
  const next = { ...guestCredentialState, records:{ ...guestCredentialState.records, [context.binding]:encryptGuestCredential(context.binding, {...credential, machineKey:context.machine}) } };
  atomicWriteJson(GUEST_CREDENTIAL_STORE, next);
  guestCredentialState = next;
  guestChecks.delete(context.binding);
  return true;
}
async function finishAccountOperation(task, context, account, credentialCopy) {
  const event = await runAccountOperation(context, account);
  const expected = { create:["created", "exists", "protected"], disable:["disabled", "absent", "protected", "changed"], reset:["password-reset", "absent", "protected", "changed"] };
  const result = beforeDispatch.has(event?.diagnostic) ? ["failed", diagnosticMessage(event.diagnostic)] : expected[account.action].includes(event?.status) && accountResults[event.status];
  task.outcome = result ? result[0] : "ambiguous";
  task.progress.lines = [result ? result[1] : diagnosticMessage(event?.diagnostic) || "LabOps could not verify the outcome. Inspect the selected VM before retrying."];
  if (result && event.status === "password-reset" && credentialCopy) {
    const copied = await updateResetBinding(context, credentialCopy).catch(() => false);
    task.progress.lines.push(copied ? "Updated the saved sign-in copy for this VM." : "The guest password changed, but LabOps could not update this VM’s saved copy. Review its current sign-in.");
    if (!copied) task.recoveryNote = task.progress.lines[1];
  }
  if (account.action === "reset" && matchesAccountBinding(context.target.credential, account.username, context.target.os)) {
    guestChecks.delete(context.binding);
    const previous = guestSetupState.observations?.[context.binding];
    if (previous?.binding === context.guest.reviewToken && !beforeDispatch.has(event?.diagnostic))
      saveWindowsObservation(context.binding, {...previous, state:"stale", reason:"credential-reset", at:new Date().toISOString()});
    if (event?.status === "password-reset" && !credentialCopy)
      task.progress.lines.push("Kept the existing saved sign-in for this VM. Replace it in Guest setup if it no longer works.");
  }
  task.state = result && !task.recoveryNote ? "complete" : "manual-reconciliation";
  if (!result) task.recoveryNote = task.progress.lines[0];
  task.progress.status = task.outcome;
  task.updatedAt = new Date().toISOString();
  persistTasks();
  audit("guest.account_finished", { vmid:context.id, taskId:task.id, outcome:task.outcome });
}
function changeVmAccount(context, data) {
  mutation();
  if (!recordMap(data) || typeof data.action !== "string" || !Object.hasOwn(accountPhrases, data.action) ||
      Object.keys(data).some(k => !["action", "profileId", "revision", "reviewId", "confirmation", "updateBinding"].includes(k)) ||
      (Object.hasOwn(data, "updateBinding") && typeof data.updateBinding !== "boolean")) throw err(400, "Choose one supported guest account action and saved sign-in");
  const review = vmAccountReviews.get(data.reviewId);
  if (!review || review.expires <= Date.now() || review.session !== context.session || review.id !== context.id || review.machine !== context.machine ||
      review.record !== context.record || review.endpoint !== context.endpoint) throw err(409, "Read this VM’s accounts again before making a change");
  const selected = review.profiles.find(p => p.id === data.profileId), profile = profileById(data.profileId);
  if (!selected || data.revision !== selected.revision || profile.revision !== data.revision) throw err(409, "The saved sign-in changed or was not reviewed for this VM. Read accounts again.");
  confirm(data.confirmation, `${accountPhrases[data.action]} ON VM ${context.id}`);
  const row = review.accounts[selected.accountIndex];
  if (data.action === "create" ? (row || review.truncated) : !row?.manageable)
    throw err(409, "Choose a standard local account from the guest report, or an unused name for creation");
  if (row && selected.bindingUncertain) throw err(409, "This name may belong to the VM’s management account. Use a different management sign-in and read the accounts again.");
  if (data.action === "disable" && selected.matchesBinding) throw err(409, "This account connects LabOps to the VM. Choose another management sign-in before disabling it.");
  if (data.updateBinding && (data.action !== "reset" || !selected.matchesBinding))
    throw err(409, "Only a reset of this VM’s matching management account can update its saved copy.");
  const credential = decryptGuestCredential("profile:" + profile.id, profile.secret);
  const username = vmLocalUsername(credential, context.target.os);
  if (!username) throw err(409, "Choose a saved local sign-in that matches the guest operating system");
  const account = { action:data.action, username };
  if (row) account.identity = row.identity;
  if (data.action !== "disable") account.password = credential.password;
  if (data.action === "reset" && selected.matchesBinding && context.guest.windowsVm) {
    const previous = guestSetupState.observations[context.binding];
    saveWindowsObservation(context.binding, {...previous, state:"stale", reason:"credential-reset", at:new Date().toISOString()});
  }
  const task = beginSubmission({ operation:`vm-account-${data.action}`, vmid:context.id, node:context.vm.node,
    ...(data.action !== "reset" ? { machineKey:context.machine, accountProof:{ endpoint:context.endpoint,
      fingerprint:accountFingerprint(context, username, row?.identity ?? null) } } : {}),
    progress:{ source:TEST_GUEST_FIXTURE_URL ? "fixture-https" : context.target.os === "linux" ? "ssh" : "winrm-https", status:"running", lines:[] } });
  forgetAccountReviews(context.id);
  task.state = "running";
  persistTasks();
  audit("guest.account_requested", { vmid:context.id, taskId:task.id, operation:task.operation, profileId:profile.id, revision:profile.revision });
  void finishAccountOperation(task, context, account, data.updateBinding ? { ...context.target.credential, password:credential.password } : null).catch(() => {
    task.state = "manual-reconciliation"; task.outcome = "ambiguous";
    task.recoveryNote = "The operation was interrupted. Check the selected VM and its saved sign-in before retrying.";
    task.updatedAt = new Date().toISOString(); persistTasks();
  });
  return taskView(task);
}

function imageUserJobRunning(id) {
  return [...tasks.values()].some(t => t.vmid === id && t.operation === "image-local-user" && ["submitting", "running"].includes(t.state));
}
async function prepareImageUser(req, raw, data) {
  ownerSession(req);
  mutation();
  const target = await guestTarget("image", raw), { id, vm } = target;
  if (!target.authorized || allowed(id, VM_IDS)) throw err(403, "Choose an image in the authorized build range, outside the instance range");
  if (DEMO) throw err(409, "Synthetic images have no guest accounts to create");
  if (vm.status !== "running") throw err(409, "Start the image build and finish installing its OS first");
  if (!data || Object.keys(data).some(k => !["profileId", "revision", "confirmation"].includes(k))) throw err(400, "Choose a saved guest sign-in");
  const connection = await guestJobConnection("image", vm, "The guest agent must report an address for this image first");
  // Check the session, policy and profile revision after asynchronous inventory and connection lookups.
  ownerSession(req);
  mutation();
  if (!guestPolicy().authorized || !guestPolicy().image(id)) throw err(403, "Guest setup is no longer authorized for this image");
  const profile = profileById(data.profileId);
  if (data.revision !== profile.revision) throw err(409, "This saved sign-in changed. Reopen preparation and review it again");
  confirm(data.confirmation, `CREATE USER ON IMAGE ${id}`);
  if (profile.platform.toLowerCase() !== connection.os) throw err(409, "Choose a saved sign-in for this image’s operating system");
  const { username, domain, password } = decryptGuestCredential("profile:" + profile.id, profile.secret);
  if (!localImageUserName(profile.platform, username, domain))
    throw err(400, "Choose a local username starting with a letter, using letters, numbers, underscores or hyphens. Linux names must be lowercase (32 characters maximum), Windows names at most 20. Domain and reserved accounts cannot be staged");
  if (imageUserJobRunning(id) || [...tasks.values()].some(t => t.vmid === id && ["template-preparation", "template-finalize"].includes(t.operation) &&
      ["submitting", "running", "manual-reconciliation"].includes(t.state))) throw err(409, "Another image preparation is active or needs checking");
  assertSoftwareIdle(id);
  const task = beginSubmission({ operation: "image-local-user", vmid: id, node: vm.node,
    progress: { source: TEST_GUEST_FIXTURE_URL ? "fixture-https" : connection.os === "linux" ? "ssh" : "winrm-https", status: "running", lines: [] } });
  audit("image.local_user_requested", { vmid: id, taskId: task.id, profileId: profile.id, revision: profile.revision });
  const finish = (event) => {
    const result = event?.status;
    const verified = result === "created", existing = result === "exists";
    task.state = verified || existing ? "complete" : "manual-reconciliation";
    task.outcome = verified ? "account-created" : existing ? "account-exists" : "ambiguous";
    task.progress.status = task.outcome;
    task.progress.lines = [verified ? "The guest reported a new enabled local user. Interactive sign-in was not tested." :
      existing ? "The username already exists. Its password and permissions were left alone." :
      "Check the local account in the image console before making a template."];
    if (!verified && !existing) task.recoveryNote = "Account creation could not be verified. Inspect this image before continuing.";
    if (event?.diagnostic) applyGuestDiagnostic(task, diagnosticExit(event.diagnostic));
    task.updatedAt = new Date().toISOString();
    persistTasks();
    audit("image.local_user_finished", { vmid: id, taskId: task.id, outcome: task.outcome });
  };
  task.state = "running";
  persistTasks();
  runGuestRunnerOnce({ jobType:"image-local-user", vmid:id, options:[], ...connection, account:{ username, password },
    providers:{}, fixtureUrl:TEST_GUEST_FIXTURE_URL || undefined }, "image-user", 180000)
    .then(finish, () => finish(null));
  return taskView(task);
}
async function finalizeImageVm(raw, b) {
  mutation();
  const id = vmid(raw, true);
  confirm(b.confirmation, `FINALIZE TEMPLATE ${id}`);
  if (Object.keys(b).some(key => !["confirmation", "preparationTaskId"].includes(key))) throw err(400, "Unsupported finalization field");
  const preparationTasks = [...tasks.values()].filter(task => task.operation === "template-preparation" && task.vmid === id);
  const ambiguous = preparationTasks.find(task => task.state === "manual-reconciliation" || task.outcome === "ambiguous");
  if (ambiguous) throw err(409, "Template preparation is ambiguous; finalization is blocked until an audited resolution exists");
  if (preparationTasks.length) {
    const latest = preparationTasks[preparationTasks.length - 1];
    if (b.preparationTaskId !== latest.id || latest.state !== "complete" || latest.outcome !== "runner-ok")
      throw err(409, "Finalization requires the latest successful preparation task and a fresh owner review");
  } else if (b.preparationTaskId) throw err(409, "Preparation task does not belong to this image build");
  const build = (await imageBuilds()).builds.find((x) => x.vmid === id);
  if (!build) throw err(404, "Image VM not found in the template build allowlist");
  if (build.status !== "stopped") throw err(409, "Image VM must be stopped before finalization");
  if (imageUserJobRunning(id)) throw err(409, "Wait for local user preparation to finish");
  assertSoftwareIdle(id);
  audit("image.vm.finalize.requested", { vmid: id, node: build.node });
  if (DEMO)
    return demoTask(
      { node: build.node, operation: "template-finalize", vmid: id,
        credentialRebinding: { sourceType: "image", targetType: "template", id, phase: "pending" } },
      () => {
        client.builds = client.builds.filter((x) => x.vmid !== id);
        client.templates.push({ ...build, template: 1 });
        rebindGuestCredential("image", "template", id);
        const task = [...tasks.values()].find((item) => item.operation === "template-finalize" && item.vmid === id && item.state === "complete");
        if (task?.credentialRebinding) task.credentialRebinding.phase = "applied";
      },
    );
  const upid = await client.request("POST", `/nodes/${encodeURIComponent(build.node)}/qemu/${id}/template`);
  return register({ upid, node: build.node, operation: "template-finalize", vmid: id,
    credentialRebinding: { sourceType: "image", targetType: "template", id, phase: "pending" } });
}
async function resetVm(raw, b) {
  mutation();
  const id = vmid(raw), snap = safeName(RESET_SNAPSHOT, "Reset snapshot");
  confirm(b.confirmation, `RESET ${id} TO ${snap}`);
  const vm = await findVm(id);
  if (!vm) throw err(404, "VM not found in the allowed inventory");
  const list = await snapshots(id);
  if (!list.snapshots.some((x) => x.name === snap)) throw err(409, "Configured reset snapshot is missing");
  audit("vm.reset.requested", { vmid: id, snapshot: snap });
  if (DEMO) return demoTask({ node: vm.node, operation: "reset", vmid: id });
  const upid = await client.request("POST", `/nodes/${encodeURIComponent(vm.node)}/qemu/${id}/snapshot/${encodeURIComponent(snap)}/rollback`);
  return register({ upid, node: vm.node, operation: "reset", vmid: id });
}
async function snapshots(raw) {
  let id = vmid(raw),
    vm = await findVm(id);
  if (!vm) throw err(404, "VM not found in the allowed inventory");
  if (DEMO)
    return { vmid: id, snapshots: client.snaps.get(id) || [], synthetic: true };
  let s = await client.request(
    "GET",
    `/nodes/${encodeURIComponent(vm.node)}/qemu/${id}/snapshot`,
  );
  return {
    vmid: id,
    snapshots: s
      .filter((x) => x.name !== "current")
      .map((x) => ({
        name: x.name,
        description: x.description || "",
        snaptime: x.snaptime || null,
        parent: x.parent || null,
      })),
    synthetic: false,
  };
}
async function snapCreate(raw, b) {
  mutation();
  let id = vmid(raw),
    name = safeName(b.name, "Snapshot name"),
    description =
      typeof b.description === "string"
        ? b.description.trim().slice(0, 200)
        : "";
  confirm(b.confirmation, `CREATE SNAPSHOT ${id}`);
  let vm = await findVm(id);
  if (!vm) throw err(404, "VM not found in the allowed inventory");
  audit("snapshot.create.requested", { vmid: id, name });
  if (DEMO)
    return demoTask(
      { node: vm.node, operation: "snapshot-create", vmid: id },
      () => {
        let s = client.snaps.get(id) || [];
        s.push({ name, description, snaptime: Math.floor(Date.now() / 1000) });
        client.snaps.set(id, s);
      },
    );
  let upid = await client.request(
    "POST",
    `/nodes/${encodeURIComponent(vm.node)}/qemu/${id}/snapshot`,
    { snapname: name, description, vmstate: 0 },
  );
  return register({
    upid,
    node: vm.node,
    operation: "snapshot-create",
    vmid: id,
  });
}
async function rollback(raw, snapRaw, b) {
  mutation();
  const id = vmid(raw);
  let decoded;
  try {
    decoded = decodeURIComponent(snapRaw);
  } catch {
    throw err(400, "Snapshot name is malformed");
  }
  const snap = safeName(decoded, "Snapshot name");
  confirm(b.confirmation, `ROLLBACK ${id} ${snap}`);
  let vm = await findVm(id);
  if (!vm) throw err(404, "VM not found in the allowed inventory");
  let list = await snapshots(id);
  if (!list.snapshots.some((x) => x.name === snap))
    throw err(404, "Snapshot not found");
  audit("snapshot.rollback.requested", { vmid: id, snapshot: snap });
  if (DEMO)
    return demoTask({
      node: vm.node,
      operation: "snapshot-rollback",
      vmid: id,
    });
  let upid = await client.request(
    "POST",
    `/nodes/${encodeURIComponent(vm.node)}/qemu/${id}/snapshot/${encodeURIComponent(snap)}/rollback`,
  );
  return register({
    upid,
    node: vm.node,
    operation: "snapshot-rollback",
    vmid: id,
  });
}
async function guacRequest(method, path, payload, contentType = "application/json") {
  const base = new URL(GUAC_URL.replace(/\/$/, "") + "/");
  const target = new URL(path.replace(/^\//, ""), base);
  const transport = target.protocol === "https:" ? https : http;
  const bodyData = payload == null
    ? ""
    : contentType === "application/x-www-form-urlencoded"
      ? new URLSearchParams(payload).toString()
      : JSON.stringify(payload);
  return new Promise((resolve, reject) => {
    const agent = target.protocol === "https:" && GUAC_CA_FILE
      ? new https.Agent({ ca: fs.readFileSync(GUAC_CA_FILE), rejectUnauthorized: true })
      : undefined;
    const request = transport.request(target, {
      method,
      agent,
      rejectUnauthorized: true,
      timeout: 10000,
      headers: bodyData ? {
        "Content-Type": contentType,
        "Content-Length": Buffer.byteLength(bodyData),
      } : {},
    }, (response) => {
      let raw = "";
      response.on("data", (chunk) => { if (raw.length < 1048576) raw += chunk; });
      response.on("end", () => {
        if (response.statusCode < 200 || response.statusCode >= 300)
          return reject(err(response.statusCode === 404 ? 404 : 502, `Remote console broker rejected a request (${response.statusCode})`));
        if (!raw) return resolve(null);
        try { resolve(JSON.parse(raw)); }
        catch { reject(err(502, "Remote console broker returned invalid JSON")); }
      });
    });
    request.on("error", (error) => reject(err(502, `Remote console broker failed: ${clean(error)}`)));
    request.on("timeout", () => request.destroy(err(502, "Remote console broker timed out")));
    if (bodyData) request.write(bodyData);
    request.end();
  });
}
async function guacAdmin() {
  const auth = await guacRequest("POST", "/api/tokens", { username: GUAC_USER, password: GUAC_PASSWORD }, "application/x-www-form-urlencoded");
  if (!auth?.authToken || !auth?.dataSource) throw err(502, "Remote console broker authentication failed");
  return auth;
}
/* ---------- Console settings saved per instance from the browser ----------
   Stored in the same encrypted store as Windows sign-ins, under their own binding. The address is
   reviewed and saved by the administrator before use. */
const RESERVED_CONSOLE_HOSTS = new Set(["localhost", "localhost.localdomain", "guacamole", "guacd", "guac-postgres", "api", "nginx", "caddy", "metadata.google.internal"]);
function consoleBinding(id) { return `console:${id}`; }
function validateConsoleInput(value) {
  if (!value || typeof value !== "object" || Object.keys(value).some((key) => !["protocol", "hostname", "port", "useSavedSignIn", "username", "domain", "password", "acceptSelfSignedCertificate"].includes(key)))
    throw err(400, "Console settings contain unsupported fields");
  if (!["rdp", "vnc"].includes(value.protocol)) throw err(400, "Choose RDP or VNC");
  const hostname = typeof value.hostname === "string" ? value.hostname.trim().toLowerCase() : "";
  if (!/^[a-z0-9][a-z0-9.:-]{0,252}$/.test(hostname)) throw err(400, "Enter the instance’s address as an IP address or host name");
  if (RESERVED_CONSOLE_HOSTS.has(hostname) || hostname.endsWith(".localhost") || /^127\./.test(hostname) || hostname === "::1" || (net.isIP(hostname) && prohibitedAddress(hostname)))
    throw err(400, "That address belongs to the LabOps server or a special-purpose network, not to an instance");
  const port = value.port == null || value.port === "" ? (value.protocol === "rdp" ? 3389 : 5900) : Number(value.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw err(400, "Port must be a whole number from 1 to 65535");
  const text = (field, max) => {
    const item = value[field] == null ? "" : value[field];
    if (typeof item !== "string" || item.length > max || /[\0\r\n]/.test(item)) throw err(400, "Console sign-in is invalid");
    return item;
  };
  if (value.acceptSelfSignedCertificate !== undefined && typeof value.acceptSelfSignedCertificate !== "boolean") throw err(400, "The certificate choice must be true or false");
  if (value.acceptSelfSignedCertificate && value.protocol !== "rdp") throw err(400, "Accepting a self-signed certificate applies to RDP only");
  // Off unless the administrator asks for it, for this instance only. It makes the broker connect
  // without checking the instance's RDP certificate.
  const acceptSelfSignedCertificate = value.acceptSelfSignedCertificate === true;
  const useSavedSignIn = value.useSavedSignIn === true, username = text("username", 128).trim(), domain = text("domain", 128).trim(), password = text("password", 512);
  if (value.protocol === "vnc") {
    if (useSavedSignIn) throw err(400, "A saved Windows sign-in can only be used with RDP");
    if (!password) throw err(400, "VNC needs its password");
    return { protocol: "vnc", hostname, port, useSavedSignIn: false, username: "", domain: "", password };
  }
  if (useSavedSignIn) return { protocol: "rdp", hostname, port, useSavedSignIn: true, username: "", domain: "", password: "", acceptSelfSignedCertificate };
  if (!username || !password) throw err(400, "RDP needs a username and password, or the saved Windows sign-in");
  return { protocol: "rdp", hostname, port, useSavedSignIn: false, username, domain, password, acceptSelfSignedCertificate };
}
const consoleRevisionKey = crypto.createHmac("sha256", GUAC_PASSWORD || "").update("LabOps console-file revision v1").digest();
const consoleChanged = () => err(409, "The VM, desktop destination or sign-in changed. Review desktop settings again.");
function readConsoleFile() {
  if (!CONSOLE) return {};
  try {
    const file = JSON.parse(fs.readFileSync(CONSOLE_FILE, "utf8"));
    if (!file || typeof file !== "object" || Array.isArray(file)) throw new Error("Invalid console mapping");
    return file;
  } catch { throw err(503, "Console credential mapping is unavailable"); }
}
async function consoleMachine(vm, connection) {
  let key = null, os = "windows";
  if (DEMO) key = await machineKey(vm, connection);
  else {
    try {
      const config = await client.request("GET", `/nodes/${encodeURIComponent(vm.node)}/qemu/${vm.vmid}/config`);
      key = configMachineKey(config, vm.vmid, connection);
      os = /^l2[46]$/.test(config?.ostype || "") ? "linux" : "windows";
    } catch { /* Existing file targets are administered independently of hardware discovery. */ }
  }
  if (connection !== activeConnection) throw consoleChanged();
  return { key, os: os || "windows" };
}
async function consoleVm(rawId, connection) {
  const id = vmid(rawId), vm = await findVm(id);
  if (!vm) throw err(404, "VM not found in the allowed inventory");
  const machine = await consoleMachine(vm, connection);
  return { vm, machine };
}
function consoleTargetStatus(id, machine, file = null, includeBinding = false) {
  const binding = consoleBinding(id), record = guestCredentialState.records[binding];
  const credential = guestCredentialState.records[credentialBinding("vm", id)];
  const platform = guestSetupRecord("vm", id).os || machine.os;
  const savedSignInAt = platform === "windows" && machine.key && credential && !vmSignInNeedsReview(id, machine.key, credential)
    ? credential.updatedAt : null;
  let target = null, revision = record?.nonce || "", reason = null;
  if (record) {
    target = decryptGuestCredential(binding, record);
    if (target.machineKey && target.machineKey !== machine.key) reason = "The VM identity changed or could not be verified.";
    if (target.useSavedSignIn && (!target.machineKey || !credential || !savedSignInAt || target.signInRevision !== credential.nonce))
      reason ||= "Review the VM’s saved Windows sign-in before using it at this destination.";
  } else {
    const entry = (file || readConsoleFile())[String(id)];
    if (entry != null) {
      revision = crypto.createHmac("sha256", consoleRevisionKey).update(JSON.stringify(entry)).digest("hex");
      try { target = fileConsoleTarget(entry); }
      catch { reason = "Ask the server operator to review this VM’s console mapping."; }
    }
  }
  const issued = durableState.desktopObservations?.[id];
  if (issued?.mappingRevision === revision && issued.machineKey && issued.machineKey !== machine.key)
    reason ||= record ? "The VM identity changed or could not be verified. Review this VM’s desktop settings." :
      "The VM identity changed or could not be verified. Ask the server operator to review the address and sign-in and update this VM’s entry in the console file.";
  const targetRevision = sha256(JSON.stringify([id, machine.key, GUAC_URL, revision, record && target?.useSavedSignIn ? credential?.nonce : null, reason]));
  const reviewRevision = sha256(JSON.stringify([targetRevision, credential?.nonce, platform, savedSignInAt]));
  return { ...(includeBinding ? { mappingRevision: revision, machineKey: machine.key } : {}), state: reason ? "review-required" : target ? "saved" : "not-configured", source: record ? "browser" : revision ? "server-file" : null,
    broker: BROKER_READY, updatedAt: record?.updatedAt || null, machineIdentified: Boolean(machine.key), savedSignInAt, reason, targetRevision, reviewRevision,
    lastIssuedAt: target && !reason && issued?.revision === targetRevision ? issued.issuedAt : null,
    ...(target ? { protocol: target.protocol, hostname: target.hostname, port: target.port,
      signIn: target.protocol === "vnc" ? "password" : target.useSavedSignIn && record ? "saved-windows-sign-in" : "own",
      acceptSelfSignedCertificate: target.acceptSelfSignedCertificate === true } : {}) };
}
async function consoleTargets() {
  const targets = {}, connection = activeConnection;
  let file = {}, fileUnavailable = false;
  try { file = readConsoleFile(); } catch { fileUnavailable = true; }
  const ids = new Set([...Object.keys(file).map(Number), ...Object.keys(guestCredentialState.records)
    .filter(binding => binding.startsWith("console:")).map(binding => Number(binding.slice(8)))]);
  if (ids.size) {
    const vms = DEMO ? client.vms : (await client.request("GET", "/cluster/resources?type=vm")).filter(vm => isAllowedQemu(vm, false));
    await Promise.all(vms.filter(vm => ids.has(vm.vmid)).map(async vm => {
      targets[vm.vmid] = consoleTargetStatus(vm.vmid, await consoleMachine(vm, connection), file);
    }));
  }
  return { broker: BROKER_READY, serverFile: CONSOLE, fileUnavailable, targets };
}
async function saveConsoleTarget(rawId, payload, req) {
  if (!BROKER_READY) throw err(409, "This server has no remote console broker configured");
  const { reviewRevision, ...input } = payload || {}, value = validateConsoleInput(input);
  const { vm, machine } = await consoleVm(rawId, activeConnection), id = vm.vmid;
  ownerSession(req);
  const current = consoleTargetStatus(id, machine);
  if (!machine.key) throw err(409, "LabOps could not verify the VM identity. Review Proxmox hardware and VM audit access before saving desktop settings.");
  if (current.reviewRevision !== reviewRevision) throw consoleChanged();
  value.machineKey = machine.key;
  if (value.useSavedSignIn) {
    if (!current.savedSignInAt) throw err(409, "Save a Windows sign-in for this VM first, or enter a separate desktop sign-in.");
    value.signInRevision = guestCredentialState.records[credentialBinding("vm", id)].nonce;
  }
  const binding = consoleBinding(id);
  const next = { ...guestCredentialState, records: { ...guestCredentialState.records, [binding]: encryptGuestCredential(binding, value) } };
  atomicWriteJson(GUEST_CREDENTIAL_STORE, next);
  guestCredentialState = next;
  audit("console.target_saved", { vmid: id, protocol: value.protocol, signIn: value.useSavedSignIn ? "saved-windows-sign-in" : "own", acceptSelfSignedCertificate: Boolean(value.acceptSelfSignedCertificate) });
  return consoleTargetStatus(id, machine);
}
async function removeConsoleTarget(rawId, payload, req) {
  const { vm, machine } = await consoleVm(rawId, activeConnection), id = vm.vmid;
  ownerSession(req);
  if (consoleTargetStatus(id, machine).reviewRevision !== payload?.reviewRevision) throw consoleChanged();
  if (guestCredentialState.records[consoleBinding(id)]) {
    const next = { ...guestCredentialState, records: { ...guestCredentialState.records } };
    delete next.records[consoleBinding(id)];
    atomicWriteJson(GUEST_CREDENTIAL_STORE, next);
    guestCredentialState = next;
    audit("console.target_removed", { vmid: id });
  }
  return consoleTargetStatus(id, machine);
}
function loadConsoleTarget(id, file) {
  const saved = guestCredentialState.records[consoleBinding(id)];
  if (!saved) return fileConsoleTarget(file[String(id)]);
  const target = decryptGuestCredential(consoleBinding(id), saved);
  if (!target.useSavedSignIn) return target;
  const { username, domain, password } = guestCredentialForVm(id);
  return { ...target, username, domain, password };
}
function fileConsoleTarget(target) {
  if (!target || typeof target !== "object") throw err(404, "No console mapping exists for this VM");
  if (!["rdp", "vnc"].includes(target.protocol)) throw err(400, "Console protocol must be rdp or vnc");
  if (typeof target.hostname !== "string" || !/^[A-Za-z0-9][A-Za-z0-9.:-]{0,252}$/.test(target.hostname))
    throw err(400, "Console hostname is invalid");
  const port = bounded(target.port || (target.protocol === "rdp" ? 3389 : 5900), "Console port", 1, 65535);
  if (target.protocol === "rdp" && (typeof target.username !== "string" || !target.username || typeof target.password !== "string" || !target.password))
    throw err(400, "RDP console mapping requires username and password");
  if (target.protocol === "vnc" && (typeof target.password !== "string" || !target.password))
    throw err(400, "VNC console mapping requires a password");
  return { ...target, port };
}
const sessionTimers = new Map();
function persistSessions() {
  persistState();
}
function ownedSession(session) {
  return session.username.startsWith(`labops-${durableState.ownerId}-`);
}
function consoleCleanupRows() {
  return durableState.sessions.filter(s => s.state === "manual-reconciliation").map(s => ({
    id: s.id, username: s.username, vmid: s.vmid ?? null, dataSource: s.dataSource,
    connectionId: s.connectionId, expiresAt: s.expiresAt,
  }));
}
async function inspectConsoleCleanup(req, id) {
  const session = durableState.sessions.find(s => s.id === id && s.state === "manual-reconciliation");
  if (!session) throw err(404, "This console session no longer needs inspection. Refresh Activity.");
  if (!ownedSession(session)) throw err(409, "This session’s recorded ownership could not be verified.");
  if (!BROKER_READY) throw err(409, "The configured console broker is unavailable. Check its connection settings and try the inspection again.");
  let connection, user;
  try {
    const fresh = await guacAdmin();
    if (fresh.dataSource !== session.dataSource)
      throw err(409, "The current broker uses a different data source. Check the original broker for this session.");
    const base = "/api/session/data/" + encodeURIComponent(session.dataSource);
    const query = "?token=" + encodeURIComponent(fresh.authToken);
    const records = await guacRequest("GET", base + "/connections" + query);
    if (!records || typeof records !== "object" || Array.isArray(records) ||
        Object.values(records).some(record => typeof record?.name !== "string"))
      throw new Error("Incomplete broker response");
    const matches = Object.keys(records).filter(key => records[key].name === session.username);
    if (session.connectionId && Object.hasOwn(records, session.connectionId) && records[session.connectionId].name !== session.username)
      connection = "different-name";
    else if (matches.length > 1) connection = "multiple";
    else if (!matches.length) connection = "absent";
    else if (session.connectionId && matches[0] !== session.connectionId) connection = "different-id";
    else connection = "matched";
    try {
      const record = await guacRequest("GET", base + "/users/" + encodeURIComponent(session.username) + query);
      if (typeof record?.username !== "string") throw new Error("Incomplete broker response");
      user = record.username === session.username ? "matched" : "different-name";
    } catch (error) {
      if (error.status !== 404) throw error;
      user = "absent";
    }
  } catch (error) {
    if (error.status === 409) throw error;
    ownerSession(req);
    return { error: "Broker inspection was incomplete. Check the broker connection and its permission to read connections and users, then inspect again." };
  }
  ownerSession(req);
  if (!durableState.sessions.includes(session) || session.state !== "manual-reconciliation")
    throw err(409, "This session changed during inspection. Refresh Activity.");
  return { connection, user, checkedAt: new Date().toISOString() };
}
async function getConsoleRecord(path) {
  try {
    const record = await guacRequest("GET", path);
    if (!record || typeof record !== "object" || Array.isArray(record))
      throw new Error("Console broker returned an incomplete record during cleanup");
    return record;
  } catch (error) { if (error.status === 404) return null; throw error; }
}
async function cleanupConsole(session) {
  if (!ownedSession(session)) throw new Error("Refusing to reconcile a console resource not owned by this application state");
  const timer = sessionTimers.get(session.id);
  if (timer) clearTimeout(timer);
  sessionTimers.delete(session.id);
  session.state = "cleanup-pending";
  persistSessions();
  try {
    const fresh = await guacAdmin();
    if (fresh.dataSource !== session.dataSource) throw new Error("The current broker data source differs from the recorded console session");
    const token = encodeURIComponent(fresh.authToken), ds = encodeURIComponent(session.dataSource);
    if (!session.connectionId) {
      const connections = await getConsoleRecord(`/api/session/data/${ds}/connections?token=${token}`);
      if (!connections || Object.values(connections).some(value => typeof value?.name !== "string"))
        throw new Error("Console broker returned an incomplete connection list during cleanup");
      const matches = Object.entries(connections).filter(([, value]) => value.name === session.username);
      if (matches.length > 1) throw new Error("Multiple exact-name owned console connections require manual reconciliation");
      if (matches.length === 1) session.connectionId = String(matches[0][0]);
      persistSessions();
    }
    if (session.connectionId) {
      const connection = await getConsoleRecord(`/api/session/data/${ds}/connections/${encodeURIComponent(session.connectionId)}?token=${token}`);
      if (connection && connection.name !== session.username)
        throw new Error("Stored console connection ID no longer names the owned resource");
      if (connection) await guacRequest("DELETE", `/api/session/data/${ds}/connections/${encodeURIComponent(session.connectionId)}?token=${token}`);
    }
    const user = await getConsoleRecord(`/api/session/data/${ds}/users/${encodeURIComponent(session.username)}?token=${token}`);
    if (user && user.username !== session.username)
      throw new Error("Stored console username no longer names the owned resource");
    if (user) await guacRequest("DELETE", `/api/session/data/${ds}/users/${encodeURIComponent(session.username)}?token=${token}`);
    durableState.sessions = durableState.sessions.filter((item) => item.id !== session.id);
    persistSessions();
  } catch (error) {
    session.state = "manual-reconciliation";
    session.recoveryNote = "Automatic cleanup could not prove and remove every exact application-owned resource. Inspect this named session manually.";
    persistSessions();
    audit("console.cleanup.failed", { sessionId: session.id, error: clean(error) });
  }
}
function scheduleConsoleExpiry(session) {
  const delay = Math.max(0, Date.parse(session.expiresAt) - Date.now());
  const timer = setTimeout(() => cleanupConsole(session), Math.min(delay, 2147483647));
  timer.unref();
  sessionTimers.set(session.id, timer);
}
class ConsoleGrantError extends Error {
  status = 502;
  userMessage = "The console service could not grant temporary console access. The VM connection was never started.";
}
async function openConsole(raw, b, requestedBy = null, recheck = null, assignmentKey = null) {
  if (!BROKER_READY) throw err(403, "Remote consoles are disabled by configuration");
  const id = vmid(raw), connection = activeConnection;
  confirm(b.confirmation, `OPEN CONSOLE ${id}`);
  async function reviewedTarget(expectedRevision, forDispatch = false) {
    const { vm, machine } = await consoleVm(id, connection);
    if (recheck) recheck();
    if (assignmentKey && assignmentKey !== machine.key) throw err(403, "Access to this machine is not available");
    if (vm.status !== "running") throw err(409, "VM must be running before opening a console");
    const file = guestCredentialState.records[consoleBinding(id)] ? null : readConsoleFile();
    const status = consoleTargetStatus(id, machine, file, true);
    if (status.state === "not-configured") throw err(404, "Remote console is not set up for this instance");
    if (status.reason) throw err(409, assignmentKey ? "Ask a LabOps owner to review remote desktop for this VM." : status.reason);
    if (expectedRevision !== undefined && status.targetRevision !== expectedRevision) throw consoleChanged();
    return forDispatch ? loadConsoleTarget(id, file) : status;
  }
  const reviewed = await reviewedTarget(b.targetRevision);
  let admin;
  try { admin = await guacAdmin(); }
  catch (cause) { throw new ConsoleGrantError("Broker authentication failed", { cause }); }
  const target = await reviewedTarget(reviewed.targetRevision, true),
    adminToken = encodeURIComponent(admin.authToken), ds = encodeURIComponent(admin.dataSource),
    sessionName = `labops-${durableState.ownerId}-${crypto.randomBytes(8).toString("hex")}`,
    sessionPassword = crypto.randomBytes(32).toString("base64url"),
    now = new Date(), expiresAt = new Date(now.getTime() + CONSOLE_TTL_MS).toISOString();
  const session = {
    id: crypto.randomUUID(), username: sessionName, vmid: id, requestedBy, connectionId: null,
    dataSource: admin.dataSource, state: "creating", createdAt: now.toISOString(), expiresAt,
  };
  durableState.sessions.push(session);
  persistSessions();
  try {
    const connection = await guacRequest("POST", `/api/session/data/${ds}/connections?token=${adminToken}`, {
      parentIdentifier: "ROOT", name: sessionName, protocol: target.protocol,
      parameters: { hostname: target.hostname, port: String(target.port), username: target.username || "", password: target.password, domain: target.domain || "", "ignore-cert": target.protocol === "rdp" && target.acceptSelfSignedCertificate === true ? "true" : "false" },
      attributes: { "max-connections": "1", "max-connections-per-user": "1" },
    });
    session.connectionId = String(connection?.identifier || "");
    if (!session.connectionId) throw err(502, "Remote console connection creation failed");
    session.state = "connection-created";
    persistSessions();
    await guacRequest("POST", `/api/session/data/${ds}/users?token=${adminToken}`, {
      username: sessionName, password: sessionPassword,
      attributes: { disabled: "", expired: "", "access-window-start": "", "access-window-end": "", "valid-from": "", "valid-until": "", timezone: null },
    });
    session.state = "user-created";
    persistSessions();
    try {
      // Guacamole 1.5.5 consumes application/json for this patch document.
      await guacRequest("PATCH", `/api/session/data/${ds}/users/${encodeURIComponent(sessionName)}/permissions?token=${adminToken}`, [
        { op: "add", path: `/connectionPermissions/${session.connectionId}`, value: "READ" },
      ]);
    } catch (cause) {
      throw new ConsoleGrantError(cause.message, { cause });
    }
    const scoped = await guacRequest("POST", "/api/tokens", { username: sessionName, password: sessionPassword }, "application/x-www-form-urlencoded");
    if (!scoped?.authToken) throw err(502, "Scoped remote console authentication failed");
    await reviewedTarget(reviewed.targetRevision);
    if (Date.now() >= Date.parse(expiresAt))
      throw err(409, "Temporary desktop access expired before it could be issued. Open the desktop again.");
    const issuedAt = new Date().toISOString();
    session.state = "active";
    durableState.desktopObservations ||= {};
    durableState.desktopObservations[id] = { revision: reviewed.targetRevision, mappingRevision: reviewed.mappingRevision, machineKey: reviewed.machineKey, issuedAt };
    persistSessions();
    scheduleConsoleExpiry(session);
    const clientId = Buffer.from(`${session.connectionId}\u0000c\u0000${admin.dataSource}`).toString("base64");
    audit("console.session.opened", { requestedBy, sessionId: session.id, vmid: id, protocol: target.protocol, expiresInMs: CONSOLE_TTL_MS, certificateVerificationRequested: target.protocol === "rdp" && target.acceptSelfSignedCertificate !== true });
    return { desktopOutcome: "unconfirmed", issuedAt, url: `/guacamole/#/client/${encodeURIComponent(clientId)}?token=${encodeURIComponent(scoped.authToken)}`, expiresAt, protocol: target.protocol };
  } catch (error) {
    await cleanupConsole(session);
    if (!(error instanceof ConsoleGrantError) && error.status >= 500)
      error = new ConsoleGrantError("Broker failed to issue temporary access", { cause:error });
    if (session.state === "manual-reconciliation") {
      if (!(error instanceof ConsoleGrantError)) {
        const failure = new ConsoleGrantError("Console resources require inspection", { cause: error });
        failure.status = error.status || 502;
        if (failure.status < 500) failure.userMessage = clean(error);
        error = failure;
      }
      error.userMessage += " An owner can inspect the temporary resources in Activity → Console cleanup.";
    }
    throw error;
  }
}
function body(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (c) => {
      raw += c;
      if (raw.length > 65536)
        req.destroy(err(413, "Request body is too large"));
    });
    req.on("end", () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(err(400, "Request body must be valid JSON"));
      }
    });
    req.on("error", reject);
  });
}
function send(res, status, payload) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(JSON.stringify(payload));
}
setInterval(() => clearPendingInstallerUploads(), 5 * 60 * 1000).unref();
const server = http.createServer((req, res) => requestActor.run({}, () => handleRequest(req, res)));
// Node ends any request that takes more than five minutes to arrive. An installer upload can be large and the link slow.
server.requestTimeout = 30 * 60 * 1000;
async function handleRequest(req, res) {
  let path = "[malformed]";
  try {
    const origin = req.headers.origin;
    if (origin && ORIGINS.includes(origin))
      res.setHeader("Access-Control-Allow-Origin", origin);
    if (req.method === "OPTIONS") {
      if (!origin || !ORIGINS.includes(origin))
        return send(res, 403, { error: "Origin is not allowed" });
      res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type,X-Api-Key");
      return send(res, 204, {});
    }
    let url;
    try {
      url = new URL(req.url, "http://localhost");
    } catch {
      throw err(400, "Request URL is malformed");
    }
    path = url.pathname;
    if (path === "/health" && req.method === "GET")
      return send(res, 200, {
        status: "ok",
        mode: DEMO ? "demo" : "real",
        timestamp: new Date().toISOString(),
      });
    if (path === "/version" && req.method === "GET") {
      const settings = labopsUpdates.readSettings();
      return send(res, 200, { ...labopsVersion.summary({ channel: settings.channel }) });
    }
    if (path === "/updates/status" && req.method === "GET") {
      ownerSession(req);
      const settings = labopsUpdates.readSettings();
      return send(res, 200, { settings, status: labopsUpdates.readStatus(), updater: labopsUpdates.readUpdater(), whatsNew: labopsUpdates.whatsNew(), version: labopsVersion.summary({ channel: settings.channel }) });
    }
    if (path === "/updates/check" && req.method === "GET") {
      ownerSession(req);
      const settings = labopsUpdates.readSettings();
      const result = await labopsVersion.checkReleases({ channel: settings.channel });
      labopsUpdates.recordCheck(result);
      return send(res, 200, result);
    }
    if (path === "/updates/whats-new/seen" && req.method === "POST") {
      const owner = ownerSession(req);
      if (!originAllowed(req)) throw err(403, "Origin is not allowed");
      requireCsrf(req, owner);
      labopsUpdates.markWhatsNewSeen();
      return send(res, 200, { ok: true });
    }
    if (path === "/updates/whats-new" && req.method === "GET") {
      // Highlights for one version: the running one (from the CHANGELOG in the image) or the one on
      // offer (from its release notes). Owner-only like the rest of Software updates.
      ownerSession(req);
      const current = labopsVersion.readAppVersion();
      const asked = String(url.searchParams.get("version") || current).replace(/^v/, "");
      if (!labopsVersion.parseSemver(asked)) throw err(400, "version must look like 1.2.3");
      let notes = labopsVersion.changelogNotes(asked);
      let source = notes ? "changelog" : "";
      const last = labopsUpdates.readSettings().lastResult;
      if (!notes && last && last.latest && last.latest.version === asked && last.latest.notes) {
        notes = labopsVersion.cleanNotes(last.latest.notes);
        source = "release";
      }
      const releaseUrl = last && last.latest && last.latest.version === asked && last.latest.url
        ? last.latest.url : `https://github.com/${labopsVersion.REPO}/releases/tag/v${asked}`;
      return send(res, 200, { version: asked, current: asked === current, notes, source, url: releaseUrl });
    }
    if (path === "/updates/channel" && req.method === "POST") {
      const owner = ownerSession(req);
      if (!originAllowed(req)) throw err(403, "Origin is not allowed");
      requireCsrf(req, owner);
      const input = await body(req);
      const next = labopsUpdates.setChannel(input.channel);
      audit("updates.channel_set", { username: owner.user.username, channel: next.channel });
      return send(res, 200, next);
    }
    if (path === "/updates/upgrade" && req.method === "POST") {
      const owner = ownerSession(req);
      if (!originAllowed(req)) throw err(403, "Origin is not allowed");
      requireCsrf(req, owner);
      const input = await body(req);
      const intent = labopsUpdates.requestUpgrade({ targetVersion: input.targetVersion, image: input.image, requestedBy: owner.user.username });
      audit("updates.upgrade_requested", { username: owner.user.username, fromVersion: intent.fromVersion, targetVersion: intent.targetVersion, id: intent.id });
      return send(res, 202, { requested: true, intent });
    }
    if (path === "/updates/rollback" && req.method === "POST") {
      const owner = ownerSession(req);
      if (!originAllowed(req)) throw err(403, "Origin is not allowed");
      requireCsrf(req, owner);
      const intent = labopsUpdates.requestRollback({ requestedBy: owner.user.username });
      audit("updates.rollback_requested", { username: owner.user.username, id: intent.id });
      return send(res, 202, { requested: true, intent });
    }
    if (path === "/auth/setup/status" && req.method === "GET") {
      const setupRequired = authState.users.length === 0;
      const browserSetupAvailable = setupRequired && BROWSER_SETUP && SETUP_MODE === "local" && setupProxyTrusted(req) && Boolean(setupRequestOrigin(req));
      return send(res, 200, {
        setupRequired,
        browserSetupAvailable,
        pairingRequired: setupRequired && BROWSER_SETUP && SETUP_MODE === "pairing",
        ...(browserSetupAvailable ? { csrfToken: issueSetupGrant(res) } : {}),
      });
    }
    if (path === "/auth/setup/pair" && req.method === "POST") {
      if (authState.users.length) return send(res, 404, { error: "Not found" });
      const address = clientAddress(req);
      if (rateLimited(address)) return send(res, 429, { error: "Too many attempts; try again later" });
      const supplied = await body(req);
      if (!exchangePairingCode(req, supplied.code)) {
        failedLogin(address);
        return send(res, 401, { error: "Pairing code is invalid or expired" });
      }
      clearLoginFailures(address);
      return send(res, 200, { ok: true, csrfToken: issueSetupGrant(res) });
    }
    if (path === "/auth/setup" && req.method === "POST") {
      if (authState.users.length) return send(res, 404, { error: "Not found" });
      if (!BROWSER_SETUP || !setupRequestOrigin(req, true) || (SETUP_MODE === "local" && !setupProxyTrusted(req)))
        return send(res, 403, { error: "Browser setup is not authorized for this origin" });
      const address = clientAddress(req);
      if (rateLimited(address)) return send(res, 429, { error: "Too many attempts; try again later" });
      if (!consumeSetupGrant(req)) {
        failedLogin(address);
        return send(res, 403, { error: "Setup session expired; reload LabOps and try again" });
      }
      const supplied = await body(req);
      createFirstAdmin(supplied, address);
      // Stay signed in: the person who just created the administrator goes straight on to setup.
      const session = loginUser(supplied.username.trim(), supplied.password, address, { req });
      res.setHeader("Set-Cookie", [cookie("", 0, SETUP_COOKIE), ...(session ? [cookie(session.rawToken, SESSION_ABSOLUTE_MS)] : [])]);
      if (session) audit("auth.login_succeeded", { username: session.user.username, via: "setup" });
      return send(res, 201, { ok: true, ...(session ? { signedIn: true, username: session.user.username, role: session.user.role,
        mustChangePassword: session.user.mustChangePassword, csrfToken: csrfFor(session.rawToken) } : {}) });
    }
    if (path === "/auth/setup/recovery" && req.method === "POST") {
      if (authState.users.length) return send(res, 404, { error: "Not found" });
      if (!setupProxyTrusted(req) || !setupRequestOrigin(req, NETWORK_INSTALL))
        return send(res, 403, { error: "Recovery setup is available only through the approved local LabOps address" });
      const address = clientAddress(req);
      if (rateLimited(address)) return send(res, 429, { error: "Too many attempts; try again later" });
      if (!safeEqualText(req.headers["x-setup-token"], SETUP_TOKEN)) {
        failedLogin(address);
        return send(res, 401, { error: "Setup authorization failed" });
      }
      createFirstAdmin(await body(req), address);
      return send(res, 201, { ok: true });
    }
    if (path === "/auth/login" && req.method === "POST") {
      if (!originAllowed(req)) return send(res, 403, { error: "Origin is not allowed" });
      if (!authState.users.length) return send(res, 503, { error: "Initial administrator setup is required" });
      const address = clientAddress(req);
      if (rateLimited(address)) {
        res.setHeader("Retry-After", "900");
        return send(res, 429, { error: "Too many attempts; try again later" });
      }
      const b = await body(req), remember = b.remember === true;
      const result = loginUser(b.username, b.password, address, { remember, req });
      if (!result) return send(res, 401, { error: "Invalid username or password" });
      res.setHeader("Set-Cookie", [...(cookies(req)[NO_AUTOLOGIN_COOKIE] ? [cookie("", 0, NO_AUTOLOGIN_COOKIE)] : []), sessionCookie(result.session, result.rawToken, req)]);
      audit("auth.login_succeeded", { username: result.user.username, ...(remember ? { remembered: true } : {}) });
      return send(res, 200, { ok: true, username: result.user.username, role: result.user.role, mustChangePassword: result.user.mustChangePassword, csrfToken: csrfFor(result.rawToken) });
    }
    if (path === "/auth/passkey/options" && req.method === "POST") {
      if (!originAllowed(req)) return send(res, 403, { error: "Origin is not allowed" });
      if (!authState.users.length) return send(res, 503, { error: "Initial administrator setup is required" });
      const address = clientAddress(req);
      if (rateLimited(address)) { res.setHeader("Retry-After", "900"); return send(res, 429, { error: "Too many attempts; try again later" }); }
      const env = passkeyEnv(req);
      if (!env.available) return send(res, 400, { error: env.message });
      const options = await passkeyLib.authenticationOptions({ env });
      return send(res, 200, { options, challengeId: passkeyChallenges.put({ kind: "auth", challenge: options.challenge, rpId: env.rpId, origin: env.origin }) });
    }
    if (path === "/auth/passkey/verify" && req.method === "POST") {
      if (!originAllowed(req)) return send(res, 403, { error: "Origin is not allowed" });
      const address = clientAddress(req);
      if (rateLimited(address)) { res.setHeader("Retry-After", "900"); return send(res, 429, { error: "Too many attempts; try again later" }); }
      const b = await body(req), entry = passkeyChallenges.take(b.challengeId, "auth"), env = passkeyEnv(req);
      if (!entry || !env.available || entry.rpId !== env.rpId || entry.origin !== env.origin)
        return send(res, 400, { error: "Passkey sign-in timed out. Try again." });
      const credentialId = typeof b.response?.id === "string" ? b.response.id : "";
      const holder = authState.users.find((item) => (item.passkeys || []).some((key) => key.id === credentialId));
      const key = holder && holder.passkeys.find((item) => item.id === credentialId && item.rpId === env.rpId);
      const handle = b.response?.response?.userHandle;
      const verified = key && !holder.disabled && (handle === undefined || handle === null || handle === holder.passkeyUserId)
        ? await passkeyLib.verifyAuthentication({ env, challenge: entry.challenge, response: b.response, key }) : null;
      if (!verified) {
        failedLogin(address);
        return send(res, 401, { error: "That passkey was not accepted. Use your password instead, or add the passkey again." });
      }
      clearLoginFailures(address);
      const user = updateUser(holder.username, (item) => ({ ...item, passkeys: item.passkeys.map((entryKey) => entryKey.id !== key.id ? entryKey
        : { ...entryKey, counter: verified.newCounter, lastUsedAt: new Date().toISOString(), deviceType: verified.deviceType || entryKey.deviceType, backedUp: verified.backedUp ?? entryKey.backedUp }) }));
      const remember = b.remember === true, result = issueSession(user, { remember, req, via: "passkey" });
      res.setHeader("Set-Cookie", [...(cookies(req)[NO_AUTOLOGIN_COOKIE] ? [cookie("", 0, NO_AUTOLOGIN_COOKIE)] : []), sessionCookie(result.session, result.rawToken, req)]);
      audit("auth.login_succeeded", { username: user.username, via: "passkey", ...(remember ? { remembered: true } : {}) });
      return send(res, 200, { ok: true, username: user.username, role: user.role, mustChangePassword: user.mustChangePassword, csrfToken: csrfFor(result.rawToken) });
    }
    if (path === "/auth/session" && req.method === "GET") {
      let auth = sessionAuth(req);
      // Signed out is an answer, not an error: the sign-in page asks this on every load.
      if (!auth) auth = await tailscaleAutoLogin(req, res);
      if (!auth) { const env = passkeyEnv(req); return send(res, 200, { ok: true, signedIn: false, passkeys: env.available ? { available: true } : { available: false, reason: env.reason, message: env.message } }); }
      refreshRememberCookie(req, res, auth);
      return send(res, 200, { ok: true, signedIn: true, via: auth.session.via || "password", remembered: auth.session.remember === true, username: auth.username, role: auth.user.role, mustChangePassword: auth.user.mustChangePassword, csrfToken: csrfFor(auth.rawToken) });
    }
    if (path === "/auth/logout" && req.method === "POST") {
      if (!originAllowed(req)) return send(res, 403, { error: "Origin is not allowed" });
      const auth = sessionAuth(req);
      if (!auth) {
        res.setHeader("Set-Cookie", cookie("", 0));
        return send(res, 401, { error: "Unauthorized" });
      }
      requireCsrf(req, auth);
      authState.sessions = authState.sessions.filter((item) => item !== auth.session);
      persistAuth();
      // Signing out must stick: the marker stops Tailscale auto-login from signing straight back in.
      res.setHeader("Set-Cookie", [...(tailscaleStore.get().enabled ? [`${NO_AUTOLOGIN_COOKIE}=1; Path=/; HttpOnly; SameSite=Strict${SECURE_COOKIES ? "; Secure" : ""}`] : []), cookie("", 0)]);
      audit("auth.logout", { username: auth.username });
      return send(res, 200, { ok: true });
    }
    const auth = sessionAuth(req) || serviceAuth(req);
    if (!auth)
      return send(res, 401, { error: "Unauthorized" });
    // A second tab may have signed in as another person using the same cookie jar.
    if (auth.type === "session" && req.method === "GET" && req.headers["x-csrf-token"] &&
        !safeEqualText(req.headers["x-csrf-token"], csrfFor(auth.rawToken)))
      throw err(401, "The signed-in account changed. Reload this tab");
    requestActor.getStore().username = auth.username || null;
    refreshRememberCookie(req, res, auth);
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
      if (auth.type === "session" && !originAllowed(req)) return send(res, 403, { error: "Origin is not allowed" });
      requireCsrf(req, auth);
    }
    if (path === "/auth/password" && req.method === "POST") {
      const data = await body(req), current = activeSession(req);
      if (!data || typeof data !== "object" || Array.isArray(data)) throw err(400, "Invalid password change request");
      checkAdministratorPassword(current.username, data.currentPassword, clientAddress(req));
      commitAccount(setPersonPassword({ ...current.user, revision: current.user.revision + 1 }, data.password, false), current.user, current.username, "password-changed");
      res.setHeader("Set-Cookie", cookie("", 0));
      audit("auth.password_changed", { username: current.username });
      return send(res, 200, { ok: true, ...await revokePersonConsoles(current.username) });
    }
    if (auth.user?.mustChangePassword) throw err(403, "Choose your own password to continue");
    if (path.startsWith("/auth/") && auth.type === "session") {
      await easySignInRoute(req, res, path, auth);
      if (res.writableEnded) return;
    }
    if (auth.user?.role === "operator") return await operatorRoute(req, res, path, auth);
    // First-run wizard and getting-started checklist state (owner only, per installation).
    if (path === "/onboarding" && req.method === "GET") {
      ownerSession(req);
      return send(res, 200, readOnboarding());
    }
    if (path === "/onboarding" && req.method === "POST") {
      const owner = ownerSession(req);
      const input = await body(req), next = { ...readOnboarding() };
      // Kept per installation (not per browser), so the checklist reads the same on every address and device.
      for (const key of ["wizardDone", "checklistDismissed", "simSetupSeen"]) if (typeof input[key] === "boolean") next[key] = input[key];
      next.updatedAt = new Date().toISOString();
      atomicWriteJson(ONBOARDING_FILE, next);
      audit("onboarding.updated", { username: owner.user.username, wizardDone: next.wizardDone, checklistDismissed: next.checklistDismissed, simSetupSeen: next.simSetupSeen });
      return send(res, 200, next);
    }
    const assignmentTarget = path.match(/^\/people\/assignment-targets\/(\d+)$/);
    if (assignmentTarget && req.method === "GET") {
      if (auth.type !== "session") throw err(403, "Owner access required");
      ownerSession(req);
      const id = vmid(assignmentTarget[1]);
      const machines = await identifyMachines([id]);
      return send(res, 200, { vmid:id, assignable:machines.has(id) });
    }
    const personRoute = path.match(/^\/people(?:\/([A-Za-z0-9._-]+))?$/);
    if (personRoute) {
      if (auth.type !== "session") throw err(403, "Owner access required");
      ownerSession(req);
      if (path === "/people" && req.method === "GET") return send(res, 200, { people: authState.users.map(accountInfo), changes: (authState.changes || []).slice().reverse() });
      if (req.method === "POST") return send(res, personRoute[1] ? 200 : 201, await savePerson(req, personRoute[1] || null, await body(req)));
      throw err(405, "Unsupported account request");
    }
    if ((path.startsWith("/settings/proxmox") || path === "/settings/management") && auth.type !== "session")
      return send(res, 403, { error: "Administrator session required" });
    const profileRoute = path.match(/^\/guest-sign-ins(?:\/([a-f0-9-]{36}))?$/);
    if (profileRoute) {
      if (auth.type !== "session") throw err(403, "Owner access required");
      ownerSession(req);
      const id = profileRoute[1];
      if (!id && req.method === "GET") {
        let profiles = guestCredentialState.profiles || [];
        if (url.searchParams.get("for") === "image-user") profiles = profiles.filter(profile => {
          const { username, domain } = decryptGuestCredential("profile:" + profile.id, profile.secret);
          return localImageUserName(profile.platform, username, domain);
        });
        return send(res, 200, { profiles: profiles.map(profileSummary) });
      }
      if (!id && req.method === "POST") return send(res, 201, updateGuestProfile(req, null, await body(req)));
      if (id && ["PUT", "DELETE"].includes(req.method)) return send(res, 200, updateGuestProfile(req, id, await body(req), req.method === "DELETE"));
      throw err(405, "Unsupported guest sign-in request");
    }
    let credentialMatch = path.match(/^\/guest-credentials\/(vms|templates|image-builds)\/(\d+)$/);
    if (credentialMatch) {
      if (auth.type !== "session") return send(res, 403, { error: "Administrator session required" });
      const kind = { vms: "vm", templates: "template", "image-builds": "image" }[credentialMatch[1]];
      if (req.method === "GET") return send(res, 200, await guestCredentialTargetStatus(kind, credentialMatch[2]));
      if (req.method === "PUT") return send(res, 200, await saveGuestCredential(kind, credentialMatch[2], await body(req), req));
    }
    const vmAccounts = path.match(/^\/vms\/(\d+)\/guest-accounts(\/inspect|\/recheck)?$/);
    if (vmAccounts && req.method === "POST") {
      ownerSession(req);
      const read = vmAccounts[2];
      if (!read) mutation();
      const data = await body(req);
      const result = await withAccountTarget(req, vmAccounts[1], context => {
        if (read === "/recheck") return recheckAccountTask(context, data);
        return read ? inspectVmAccounts(context, data) : changeVmAccount(context, data);
      });
      return send(res, read ? 200 : 202, read ? result : { task:result });
    }
    const setupMatch = path.match(/^\/(vms|image-builds)\/(\d+)\/guest-setup(?:\/(check|verify|certificate|address|os|winrm|winrm-status))?$/);
    if (setupMatch) {
      if (auth.type !== "session") return send(res, 403, { error: "Administrator session required" });
      const kind = setupMatch[1] === "vms" ? "vm" : "image", id = setupMatch[2], part = setupMatch[3];
      ownerSession(req);
      if (!part && req.method === "GET") return send(res, 200, await guestReadiness(kind, id, url.searchParams.get("passive") === "1"));
      if (["check","certificate","verify"].includes(part) && req.method === "POST")
        return send(res, 200, await checkGuest(kind, id, req, part, part === "verify" ? await body(req) : {}));
      if (part === "winrm-status" && req.method === "POST") return send(res, 200, await reconcileGuestWinrm(kind, id, req));
      if (part === "certificate" && req.method === "PUT") return send(res, 200, await confirmGuestCertificate(kind, id, await body(req), req));
      if (part === "certificate" && req.method === "DELETE") return send(res, 200, await forgetGuestCertificate(kind, id));
      if (part === "address" && req.method === "PUT") return send(res, 200, await chooseGuestAddress(kind, id, await body(req)));
      if (part === "winrm" && req.method === "POST") return send(res, 200, await enableGuestWinrm(kind, id, await body(req), req));
      if (part === "os" && req.method === "PUT") return send(res, 200, await chooseGuestOs(kind, id, await body(req)));
    }
    const controlRoute = path.match(/^\/vms\/(\d+)\/sophos\/controls$/);
    if (path === "/sophos/simulations" || path.startsWith("/sophos/simulations/")) {
      if (auth.type !== "session") throw err(403, "Owner access required");
      ownerSession(req);
      if (path === "/sophos/simulations" && req.method === "GET")
        return send(res, 200, simulations.snapshot());
      if (path === "/sophos/simulations/settings" && req.method === "GET")
        return send(res, 200, simSettings.get());
      if (path === "/sophos/simulations/pilot/catalog" && req.method === "GET")
        return send(res, 200, { catalog: await simulations.pilotCatalog() });
      if (path === "/sophos/simulations/detect-pack/catalog" && req.method === "GET") {
        let logVariety = []; try { logVariety = containerLogVariety.varietyCatalog(); } catch {}
        const catalog = detectCatalog.buildCatalog({ manifest: detectCatalog.loadManifest(), pilot: DETECT_PILOT, logVariety });
        // Live licence status for the product rail, Overview cards and Setup. GET-only, cached in sophos.
        try { catalog.licenses = await sophos.railLicenses(); }
        catch { catalog.licenses = { status: "unknown", reason: "unavailable", products: {} }; }
        return send(res, 200, catalog);
      }
      if (path === "/sophos/simulations/detect-pack/targets" && req.method === "GET")
        return send(res, 200, await detectTargets());
      if (path === "/sophos/simulations/demo-data" && req.method === "GET")
        return send(res, 200, await demoDataView());
      if (path === "/sophos/simulations/live" && req.method === "GET")
        return send(res, 200, await liveTargets());
      const packVm = path.match(/^\/sophos\/simulations\/detect-pack\/vms\/(\d+)$/);
      if (packVm && req.method === "GET") {
        // Saved pack state for one VM (running or not), for the VM's Software list. No guest contact.
        const { vm } = await guestTarget("vm", Number(packVm[1]));
        const os = await detectTargetOs(vm);
        return send(res, 200, { vmid: vm.vmid, name: vm.name || ("VM " + vm.vmid), running: vm.status === "running", os, ...packView(vm.vmid, os) });
      }
      if (path === "/sophos/simulations/detect-pack/schedules" && req.method === "GET")
        return send(res, 200, { schedules: detectScheduleStore.list(), runs: detectScheduleStore.runs() });
      if (path === "/sophos/simulations/detect-pack/chains" && req.method === "GET")
        return send(res, 200, detectChainsView());
      if (path === "/sophos/simulations/detect-pack/fusion-detections" && req.method === "GET") {
        // Every Fusion detection in the window, attributed to a sim or marked as another device. Read-only.
        return send(res, 200, await fusionDetectionsReadback({ since: url.searchParams.get("since") || "" }));
      }
      if (path === "/sophos/simulations/detect-pack/ai-defense-receipt" && req.method === "GET") {
        // Read-only: did the latest GenAI log batch land in AI Defense, and did it make a new finding or join an open one?
        return send(res, 200, await fusionAiDefenseReceipt({ run: url.searchParams.get("run") || "" }));
      }
      if (path === "/sophos/simulations/detect-pack/fusion-results" && req.method === "GET") {
        // "Result in Fusion" per sim (IA v2 phase 3). Read-only: one detection-search GraphQL query when at
        // least one sim was run or sent; otherwise no Sophos call at all. Nothing is changed on the tenant.
        return send(res, 200, await fusionResultsReadback());
      }
      if (path === "/sophos/simulations/detect-pack/run-status" && req.method === "GET") {
        const job = detectRunJobs.get(String(url.searchParams.get("job") || ""));
        if (!job) throw err(404, "Unknown run job");
        return send(res, 200, job);
      }
      if (path === "/sophos/simulations/detect-pack/chains/status" && req.method === "GET")
        return send(res, 200, detectChainRunsView(Number(url.searchParams.get("vmid")) || 0));
      if (path === "/sophos/simulations/detect-pack/populate-fusion" && req.method === "GET")
        return send(res, 200, populateJob ? { ...populateJob } : { status: "idle" });
      if (path === "/sophos/simulations/detect-pack/log-variety" && req.method === "GET")
        return send(res, 200, { entries: containerLogVariety.buildVariety({ nowMs: Date.now() }) });
      if (req.method !== "POST") throw err(405, "Method not allowed");
      const input = await body(req), owner = ownerSession(req);
      if (path === "/sophos/simulations/settings") {
        const saved = simSettings.set({ targetVmid: input.targetVmid, targetHost: input.targetHost });
        audit("simulations.settings", { username: owner.username, targetVmid: saved.targetVmid, targetHost: saved.targetHost });
        return send(res, 200, saved);
      }
      if (path === "/sophos/simulations/detect-pack/cleanup" && req.method === "POST") {
        // Owner-gated pack cleanup (cleanup --all) on the named or default target through the same sanctioned
        // runner. Needs no testLabAck because it only removes the Detection Pack's own tasks and ledger files.
        const vmid = input.vmid === undefined ? defaultDetectVmid() : require("./sim-settings.js").validVmid(input.vmid);
        if (!vmid) throw err(409, "Choose a default simulation target in Simulations first.");
        const detect = detectCatalog.validateDetectRun({ vmid, verb: "cleanup", all: true }, DETECT_PACK_IDS);
        const event = await dispatchDetectJob(detect, vmid);
        audit("simulations.detect_cleanup", { username: owner.username, vmid, ran: !!event });
        return send(res, 200, { status: event ? detectCatalog.normalizeStatus("ran") : "prepared", vmid });
      }
      if (path === "/sophos/simulations/live/session") {
        // Owner-only, read-only: who is signed in at this VM's console, and is it locked. Creates no sign-ins.
        if (!simulationOptions.ownerEligible(owner.username)) throw err(403, "Owner access required");
        const vmid = require("./sim-settings.js").validVmid(input.vmid);
        if (!vmid) throw err(400, "Choose a VM");
        const { vm } = await guestTarget("vm", vmid);
        if ((await detectTargetOs(vm)) === "linux") throw err(409, "The console session check is for Windows VMs.");
        const view = await checkConsoleSession(vmid);
        audit("simulations.session_check", { username: owner.username, vmid, state: view.state });
        return send(res, 200, { vmid, session: view });
      }
      if (path === "/sophos/simulations/detect-pack/install" || path === "/sophos/simulations/detect-pack/probe") {
        // Owner-only. Install/update copies the bundled pack with the software-labops-detect role; probe reads
        // the installed version. Both run in the background; the page polls .../targets for packBusy.
        if (!simulationOptions.ownerEligible(owner.username)) throw err(403, "Owner access required");
        const kind = path.endsWith("/install") ? "install" : "probe";
        if (kind === "install") mutation();
        const ids = await packTargetsFromInput(input);
        const windows = [];
        for (const id of ids) {
          const { vm } = await guestTarget("vm", id);
          if ((await detectTargetOs(vm)) === "linux") { if (kind === "install") throw err(409, `VM ${id} is Linux. The Detection Pack runs on Windows only.`); continue; }
          windows.push(id);
        }
        runPackJobs(windows, kind, owner.username).catch(() => {});
        return send(res, 202, { status: "running", kind, targets: windows });
      }
      if (path === "/sophos/simulations/detect-pack/run" && input.wait === false) {
        const job = startDetectRunJob({ categories: input.categories, targets: input.targets, owner: owner.username, scenarios: input.scenarios });
        audit("simulations.detect_run", { username: owner.username, jobId: job.jobId, scenarios: input.scenarios, targets: input.targets, background: true });
        return send(res, 202, { jobId: job.jobId, status: job.status });
      }
      if (path === "/sophos/simulations/detect-pack/run") {
        const run = await runDetectCategoriesGuarded({ categories: input.categories, targets: input.targets, owner: owner.username, scenarios: input.scenarios });
        audit("simulations.detect_run", { username: owner.username, runId: run.runId, categories: run.categories, targets: run.targets });
        return send(res, 200, run);
      }
      if (path === "/sophos/simulations/detect-pack/chains/run") {
        // A chain takes minutes (per-step delays), so validate now, answer 202, and run in the background;
        // the card polls GET .../chains for the running -> ran/error outcome.
        const known = new Set(detectChainIds());
        const chains = [...new Set((Array.isArray(input.chains) ? input.chains : []).map(String))].filter(id => known.has(id));
        const targets = [...new Set((Array.isArray(input.targets) ? input.targets : []).map(Number))].filter(n => Number.isInteger(n) && n > 0);
        if (!chains.length) throw err(400, "Choose at least one attack chain");
        if (!targets.length) throw err(400, "Choose at least one target");
        if (!simulationOptions.ownerEligible(owner.username)) throw err(403, "Owner access required");
        vmBusy.assertFree(targets); // answer 409 now, not inside the background run
        const session = await preRunSessionCheck(targets); // read-only, non-blocking: says when nobody is signed in or it is locked
        audit("simulations.detect_chain_run", { username: owner.username, chains, targets });
        runDetectChainsGuarded({ chains, targets, owner: owner.username }).catch(() => audit("simulations.detect_chain_error", { chains, targets }));
        return send(res, 202, { status: "running", chains, targets, session, sessionWarnings: session.map(x => x.warning).filter(Boolean) });
      }
      if (path === "/sophos/simulations/detect-pack/schedules" && req.method === "POST") {
        const valid = detectSchedules.validateSchedule(input, { categoryIds: detectCategoryIds(), chainIds: detectChainIds() });
        const sched = detectScheduleStore.add(valid);
        audit("simulations.detect_schedule_add", { username: owner.username, id: sched.id, categories: sched.categories, chains: sched.chains, targets: sched.targets, recurrence: sched.summary });
        return send(res, 201, sched);
      }
      if (path === "/sophos/simulations/detect-pack/schedules/update") {
        if (!detectSchedules.SCHEDULE_ID.test(String(input.id || ""))) throw err(400, "invalid schedule id");
        const sched = detectScheduleStore.setEnabled(input.id, input.enabled === true);
        if (!sched) throw err(404, "schedule not found");
        audit("simulations.detect_schedule_update", { username: owner.username, id: sched.id, enabled: sched.enabled });
        return send(res, 200, sched);
      }
      if (path === "/sophos/simulations/detect-pack/schedules/delete") {
        if (!detectSchedules.SCHEDULE_ID.test(String(input.id || ""))) throw err(400, "invalid schedule id");
        const ok = detectScheduleStore.remove(input.id);
        if (!ok) throw err(404, "schedule not found");
        audit("simulations.detect_schedule_delete", { username: owner.username, id: input.id });
        return send(res, 200, { removed: true });
      }

      if (path === "/sophos/simulations/detect-pack/populate-fusion") {
        // Populate takes a while (paced posts), so it runs in the background and the page polls
        // GET .../populate-fusion for progress. One run at a time.
        if (!simulationOptions.ownerEligible(owner.username)) throw err(403, "Owner access required");
        let grant = null; try { grant = sophos.savedHttpIngest(); } catch { grant = null; }
        if (!grant) return send(res, 409, { status: "blocked-no-ingest", error: POPULATE_NO_INGEST, message: POPULATE_NO_INGEST });
        if (populateJob && populateJob.status === "running") throw err(409, "Populate Fusion is already running.");
        if (demoJob && demoJob.status === "running") throw err(409, "Light up Fusion is running. Wait for it to finish.");
        const job = populateJob = { status: "running", startedAt: Date.now(), sent: 0, total: null, accepted: 0, owner: owner.username };
        populateFusionLogs({
          categories: input.categories, entries: input.entries, paceMs: input.paceMs, owner: owner.username, freshOnly: input.freshOnly === true,
          onProgress: p => Object.assign(job, p),
        }).then(out => {
          Object.assign(job, out, { status: out.status === "completed" ? "completed" : out.status });
          audit("simulations.populate_fusion", { username: owner.username, entryCount: out.entryCount, accepted: out.accepted, rejected: out.rejected, status: out.status });
        }).catch(e => Object.assign(job, { status: "error", error: String(e && e.message || e).slice(0, 200), endedAt: Date.now() }));
        return send(res, 202, { status: "running", startedAt: job.startedAt });
      }
      if (path === "/sophos/simulations/demo-data/run") {
        if (!simulationOptions.ownerEligible(owner.username)) throw err(403, "Owner access required");
        let grant = null; try { grant = sophos.savedHttpIngest(); } catch { grant = null; }
        if (!grant) return send(res, 409, { status: "blocked-no-ingest", error: POPULATE_NO_INGEST, message: POPULATE_NO_INGEST });
        if ((demoJob && demoJob.status === "running") || (populateJob && populateJob.status === "running")) throw err(409, "Demo data is already being sent.");
        runLightUp({ owner: owner.username }).catch(() => {});
        return send(res, 202, { status: "running", startedAt: Date.now() });
      }
      if (path === "/sophos/simulations/demo-data/schedule") {
        if (!simulationOptions.ownerEligible(owner.username)) throw err(403, "Owner access required");
        const valid = demoData.validateSchedule(input, Date.now());
        const saved = demoStore.setSchedule(valid);
        audit("simulations.demo_schedule", { username: owner.username, mode: valid.mode, time: valid.time || null });
        return send(res, 200, { ...saved.schedule, summary: demoData.describeSchedule(saved.schedule), nextRunAt: saved.nextRunAt });
      }
      if (path === "/sophos/simulations/pilot/preview")
        return send(res, 200, simulations.pilotPreview(input));
      if (path === "/sophos/simulations/pilot/run") {
        const run = await simulations.pilotRun(input, owner.username);
        audit("simulations.pilot_run", { username: owner.username, tenantId: run.tenantId, runId: run.runId,
          scenarios: run.receipts.map(r => r.scenario) });
        return send(res, 200, run);
      }
      if (path === "/sophos/simulations/pilot/poll")
        return send(res, 200, await simulations.pilotPoll(input));
      throw err(404, "Unknown simulation action");
    }
    if (path === "/sophos/ai-pilot" || path === "/sophos/ai-pilot/configure" || path === "/sophos/ai-pilot/send" || path === "/sophos/ai-pilot/check") {
      if (auth.type !== "session") throw err(403, "Owner access required");
      const authorize = () => ownerSession(req);
      authorize();
      if (path === "/sophos/ai-pilot" && req.method === "GET") return send(res, 200, aiPilot.snapshot());
      if (path === "/sophos/ai-pilot/configure" && req.method === "POST") return send(res, 200, await aiPilot.configure(await body(req), authorize));
      if (path === "/sophos/ai-pilot/send" && req.method === "POST") return send(res, 200, await aiPilot.send(await body(req), authorize));
      if (path === "/sophos/ai-pilot/check" && req.method === "POST") return send(res, 200, await aiPilot.check(await body(req), authorize));
      throw err(405, "Method not allowed");
    }
    if (controlRoute) {
      if (auth.type !== "session") throw err(403, "Owner access required");
      ownerSession(req);
      const id = vmid(controlRoute[1]);
      if (req.method === "GET") return send(res, 200, await fusionControls.inspect(req, id));
      if (req.method === "POST") return send(res, 202, { task: await fusionControls.submit(req, id, await body(req)) });
    }
    if (path === "/sophos" || path === "/sophos/installers" || path === "/sophos/connection" || path === "/sophos/protection" || path === "/sophos/organization" || path === "/sophos/organization/reset" || /^\/vms\/\d+\/sophos\/(install|inspect|register|move|reinstall)$/.test(path)) {
      if (auth.type !== "session") return send(res, 403, { error: "Administrator session required" });
      if (path === "/sophos/installers" && req.method === "GET") {
        ownerSession(req);
        const catalog = await sophos.installerCatalog(url.searchParams.get("fresh") === "1");
        ownerSession(req);
        return send(res, 200, catalog);
      }
      if (path === "/sophos/organization" || path === "/sophos/organization/reset") {
        // System → Sophos Fusion → Organization (owner only). GET reads the effective world; PUT saves the
        // overlay; POST .../reset deletes it so the bundled world (plus env fallbacks) is used again.
        ownerSession(req);
        if (path === "/sophos/organization" && req.method === "GET")
          return send(res, 200, { ...fusionOrganization.view(), vms: await organizationVmChoices() });
        if (path === "/sophos/organization" && req.method === "PUT") {
          mutation();
          const owner = ownerSession(req);
          let saved;
          try { saved = fusionOrganization.save(await body(req), owner.username); }
          catch (e) { if (e.status === 400) return send(res, 400, { error: e.message, errors: e.errors || [e.message] }); throw e; }
          audit("sophos.organization_saved", { username: owner.username, source: saved.source, sites: saved.sites.length, people: saved.people.length, devices: saved.devices.length });
          return send(res, 200, { ...saved, vms: await organizationVmChoices() });
        }
        if (path === "/sophos/organization/reset" && req.method === "POST") {
          mutation();
          const owner = ownerSession(req);
          const v = fusionOrganization.reset();
          audit("sophos.organization_reset", { username: owner.username });
          return send(res, 200, { ...v, vms: await organizationVmChoices() });
        }
        throw err(405, "Method not allowed");
      }
      if (path === "/sophos" && req.method === "GET") return send(res, 200, sophos.status());
      if (path === "/sophos/connection" && req.method === "PUT") return send(res, 200, await sophosConnect(await body(req), auth, clientAddress(req)));
      if (path === "/sophos/connection" && req.method === "DELETE") return send(res, 200, sophos.disconnect(auth.username));
      if (path === "/sophos/protection" && req.method === "GET") return send(res, 200, await sophosProtection(url.searchParams.get("fresh") === "1"));
      if (req.method === "POST" && path.endsWith("/inspect")) return send(res, 200, await submitSophosInstall(req, path.split("/")[2], await body(req), "inspect"));
      if (req.method === "POST" && /\/(register|move|reinstall)$/.test(path))
        return send(res, 202, { task: await submitSophosInstall(req, path.split("/")[2], await body(req), path.split("/").pop()) });
      if (req.method === "POST" && path.endsWith("/install")) return send(res, 202, { task: await submitSophosInstall(req, path.split("/")[2], await body(req)) });
    }
    if (path === "/software" && req.method === "GET") {
      ownerSession(req);
      return send(res, 200, { packages: SOFTWARE_PACKAGES });
    }
    const installMatch = path.match(/^\/vms\/(\d+)\/software\/install$/);
    if (installMatch && req.method === "POST") {
      ownerSession(req);
      return send(res, 202, { task: await installRequest(req, installMatch[1], await body(req)) });
    }
    const softwareMatch = path.match(/^\/(vms|image-builds)\/(\d+)\/software\/google-chrome(\/inspect)?$/);
    if (softwareMatch && req.method === "POST") {
      ownerSession(req);
      const kind = softwareMatch[1] === "vms" ? "vm" : "image";
      return send(res, softwareMatch[3] ? 200 : 202, { task: await chromeRequest(req, kind, softwareMatch[2], await body(req), Boolean(softwareMatch[3])) });
    }
    if (path === "/settings/installer-uploads" && req.method === "POST") {
      if (auth.type !== "session") return send(res, 403, { error: "Administrator session required" });
      ownerSession(req);
      mutation();
      return send(res, 201, await receiveInstallerUpload(req, auth, url));
    }
    const discardMatch = path.match(/^\/settings\/installer-uploads\/([0-9a-f]{32})$/);
    if (discardMatch && req.method === "DELETE") {
      if (auth.type !== "session") return send(res, 403, { error: "Administrator session required" });
      ownerSession(req);
      const pending = pendingInstallerUploads.get(discardMatch[1]);
      if (pending && pending.username === auth.username) { try { fs.rmSync(pending.path, { force: true }); } catch {} pendingInstallerUploads.delete(discardMatch[1]); }
      return send(res, 200, { ok: true });
    }
    const itemMatch = path.match(/^\/settings\/installer-items(?:\/([0-9a-f-]{36}))?$/);
    if (itemMatch) {
      if (auth.type !== "session") return send(res, 403, { error: "Administrator session required" });
      if (!itemMatch[1] && req.method === "POST") return send(res, 201, addInstallerItem(await body(req), auth, clientAddress(req)));
      if (itemMatch[1] && req.method === "PUT") return send(res, 200, updateInstallerItem(itemMatch[1], await body(req), auth, clientAddress(req)));
      if (itemMatch[1] && req.method === "DELETE") return send(res, 200, removeInstallerItem(itemMatch[1], auth));
    }
    const installerMatch = path.match(/^\/settings\/installers(?:\/(agent|endpoint|browser))?$/);
    if (installerMatch) {
      if (auth.type !== "session") return send(res, 403, { error: "Administrator session required" });
      if (!installerMatch[1] && req.method === "GET") return send(res, 200, installersStatus());
      if (installerMatch[1] && req.method === "PUT") return send(res, 200, saveInstaller(installerMatch[1], await body(req), auth, clientAddress(req)));
      if (installerMatch[1] && req.method === "DELETE") return send(res, 200, removeInstaller(installerMatch[1], auth));
    }
    if (path === "/console-targets" && req.method === "GET") {
      if (auth.type !== "session") return send(res, 403, { error: "Administrator session required" });
      const desktops = await consoleTargets();
      ownerSession(req);
      return send(res, 200, desktops);
    }
    let consoleMatch = path.match(/^\/vms\/(\d+)\/console-target$/);
    if (consoleMatch) {
      if (auth.type !== "session") return send(res, 403, { error: "Administrator session required" });
      if (req.method === "GET") {
        const { vm, machine } = await consoleVm(consoleMatch[1], activeConnection);
        ownerSession(req);
        return send(res, 200, consoleTargetStatus(vm.vmid, machine));
      }
      if (req.method === "PUT") return send(res, 200, await saveConsoleTarget(consoleMatch[1], await body(req), req));
      if (req.method === "DELETE") return send(res, 200, await removeConsoleTarget(consoleMatch[1], await body(req), req));
    }
    if (path === "/settings/management" && req.method === "GET")
      return send(res, 200, await managementStatus());
    if (path === "/settings/management" && req.method === "PUT")
      return send(res, 200, await setManagement(await body(req), auth, clientAddress(req)));
    if (path === "/settings/proxmox" && req.method === "GET")
      return send(res, 200, onboardingStatus());
    if (path === "/settings/proxmox" && req.method === "PUT")
      return send(res, 200, await saveProxmoxConnection(await body(req)));
    if (path === "/settings/proxmox/test" && req.method === "POST")
      return send(res, 200, await testProxmoxConnection());
    if (path === "/settings/proxmox/admin-setup" && req.method === "POST")
      return send(res, 200, await proxmoxAdminSetup(await body(req), auth, clientAddress(req)));
    if (path === "/settings/proxmox/admin-credential" && req.method === "DELETE")
      return send(res, 200, forgetProxmoxAdmin(auth));
    if (path === "/settings/proxmox/certificate" && req.method === "PUT")
      return send(res, 200, await confirmProxmoxCertificate(await body(req)));
    if (path === "/settings/proxmox/scope" && req.method === "PUT")
      return send(res, 200, saveAllowlists(await body(req)));
    if (path === "/settings/proxmox/activate" && req.method === "POST")
      return send(res, 200, await activateSavedSettings());
    if (path === "/config" && req.method === "GET")
      return send(res, 200, config());
    if (path === "/lab-bench/options" && req.method === "GET")
      return send(res, 200, labBenchOptions(url.searchParams.get("vmid")));
    let guestMatch = path.match(/^\/lab-bench\/vms\/(\d+)\/configure$/);
    if (guestMatch && req.method === "POST") {
      if (auth.type !== "session") return send(res, 403, { error: "Administrator session required" });
      return send(res, 202, { task: await submitLabBench(guestMatch[1], await body(req), auth.username) });
    }
    if (path === "/service-health" && req.method === "GET")
      return send(res, 200, await serviceHealth());
    if (path === "/lab-resources" && req.method === "GET")
      return send(res, 200, await listLabResources());
    const labResourceMatch = path.match(/^\/lab-resources\/(dvwa|juice-shop)\/(start|stop)$/);
    if (labResourceMatch && req.method === "POST") {
      if (auth.type !== "session") return send(res, 403, { error: "Administrator session required" });
      return send(res, 200, await actOnLabResource(labResourceMatch[1], labResourceMatch[2], await body(req)));
    }
    if (path === "/inventory" && req.method === "GET")
      return send(res, 200, await inventory());
    if (path === "/templates" && req.method === "GET")
      return send(res, 200, await templates());
    if (path === "/library" && req.method === "GET")
      return send(res, 200, await listLibrary());
    if (path === "/library/templates" && req.method === "POST") {
      if (auth.type !== "session") return send(res, 403, { error: "Administrator session required" });
      return send(res, 201, { entry: await registerLibraryTemplate(await body(req)) });
    }
    const entryMatch = path.match(/^\/library\/([0-9a-f-]{36})$/);
    if (entryMatch && ["PUT", "DELETE"].includes(req.method)) {
      if (auth.type !== "session") return send(res, 403, { error: "Administrator session required" });
      return req.method === "PUT" ? send(res, 200, { entry: await updateLibraryEntry(entryMatch[1], await body(req)) })
        : send(res, 200, removeLibraryEntry(entryMatch[1], await body(req)));
    }
    const versionMatch = path.match(/^\/library\/([0-9a-f-]{36})\/versions$/);
    if (versionMatch && req.method === "POST") {
      if (auth.type !== "session") return send(res, 403, { error: "Administrator session required" });
      return send(res, 202, { task: await saveLibraryVersion(versionMatch[1], await body(req)) });
    }
    let libraryMatch = path.match(/^\/library\/([0-9a-f-]{36})\/deploy$/);
    if (libraryMatch && req.method === "POST") {
      if (auth.type !== "session") return send(res, 403, { error: "Administrator session required" });
      return send(res, 202, await deployLibraryEntry(libraryMatch[1], await body(req)));
    }
    if (path === "/image-builds" && req.method === "GET")
      return send(res, 200, await imageBuilds());
    if (path === "/image-builds" && req.method === "POST")
      return send(res, 202, { task: await createImageVm(await body(req)) });
    if (path === "/image-builds/from-disk" && req.method === "POST") {
      if (auth.type !== "session") return send(res, 403, { error: "Administrator session required" });
      return send(res, 202, { task: await createDiskImageVm(await body(req)) });
    }
    const imageUserMatch = path.match(/^\/image-builds\/(\d+)\/local-user$/);
    if (imageUserMatch && req.method === "POST") {
      ownerSession(req);
      return send(res, 202, { task: await prepareImageUser(req, imageUserMatch[1], await body(req)) });
    }
    const prepareMatch = path.match(/^\/image-builds\/(\d+)\/prepare$/);
    if (prepareMatch && req.method === "POST") {
      if (auth.type !== "session") return send(res, 403, { error: "Administrator session required" });
      return send(res, 202, { task: await submitTemplatePreparation(prepareMatch[1], await body(req), auth.username) });
    }
    if (path === "/storage" && req.method === "GET")
      return send(res, 200, await storage());
    if (path === "/media/catalog" && req.method === "GET")
      return send(res, 200, await mediaCatalog());
    if (path === "/media/usage" && req.method === "GET") {
      if (auth.type !== "session") return send(res, 403, { error: "Administrator session required" });
      return send(res, 200, await mediaUsage());
    }
    if (path === "/media/delete" && req.method === "POST") {
      if (auth.type !== "session") return send(res, 403, { error: "Administrator session required" });
      return send(res, 202, { task: await deleteMedia(await body(req), auth.username) });
    }
    if (path === "/media/downloads" && req.method === "POST") {
      if (auth.type !== "session") return send(res, 403, { error: "Administrator session required" });
      return send(res, 202, { task: await startMediaDownload(await body(req)) });
    }
    const cleanupInspection = path.match(/^\/console-cleanup\/([0-9a-f-]{36})\/inspect$/);
    if (path === "/console-cleanup" || cleanupInspection) {
      if (auth.type !== "session") throw err(403, "Owner access required");
      ownerSession(req);
      if (path === "/console-cleanup" && req.method === "GET") return send(res, 200, { sessions: consoleCleanupRows() });
      if (cleanupInspection && req.method === "POST") {
        const result = await inspectConsoleCleanup(req, cleanupInspection[1]);
        return send(res, result.error ? 502 : 200, result);
      }
      throw err(405, "Unsupported console inspection request");
    }
    if (path === "/recovery" && req.method === "GET")
      return send(res, 200, {
        tasks: [...tasks.values()].filter((t) => t.state === "manual-reconciliation").map(taskView),
        sessions: durableState.sessions.map((s) => ({
          id: s.id, username: s.username, connectionId: s.connectionId,
          state: s.state, expiresAt: s.expiresAt, recoveryNote: s.recoveryNote || null,
        })),
      });
    if (path === "/tasks" && req.method === "GET") {
      const current = recentAndUnresolved(activitySources().filter(t => !activityHidden(t)), 50).reverse();
      const rows = await refreshTaskList(current);
      return send(res, 200, { tasks: rows.map(row => ({ ...row, clearable: activityClearable(tasks.get(row.id) || row) })) });
    }
    if (path === "/activity/clear" && req.method === "POST") {
      if (auth.type !== "session") throw err(403, "Owner access required");
      const owner = ownerSession(req), input = await body(req);
      const all = input && input.all === true, id = input && typeof input.id === "string" ? input.id : null;
      if (!all && !id) throw err(400, "Choose an Activity item to clear, or clear all");
      const visible = activitySources().filter(t => !activityHidden(t));
      let cleared = 0, kept = 0;
      if (all) {
        for (const t of visible) {
          if (activityClearable(t)) { activityCleared.add(t.id); cleared += 1; } else kept += 1;
        }
      } else {
        const t = visible.find(row => row.id === id);
        if (!t) throw err(404, "That Activity item is no longer listed");
        if (!activityClearable(t)) throw err(409, "This item is still running or needs you, so it stays in Activity until it is finished");
        activityCleared.add(t.id); cleared = 1;
      }
      if (cleared) saveActivityCleared();
      audit("activity.cleared", { username: owner.user.username, scope: all ? "all" : "one", ...(all ? {} : { taskId: id }), cleared, kept });
      return send(res, 200, { cleared, kept });
    }
    let m = path.match(/^\/tasks\/([0-9a-f-]+)$/);
    if (m && req.method === "GET") {
      let t = tasks.get(m[1]);
      if (!t) throw err(404, "Task not found");
      return send(res, 200, { task: taskView(await refresh(t)) });
    }
    m = path.match(/^\/tasks\/([0-9a-f-]+)\/reconcile-absent$/);
    if (m && req.method === "POST") {
      if (auth.type !== "session") return send(res, 403, { error: "Administrator session required" });
      return send(res, 200, { task: await reconcileAbsentClone(m[1], await body(req), auth.username) });
    }
    m = path.match(/^\/vms\/(\d+)\/actions$/);
    if (m && req.method === "POST")
      return send(res, 202, { task: await power(m[1], await body(req), auth.username) });
    if (path === "/vms/teardown" && req.method === "POST") {
      const batch = await bulkDelete(await body(req));
      return send(res, (batch.uncertain.length || batch.skipped.length) ? 207 : 202, { batch });
    }
    m = path.match(/^\/vms\/(\d+)$/);
    if (m && req.method === "DELETE")
      return send(res, 202, { task: await deleteVm(m[1], await body(req)) });
    m = path.match(/^\/vms\/(\d+)\/reset$/);
    if (m && req.method === "POST")
      return send(res, 202, { task: await resetVm(m[1], await body(req)) });
    m = path.match(/^\/vms\/(\d+)\/console-sessions$/);
    if (m && req.method === "POST")
      return send(res, 201, { session: await openConsole(m[1], await body(req), auth.username, auth.user ? () => activeSession(req) : null) });
    m = path.match(/^\/vms\/(\d+)\/snapshots$/);
    if (m && req.method === "GET") return send(res, 200, await snapshots(m[1]));
    if (m && req.method === "POST")
      return send(res, 202, { task: await snapCreate(m[1], await body(req)) });
    m = path.match(/^\/vms\/(\d+)\/snapshots\/([^/]+)\/rollback$/);
    if (m && req.method === "POST")
      return send(res, 202, {
        task: await rollback(m[1], m[2], await body(req)),
      });
    m = path.match(/^\/templates\/(\d+)\/clone$/);
    if (m && req.method === "POST")
      return send(res, 202, { task: await clone(m[1], await body(req)) });
    m = path.match(/^\/image-builds\/(\d+)\/finalize$/);
    if (m && req.method === "POST") {
      const finalizeBody = await body(req);
      if (finalizeBody.preparationTaskId && auth.type !== "session") return send(res, 403, { error: "Administrator session required" });
      return send(res, 202, { task: await finalizeImageVm(m[1], finalizeBody) });
    }
    return send(res, 404, { error: "Not found" });
  } catch (e) {
    let status = Number.isInteger(e.status) ? e.status : 500;
    if (status >= 500)
      audit("request.failed", { path, status, error: clean(e) });
    if (e instanceof ConsoleGrantError) return send(res, status, { error: e.userMessage });
    return send(res, status, {
      error: e.publicMessage ? clean({ message: e.publicMessage }) : status >= 500 ? "Upstream operation failed" : clean(e),
      ...(diagnosticMessage(e.accountDiagnostic) ? {diagnostic:e.accountDiagnostic} : {}),
    });
  }
}
async function reconcileStartup() {
  // Earlier releases marked a polling deadline as a confirmed failure. Keep the
  // original timestamp and notes, and retain all affected receipts before pruning.
  const expired = [...tasks.values()].filter(task => task.state === "complete" && task.outcome === "failed" &&
    task.upid && !task.reconciliation &&
    task.recoveryNote === "Polling lifetime expired; inspect the upstream task before retrying the operation.");
  for (const task of expired) {
    task.state = "manual-reconciliation";
    task.outcome = "ambiguous";
  }
  if (expired.length || durableState.instances.some(instance => !instance.taskId || instance.state === "deploying"))
    persistTasks({ recoveringLibrary: true });
  for (const task of tasks.values()) {
    if (task.operation === "sophos-control" && ["submitting", "running"].includes(task.state)) {
      task.state = "manual-reconciliation";
      task.outcome = "unverified";
      task.updatedAt = new Date().toISOString();
      task.recoveryNote = "LabOps restarted during the Fusion action. Check this endpoint in Fusion before retrying.";
      task.progress = { source: "sophos-fusion", status: "unverified", lines: [task.recoveryNote] };
      persistTasks();
      continue;
    }
    if ((GUEST_OPERATIONS.includes(task.operation) || VM_ACCOUNT_OPERATIONS.includes(task.operation)) && ["submitting", "running"].includes(task.state)) {
      if (task.operation === "software-chrome") {
        finishChrome(task, null);
        continue;
      }
      if (task.operation === "software-install" && task.install) {
        finishInstall(task, null);
        continue;
      }
      if (task.operation === "sophos-install" && task.progress) {
        if (task.progress.phase === "awaiting-enrollment" && task.progress.status === "installer-finished")
          finishSophos(task, "enrollment-unknown", "installer-finished-enrollment-unknown", "enrollment-unknown",
            "The installer finished. LabOps restarted before it could confirm enrollment. Check Protection for the latest report.");
        else finishSophosUnverified(task);
        continue;
      }
      task.state = "manual-reconciliation"; task.outcome = "ambiguous"; task.updatedAt = new Date().toISOString();
      task.recoveryNote = task.operation === "template-preparation"
        ? "LabOps restarted during template preparation. Inspect the exact guest; finalization is blocked and the action was not repeated."
        : "LabOps restarted during a guest job. Inspect the exact guest; the allowlisted action was not repeated."; persistTasks(); continue;
    }
    if (task.operation === "media-download" && task.state === "submitting") {
      const fingerprinting = task.media?.phase === "fingerprinting";
      task.state = fingerprinting ? "complete" : "manual-reconciliation";
      task.outcome = fingerprinting ? "failed" : "ambiguous";
      task.updatedAt = new Date().toISOString();
      if (fingerprinting) task.error = "LabOps restarted while fingerprinting the file. Nothing was sent to Proxmox; add it again.";
      else task.recoveryNote = "LabOps restarted while asking Proxmox to start the download. Check the storage and Proxmox's task list before trying again.";
      persistTasks();
      continue;
    }
    if (task.state === "submitting") {
      task.state = "manual-reconciliation";
      task.outcome = "ambiguous";
      task.updatedAt = new Date().toISOString();
      task.recoveryNote = task.operation === "delete"
        ? "The API restarted during deletion submission. Verify whether the VM still exists; the request was not repeated."
        : "The API restarted during clone submission. Inspect the target VM; the request was not repeated.";
      persistTasks();
      continue;
    }
    if (task.state !== "running") continue;
    if (task.templateVersion?.phase === "convert-submitting") {
      task.state = "manual-reconciliation";
      task.outcome = "ambiguous";
      task.updatedAt = new Date().toISOString();
      task.recoveryNote = `LabOps restarted while asking Proxmox to make VM ${task.templateVersion.templateVmid} a template. Check it in Proxmox; no version was added.`;
      persistTasks();
      continue;
    }
    if (task.followup?.phase === "applying") {
      task.state = "manual-reconciliation";
      task.outcome = "ambiguous";
      task.updatedAt = new Date().toISOString();
      task.recoveryNote = "The API restarted while clone configuration may have been applied. Inspect the VM; the follow-up was not repeated.";
      persistTasks();
    } else if (!DEMO) {
      scheduleRefresh(task, 0);
    } else {
      task.state = "manual-reconciliation";
      task.outcome = "ambiguous";
      task.updatedAt = new Date().toISOString();
      task.recoveryNote = "Synthetic task execution was interrupted by restart and cannot be reconstructed.";
      persistTasks();
    }
  }
  for (const session of [...durableState.sessions]) {
    if (session.state === "manual-reconciliation") continue;
    if (!CONSOLE && !BROKER_READY) {
      session.state = "manual-reconciliation";
      session.recoveryNote = "Console cleanup is disabled; enable the configured broker and inspect this exact application-owned session.";
      persistSessions();
    } else if (session.state === "active" && Date.parse(session.expiresAt) > Date.now()) {
      scheduleConsoleExpiry(session);
    } else {
      await cleanupConsole(session);
    }
  }
}
async function initializeOperationsAdapter() {
  if (DEMO) return;
  if (fs.existsSync(SETTINGS_FILE)) {
    const settings = readSettings();
    if (settings.LABOPS_SETTINGS_ACTIVE === "true") {
      const endpoint = await validatedProxmoxOrigin(settings.PROXMOX_URL);
      installSettings(settings, endpoint);
      audit("settings.proxmox_restored", { endpoint: endpoint.url.origin });
      return;
    }
  }
  if ([ENV_PVE_URL, ENV_TOKEN_ID, ENV_TOKEN_SECRET].every(Boolean)) {
    const settings = {
      PROXMOX_URL: ENV_PVE_URL, PROXMOX_TOKEN_ID: ENV_TOKEN_ID, PROXMOX_TOKEN_SECRET: ENV_TOKEN_SECRET,
      LABOPS_ALLOWED_NODES: env.LABOPS_ALLOWED_NODES || "", LABOPS_ALLOWED_VM_IDS: env.LABOPS_ALLOWED_VM_IDS || "",
      LABOPS_ALLOWED_TEMPLATE_IDS: env.LABOPS_ALLOWED_TEMPLATE_IDS || "", LABOPS_ALLOWED_STORAGES: env.LABOPS_ALLOWED_STORAGES || "",
      LABOPS_MUTATIONS_ENABLED: "false", LABOPS_SETTINGS_ACTIVE: "false",
    };
    const endpoint = await validatedProxmoxOrigin(ENV_PVE_URL);
    installSettings(settings, endpoint, MUTATE);
  }
}
try { loadGuestSetup(); sweepInstallerFiles(); loadGuestOptionState(); loadGuestCredentialStore(); sophos.load(); }
catch (error) { die(error.message); }
// The web UI ships inside this image. When Compose gives the API a shared web volume, publish this
// image's UI into it before listening, so nginx always serves the UI that matches the running API
// (an in-app upgrade or rollback swaps both together).
publishWebUi();
function publishWebUi() {
  const target = (env.LABOPS_WEB_ROOT || "").trim(), source = nodePath.join(__dirname, "ui");
  if (!target || !fs.existsSync(source)) return;
  try {
    const stage = nodePath.join(target, `.next-${process.pid}`);
    fs.rmSync(stage, { recursive: true, force: true });
    fs.cpSync(source, stage, { recursive: true });
    for (const name of fs.readdirSync(target)) {
      if (name !== nodePath.basename(stage)) fs.rmSync(nodePath.join(target, name), { recursive: true, force: true });
    }
    for (const name of fs.readdirSync(stage)) fs.renameSync(nodePath.join(stage, name), nodePath.join(target, name));
    fs.rmSync(stage, { recursive: true, force: true });
  } catch (error) {
    die(`Could not publish the web UI into ${target}: ${error.message}`);
  }
}
initializeOperationsAdapter()
  .then(reconcileStartup)
  .then(() => server.listen(PORT, BIND, () => {
    const timer = setInterval(() => {
      if ((!DEMO || PREVIEW) && !TEST) {
        demoData.tick(demoStore, Date.now(), async () => {
          const owner = authState.users.find(u => u.role === "owner" && !u.disabled && !u.mustChangePassword);
          if (!owner) return;
          try { await runLightUp({ owner: owner.username, trigger: "schedule" }); }
          catch (e) {
            // Show a skipped or failed scheduled run in the last-run card. "Already running" is not a result.
            if (e && e.status === 409 && e.code !== "blocked-no-ingest") return;
            const at = Date.now();
            demoStore.recordRun({ startedAt: at, endedAt: at, durationMs: 0, trigger: "schedule", sims: 0, events: 0, accepted: 0, rejected: 0,
              org: { state: "skipped" }, products: {}, notes: [], result: e && e.code === "blocked-no-ingest" ? "blocked" : "failed",
              message: String((e && e.message) || e).slice(0, 160) });
          }
        }).catch(() => audit("simulations.demo_schedule_error", {}));
      }
      if (!DEMO && runtimeMutations) {
        detectSchedules.tick(detectScheduleStore, Date.now(), async (sched) => {
          const owner = authState.users.find(u => u.role === "owner" && !u.disabled && !u.mustChangePassword);
          if (!owner) return "no-owner";
          const statuses = [];
          if ((sched.categories || []).length) {
            const r = await runDetectCategoriesGuarded({ categories: sched.categories, targets: sched.targets, owner: owner.username });
            audit("simulations.detect_schedule_fired", { id: sched.id, runId: r.runId, categories: r.categories, targets: r.targets });
            statuses.push(...(r.results || []).map(x => x.status));
          }
          if ((sched.chains || []).length) {
            const c = await runDetectChainsGuarded({ chains: sched.chains, targets: sched.targets, owner: owner.username, source: "schedule" });
            audit("simulations.detect_schedule_fired", { id: sched.id, chains: c.chains, targets: c.targets });
            statuses.push(...c.results.map(x => "chain:" + x.status));
          }
          return statuses.join(",").slice(0, 120) || "dispatched";
        }).catch(() => audit("simulations.detect_schedule_error", {}));
      }
    }, 10000);
    timer.unref();
    server.once("close", () => clearInterval(timer));
    audit("server.started", { port: PORT, bind: BIND, mode: DEMO ? "demo" : "real", mutationsEnabled: runtimeMutations });
  }))
  .catch((error) => die(`Startup reconciliation failed: ${clean(error)}`));
module.exports = { server };
