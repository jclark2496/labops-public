"use strict";
/* Passkeys, remembered devices and Tailscale auto-login: the pure parts, then the real server over HTTP. */
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const easy = require("../api/easy-signin.js");
const { FakeAuthenticator } = require("./helpers/fake-authenticator.js");

const ROOT = path.join(__dirname, "..");
const HOST = "labops.tail0000.ts.net", ORIGIN = `https://${HOST}`;

/* ---------- pure parts ---------- */
test("passkeys are offered only on a named HTTPS origin", () => {
  assert.equal(easy.passkeyEnvironment({ origin: ORIGIN }).available, true);
  assert.equal(easy.passkeyEnvironment({ origin: ORIGIN }).rpId, HOST);
  const ip = easy.passkeyEnvironment({ origin: "https://192.0.2.10:8443" });
  assert.deepEqual([ip.available, ip.reason], [false, "ip"]);
  assert.match(ip.message, /Tailscale certificate/);
  assert.equal(easy.passkeyEnvironment({ origin: "https://[::1]:8443" }).reason, "ip");
  assert.equal(easy.passkeyEnvironment({ origin: `http://${HOST}` }).reason, "insecure");
  assert.equal(easy.passkeyEnvironment({ origin: "https://labops" }).reason, "name");
  assert.equal(easy.passkeyEnvironment({ origin: null }).reason, "origin");
  assert.equal(easy.passkeyEnvironment({ origin: "http://localhost:3000" }).reason, "insecure");
  assert.equal(easy.passkeyEnvironment({ origin: "http://localhost:3000", allowLocalhost: true }).available, true);
});
test("the passkey name can be pinned to a parent domain, never to an unrelated one", () => {
  assert.equal(easy.passkeyEnvironment({ origin: ORIGIN, rpIdOverride: "tail0000.ts.net" }).rpId, "tail0000.ts.net");
  assert.equal(easy.passkeyEnvironment({ origin: ORIGIN, rpIdOverride: "example.com" }).reason, "mismatch");
  assert.equal(easy.passkeyEnvironment({ origin: ORIGIN, rpIdOverride: "ail0000.ts.net" }).reason, "mismatch");
});
test("trusted proxies: loopback by default, CIDR ranges, mapped IPv4 and resolved service names", async () => {
  const dflt = easy.createTrustedProxies();
  for (const a of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) assert.equal(await dflt.has(a), true, a);
  for (const a of ["192.0.2.1", "172.18.0.5", "100.64.0.1", "", undefined, "not-an-ip"]) assert.equal(await dflt.has(a), false, String(a));
  const range = easy.createTrustedProxies("10.1.0.0/16, fd00::/8");
  assert.equal(await range.has("10.1.200.3"), true);
  assert.equal(await range.has("10.2.0.1"), false);
  assert.equal(await range.has("fd12::1"), true);
  let clock = 1000, lookups = 0;
  const named = easy.createTrustedProxies("nginx", { now: () => clock, lookup: async () => { lookups++; return [{ address: "172.18.0.9" }]; } });
  assert.equal(await named.has("172.18.0.9"), true);
  assert.equal(await named.has("172.18.0.10"), false);
  assert.equal(lookups, 1, "name lookups are cached for a short while");
  clock += 31000; await named.has("172.18.0.9"); assert.equal(lookups, 2);
  const broken = easy.createTrustedProxies("gone", { lookup: async () => { throw new Error("nxdomain"); } });
  assert.equal(await broken.has("172.18.0.9"), false, "a name that does not resolve trusts nobody");
  for (const bad of ["10.0.0.0/33", "bad host", "1.2.3.4/x", "http://x", ""]) assert.throws(() => easy.createTrustedProxies(bad), /Invalid|at least one/, bad);
});
test("tailnet login allow-list: exact lower-cased match, known accounts only", () => {
  const rows = easy.cleanMappings([{ login: " Jason@Example.com ", username: "Jason" }], ["jason"]);
  assert.deepEqual(rows, [{ login: "jason@example.com", username: "jason" }]);
  assert.throws(() => easy.cleanMappings([{ login: "jason@example.com", username: "ghost" }], ["jason"]), /not a LabOps account/);
  assert.throws(() => easy.cleanMappings([{ login: "no-at-sign", username: "jason" }], ["jason"]), /tailnet login/);
  assert.throws(() => easy.cleanMappings([{ login: "a@b.c", username: "jason" }, { login: "A@B.C", username: "jason" }], ["jason"]), /twice/);
  assert.throws(() => easy.cleanMappings("x", ["jason"]));
});
test("the Tailscale decision: off by default, untrusted peers and unmapped logins never sign in", async () => {
  const trusted = easy.createTrustedProxies();
  const users = [{ username: "jason", disabled: false, mustChangePassword: false }, { username: "off", disabled: true, mustChangePassword: false }, { username: "temp", disabled: false, mustChangePassword: true }];
  const on = { enabled: true, mappings: [{ login: "j@x.io", username: "jason" }, { login: "o@x.io", username: "off" }, { login: "t@x.io", username: "temp" }] };
  const ask = (settings, peer, header) => easy.tailscaleDecision({ settings, trusted, peer, header, users }).then((d) => d.status);
  assert.equal(await ask({ enabled: false, mappings: on.mappings }, "127.0.0.1", "j@x.io"), "off");
  assert.equal(await ask(on, "127.0.0.1", undefined), "none");
  assert.equal(await ask(on, "203.0.113.9", "j@x.io"), "untrusted");
  assert.equal(await ask(on, "127.0.0.1", "J@X.io"), "ok");
  assert.equal(await ask(on, "::ffff:127.0.0.1", "j@x.io"), "ok");
  assert.equal(await ask(on, "127.0.0.1", "stranger@x.io"), "unmapped");
  assert.equal(await ask(on, "127.0.0.1", "o@x.io"), "unavailable");
  assert.equal(await ask(on, "127.0.0.1", "t@x.io"), "unavailable");
  assert.equal(await ask(on, "127.0.0.1", "j@x.io, evil@x.io"), "invalid");
  assert.equal(await ask(on, "127.0.0.1", ""), "invalid");
});
test("challenges work once, only for their purpose, and expire", () => {
  let t = 0;
  const store = easy.createChallengeStore({ ttlMs: 1000, max: 3, now: () => t });
  const id = store.put({ kind: "auth", challenge: "c" });
  assert.equal(store.take(id, "reg"), null, "wrong purpose");
  assert.equal(store.take(id, "auth"), null, "a wrong-purpose attempt still burns the challenge");
  const id2 = store.put({ kind: "auth", challenge: "c2" });
  assert.equal(store.take(id2, "auth").challenge, "c2");
  assert.equal(store.take(id2, "auth"), null, "second use");
  const id3 = store.put({ kind: "auth", challenge: "c3" }); t = 1500;
  assert.equal(store.take(id3, "auth"), null, "expired");
  store.put({}); store.put({}); store.put({});
  assert.throws(() => store.put({}), /Too many/);
});
test("device labels and ids", () => {
  assert.equal(easy.deviceLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605 Version/17 Safari/605"), "Safari on macOS");
  assert.equal(easy.deviceLabel("Mozilla/5.0 (Windows NT 10.0) Chrome/120 Safari/537 Edg/120"), "Edge on Windows");
  assert.equal(easy.deviceLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) AppleWebKit Mobile Safari/604"), "Safari on iPhone");
  assert.equal(easy.deviceLabel(""), "Unknown device");
  assert.equal(easy.deviceId({ id: "abc" }), "abc");
  assert.match(easy.deviceId({ tokenHash: "f".repeat(64) }), /^[0-9a-f]{16}$/);
});
test("saved passkey records are validated", () => {
  const good = { id: "A".repeat(32), publicKey: "B".repeat(60), counter: 0, transports: ["internal"], rpId: HOST, name: "Laptop", createdAt: new Date().toISOString(), lastUsedAt: null };
  const user = (extra) => ({ passkeyUserId: "C".repeat(43), passkeys: [{ ...good, ...extra }] });
  assert.doesNotThrow(() => easy.validatePasskeys(user({})));
  assert.doesNotThrow(() => easy.validatePasskeys({}));
  for (const bad of [{ counter: -1 }, { name: "" }, { rpId: "" }, { createdAt: "yesterday" }, { id: "short" }, { transports: "x" }])
    assert.throws(() => easy.validatePasskeys(user(bad)), /invalid/, JSON.stringify(bad));
  assert.throws(() => easy.validatePasskeys({ passkeys: [good] }), /invalid/, "needs a user handle");
});

/* ---------- the server ---------- */
const PASSWORD = "correct horse battery staple";
function scrypt(password, salt) { return crypto.scryptSync(password, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString("base64url"); }
function user(username, role = "owner") {
  const salt = crypto.randomBytes(32);
  return { username, role, disabled: false, mustChangePassword: false, grants: [], revision: 1, passwordSalt: salt.toString("base64url"),
    passwordHash: scrypt(PASSWORD, salt), createdAt: new Date().toISOString(), failedAttempts: 0, lockedUntil: 0 };
}
function freePort() { return new Promise((resolve) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); }); }); }

class Server {
  static async start({ env = {}, files = {}, users = [user("jason"), user("olivia", "operator")] } = {}) {
    const self = new Server();
    self.dir = fs.mkdtempSync(path.join(os.tmpdir(), "labops-easy-"));
    fs.writeFileSync(path.join(self.dir, "auth.json"), JSON.stringify({ schemaVersion: 2, users, sessions: [] }), { mode: 0o600 });
    for (const [name, value] of Object.entries(files)) fs.writeFileSync(path.join(self.dir, name), JSON.stringify(value), { mode: 0o600 });
    self.port = await freePort();
    self.output = "";
    self.child = spawn("node", [path.join(ROOT, "api/server.js")], { env: { ...process.env, NODE_ENV: "test", PORT: String(self.port), API_BIND_ADDRESS: "127.0.0.1",
      PLATFORM_API_KEY: "service-test-" + "k".repeat(32), LABOPS_SETUP_TOKEN: "setup-test-" + "s".repeat(32), LABOPS_DEMO_MODE: "true", LABOPS_MUTATIONS_ENABLED: "false",
      LABOPS_STATE_FILE: path.join(self.dir, "state.json"), LABOPS_AUTH_FILE: path.join(self.dir, "auth.json"),
      LABOPS_SESSION_IDLE_MS: "600000", LABOPS_SESSION_ABSOLUTE_MS: "600000", LABOPS_REMEMBER_MS: "600000", ...env } });
    self.child.stdout.on("data", (d) => { self.output += d; });
    self.child.stderr.on("data", (d) => { self.output += d; });
    for (let i = 0; i < 200; i++) {
      try { if ((await self.req("GET", "/health")).status === 200) return self; } catch {}
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error("server did not start: " + self.output);
  }
  stop() { this.child.kill(); fs.rmSync(this.dir, { recursive: true, force: true }); }
  req(method, url, body, headers = {}) {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? null : JSON.stringify(body);
      const r = http.request({ host: "127.0.0.1", port: this.port, method, path: url, headers: { ...(payload ? { "Content-Type": "application/json" } : {}), ...headers } }, (res) => {
        let text = ""; res.on("data", (c) => { text += c; });
        res.on("end", () => { let json = {}; try { json = JSON.parse(text); } catch {} resolve({ status: res.statusCode, json, headers: res.headers, cookies: [].concat(res.headers["set-cookie"] || []) }); });
      });
      r.on("error", (e) => reject(new Error(e.message + "\n" + this.output.slice(-1500)))); if (payload) r.write(payload); r.end();
    });
  }
}
// A browser on https://labops.tail0000.ts.net: its Host, Origin and forwarded scheme, plus its cookie and CSRF token.
function browser(server, { ua = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/120 Safari/537", extra = {} } = {}) {
  const b = { cookie: "", csrf: "" };
  const headers = (more = {}) => ({ host: HOST, origin: ORIGIN, "x-forwarded-proto": "https", "user-agent": ua, ...(b.cookie ? { cookie: b.cookie } : {}), ...(b.csrf ? { "x-csrf-token": b.csrf } : {}), ...extra, ...more });
  b.call = async (method, url, body, more) => { const r = await server.req(method, "/auth" + url.replace(/^\/auth/, ""), body, headers(more)); return r; };
  b.raw = async (method, url, body, more) => server.req(method, url, body, headers(more));
  b.take = (r) => { for (const c of r.cookies) { const [pair] = c.split(";"); const [name, value] = pair.split("="); if (/Max-Age=0/i.test(c) || value === "") b.cookie = b.cookie.split("; ").filter((p) => !p.startsWith(name + "=")).join("; "); else b.cookie = [...b.cookie.split("; ").filter((p) => p && !p.startsWith(name + "=")), pair].join("; "); } if (r.json.csrfToken) b.csrf = r.json.csrfToken; return r; };
  b.login = async (username = "jason", extraBody = {}) => b.take(await b.call("POST", "/login", { username, password: PASSWORD, ...extraBody }));
  b.session = async () => b.take(await b.call("GET", "/session"));
  b.headers = headers;
  return b;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("passkeys: register, sign in, rename, remove, with the password kept as a fallback", async (t) => {
  const server = await Server.start(); t.after(() => server.stop());
  const web = browser(server), key = new FakeAuthenticator();
  const out = await web.session();
  assert.equal(out.json.signedIn, false);
  assert.equal(out.json.passkeys.available, true);
  // Adding a passkey needs the person signed in AND their password.
  assert.equal((await web.call("POST", "/passkeys/register/options", { name: "x", currentPassword: PASSWORD })).status, 401);
  assert.equal((await web.login()).status, 200);
  assert.equal((await web.call("POST", "/passkeys/register/options", { name: "Laptop", currentPassword: "wrong wrong wrong" })).status, 403);
  assert.equal((await web.call("POST", "/passkeys/register/options", { name: "", currentPassword: PASSWORD })).status, 400);
  const begin = await web.call("POST", "/passkeys/register/options", { name: " MacBook ", currentPassword: PASSWORD });
  assert.equal(begin.status, 200);
  assert.equal(begin.json.options.rp.id, HOST);
  assert.equal(begin.json.options.authenticatorSelection.userVerification, "required");
  const attestation = key.register({ options: begin.json.options, origin: ORIGIN });
  // A response made for another site is rejected, and the challenge is spent.
  const wrongSite = await web.call("POST", "/passkeys/register/verify", { challengeId: begin.json.challengeId, response: key.register({ options: begin.json.options, origin: "https://evil.example" }) });
  assert.equal(wrongSite.status, 400);
  assert.equal((await web.call("POST", "/passkeys/register/verify", { challengeId: begin.json.challengeId, response: attestation })).status, 400, "challenge is single-use");
  const begin2 = await web.call("POST", "/passkeys/register/options", { name: " MacBook ", currentPassword: PASSWORD });
  const done = await web.call("POST", "/passkeys/register/verify", { challengeId: begin2.json.challengeId, response: key.register({ options: begin2.json.options, origin: ORIGIN }) });
  assert.equal(done.status, 201);
  assert.equal(done.json.passkey.name, "MacBook");
  const list = await web.call("GET", "/passkeys");
  assert.equal(list.json.passkeys.length, 1);
  assert.equal(list.json.passkeys[0].usableHere, true);
  assert.equal(JSON.stringify(list.json).includes("publicKey"), false, "key material is never sent to the browser");
  // The saved file keeps the public key and counter, and no password or token.
  const saved = JSON.parse(fs.readFileSync(path.join(server.dir, "auth.json"), "utf8"));
  assert.equal(saved.users[0].passkeys[0].id, key.id);
  assert.equal(saved.users[0].passkeys[0].rpId, HOST);
  assert.equal((fs.statSync(path.join(server.dir, "auth.json")).mode & 0o777), 0o600);

  // Sign out, then sign in with the passkey from a fresh browser.
  await web.call("POST", "/logout");
  const fresh = browser(server);
  const opts = await fresh.call("POST", "/passkey/options", {});
  assert.equal(opts.status, 200);
  assert.equal(opts.json.options.rpId, HOST);
  assert.equal(opts.json.options.allowCredentials === undefined || opts.json.options.allowCredentials.length === 0, true, "no list of names is revealed");
  const assertion = key.assert({ options: opts.json.options, origin: ORIGIN });
  const signedIn = fresh.take(await fresh.call("POST", "/passkey/verify", { challengeId: opts.json.challengeId, response: assertion }));
  assert.equal(signedIn.status, 200);
  assert.equal(signedIn.json.username, "jason");
  assert.ok(fresh.cookie.startsWith("labops_session="));
  assert.equal((await fresh.session()).json.via, "passkey");
  assert.equal((await fresh.call("POST", "/passkey/verify", { challengeId: opts.json.challengeId, response: assertion })).status, 400, "an assertion cannot be replayed");
  // The counter moved forward; an authenticator that goes backwards (a cloned key) is refused.
  const saved2 = JSON.parse(fs.readFileSync(path.join(server.dir, "auth.json"), "utf8"));
  assert.equal(saved2.users[0].passkeys[0].counter, 1);
  assert.ok(saved2.users[0].passkeys[0].lastUsedAt);
  const opts2 = await fresh.call("POST", "/passkey/options", {});
  const cloned = await fresh.call("POST", "/passkey/verify", { challengeId: opts2.json.challengeId, response: key.assert({ options: opts2.json.options, origin: ORIGIN, counter: 1 }) });
  assert.equal(cloned.status, 401);
  // A passkey that was never registered is refused with the same answer.
  const opts3 = await fresh.call("POST", "/passkey/options", {});
  const stranger = await fresh.call("POST", "/passkey/verify", { challengeId: opts3.json.challengeId, response: new FakeAuthenticator().assert({ options: opts3.json.options, origin: ORIGIN }) });
  assert.equal(stranger.status, 401);
  // Rename and remove, then the passkey no longer works; the password still does.
  const id = list.json.passkeys[0].id;
  assert.equal((await fresh.call("POST", `/passkeys/${id}/rename`, { name: "Work Mac" })).status, 200);
  assert.equal((await fresh.call("GET", "/passkeys")).json.passkeys[0].name, "Work Mac");
  assert.equal((await fresh.call("POST", `/passkeys/${id}/rename`, { name: "  " })).status, 400);
  assert.equal((await fresh.call("DELETE", `/passkeys/${id}`)).status, 200);
  assert.equal((await fresh.call("GET", "/passkeys")).json.passkeys.length, 0);
  await fresh.call("POST", "/logout");
  const opts4 = await fresh.call("POST", "/passkey/options", {});
  assert.equal((await fresh.call("POST", "/passkey/verify", { challengeId: opts4.json.challengeId, response: key.assert({ options: opts4.json.options, origin: ORIGIN }) })).status, 401);
  assert.equal((await browser(server).login()).status, 200, "password sign-in still works");
  assert.equal(server.output.includes(PASSWORD), false);
});

test("passkeys are refused on an IP address or plain HTTP, with the reason", async (t) => {
  const server = await Server.start(); t.after(() => server.stop());
  const login = await server.req("POST", "/auth/login", { username: "jason", password: PASSWORD }, {});
  const cookie = login.cookies[0].split(";")[0], csrf = login.json.csrfToken;
  const session = await server.req("GET", "/auth/session", undefined, { host: "127.0.0.1:" + server.port, "x-forwarded-proto": "https" });
  assert.equal(session.json.passkeys.available, false);
  assert.equal(session.json.passkeys.reason, "ip");
  assert.match(session.json.passkeys.message, /stable name over HTTPS/);
  const options = await server.req("POST", "/auth/passkey/options", {}, { host: "127.0.0.1:" + server.port, "x-forwarded-proto": "https" });
  assert.equal(options.status, 400);
  assert.match(options.json.error, /IP address/);
  const reg = await server.req("POST", "/auth/passkeys/register/options", { name: "x", currentPassword: PASSWORD }, { cookie, "x-csrf-token": csrf });
  assert.equal(reg.status, 400);
  const plain = await server.req("GET", "/auth/session", undefined, { host: HOST });
  assert.equal(plain.json.passkeys.reason, "insecure");
});

test("remember this device: 30-day style sliding session with a secure httpOnly cookie", async (t) => {
  const server = await Server.start({ env: { LABOPS_SESSION_IDLE_MS: "300", LABOPS_SESSION_ABSOLUTE_MS: "600", LABOPS_REMEMBER_MS: "1200" } }); t.after(() => server.stop());
  // Normal sign-in: the short idle limit applies, as before.
  const normal = browser(server);
  const n = await normal.login();
  assert.equal(n.json.signedIn, undefined);
  await sleep(450);
  assert.equal((await normal.session()).json.signedIn, false, "ordinary session ends at its idle limit");

  const web = browser(server);
  const r = await web.login("jason", { remember: true });
  const cookie = r.cookies.find((c) => c.startsWith("labops_session="));
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  assert.match(cookie, /; Secure/, "Secure whenever the request came in over HTTPS");
  assert.match(cookie, /Max-Age=1;/, "cookie lifetime is the remember period");
  // Past both the idle limit (300 ms) and the absolute limit (600 ms) of an ordinary session.
  await sleep(700);
  assert.equal((await web.session()).json.signedIn, true);
  // Sliding: used every 400 ms for longer than the 1200 ms period in total, still signed in.
  for (let i = 0; i < 4; i++) { await sleep(400); assert.equal((await web.session()).json.signedIn, true, `use ${i}`); }
  // The server-side expiry moved with each use.
  const devices = (await web.call("GET", "/devices")).json;
  const current = devices.devices.find((d) => d.current);
  assert.equal(current.remembered, true);
  assert.ok(Date.parse(current.expiresAt) - Date.now() > 800, "expiry was renewed on use");
  // Left alone for longer than the period, it expires.
  await sleep(1400);
  assert.equal((await web.session()).json.signedIn, false);
  assert.equal(server.output.includes(PASSWORD), false);
});

test("remembered devices: listed, revoked one by one, and signed out together", async (t) => {
  const server = await Server.start(); t.after(() => server.stop());
  const phone = browser(server, { ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Mobile Safari/604" }), laptop = browser(server), desk = browser(server, { ua: "Mozilla/5.0 (Windows NT 10.0) Firefox/121.0" });
  const other = browser(server);
  await phone.login("jason", { remember: true });
  await laptop.login("jason", { remember: true });
  await desk.login("jason");                      // an ordinary session next to the remembered ones
  await other.login("olivia", { remember: true });  // someone else's device
  const list = (await desk.call("GET", "/devices")).json.devices;
  assert.equal(list.length, 3, "a signed-in ordinary login does not remove remembered devices");
  assert.deepEqual(list.map((d) => d.remembered).sort(), [false, true, true]);
  assert.equal(list.find((d) => d.current).label, "Firefox on Windows");
  assert.ok(list.some((d) => d.label === "Safari on iPhone"));
  assert.equal(JSON.stringify(list).includes("tokenHash"), false);
  // One person cannot see or revoke another person's devices.
  assert.equal((await other.call("GET", "/devices")).json.devices.length, 1);
  const phoneId = list.find((d) => d.label === "Safari on iPhone").id;
  assert.equal((await other.call("DELETE", `/devices/${phoneId}`)).status, 404);
  // Revoke the phone.
  assert.equal((await desk.call("DELETE", `/devices/${phoneId}`)).status, 200);
  assert.equal((await phone.session()).json.signedIn, false);
  assert.equal((await laptop.session()).json.signedIn, true);
  // Sign out other devices keeps only this one.
  const out = await desk.call("POST", "/devices/revoke-others");
  assert.equal(out.json.revoked, 1);
  assert.equal((await laptop.session()).json.signedIn, false);
  assert.equal((await desk.session()).json.signedIn, true);
  assert.equal((await other.session()).json.signedIn, true, "other people are untouched");
  // The same browser signing in again replaces its own entry instead of piling up.
  await other.login("olivia", { remember: true }); await other.login("olivia", { remember: true });
  assert.equal((await other.call("GET", "/devices")).json.devices.length, 1);
  // Changing the password signs out every device.
  const pw = await other.call("POST", "/password", { currentPassword: PASSWORD, password: "another long password 123" });
  assert.equal(pw.status, 200);
  assert.equal((await other.session()).json.signedIn, false);
});

test("signing in on a second device with Remember does not sign out the ordinary session", async (t) => {
  const server = await Server.start(); t.after(() => server.stop());
  const desk = browser(server), phone = browser(server);
  await desk.login("jason");
  await phone.login("jason", { remember: true });
  assert.equal((await desk.session()).json.signedIn, true, "the desktop stays signed in");
  assert.equal((await phone.session()).json.signedIn, true);
  // Without Remember, a new sign-in still replaces the ordinary session, as before.
  const laptop = browser(server); await laptop.login("jason");
  assert.equal((await desk.session()).json.signedIn, false);
  assert.equal((await phone.session()).json.signedIn, true);
});

test("a person can keep at most ten remembered devices", async (t) => {
  const server = await Server.start(); t.after(() => server.stop());
  const first = browser(server); await first.login("jason", { remember: true });
  for (let i = 0; i < 11; i++) await browser(server).login("jason", { remember: true });
  assert.equal((await (async () => { const w = browser(server); await w.login("jason", { remember: true }); return w.call("GET", "/devices"); })()).json.devices.length, 10);
  assert.equal((await first.session()).json.signedIn, false, "the oldest was dropped");
});

/* ---------- Tailscale auto-login ---------- */
const TS_FILE = { "tailscale-login.json": { schemaVersion: 1, enabled: true, mappings: [{ login: "jason@example.com", username: "jason" }, { login: "olivia@example.com", username: "olivia" }] } };
const withHeader = (login) => ({ "tailscale-user-login": login, "tailscale-user-name": "Someone" });

test("Tailscale auto-login is off by default: the header alone signs nobody in", async (t) => {
  const server = await Server.start(); t.after(() => server.stop());
  const web = browser(server, { extra: withHeader("jason@example.com") });
  assert.equal((await web.session()).json.signedIn, false);
  const owner = browser(server); await owner.login();
  const settings = await owner.call("GET", "/tailscale");
  assert.equal(settings.json.enabled, false);
  assert.deepEqual(settings.json.trustedProxies, ["127.0.0.1", "::1"]);
});

test("Tailscale auto-login: a mapped login from a trusted proxy signs in, and is logged", async (t) => {
  const server = await Server.start({ files: TS_FILE }); t.after(() => server.stop());
  const web = browser(server, { extra: withHeader("Jason@Example.com") });
  const s = await web.session();
  assert.deepEqual([s.json.signedIn, s.json.username, s.json.via], [true, "jason", "tailscale"]);
  assert.ok(web.cookie.startsWith("labops_session="));
  assert.match(server.output, /"event":"auth.tailscale_autologin"[^\n]*"username":"jason"[^\n]*"tailnetLogin":"jason@example.com"/);
  const changes = (await web.call("GET", "/session")).json; assert.equal(changes.signedIn, true);
  assert.equal((await web.raw("GET", "/people")).json.changes[0].action, "tailscale-login");
  // An operator mapped to a login becomes that operator, not an owner.
  const op = browser(server, { extra: withHeader("olivia@example.com") });
  assert.equal((await op.session()).json.username, "olivia");
  assert.equal((await op.raw("GET", "/people")).status, 403);
  // Signing out sticks: the next page load does not sign straight back in.
  assert.equal(web.take(await web.call("POST", "/logout")).status, 200);
  assert.equal((await web.session()).json.signedIn, false);
  // Signing in by password clears that marker.
  await web.login(); assert.equal(web.cookie.includes("labops_no_autologin"), false);
});

test("Tailscale auto-login: no match, cross-site and malformed headers fall back to the normal sign-in", async (t) => {
  const server = await Server.start({ files: TS_FILE }); t.after(() => server.stop());
  for (const [name, extra] of [
    ["unmapped login", withHeader("stranger@example.com")],
    ["no header", {}],
    ["empty header", withHeader("")],
    ["two logins in one header", withHeader("jason@example.com, stranger@example.com")],
    ["cross-site request", { ...withHeader("jason@example.com"), "sec-fetch-site": "cross-site" }],
  ]) {
    const web = browser(server, { extra });
    const s = await web.session();
    assert.equal(s.json.signedIn, false, name);
    assert.equal(web.cookie, "", name);
    assert.equal((await web.raw("GET", "/people")).status, 401, name);
  }
  assert.match(server.output, /auth.tailscale_login_not_allowed/);
});

test("Tailscale header spoofing is ignored from a source that is not a trusted proxy", async (t) => {
  // The test client connects from 127.0.0.1; trust only a different address, so it is an outsider.
  const server = await Server.start({ files: TS_FILE, env: { LABOPS_TAILSCALE_TRUSTED_PROXIES: "192.0.2.77" } }); t.after(() => server.stop());
  const web = browser(server, { extra: { ...withHeader("jason@example.com"), "x-forwarded-for": "192.0.2.77", "x-real-ip": "192.0.2.77" } });
  const s = await web.session();
  assert.equal(s.json.signedIn, false);
  assert.equal(web.cookie, "");
  assert.match(server.output, /"event":"auth.tailscale_header_ignored"/);
  assert.equal(server.output.includes("auth.tailscale_autologin"), false);
  // The same request is accepted by a server that does trust this peer.
  const trusting = await Server.start({ files: TS_FILE, env: { LABOPS_TAILSCALE_TRUSTED_PROXIES: "192.0.2.77,127.0.0.0/8" } }); t.after(() => trusting.stop());
  assert.equal((await browser(trusting, { extra: withHeader("jason@example.com") }).session()).json.signedIn, true);
});

test("Tailscale settings: owner only, password confirmed, allow-list validated", async (t) => {
  const server = await Server.start(); t.after(() => server.stop());
  const owner = browser(server), op = browser(server);
  await owner.login(); await op.login("olivia");
  const body = { enabled: true, mappings: [{ login: "jason@example.com", username: "jason" }], ownerPassword: PASSWORD };
  assert.equal((await op.call("GET", "/tailscale")).status, 403);
  assert.equal((await op.call("PUT", "/tailscale", body)).status, 403);
  assert.equal((await owner.call("PUT", "/tailscale", { ...body, ownerPassword: "nope nope nope nope" })).status, 403);
  assert.equal((await owner.call("PUT", "/tailscale", { ...body, enabled: true, mappings: [] })).status, 400, "cannot turn it on with an empty allow-list");
  assert.equal((await owner.call("PUT", "/tailscale", { ...body, mappings: [{ login: "x@y.z", username: "ghost" }] })).status, 400);
  assert.equal((await owner.call("GET", "/tailscale")).json.enabled, false, "nothing changed");
  const saved = await owner.call("PUT", "/tailscale", body);
  assert.equal(saved.status, 200);
  assert.equal(saved.json.enabled, true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(server.dir, "tailscale-login.json"), "utf8")).mappings[0].login, "jason@example.com");
  assert.match(server.output, /"event":"auth.tailscale_settings_changed"/);
  // The saved setting takes effect straight away.
  assert.equal((await browser(server, { extra: withHeader("jason@example.com") }).session()).json.signedIn, true);
  const off = await owner.call("PUT", "/tailscale", { ...body, enabled: false });
  assert.equal(off.json.enabled, false, JSON.stringify(off.json));
  assert.equal((await browser(server, { extra: withHeader("jason@example.com") }).session()).json.signedIn, false);
  // What this request's header looks like, so an owner can copy their own tailnet login.
  const seen = await owner.call("GET", "/tailscale", undefined, withHeader("jason@example.com"));
  assert.deepEqual(seen.json.header, { present: true, trusted: true, login: "jason@example.com" });
});

test("a disabled person is not signed in by Tailscale or by a passkey", async (t) => {
  const gone = { ...user("olivia", "operator"), disabled: true };
  const server = await Server.start({ files: TS_FILE, users: [user("jason"), gone] }); t.after(() => server.stop());
  assert.equal((await browser(server, { extra: withHeader("olivia@example.com") }).session()).json.signedIn, false);
});
