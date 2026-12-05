"use strict";
/* Easy sign-in: passkeys (WebAuthn), remembered devices and Tailscale auto-login.
   This module holds the parts that do not need the server's live state: validation, the passkey
   ceremonies (through the vendored SimpleWebAuthn library), the challenge store, the trusted-proxy
   check and the saved Tailscale settings. api/server.js wires them to the routes and the session list. */
const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const dns = require("node:dns").promises;

const REMEMBER_DAYS = 30;
const MAX_PASSKEYS = 10;
const MAX_REMEMBERED = 10;
const MAX_MAPPINGS = 50;
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const b64u = (buffer) => Buffer.from(buffer).toString("base64url");
const fromB64u = (text) => new Uint8Array(Buffer.from(String(text), "base64url"));
const bad = (status, message) => Object.assign(new Error(message), { status });

/* ---------- Where a passkey can be used ---------- */
const TIP_STABLE_NAME = "Passkeys need a stable name over HTTPS: your own domain, or your Tailscale MagicDNS name with a Tailscale certificate (for example machine.tailnet.ts.net). A passkey is tied to that name, so pick one and keep it.";
const REASONS = {
  insecure: "This page is on plain HTTP.",
  ip: "This page is opened by IP address.",
  name: "This page has no domain name.",
  mismatch: "This page's name does not match the configured passkey name.",
  origin: "This page's address could not be confirmed.",
};
/* origin: the exact origin the server expects for this request (scheme + host[:port]), or null. */
function passkeyEnvironment({ origin, rpIdOverride = "", allowLocalhost = false }) {
  const unavailable = (reason) => ({ available: false, reason, message: `${REASONS[reason]} ${TIP_STABLE_NAME}` });
  if (!origin) return unavailable("origin");
  let url;
  try { url = new URL(origin); } catch { return unavailable("origin"); }
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const local = allowLocalhost && host === "localhost";
  if (url.protocol !== "https:" && !local) return unavailable("insecure");
  if (net.isIP(host)) return unavailable("ip");
  if (!local && !host.includes(".")) return unavailable("name");
  let rpId = host;
  if (rpIdOverride) {
    const wanted = rpIdOverride.toLowerCase();
    if (host !== wanted && !host.endsWith("." + wanted)) return unavailable("mismatch");
    rpId = wanted;
  }
  return { available: true, rpId, origin: url.origin };
}

/* ---------- Passkey records ---------- */
const validTime = (value) => typeof value === "string" && Number.isFinite(Date.parse(value));
function validPasskeyName(value) {
  return typeof value === "string" && value.trim().length >= 1 && value.trim().length <= 40 && !/[\u0000-\u001f<>]/.test(value);
}
function cleanPasskeyName(value) {
  if (!validPasskeyName(value)) throw bad(400, "Name the passkey with 1–40 characters");
  return value.trim();
}
function validatePasskeys(user) {
  if (user.passkeys === undefined) return;
  if (!Array.isArray(user.passkeys) || user.passkeys.length > MAX_PASSKEYS ||
      (user.passkeys.length && !/^[A-Za-z0-9_-]{16,128}$/.test(user.passkeyUserId || "")))
    throw new Error("Authentication passkey state is invalid");
  const seen = new Set();
  for (const key of user.passkeys) {
    if (!key || typeof key !== "object" || !/^[A-Za-z0-9_-]{16,1024}$/.test(key.id || "") || seen.has(key.id) ||
        !/^[A-Za-z0-9_-]{16,2048}$/.test(key.publicKey || "") || !Number.isSafeInteger(key.counter) || key.counter < 0 ||
        !Array.isArray(key.transports) || key.transports.length > 8 || key.transports.some((t) => typeof t !== "string" || t.length > 20) ||
        typeof key.rpId !== "string" || !key.rpId || !validPasskeyName(key.name) || !validTime(key.createdAt) ||
        (key.lastUsedAt !== null && !validTime(key.lastUsedAt)))
      throw new Error("Authentication passkey state is invalid");
    seen.add(key.id);
  }
}
function passkeyView(key, rpId) {
  return { id: key.id, name: key.name, createdAt: key.createdAt, lastUsedAt: key.lastUsedAt, rpId: key.rpId,
    usableHere: key.rpId === rpId, synced: key.deviceType === "multiDevice", transports: key.transports };
}

/* ---------- One-use challenges ---------- */
function createChallengeStore({ ttlMs = CHALLENGE_TTL_MS, max = 2000, now = Date.now } = {}) {
  const entries = new Map();
  const sweep = () => { const t = now(); for (const [id, e] of entries) if (e.expiresAt <= t) entries.delete(id); };
  return {
    put(entry) {
      sweep();
      if (entries.size >= max) throw bad(429, "Too many sign-in attempts in progress; try again shortly");
      const id = crypto.randomBytes(24).toString("base64url");
      entries.set(id, { ...entry, expiresAt: now() + ttlMs });
      return id;
    },
    // A challenge works once, for the purpose it was made for.
    take(id, kind) {
      const entry = typeof id === "string" ? entries.get(id) : null;
      if (typeof id === "string") entries.delete(id);
      if (!entry || entry.kind !== kind || entry.expiresAt <= now()) return null;
      return entry;
    },
    size: () => entries.size,
  };
}

/* ---------- The passkey ceremonies ---------- */
function createPasskeys({ lib = require("./vendor/simplewebauthn-server.js"), rpName = "LabOps" } = {}) {
  return {
    async registrationOptions({ env, user, existing }) {
      const options = await lib.generateRegistrationOptions({
        rpName, rpID: env.rpId, userName: user.username, userDisplayName: user.username,
        userID: fromB64u(user.passkeyUserId), attestationType: "none", timeout: 120000,
        excludeCredentials: existing.filter((k) => k.rpId === env.rpId).map((k) => ({ id: k.id, transports: k.transports })),
        authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
      });
      return options;
    },
    async verifyRegistration({ env, challenge, response }) {
      let result;
      try {
        result = await lib.verifyRegistrationResponse({ response, expectedChallenge: challenge, expectedOrigin: env.origin,
          expectedRPID: env.rpId, requireUserVerification: true });
      } catch (error) { throw bad(400, "That passkey could not be verified. Try again."); }
      if (!result.verified || !result.registrationInfo) throw bad(400, "That passkey could not be verified. Try again.");
      const { credential, credentialDeviceType, credentialBackedUp } = result.registrationInfo;
      return { id: credential.id, publicKey: b64u(credential.publicKey), counter: credential.counter,
        transports: (credential.transports || response.response?.transports || []).filter((t) => typeof t === "string").slice(0, 8),
        deviceType: credentialDeviceType, backedUp: Boolean(credentialBackedUp) };
    },
    // No allow-list: the person picks a passkey from the browser, so the form never reveals which names exist.
    async authenticationOptions({ env }) {
      return lib.generateAuthenticationOptions({ rpID: env.rpId, userVerification: "required", timeout: 120000 });
    },
    async verifyAuthentication({ env, challenge, response, key }) {
      let result;
      try {
        result = await lib.verifyAuthenticationResponse({ response, expectedChallenge: challenge, expectedOrigin: env.origin,
          expectedRPID: env.rpId, requireUserVerification: true,
          credential: { id: key.id, publicKey: fromB64u(key.publicKey), counter: key.counter, transports: key.transports } });
      } catch (error) { return null; }
      return result.verified ? { newCounter: result.authenticationInfo.newCounter,
        deviceType: result.authenticationInfo.credentialDeviceType, backedUp: result.authenticationInfo.credentialBackedUp } : null;
    },
  };
}

/* ---------- Remembered devices ---------- */
function deviceLabel(userAgent) {
  const ua = String(userAgent || "").slice(0, 300);
  const browser = /Edg\//.test(ua) ? "Edge" : /OPR\/|Opera/.test(ua) ? "Opera" : /Firefox\//.test(ua) ? "Firefox"
    : /Chrome\/|CriOS\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "";
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows"
    : /Mac OS X|Macintosh/.test(ua) ? "macOS" : /CrOS/.test(ua) ? "ChromeOS" : /Linux/.test(ua) ? "Linux" : "";
  return browser && os ? `${browser} on ${os}` : browser || os || "Unknown device";
}
const deviceId = (session) => session.id || crypto.createHash("sha256").update("labops-device\0" + session.tokenHash).digest("hex").slice(0, 16);

/* ---------- Trusted proxies ---------- */
const normalizeAddress = (address) => String(address || "").toLowerCase().replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/, "$1");
const HOSTNAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;
/* spec: comma separated IPs, CIDR ranges or service names (resolved, so a compose service can be trusted). */
function createTrustedProxies(spec = "127.0.0.1,::1", { lookup = (name) => dns.lookup(name, { all: true }), now = Date.now } = {}) {
  const entries = String(spec).split(",").map((s) => s.trim()).filter(Boolean);
  if (!entries.length) throw new Error("LABOPS_TAILSCALE_TRUSTED_PROXIES must list at least one address");
  const fixed = new net.BlockList(), names = [];
  for (const entry of entries) {
    const [addr, bits, extra] = entry.split("/");
    const family = net.isIP(addr) === 6 ? "ipv6" : "ipv4";
    if (extra === undefined && net.isIP(addr) && (bits === undefined || /^\d{1,3}$/.test(bits))) {
      if (bits === undefined) fixed.addAddress(normalizeAddress(addr), family);
      else if (Number(bits) <= (family === "ipv6" ? 128 : 32)) fixed.addSubnet(addr, Number(bits), family);
      else throw new Error(`Invalid trusted proxy: ${entry}`);
    } else if (!entry.includes("/") && !entry.includes(":") && HOSTNAME.test(entry)) names.push(entry.toLowerCase());
    else throw new Error(`Invalid trusted proxy: ${entry}`);
  }
  const resolved = new Map(); // name -> { at, addresses }
  async function addressesFor(name) {
    const cached = resolved.get(name);
    if (cached && now() - cached.at < 30000) return cached.addresses;
    let addresses = [];
    try { addresses = (await lookup(name)).map((a) => normalizeAddress(a.address)); } catch { addresses = []; }
    resolved.set(name, { at: now(), addresses });
    return addresses;
  }
  return {
    list: entries,
    async has(address) {
      const peer = normalizeAddress(address);
      if (!net.isIP(peer)) return false;
      if (fixed.check(peer, net.isIP(peer) === 6 ? "ipv6" : "ipv4")) return true;
      for (const name of names) if ((await addressesFor(name)).includes(peer)) return true;
      return false;
    },
  };
}

/* ---------- Tailscale auto-login settings ---------- */
const TAILNET_LOGIN = /^[^\s@,;<>"']{1,128}@[^\s@,;<>"']{1,128}$/;
function cleanMappings(input, usernames) {
  if (!Array.isArray(input) || input.length > MAX_MAPPINGS) throw bad(400, `Add up to ${MAX_MAPPINGS} tailnet logins`);
  const seen = new Set(), known = new Map(usernames.map((u) => [u.toLowerCase(), u]));
  return input.map((row) => {
    const login = typeof row?.login === "string" ? row.login.trim().toLowerCase() : "";
    const username = known.get(String(row?.username || "").toLowerCase());
    if (!TAILNET_LOGIN.test(login)) throw bad(400, "Enter each tailnet login as it appears in Tailscale, like name@example.com");
    if (!username) throw bad(400, `${String(row?.username || "That").slice(0, 63)} is not a LabOps account`);
    if (seen.has(login)) throw bad(400, `${login} is listed twice`);
    seen.add(login);
    return { login, username };
  });
}
function createTailscaleStore({ file, atomicWriteJson }) {
  let state = { schemaVersion: 1, enabled: false, mappings: [], updatedAt: null, updatedBy: null };
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    if (raw && raw.schemaVersion === 1 && typeof raw.enabled === "boolean" && Array.isArray(raw.mappings) &&
        raw.mappings.length <= MAX_MAPPINGS && raw.mappings.every((m) => TAILNET_LOGIN.test(m?.login || "") && typeof m.username === "string"))
      state = { ...state, ...raw, mappings: raw.mappings.map((m) => ({ login: m.login.toLowerCase(), username: m.username })) };
  } catch { /* missing or unreadable: stays off */ }
  return {
    get: () => ({ enabled: state.enabled, mappings: state.mappings.map((m) => ({ ...m })), updatedAt: state.updatedAt, updatedBy: state.updatedBy }),
    save({ enabled, mappings }, actor) {
      const next = { schemaVersion: 1, enabled: Boolean(enabled), mappings, updatedAt: new Date().toISOString(), updatedBy: actor };
      atomicWriteJson(file, next);
      state = next;
      return this.get();
    },
  };
}
/* Decide whether this request may be signed in from the Tailscale header. The header is ignored unless
   the setting is on AND the TCP peer is a trusted proxy: a forged header from anywhere else counts for nothing. */
async function tailscaleDecision({ settings, trusted, peer, header, users }) {
  if (!settings.enabled) return { status: "off" };
  if (header === undefined) return { status: "none" };
  if (!(await trusted.has(peer))) return { status: "untrusted" };
  const login = typeof header === "string" ? header.trim().toLowerCase() : "";
  if (!TAILNET_LOGIN.test(login)) return { status: "invalid" };
  const row = settings.mappings.find((m) => m.login === login);
  if (!row) return { status: "unmapped", login };
  const user = users.find((u) => u.username.toLowerCase() === row.username.toLowerCase());
  if (!user || user.disabled || user.mustChangePassword) return { status: "unavailable", login };
  return { status: "ok", login, user };
}

module.exports = {
  REMEMBER_DAYS, MAX_PASSKEYS, MAX_REMEMBERED, TIP_STABLE_NAME,
  passkeyEnvironment, validatePasskeys, cleanPasskeyName, passkeyView, createChallengeStore, createPasskeys,
  deviceLabel, deviceId, createTrustedProxies, normalizeAddress, cleanMappings, createTailscaleStore, tailscaleDecision,
  newPasskeyUserId: () => b64u(crypto.randomBytes(32)),
};
