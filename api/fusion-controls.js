"use strict";

const { createHash, randomUUID } = require("node:crypto");

const phrases = {
  isolate: "ISOLATE VM", release: "RELEASE VM", "tamper-on": "ENABLE TAMPER PROTECTION ON",
  "tamper-off": "DISABLE TAMPER PROTECTION ON",
  clean: "CLEAN ALERT ON", "policy-apply": "APPLY SOPHOS POLICY TO", "policy-restore": "RESTORE SOPHOS POLICY ON",
};
const fields = {
  clean: ["alertId", "cleanupAction"], "policy-apply": ["policyId", "policyType"], "policy-restore": ["policyType"],
};

module.exports = function fusionControls({ ownerSession, resolve, current, managed, idle, sophos,
  state, persistState, beginSubmission, persistTasks, taskView, err, confirm, audit }) {
  const reviews = new Map(), active = new Set();
  const lifetime = 5 * 60 * 1000;
  const changed = () => err(409, "The reviewed target or its settings changed. Refresh Protection and review again.");
  const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

  function checkOwner(req, ctx, write) {
    const auth = ownerSession(req);
    if (auth.session.tokenHash !== ctx.session || !current(ctx)) throw changed();
    if (write && !managed(ctx.id)) throw err(403, "Management must cover this deployed VM.");
  }

  function receipts(ctx) {
    return (state.fusionPolicyReceipts || []).filter(r => r.binding === ctx.receiptBinding);
  }

  function restoreOptions(ctx) {
    return receipts(ctx).map(r => ({
      policyType: r.receipt.policyType, appliedPolicyName: r.name,
      available: true, checkOnly: r.receipt.phase !== "accepted",
      reason: r.receipt.phase !== "accepted" ? "The last change is unverified. Check the assignment in Fusion. LabOps can read it again without repeating the change." : null,
    }));
  }

  // The journal is independent of Activity retention. A restart cannot turn an uncertain
  // change into authorization to remove someone else's existing policy assignment.
  function storeReceipt(ctx, type, name, receipt) {
    const old = state.fusionPolicyReceipts || [];
    state.fusionPolicyReceipts = old.filter(r => r.binding !== ctx.receiptBinding || r.receipt.policyType !== type);
    if (receipt) state.fusionPolicyReceipts.push({ binding: ctx.receiptBinding, name, receipt });
    try { persistState(); }
    catch (failure) { state.fusionPolicyReceipts = old; throw failure; }
  }

  function policySignature(items, type) {
    return digest(items.filter(p => p.type === type).map(p => [p.id, p.name, p.priority, p.enabled, p.locked,
      p.base, p.direct, p.inherited, p.selectable, p.reason, p.warnings]).sort((a,b) => a[0].localeCompare(b[0])));
  }

  function offers(view, ctx) {
    const keys = new Map(), isolation = view.isolation || {};
    const isolationAvailable = sophos.status().capabilities?.isolation && !view.problems?.isolation && !isolation.selfIsolated;
    if (isolationAvailable && isolation.status === "notIsolated" && isolation.enabled === false) keys.set("isolate", "clear");
    if (isolationAvailable && isolation.status === "isolated" && isolation.enabled === true)
      keys.set("release", "manual");
    if (!view.problems?.tamper && view.tamper?.supported === true && view.tamper.enabled === false) keys.set("tamper-on", "off");
    if (!view.problems?.tamper && view.tamper?.supported === true && view.tamper.enabled === true) keys.set("tamper-off", "on");
    for (const a of view.alerts || []) {
      for (const action of a.actions || []) if (["cleanVirus", "cleanPua"].includes(action))
        keys.set(JSON.stringify(["clean", a.id, action]), digest([a.description, a.severity, a.raisedAt]));
    }
    const items = view.policies?.items || [];
    const saved = receipts(ctx);
    const signatures = new Map();
    for (const p of items) {
      if (!p.selectable || saved.some(r => r.receipt.policyType === p.type)) continue;
      if (!signatures.has(p.type)) signatures.set(p.type, policySignature(items, p.type));
      keys.set(JSON.stringify(["policy-apply", p.type, p.id]), signatures.get(p.type));
    }
    for (const r of saved) {
      if (!view.problems?.policies)
        keys.set(JSON.stringify(["policy-restore", r.receipt.policyType]), digest([r.receipt, policySignature(items, r.receipt.policyType)]));
    }
    return keys;
  }

  async function capture(req, id) {
    const session = ownerSession(req).session.tokenHash;
    const ctx = await resolve(id);
    ctx.session = session;
    checkOwner(req, ctx, false);
    return ctx;
  }

  async function details(req, ctx) {
    const view = await sophos.controls(ctx.endpointId, () => checkOwner(req, ctx, false), ctx.mac);
    checkOwner(req, ctx, false);
    return view;
  }

  async function inspect(req, id) {
    const ctx = await capture(req, id);
    const summary = { vmid: id, tenantId: ctx.tenantId, endpointId: ctx.endpointId, reviewKey: null, canManage: false };
    if (!ctx.endpointId) return { ...summary, reason: ctx.reason };
    const view = await details(req, ctx);
    const reason = ctx.reason || (active.has(ctx.endpointKey) && "A Fusion control is already in progress for this VM.") || (view.actionable === false && view.reason) ||
      (!managed(id) && "Turn on management for this deployed VM to use Fusion controls.");
    const result = { ...view, ...summary, restores: restoreOptions(ctx), reason: reason || null };
    if (reason || view.actionable === false) return result;
    for (const [k, v] of reviews) if (v.expires <= Date.now()) reviews.delete(k);
    if (reviews.size >= 256) reviews.delete(reviews.keys().next().value);
    const key = randomUUID();
    reviews.set(key, { ctx, expires: Date.now() + lifetime, offers: offers(view, ctx) });
    return { ...result, reviewKey: key, canManage: true };
  }

  function input(data, id) {
    const action = data?.action;
    if (typeof action !== "string" || !Object.hasOwn(phrases, action)) throw err(400, "Choose a supported Fusion action.");
    const extra = fields[action] || [];
    if (Object.keys(data).some(k => !["reviewKey", "action", "confirmation", ...extra].includes(k)) ||
        extra.some(k => typeof data[k] !== "string" || !data[k].length || data[k].length > 128))
      throw err(400, "The request contains unsupported Fusion control fields.");
    confirm(data.confirmation, phrases[action] + " " + id);
    if (action === "clean") return JSON.stringify([action, data.alertId, data.cleanupAction]);
    if (action === "policy-apply") return JSON.stringify([action, data.policyType, data.policyId]);
    if (action === "policy-restore") return JSON.stringify([action, data.policyType]);
    return action;
  }

  async function submit(req, id, data) {
    ownerSession(req);
    const choice = input(data, id), review = reviews.get(data.reviewKey);
    if (!review || review.ctx.id !== id || review.expires <= Date.now()) throw changed();
    const ctx = review.ctx;
    checkOwner(req, ctx, true);
    const evidence = review.offers.get(choice);
    if (!evidence) throw err(409, "This action was not available in the reviewed Protection details.");
    if (active.has(ctx.endpointKey)) throw err(409, "A Fusion control is already in progress for this VM.");
    for (const [key, r] of reviews) if (r.ctx.endpointKey === ctx.endpointKey) reviews.delete(key);
    active.add(ctx.endpointKey);
    let ownTask = null;
    async function guard() {
      checkOwner(req, ctx, true);
      const fresh = await capture(req, id);
      if (fresh.binding !== ctx.binding || fresh.reason || review.expires <= Date.now()) throw changed();
      idle(id, ownTask);
      checkOwner(req, ctx, true);
    }
    try {
      idle(id);
      await guard();
      const view = await details(req, ctx);
      if (view.actionable === false || offers(view, ctx).get(choice) !== evidence) throw changed();
      idle(id);
      const { action, policyType, policyId } = data;
      const saved = receipts(ctx).find(r => r.receipt.policyType === policyType);
      const name = saved?.name || view.policies?.items?.find(p => p.id === policyId)?.name;
      const task = beginSubmission({ operation: "sophos-control", controlAction: action, vmid: id, endpointId: ctx.endpointId,
        controlSubject: name || (action === "clean" ? data.alertId : null),
        node: ctx.node, targetName: ctx.name, targetType: "vm", tenantId: ctx.tenantId,
        progress: { source: "sophos-fusion", status: "submitting", lines: ["Submitting the reviewed change to Sophos Fusion."] } });
      ownTask = task.id;
      let outcome, line;
      try {
        const result = await sophos.act(ctx.endpointId, action, { expectedMac: ctx.mac, policyId, policyType,
          receipt: saved?.receipt, saveReceipt: r => storeReceipt(ctx, policyType, name, r),
          alertId: data.alertId, cleanAction: data.cleanupAction }, guard);
        if (!["confirmed", "accepted", "unverified", "failed"].includes(result.status)) throw Error("Unknown Fusion result");
        if (action === "policy-restore" && result.receiptCleared) storeReceipt(ctx, policyType, name, null);
        outcome = result.status;
        line = result.message;
      } catch (failure) {
        const rejected = [400, 401, 403, 404, 409, 422].includes(failure.status) ||
          ["rate-limited", "credential-rejected", "sign-in-failed", "unreachable", "incomplete-list", "invalid-response"].includes(failure.sophos);
        outcome = rejected ? "failed" : "unverified";
        if (rejected) {
          const explain = ["control-unavailable", "policy-conflict", "invalid-policy", "endpoint-changed", "rate-limited",
            "request-rejected", "credential-rejected", "not-permitted", "incomplete-list"];
          line = explain.includes(failure.sophos) ? failure.message :
            "The change was refused. Refresh Protection to check the endpoint, policy and credential permissions.";
        } else {
          line = "LabOps could not verify the result. Check Fusion and refresh Protection before another attempt.";
        }
      }
      task.updatedAt = new Date().toISOString();
      task.outcome = outcome;
      task.state = outcome === "unverified" ? "manual-reconciliation" : "complete";
      const subject = name ? "Policy: " + name + " (" + policyType + ")." : action === "clean" ? "Alert: " + data.alertId + "." : null;
      task.progress = { source: "sophos-fusion", status: outcome, lines: [subject, line].filter(Boolean) };
      if (outcome === "unverified") task.recoveryNote = line;
      if (action === "tamper-on" || action === "tamper-off") {
        audit?.("sophos.tamper", { actor: ownerSession(req).username, vmid: id, endpointId: ctx.endpointId,
          enabled: action === "tamper-on", outcome });
      }
      persistTasks();
      return taskView(task);
    } finally { active.delete(ctx.endpointKey); }
  }
  return { inspect, submit };
};
