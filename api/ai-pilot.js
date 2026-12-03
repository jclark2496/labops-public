"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { build } = require("../nginx/html/ai-event.js");
const { prepareHttpIngest } = require("./ai-http-ingest");

const digest = value => crypto.createHash("sha256").update(value).digest("hex");
const failure = (status, message) => Object.assign(new Error(message), { status });

module.exports = function createAiPilot({ stateDir, sophos, atomicWriteJson, enabled, prepare = prepareHttpIngest }) {
  const dir = path.join(stateDir, "ai-defense-pilot");
  const active = new Set();
  const receiptFile = (id, suffix = ".json") => path.join(dir, digest(id) + suffix);

  function read(id, suffix) {
    try { return JSON.parse(fs.readFileSync(receiptFile(id, suffix), "utf8")); }
    catch (error) { if (error.code === "ENOENT") return null; throw error; }
  }

  function snapshot() {
    const tenant = sophos.status().tenant || null;
    const run = tenant ? read(tenant.id) : null;
    if (run) {
      const activity = read(tenant.id, ".match") || read(tenant.id, ".activity");
      if (activity) run.activity = activity;
    }
    // A restart loses the in-flight HTTP response, but never the durable reservation.
    if (run?.status === "sending" && !active.has(tenant.id)) run.status = "uncertain";
    const grant = tenant && sophos.savedHttpIngest();
    const authorization = grant ? { status: "ready", integrationId: grant.integrationId } :
      { status: tenant && fs.existsSync(receiptFile(tenant.id, ".configure")) ? "incomplete" : "needed" };
    return { tenant, sendEnabled: Boolean(enabled && tenant), authorization, run };
  }

  function assertTenant(tenantId, generation) {
    if (!tenantId || tenantId !== sophos.status().tenant?.id || generation !== sophos.connectionKey())
      throw failure(409, "The connected Fusion tenant changed. Reopen the preview and review the destination.");
  }

  async function configure(input, authorize) {
    authorize();
    if (!enabled) throw failure(403, "HTTP Ingest setup is unavailable in this environment.");
    const tenantId = input?.tenantId, generation = sophos.connectionKey();
    assertTenant(tenantId, generation);
    if (Object.keys(input).length !== 1) throw failure(400, "Only the connected tenant can be configured.");
    if (read(tenantId)) throw failure(409, "This tenant already has a pilot receipt.");
    if (sophos.savedHttpIngest()) return snapshot();
    const claim = receiptFile(tenantId, ".configure");
    if (fs.existsSync(claim)) throw failure(409, "An earlier setup is pending. Check Configured integrations in Fusion.");
    let claimed = false;
    try {
      await sophos.configureHttpIngest(tenantId, () => {
        authorize();
        assertTenant(tenantId, generation);
        if (sophos.savedHttpIngest()) throw failure(409, "HTTP Ingest is already configured. Refresh its status.");
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        try { fs.closeSync(fs.openSync(claim, "wx", 0o600)); }
        catch (error) {
          if (error.code === "EEXIST") throw failure(409, "Setup is already pending. Review the integration in Fusion before configuring it again.");
          throw error;
        }
        claimed = true;
        syncDirectories();
      });
    } catch (error) {
      if (claimed && error.refused) fs.unlinkSync(claim);
      else if (claimed) throw failure(409, "Setup could not be confirmed. Review LabOps AI Defense pilot in Fusion’s Configured integrations before trying again.");
      throw error;
    }
    if (claimed) fs.unlinkSync(claim);
    authorize();
    assertTenant(tenantId, generation);
    return snapshot();
  }

  function syncDirectories() {
    for (const directory of [dir, stateDir]) {
      const fd = fs.openSync(directory, "r");
      try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    }
  }

  function reserve(tenantId, run) {
    // An exclusive link reserves the connected tenant across API processes before transfer.
    const temp = path.join(dir, crypto.randomUUID() + ".tmp");
    atomicWriteJson(temp, run);
    try {
      fs.linkSync(temp, receiptFile(tenantId));
      syncDirectories();
    } catch (error) {
      if (error.code === "EEXIST") throw failure(409, "This pilot already has a reservation for the selected tenant. Refresh the receipt.");
      throw error;
    } finally { fs.unlinkSync(temp); }
  }

  async function send(input, authorize) {
    const { tenantId, timestamp, sha256 } = input || {};
    if (!enabled) throw failure(403, "Sending is unavailable in this environment.");
    authorize();
    const generation = sophos.connectionKey();
    assertTenant(tenantId, generation);
    if (input.confirmTestTenant !== true) throw failure(400, "Confirm the connected Fusion tenant is your test tenant.");
    if (Object.keys(input).some(key => !["tenantId", "timestamp", "sha256", "confirmTestTenant", "integrationId"].includes(key)) || !Number.isSafeInteger(input.integrationId))
      throw failure(409, "Reload LabOps and review the HTTP Ingest destination.");
    if (typeof timestamp !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(timestamp) || !Number.isFinite(Date.parse(timestamp)))
      throw failure(400, "The event time is invalid. Open a new preview.");
    const existing = read(tenantId);
    if (existing) {
      if (existing.sha256 === sha256 && existing.timestamp === timestamp) return snapshot();
      throw failure(409, "A pilot already exists for this tenant. Refresh the receipt.");
    }
    const event = build(timestamp);
    if (event.timestamp !== timestamp || sha256 !== digest(event.raw)) throw failure(409, "The file differs from the preview. Reload LabOps and review the current event.");
    const grant = sophos.savedHttpIngest();
    if (!grant || grant.tenantId !== tenantId) throw failure(403, "Configure HTTP Ingest for the connected tenant first.");
    if (grant.integrationId !== input.integrationId) throw failure(409, "The HTTP Ingest integration changed. Reopen the preview.");
    // A fresh preview keeps the Activity search tied to this visit, including after long idle tabs.
    const age = Date.now() - Date.parse(timestamp);
    if (age > 15 * 60_000 || age < -2 * 60_000)
      throw failure(409, "The event time is outside the upload window. Check your clock and reopen the preview.");
    if (active.has(tenantId)) throw failure(409, "A send is already in progress. Refresh the receipt.");
    active.add(tenantId);
    try {
      let upload;
      try {
        upload = await prepare({ grant, raw: event.raw });
      } catch (error) {
        // Preparation validates the destination locally.
        if (error.status === 502) throw failure(422, error.message);
        throw error;
      }
      // Recheck before the durable reservation and transfer.
      authorize();
      assertTenant(tenantId, generation);
      const run = { tenantId, transport: "http-ingest", integrationId: grant.integrationId, timestamp, sha256, raw: event.raw, filename: event.filename, status: "sending",
        user: event.user, sourceIp: event.sourceIp, workstation: event.workstation };
      reserve(tenantId, run);
      try {
        const result = await upload.send();
        // Older HTTP Ingest adapters return only the delivery status.
        const status = typeof result === "string" ? result : result?.status;
        run.status = ["accepted", "rejected", "uncertain"].includes(status) ? status : "uncertain";
        if (Number.isInteger(result?.httpStatus)) run.httpStatus = result.httpStatus;
      } catch {
        run.status = "uncertain";
      }
      atomicWriteJson(receiptFile(tenantId), run);
      authorize();
      assertTenant(tenantId, generation);
      return snapshot();
    } finally { active.delete(tenantId); }
  }

  async function check(input, authorize) {
    const { tenantId, sha256 } = input || {};
    authorize();
    const generation = sophos.connectionKey();
    assertTenant(tenantId, generation);
    const { run } = snapshot();
    if (!enabled || !run || run.sha256 !== sha256 || !["accepted", "uncertain"].includes(run.status))
      throw failure(409, "Select the submitted event before checking Fusion Activity.");
    if (run.activity?.status === "matched") return snapshot();
    const { timestamp, user, sourceIp, workstation } = run;
    const observed = await sophos.checkAiActivity({ tenantId, timestamp, user, sourceIp, workstation });
    authorize();
    assertTenant(tenantId, generation);
    // Independent API processes may record upload completion or an older negative check later.
    // Keep definitive Fusion evidence independent of both writes.
    const suffix = observed.status === "matched" ? ".match" : ".activity";
    atomicWriteJson(receiptFile(tenantId, suffix), { ...observed, checkedAt: new Date().toISOString() });
    return snapshot();
  }
  return { snapshot, configure, send, check };
};
