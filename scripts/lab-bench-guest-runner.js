#!/usr/bin/env node
"use strict";
const fs = require("fs"), http = require("http"), https = require("https"), net = require("net"), tls = require("tls"), crypto = require("crypto"), { spawn } = require("child_process"), path = require("path");
const os = require("os");
const ROOT = path.resolve(__dirname, "..");
// Detection Pack (run-detections / software-labops-detect) share the server's strict parameter validator
// and the pack manifest's scenario allowlist, so the runner and the API agree on what may run.
// The catalog module lives beside the API (repo: ../api/) but is also copied next to this runner in the
// container image (/scripts/detect-pack-catalog.js), so try the local copy first and fall back to the repo path.
let detectShared; try { detectShared = require("./detect-pack-catalog.js"); } catch (e) { detectShared = require("../api/detect-pack-catalog.js"); }
const { validateDetectRun, loadManifest, chainIds, parseDetectEvidence } = detectShared;
const { normalizeAccountEvidence, diagnosticExit } = require("./guest-diagnostics.js");
// An uploaded installer: /…/installers/<item id>/installer.<type>, nothing else.
const INSTALLER_FILE = /^\/[A-Za-z0-9_.\/-]{0,300}\/installers\/[0-9a-f-]{36}\/installer\.(msi|exe|ps1|deb|rpm|sh)$/;
const DETECT_JOBS = new Set(["run-detections", "software-labops-detect", "session-check"]);
function detectScenarioIds() { try { return loadManifest().scenarios.map(s => s.id); } catch { return []; } }
function detectChainIds() { try { return chainIds ? chainIds() : []; } catch { return []; } }
const HOST_KEY = /^(ssh-ed25519|ecdsa-sha2-nistp(?:256|384|521)|ssh-rsa) ([A-Za-z0-9+/]{40,1200}={0,2})$/;
const OPTIONS = new Set(["agent", "wallpaper", "endpoint-provider", "rdp", "firewall", "defender", "windows-update", "lsass", "credential-guard", "smb-signing", "uac", "autologin", "sleep", "clean-desktop", "browser", "signed-in", "signed-in-restore", "no-auto-reboot", "browser-quiet"]);
function emit(phase, status) { process.stdout.write(`${JSON.stringify({ phase, status })}\n`); }
function readInput() {
  const value = JSON.parse(fs.readFileSync(0, "utf8"));
  if (!value || !Number.isInteger(value.vmid) || !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(value.address || "")) throw new Error("invalid bounded guest job");
  if (value.port !== undefined && (!Number.isInteger(value.port) || value.port < 1 || value.port > 65535)) throw new Error("invalid bounded guest job");
  // Reading a Linux guest's SSH host key needs no sign-in and sends none.
  if (value.jobType === "ssh-host-key") return { jobType: "ssh-host-key", vmid: value.vmid, address: value.address, port: value.port, fixtureUrl: value.fixtureUrl };
  if (![undefined, "windows", "linux"].includes(value.os)) throw new Error("invalid bounded guest job");
  if (value.os === "linux" && !["sign-in-check", "sophos-install", "software-install", "vm-accounts"].includes(value.jobType)) throw new Error("this job is not available for Linux guests");
  if (!Array.isArray(value.options) || value.options.length > OPTIONS.size || new Set(value.options).size !== value.options.length || value.options.some(item => !OPTIONS.has(item))) throw new Error("invalid Lab Bench option set");
  if (!["lab-bench-configure", "template-preparation", "sign-in-check", "sophos-install", "software-install", "run-detections", "software-labops-detect", "session-check", "vm-accounts"].includes(value.jobType || "lab-bench-configure")) throw new Error("invalid bounded guest job type");
  if (value.jobType === "sophos-install") {
    // The installer links carry a registration token. They go to the guest and nowhere else.
    const link = (text) => text === "" || (typeof text === "string" && text.length <= 2048 && /^https:\/\/[^\s'"`$]+$/.test(text)) || (process.env.NODE_ENV === "test" && /^http:\/\/127\.0\.0\.1:\d+\/[^\s'"`$]*$/.test(text));
    const s = value.sophos;
    if (value.os === "linux" && !s?.serverUrl) throw new Error("invalid Sophos install job");
    if (value.options.length || !s || !link(s.computerUrl) || !link(s.serverUrl) || !(s.computerUrl || s.serverUrl) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/.test(s.group || "") || typeof s.goldImage !== "boolean")
      throw new Error("invalid Sophos install job");
  }
  if (value.jobType === "software-install") {
    // Any installer the administrator saved: an https address, its SHA-256, a type that fits the guest, and arguments that are plain text.
    // Either an https address (its checksum is optional) or a file LabOps holds in its own installers folder (its checksum is required).
    const i = value.install, kinds = { windows: ["msi", "exe", "ps1"], linux: ["deb", "rpm", "sh"] }[value.os || "windows"];
    const byFile = Boolean(i && i.file !== undefined);
    const sourceOk = byFile
      ? i.url === undefined && typeof i.file === "string" && INSTALLER_FILE.test(i.file) && i.file.endsWith(`.${i.kind}`) && /^[0-9a-f]{64}$/.test(i.sha256 || "")
      : typeof i?.url === "string" && /^https:\/\/[^\s'"`\\]{1,2040}$/.test(i.url) && !/\{[{%#]/.test(i.url) && (i.sha256 === "" || /^[0-9a-f]{64}$/.test(i.sha256 || ""));
    if (value.options.length || !i || typeof i !== "object" || !kinds.includes(i.kind) || typeof i.name !== "string" || !i.name || i.name.length > 60 || !sourceOk ||
        typeof i.args !== "string" || i.args.length > 400 || !/^[\u0020-\u007e]*$/.test(i.args) || /\{[{%#]/.test(i.args) || (i.args && i.kind === "msi"))
      throw new Error("invalid software install job");
  }
  if (DETECT_JOBS.has(value.jobType)) {
    // Detection Pack jobs are Windows-only, carry no Lab Bench options, and (for run-detections) are
    // validated by the same allowlist-driven checker the API uses. software-labops-detect only installs; session-check only reads.
    if (value.os === "linux") throw new Error("this job is not available for Linux guests");
    if (value.options.length) throw new Error("a Detection Pack job takes no Lab Bench options");
    if (value.jobType === "run-detections") value.detect = validateDetectRun(value.detect, detectScenarioIds(), detectChainIds());
  }
  if (value.jobType === "sign-in-check" && value.options.length) throw new Error("a sign-in check makes no changes");
  if (value.jobType === "vm-accounts") {
    const a = value.account;
    if (value.options.length) throw new Error("an account job takes no Lab Bench options");
    if (!a || typeof a !== "object" || !["list", "create", "disable", "reset"].includes(a.action)) throw new Error("invalid account job");
  }
  const trust = value.trust;
  if (!trust || !(trust.mode === "ca" && typeof trust.ca === "string" && trust.ca.includes("BEGIN CERTIFICATE") && typeof trust.caFile === "string" && trust.caFile) &&
      !(trust.mode === "pin" && /^[0-9a-f]{64}$/.test(trust.sha256 || "")) &&
      !(trust.mode === "ssh" && HOST_KEY.test(trust.hostKey || ""))) throw new Error("TLS trust is not configured");
  // A Linux guest is trusted by its confirmed SSH host key and nothing else; a Windows guest never is.
  if ((value.os === "linux") !== (trust.mode === "ssh")) throw new Error("TLS trust is not configured");
  if ((value.jobType || "lab-bench-configure") === "lab-bench-configure" && !value.options.length) throw new Error("invalid Lab Bench option set");
  if (!value.credential || typeof value.credential.username !== "string" || typeof value.credential.password !== "string") throw new Error("credential provider record is incomplete");
  if (value.credential.transport !== "ntlm") throw new Error("this workflow requires an explicitly provisioned NTLM WinRM credential");
  return value;
}
/* For a guest whose certificate an administrator confirmed by fingerprint: a listener on loopback
   that forwards each connection to the guest over TLS, and only after the certificate the guest
   presents matches the confirmed SHA-256. Chain and name checks cannot apply to a self-signed
   certificate reached by address, so the exact certificate is what is verified, on every
   connection. Nothing is forwarded when it differs. */
function pinnedTunnel(host, port, sha256) {
  const expected = Buffer.from(sha256, "hex");
  const server = net.createServer((local) => {
    local.pause();
    const remote = tls.connect({ host, port, rejectUnauthorized: false });
    const drop = () => { local.destroy(); remote.destroy(); };
    local.on("error", drop); remote.on("error", drop);
    remote.setTimeout(30000, drop);
    remote.once("secureConnect", () => {
      const raw = remote.getPeerCertificate()?.raw;
      const presented = raw ? crypto.createHash("sha256").update(raw).digest() : Buffer.alloc(0);
      if (presented.length !== expected.length || !crypto.timingSafeEqual(presented, expected)) { server.mismatch = true; return drop(); }
      remote.setTimeout(0);
      local.pipe(remote); remote.pipe(local); local.resume();
    });
  });
  return new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", () => resolve(server)); });
}
/* ---------- Linux guests over SSH ----------
   The host key an administrator confirmed is written to a private known_hosts file for the one
   connection, with strict checking on. SSH refuses a guest that presents any other key. */
function reach(host, port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (value) => { socket.destroy(); resolve(value); };
    socket.setTimeout(6000, () => done("timeout"));
    socket.once("connect", () => done("open"));
    socket.once("error", (error) => done(error.code === "ECONNREFUSED" ? "refused" : ["EHOSTUNREACH", "ENETUNREACH"].includes(error.code) ? "unreachable" : "failed"));
  });
}
/* Test mode only: the loopback fixture has no SSH server, so its TLS certificate stands in for a
   host key. The digest of that certificate is used as the key material, which lets the same
   confirm-then-verify path run end to end. */
function fixtureHostKey(input) {
  return new Promise((resolve) => {
    const target = new URL(input.fixtureUrl);
    if (process.env.NODE_ENV !== "test" || !["127.0.0.1", "::1", "localhost"].includes(target.hostname)) return resolve(null);
    const socket = tls.connect({ host: target.hostname, port: Number(target.port), rejectUnauthorized: false });
    socket.setTimeout(6000, () => { socket.destroy(); resolve(null); });
    socket.once("error", () => resolve(null));
    socket.once("secureConnect", () => { const raw = socket.getPeerCertificate()?.raw; socket.destroy(); resolve(raw ? `ssh-ed25519 ${crypto.createHash("sha256").update(raw).digest("base64")}` : null); });
  });
}
async function hostKey(input) {
  if (input.fixtureUrl) { const key = await fixtureHostKey(input); return key ? { status: "found", key } : { status: "refused" }; }
  const port = input.port || 22, state = await reach(input.address, port);
  if (state !== "open") return { status: state };
  return new Promise((resolve) => {
    const child = spawn("ssh-keyscan", ["-T", "8", "-p", String(port), "-t", "ed25519,ecdsa,rsa", input.address], { stdio: ["ignore", "pipe", "ignore"] });
    let output = "";
    child.stdout.on("data", (chunk) => { if (output.length < 16384) output += chunk.toString("utf8"); });
    child.once("error", () => resolve({ status: "failed" }));
    child.once("close", () => {
      const keys = output.split("\n").map((line) => line.trim().split(/\s+/).slice(1).join(" ")).filter((line) => HOST_KEY.test(line));
      const key = ["ssh-ed25519", "ecdsa-sha2", "ssh-rsa"].map((type) => keys.find((line) => line.startsWith(type))).find(Boolean);
      resolve(key ? { status: "found", key } : { status: "not-ssh" });
    });
  });
}
function knownHosts(input) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "labops-ssh-")), file = path.join(directory, "known_hosts"), port = input.port || 22;
  fs.writeFileSync(file, `${port === 22 ? input.address : `[${input.address}]:${port}`} ${input.trust.hostKey}\n`, { mode: 0o600 });
  return { file, remove: () => fs.rmSync(directory, { recursive: true, force: true }) };
}
function linuxInventory(input, hosts) {
  return JSON.stringify({ linux: { hosts: { "labops-target": {
    ansible_connection: "ssh", ansible_host: input.address, ansible_port: input.port || 22,
    ansible_user: input.credential.username, ansible_password: input.credential.password,
    ansible_become: true, ansible_become_method: "sudo", ansible_become_password: input.credential.password,
    ansible_ssh_common_args: `-o UserKnownHostsFile=${hosts.file} -o GlobalKnownHostsFile=/dev/null -o StrictHostKeyChecking=yes -o HostKeyAlgorithms=${input.trust.hostKey.split(" ")[0]} -o PubkeyAuthentication=no -o PreferredAuthentications=password,keyboard-interactive -o ConnectTimeout=15`,
    sophos_server_url: input.sophos?.serverUrl || "", sophos_group: input.sophos?.group || "", sophos_gold_image: input.sophos?.goldImage === true,
    install_url: input.install?.url || "", install_file: input.install?.file || "", install_stage: input.install?.stage || "", install_sha256: input.install?.sha256 || "", install_kind: input.install?.kind || "", install_args: input.install?.args || "",
    vm_account_data: input.accountData || "",
  } } } });
}
function fixture(input, tunnel) {
  return new Promise((resolve, reject) => {
    const target = new URL(input.fixtureUrl);
    if (process.env.NODE_ENV !== "test" || target.protocol !== "https:" || !["127.0.0.1", "::1", "localhost"].includes(target.hostname)) throw new Error("the HTTPS fixture is restricted to loopback test mode");
    const body = JSON.stringify({ outcome: input.jobType || "lab-bench-configure", options: input.options, profile: input.profile, vmid: input.vmid, ...(input.os === "linux" ? { os: "linux" } : {}),
      ...(input.jobType === "software-install" ? { install: { kind: input.install.kind, url: input.install.url, ...(input.install.file ? { file: true, size: fs.statSync(input.install.file).size } : {}), sha256: input.install.sha256, args: input.install.args } } : {}),
      ...(input.jobType === "sophos-install" ? { group: input.sophos.group, goldImage: input.sophos.goldImage, installers: [input.sophos.computerUrl, input.sophos.serverUrl].filter(Boolean).length } : {}),
      ...(input.jobType === "vm-accounts" ? { account: { action: input.account.action } } : {}) });
    const headers = { "content-type": "application/json", "content-length": Buffer.byteLength(body), authorization: `Basic ${Buffer.from(`${input.credential.username}:${input.credential.password}`).toString("base64")}` };
    const done = (res) => { let raw = ""; res.on("data", c => { if (raw.length < 65536) raw += c; }); res.on("end", () => res.statusCode === 200 ? resolve(raw) : reject(Object.assign(new Error(`fixture returned ${res.statusCode}`), { rejected: res.statusCode === 401 }))); };
    const req = tunnel
      ? http.request({ host: "127.0.0.1", port: tunnel.address().port, path: target.pathname, method: "POST", headers }, done)
      : https.request(target, { method: "POST", rejectUnauthorized: true, ca: input.trust.ca, headers }, done);
    req.setTimeout(10000, () => req.destroy(new Error("fixture timeout"))); req.on("error", reject); req.end(body);
  });
}
function inventoryFor(input, tunnel) {
  // Through the tunnel the TLS session to the guest is already established and its certificate
  // already matched, so Ansible speaks plain HTTP to loopback and adds no message-level layer.
  const transport = tunnel
    ? { ansible_host: "127.0.0.1", ansible_port: tunnel.address().port, ansible_winrm_scheme: "http", ansible_winrm_message_encryption: "never" }
    : { ansible_host: input.address, ansible_port: input.port || 5986, ansible_winrm_scheme: "https", ansible_winrm_server_cert_validation: "validate", ansible_winrm_ca_trust_path: input.trust.caFile };
  return JSON.stringify({ windows: { hosts: { "labops-target": {
    ...transport, ansible_connection: "winrm", ansible_winrm_transport: input.credential.transport,
    ansible_user: input.credential.domain ? `${input.credential.domain}\\${input.credential.username}` : input.credential.username,
    ansible_password: input.credential.password, lab_bench_options: input.options,
    lab_bench_agent_url: input.providers.agent?.artifactUrl || "", lab_bench_agent_sha256: input.providers.agent?.sha256 || "", lab_bench_agent_server: input.providers.agent?.serverUrl || "",
    lab_bench_endpoint_url: input.providers.endpoint?.artifactUrl || "", lab_bench_endpoint_sha256: input.providers.endpoint?.sha256 || "",
    lab_bench_browser_url: input.providers.browser?.artifactUrl || "", lab_bench_browser_sha256: input.providers.browser?.sha256 || "",
    sophos_computer_url: input.sophos?.computerUrl || "", sophos_server_url: input.sophos?.serverUrl || "", sophos_group: input.sophos?.group || "", sophos_gold_image: input.sophos?.goldImage === true,
    run_verb: input.detect?.verb || "list", run_scenario: input.detect?.scenarioId || "all", run_id: input.detect?.runId || "", run_chain: input.detect?.chainId || "", run_step: input.detect?.step || 0, run_from_step: input.detect?.fromStep || 0,
    run_test_lab_ack: input.detect?.testLabAck === true, run_cleanup_all: input.detect?.all === true,
    install_url: input.install?.url || "", install_file: input.install?.file || "", install_stage: input.install?.stage || "", install_sha256: input.install?.sha256 || "", install_kind: input.install?.kind || "", install_args: input.install?.args || "",
    vm_account_data: input.accountData || "",
  } } } });
}
function ansibleWorkdir() {
  const dir = process.env.ANSIBLE_HOME || path.join(os.tmpdir(), "labops-ansible");
  try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); fs.accessSync(dir, fs.constants.W_OK); } catch { throw Object.assign(new Error("controller-init"), { diagnostic: "controller-init" }); }
  return dir;
}
function playbook(input, tunnel, filename, acknowledgement, capture) {
  const ansibleHome = ansibleWorkdir();
  // The inventory carries the guest credential. Node's stdio "pipe" is a UNIX socket, and Linux cannot
  // open() a socket through /dev/fd/N, so the old `--inventory /dev/fd/3` gave Ansible an EMPTY inventory
  // ("no hosts matched", exit 0) and crashed this process with an unhandled ECONNRESET. Use a private
  // 0600 file in a 0700 directory on the RAM-backed temp mount instead, and remove it as soon as the
  // playbook ends.
  const invDir = fs.mkdtempSync(path.join(os.tmpdir(), "labops-inv-"));
  const invFile = path.join(invDir, "inventory.json");
  try { fs.writeFileSync(invFile, input.os === "linux" ? linuxInventory(input, input.hosts) : inventoryFor(input, tunnel), { mode: 0o600, flag: "wx" }); }
  catch (error) { try { fs.rmSync(invDir, { recursive: true, force: true }); } catch {} throw error; }
  const dropInventory = () => { try { fs.rmSync(invDir, { recursive: true, force: true }); } catch {} };
  return new Promise((resolve, reject) => {
    const child = spawn("ansible-playbook", ["--inventory", invFile, "--limit", "labops-target", path.join(ROOT, "proxmox/ansible", filename)], {
      stdio: ["ignore", capture ? "pipe" : "ignore", "ignore"], env: { ...process.env, ...(acknowledgement ? { LABOPS_GUEST_ACK: acknowledgement } : {}), ANSIBLE_DISPLAY_ARGS_TO_STDOUT: "false", ANSIBLE_LOG_PATH: "/dev/null",
        // The API image runs with a read-only root and HOME=/home/node, so Ansible's default ~/.ansible
        // cannot be created and ansible-playbook dies in under a second ("Read-only file system").
        // Keep its working files in the writable temp mount instead.
        ANSIBLE_HOME: ansibleHome, HOME: process.env.HOME || ansibleHome, ...(capture ? {} : { ANSIBLE_NO_LOG: "true" }) },
    });
    let output = "";
    if (capture) child.stdout.on("data", chunk => { if (output.length < 65536) output += chunk.toString("utf8"); });
    child.once("error", error => { dropInventory(); reject(error); });
    child.once("close", code => { dropInventory(); code === 0 ? resolve(output) : reject(Object.assign(new Error("allowlisted WinRM workflow failed"), { output })); });
  });
}

function accountPayload(account) {
  if (account.action === "list") return { action: "list" };
  const out = { action: account.action, username: account.username };
  if (account.action !== "create") out.identity = account.identity;
  if (account.action === "create" || account.action === "reset") out.password = account.password;
  return out;
}
const ACCOUNT_CONNECTION = { "login-rejected": "guest-auth", "trust-failed": "guest-trust", "transport-failed": "guest-transport", "connection-unconfirmed": "guest-preflight" };
function parseAccountReport(raw) {
  const text = String(raw || "");
  const marker = /LABOPS_VM_ACCOUNTS_([A-Za-z0-9+/=]{8,8000})/.exec(text);
  if (marker) return JSON.parse(Buffer.from(marker[1], "base64").toString("utf8"));
  const trimmed = text.trim();
  if (trimmed.startsWith("{")) return JSON.parse(trimmed);
  throw Object.assign(new Error("no account report"), { output: "FAILED! no account report" });
}
async function vmAccounts(input, tunnel) {
  input.accountData = Buffer.from(JSON.stringify(accountPayload(input.account))).toString("base64");
  const raw = input.fixtureUrl
    ? await fixture(input, tunnel)
    : await playbook(input, tunnel, input.os === "linux" ? "vm-accounts-linux.yml" : "vm-accounts-windows.yml", undefined, true);
  const report = parseAccountReport(raw);
  const connection = ACCOUNT_CONNECTION[report.status];
  if (connection) throw Object.assign(new Error(report.status), { diagnostic: connection, output: report.status });
  if (report.status === "privilege-denied") throw Object.assign(new Error("privilege-denied"), { diagnostic: "account-read-denied" });
  const evidence = normalizeAccountEvidence(input.os || "windows", input.account.action, report);
  if (!evidence) throw Object.assign(new Error("invalid account report"), { diagnostic: "account-helper", output: "FAILED! invalid account report" });
  // A list that could not be verified is a failed read, not an empty success; the API maps a bare
  // unverified receipt with no diagnostic to result-invalid.
  if (input.account.action === "list" && evidence.status !== "listed") {
    throw Object.assign(new Error("unverified account list"), { diagnostic: "account-helper" });
  }
  return evidence;
}
/* The playbook prints one marker line holding the installer's result. Read only that, and only its three fields. */
const INSTALL_REASONS = ["download", "checksum", "start", "tool", "unsupported", "exit-code"];
function installReport(value) {
  const r = typeof value === "string" ? JSON.parse(value) : value;
  const ok = r && typeof r === "object" && ["installed", "reboot-required", "failed"].includes(r.status) &&
    (r.status === "failed" ? INSTALL_REASONS.includes(r.reason) : r.reason === undefined || r.reason === null) &&
    (r.status === "installed" ? r.exitCode === 0 : r.status === "reboot-required" ? r.exitCode === 3010
      : r.reason === "exit-code" ? Number.isInteger(r.exitCode) && Math.abs(r.exitCode) <= 4294967295 && r.exitCode !== 0 && r.exitCode !== 3010 : r.exitCode === undefined || r.exitCode === null);
  if (!ok) throw Object.assign(new Error("invalid install report"), { output: "FAILED! invalid install report" });
  return { status: r.status, ...(r.exitCode === undefined || r.exitCode === null ? {} : { exitCode: r.exitCode }), ...(r.status === "failed" ? { reason: r.reason } : {}) };
}
function fileSha256(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256"), stream = fs.createReadStream(file);
    stream.on("data", (chunk) => hash.update(chunk)); stream.once("error", reject); stream.once("end", () => resolve(hash.digest("hex")));
  });
}
async function softwareInstall(input, tunnel) {
  if (input.install.file) {
    // The file LabOps holds is checked again before it leaves, so a damaged or swapped file never reaches a machine.
    try { if (!fs.statSync(input.install.file).isFile() || await fileSha256(input.install.file) !== input.install.sha256) return { status: "failed", reason: "checksum" }; }
    catch { return { status: "failed", reason: "download" }; }
    input.install.stage = crypto.randomBytes(12).toString("hex");
  }
  if (input.fixtureUrl) return installReport(await fixture(input, tunnel) || "{}");
  const out = await playbook(input, tunnel, input.os === "linux" ? "software-install-linux.yml" : "software-install-windows.yml", undefined, true);
  const marker = /LABOPS_SOFTWARE_INSTALL_([A-Za-z0-9+\/=]{8,2400})/.exec(out);
  if (!marker) throw Object.assign(new Error("no install report"), { output: "FAILED! no install report" });
  return installReport(Buffer.from(marker[1], "base64").toString("utf8"));
}
async function ansible(input, tunnel) {
  // The install role prints its evidence (installed + pack version) in one debug line; capture it like runs.
  if (input.jobType === "software-labops-detect") return playbook(input, tunnel, "software-labops-detect-windows.yml", undefined, true);
  // Detection runs capture the playbook output so the pack's own result (carried in one debug line that holds
  // no secrets; the pack task itself is no_log) can be reported back, and a failure can be classified.
  if (input.jobType === "run-detections") return playbook(input, tunnel, "run-detections-windows.yml", undefined, true);
  // Read-only: who is signed in at the console and whether it is locked. Signs nobody in, changes nothing.
  if (input.jobType === "session-check") return playbook(input, tunnel, "session-check-windows.yml", undefined, true);
  if (input.jobType === "sophos-install") return playbook(input, tunnel, input.os === "linux" ? "sophos-install-linux.yml" : "sophos-install-windows.yml");
  if (input.options.length) await playbook(input, tunnel, "lab-bench-configure.yml");
  if (input.jobType === "template-preparation") await playbook(input, tunnel, "generalize-windows.yml", "GENERALIZE WINDOWS GUEST labops-target");
}
/* Signs in and does nothing else. The playbook's output is read here only to tell a rejected
   sign-in from a guest that could not be reached; it is never passed on. */
async function signInCheck(input, tunnel) {
  try {
    if (input.fixtureUrl) await fixture(input, tunnel); else await playbook(input, tunnel, input.os === "linux" ? "guest-sign-in-check-linux.yml" : "guest-sign-in-check.yml", null, true);
    return "accepted";
  } catch (error) {
    if (tunnel?.mismatch) return "unreachable";
    if (error.rejected || /credentials were rejected|401|Unauthorized|access is denied|Permission denied|Invalid\/incorrect password|Incorrect sudo password|Missing sudo password|not in the sudoers/i.test(error.output || "")) return "rejected";
    if (/timed out|Connection refused|unreachable|Max retries|ConnectTimeout|Connection reset|RemoteDisconnected/i.test(error.output || "") || !error.output) return "unreachable";
    return "unknown";
  }
}

// Forward the Detection Pack's own evidence (installed / pack version / module-missing) to the API as one
// detect-report line, placed before the terminal line. Only the pack's JSON report is forwarded.
function emitDetectReport(output, jobType) {
  try {
    const report = parseDetectEvidence ? parseDetectEvidence(output, jobType) : null;
    if (!report) return;
    const text = JSON.stringify(report);
    if (text.length > 8000) return;
    process.stdout.write(`${JSON.stringify({ phase: "detect-report", status: text })}\n`);
  } catch { /* evidence is optional; the terminal line still reports success or failure */ }
}
(async () => {
  let tunnel = null, cleanup = () => {}, failedPhase = "failed", detectJobType = null;
  try {
    const input = readInput();
    if (DETECT_JOBS.has(input.jobType)) detectJobType = input.jobType;
    if (input.jobType === "software-install") failedPhase = "software-install";
    if (input.jobType === "vm-accounts") failedPhase = "vm-accounts";
    if (input.jobType === "ssh-host-key") { process.stdout.write(`${JSON.stringify({ phase: "host-key", ...(await hostKey(input)) })}\n`); return; }
    emit("preflight", "started");
    const target = input.fixtureUrl ? new URL(input.fixtureUrl) : null;
    if (input.trust.mode === "pin") tunnel = await pinnedTunnel(target ? target.hostname : input.address, target ? Number(target.port) : (input.port || 5986), input.trust.sha256);
    // In test mode the fixture's certificate digest is the stand-in host key, so it is checked the same way.
    if (input.trust.mode === "ssh" && target) tunnel = await pinnedTunnel(target.hostname, Number(target.port), Buffer.from(input.trust.hostKey.split(" ")[1], "base64").toString("hex"));
    if (input.trust.mode === "ssh" && !target) { input.hosts = knownHosts(input); cleanup = input.hosts.remove; }
    emit("preflight", "complete");
    if (input.jobType === "sign-in-check") { emit("sign-in", await signInCheck(input, tunnel)); return; }
    emit("preparing", "started");
    if (input.jobType === "software-install") {
      // The result is this job's own last line; there is no separate runner-complete line to follow it.
      const report = await softwareInstall(input, tunnel);
      emit("preparing", "complete");
      process.stdout.write(`${JSON.stringify({ phase: "software-install", ...report })}\n`);
      return;
    }
    if (input.jobType === "vm-accounts") {
      const report = await vmAccounts(input, tunnel);
      emit("preparing", "complete");
      process.stdout.write(`${JSON.stringify({ phase: "vm-accounts", ...report })}\n`);
      return;
    }
    let detectOut = "";
    if (input.fixtureUrl) await fixture(input, tunnel); else detectOut = await ansible(input, tunnel);
    if (DETECT_JOBS.has(input.jobType) && !input.fixtureUrl) emitDetectReport(detectOut, input.jobType);
    emit("preparing", "complete");
    if (input.jobType === "template-preparation") emit("verifying", input.fixtureUrl ? "fixture-accepted" : "ansible-exit-zero-guest-shutdown-unverified");
    emit("runner-complete", input.fixtureUrl ? "fixture-accepted" : "ansible-exit-zero");
  } catch (error) {
    // A fixed, secret-free reason the API already knows how to report (exit code must match its table).
    const out = String((error && error.output) || "");
    if (detectJobType) emitDetectReport(out, detectJobType);
    const pack = /Detection Pack status=([a-z-]+)/i.exec(out);
    const diagnostic = error && error.diagnostic && diagnosticExit(error.diagnostic) ? error.diagnostic
      : pack ? "guest-script"
      : /credentials were rejected|401|Unauthorized|Invalid\/incorrect password|Incorrect password/i.test(out) ? "guest-auth"
      : /UNREACHABLE|timed out|Connection refused|ConnectTimeout|Max retries|Connection reset/i.test(out) ? "guest-transport"
      : /FAILED!|fatal:/i.test(out) ? "guest-script" : null;
    const codes = { "controller-init": 10, "guest-auth": 13, "guest-transport": 12, "guest-script": 27 };
    if (diagnostic) { process.stdout.write(`${JSON.stringify({ phase: failedPhase, status: "unverified", diagnostic })}\n`); process.exitCode = diagnosticExit(diagnostic) || codes[diagnostic]; }
    else { emit(failedPhase, "failed"); process.exitCode = 1; }
  }
  // Connections kept alive through the tunnel would hold the process open after the work is done.
  finally { try { cleanup(); } catch {} if (tunnel) { tunnel.close(); process.exit(process.exitCode || 0); } }
})();
