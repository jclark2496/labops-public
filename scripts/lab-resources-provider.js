#!/usr/bin/env node
"use strict";

const crypto = require("crypto");
const fs = require("fs");
const https = require("https");
const { execFile } = require("child_process");

const IDS = new Set(["dvwa", "juice-shop"]);
const OWNER_LABEL = "com.labops.resource-provider.owner";
const RESOURCE_LABEL = "com.labops.resource-provider.resource";
const env = process.env;

function fail(message) {
  process.stderr.write(`Lab Resources provider: ${message}\n`);
  process.exit(1);
}
function required(name) {
  const value = env[name];
  if (!value) fail(`${name} is required`);
  return value;
}
function privateFile(name) {
  const file = required(name);
  let stat;
  try { stat = fs.statSync(file); } catch { fail(`${name} is not readable`); }
  if (!stat.isFile()) fail(`${name} must name a regular file`);
  if (stat.mode & 0o077) fail(`${name} must not be accessible by group or other users`);
  return file;
}

const token = required("LABOPS_RESOURCE_PROVIDER_TOKEN");
if (Buffer.byteLength(token) < 32) fail("LABOPS_RESOURCE_PROVIDER_TOKEN must be at least 32 bytes");
const registryFile = privateFile("LABOPS_RESOURCE_PROVIDER_REGISTRY_FILE");
const keyFile = privateFile("LABOPS_RESOURCE_PROVIDER_TLS_KEY_FILE");
const certFile = required("LABOPS_RESOURCE_PROVIDER_TLS_CERT_FILE");
const bindAddress = env.LABOPS_RESOURCE_PROVIDER_BIND_ADDRESS || "127.0.0.1";
const port = Number(env.LABOPS_RESOURCE_PROVIDER_PORT || "9444");
if (!Number.isInteger(port) || port < 1 || port > 65535) fail("LABOPS_RESOURCE_PROVIDER_PORT must be a valid port");

let registry;
try { registry = JSON.parse(fs.readFileSync(registryFile, "utf8")); } catch { fail("registry must be valid JSON"); }
if (registry?.schemaVersion !== 1 || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(registry?.providerId || ""))
  fail("registry requires schemaVersion 1 and a bounded providerId");
if (!registry.resources || typeof registry.resources !== "object" || Array.isArray(registry.resources))
  fail("registry resources must be an object");
const resources = new Map();
for (const [id, entry] of Object.entries(registry.resources)) {
  if (!IDS.has(id)) fail("registry contains an unsupported resource ID");
  if (!entry || Object.keys(entry).length !== 1 || !/^[0-9a-f]{64}$/.test(entry.containerId || ""))
    fail(`registry entry ${id} must contain only one immutable 64-character containerId`);
  resources.set(id, entry.containerId);
}
if (!resources.size) fail("registry must explicitly register at least one resource");

function docker(args) {
  return new Promise((resolve, reject) => {
    execFile("docker", args, { timeout: 15000, maxBuffer: 1024 * 1024 }, (error, stdout) => {
      if (error) return reject(new Error("container runtime operation failed"));
      resolve(stdout.trim());
    });
  });
}
async function ownedContainer(id) {
  const containerId = resources.get(id);
  if (!containerId) {
    const error = new Error("resource is not registered"); error.status = 404; throw error;
  }
  let inspected;
  try { inspected = JSON.parse(await docker(["inspect", "--type", "container", containerId])); }
  catch { const error = new Error("registered container is unavailable"); error.status = 503; throw error; }
  const container = inspected?.[0];
  const labels = container?.Config?.Labels || {};
  if (container?.Id !== containerId || labels[OWNER_LABEL] !== registry.providerId || labels[RESOURCE_LABEL] !== id) {
    const error = new Error("registered container ownership validation failed"); error.status = 403; throw error;
  }
  return container;
}
function stateOf(container) {
  if (container.State?.Running) return "running";
  if (["created", "exited", "dead"].includes(container.State?.Status)) return "stopped";
  if (container.State?.Status === "restarting") return "starting";
  const error = new Error("registered container is in an unsupported runtime state"); error.status = 409; throw error;
}
function authorized(header) {
  const presented = typeof header === "string" && header.startsWith("Bearer ") ? header.slice(7) : "";
  const expectedHash = crypto.createHash("sha256").update(token).digest();
  const presentedHash = crypto.createHash("sha256").update(presented).digest();
  return presented.length > 0 && crypto.timingSafeEqual(expectedHash, presentedHash);
}
function send(response, status, payload) {
  const body = Buffer.from(JSON.stringify(payload));
  response.writeHead(status, { "Content-Type": "application/json", "Content-Length": body.length, "Cache-Control": "no-store" });
  response.end(body);
}
async function handle(request, response) {
  if (!authorized(request.headers.authorization)) return send(response, 401, { error: "unauthorized" });
  if ((request.headers["content-length"] && request.headers["content-length"] !== "0") || request.headers["transfer-encoding"])
    return send(response, 400, { error: "request bodies are not accepted" });
  const match = request.url.match(/^\/v1\/resources\/(dvwa|juice-shop)(?:\/actions\/(start|stop))?$/);
  if (!match || !resources.has(match[1])) return send(response, 404, { error: "not found" });
  const [, id, action] = match;
  if ((!action && request.method !== "GET") || (action && request.method !== "POST"))
    return send(response, 405, { error: "method not allowed" });
  try {
    let container = await ownedContainer(id);
    let state = stateOf(container);
    if (action) {
      if (action === "start" && state !== "stopped") return send(response, 409, { error: "resource is not stopped" });
      if (action === "stop" && state !== "running") return send(response, 409, { error: "resource is not running" });
      await docker(action === "start" ? ["start", container.Id] : ["stop", "--time", "5", container.Id]);
      container = await ownedContainer(id);
      state = stateOf(container);
    }
    send(response, 200, { id, state });
  } catch (error) {
    send(response, error.status || 502, { error: error.message || "provider operation failed" });
  }
}

let tls;
try { tls = { key: fs.readFileSync(keyFile), cert: fs.readFileSync(certFile) }; }
catch { fail("TLS key/certificate could not be loaded"); }
const server = https.createServer(tls, (request, response) => {
  handle(request, response).catch(() => send(response, 500, { error: "provider operation failed" }));
});
server.on("error", error => fail(error.message));
server.listen(port, bindAddress, () => process.stdout.write(`Lab Resources provider listening on https://${bindAddress}:${port}\n`));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.close(() => process.exit(0)));
