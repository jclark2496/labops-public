"use strict";

// Sophos Endpoint Policy Management API. The server supplies a VM-bound transport and
// serializes receipt changes per endpoint. Never send settings or replace appliesTo.
const ROOT = "/endpoint/v1/policies";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const commonComputer = ["threat-protection", "peripheral-control", "application-control",
  "agent-updating", "data-collection-and-investigation", "device-encryption"];
const commonServer = ["server-threat-protection", "server-agent-updating", "server-data-collection-and-investigation"];
const platforms = {
  computer: {
    windows: new Set([...commonComputer, "windows-firewall", "endpoint-dns-protection"]),
    macos: new Set(commonComputer),
  },
  server: {
    windows: new Set([...commonServer, "server-peripheral-control", "server-application-control",
      "server-web-control", "server-windows-firewall", "server-lockdown", "server-file-integrity-monitoring"]),
    linux: new Set([...commonServer, "server-linux-runtime-detection"]),
  },
};

const isId = value => typeof value === "string" && UUID.test(value);
const same = (a, b) => typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();
const invalid = ctx => ctx.problem("invalid-response", "Sophos returned incomplete or inconsistent policy information. Refresh policies.", 502);
const conflict = (ctx, message) => ctx.problem("policy-conflict", message, 409);
const input = ctx => ctx.problem("invalid-policy", "Choose an existing device policy from this VM’s policy list.", 400);
const outcome = (state, summary, receipt = null) => ({state, summary, receipt});
const typesFor = ctx => platforms[ctx.endpointType]?.[String(ctx.platform).toLowerCase()];
function displayTypes(ctx) {
  const types = new Set(typesFor(ctx) || []);
  // Web Control applies to users, not devices, but still has a base policy for computers.
  if (ctx.endpointType === "computer") types.add("web-control");
  return types;
}
const warning = "Sophos confirms cloud assignments here. The policy enforced on the endpoint may differ.";
const userWarning = "User and user-group policies can take precedence when a user signs in.";

function checkScope(ctx) {
  if (!isId(ctx.endpointId) || !ctx.tenantId) {
    throw conflict(ctx, "Sophos must identify this endpoint in the connected tenant before reading device assignments.");
  }
  if (ctx.groupId != null && !isId(ctx.groupId)) throw invalid(ctx);
}

function project(ctx, item) {
  if (!isId(item?.id) || !same(item.tenant?.id, ctx.tenantId) || typeof item.name !== "string" ||
      !item.name.trim() || typeof item.type !== "string" || !Number.isSafeInteger(item.priority) ||
      typeof item.enabled !== "boolean" || typeof item.lockedByManagingAccount !== "boolean") throw invalid(ctx);

  const targets = item.appliesTo;
  const base = item.priority === 0 || item.name.trim().toLowerCase() === "base policy";
  const has = key => targets != null && Object.hasOwn(targets, key);
  const devices = has("endpoints") || has("endpointGroups");
  const users = has("users") || has("userGroups");
  for (const key of ["endpoints", "endpointGroups", "users", "userGroups"]) {
    if (has(key) && (!Array.isArray(targets[key]) || !targets[key].every(isId))) throw invalid(ctx);
  }
  const kind = devices && !users ? "device" : users && !devices ? "user" : "unknown";
  const includes = (list, id) => Array.isArray(list) && id && list.some(value => same(value, id));
  const includesAny = (list, ids) => Array.isArray(list) && Array.isArray(ids) && ids.some(id => includes(list, id));
  const direct = includes(targets?.endpoints, ctx.endpointId);
  const inherited = includesAny(targets?.endpointGroups, ctx.groupIds) || includes(targets?.endpointGroups, ctx.groupId);
  const userDirect = includes(targets?.users, ctx.personId);
  const userGroup = includesAny(targets?.userGroups, ctx.userGroupIds);
  let reason = null;
  if (base) reason = "Base policy";
  else if (item.lockedByManagingAccount) reason = "Locked by the managing account";
  else if (!item.enabled) reason = "Policy is turned off";
  else if (kind !== "device") reason = "Device assignments unavailable";
  else if (direct) reason = "Already assigned directly";
  else if (inherited) reason = "Assigned through this device’s group";

  const updatedAt = typeof item.updatedAt === "string" && Number.isFinite(Date.parse(item.updatedAt))
    ? new Date(item.updatedAt).toISOString() : null;
  return {kind, updatedAt, view:{id:item.id.toLowerCase(), name:item.name.replace(/[\x00-\x1f\x7f]/g, " ").slice(0,100),
    type:item.type, priority:item.priority, enabled:item.enabled, locked:item.lockedByManagingAccount,
    base, direct, inherited, userDirect, userGroup, selectable:!reason, reason, warnings:[]}};
}

// Page totals, repeated pages and duplicate IDs matter: a truncated category cannot
// establish a baseline to restore. Discard vendor settings and identities on every page.
async function inventory(ctx, type) {
  checkScope(ctx);
  const result = [], seen = new Set();
  let total, count;
  for (let page = 1; ; page++) {
    const query = new URLSearchParams({page:String(page), pageSize:"100", pageTotal:"true"});
    if (type) query.set("policyType", type);
    const data = await ctx.get(ROOT + "?" + query);
    const pages = data?.pages;
    if (!Array.isArray(data?.items) || data.items.length > 100 || pages?.current !== page ||
        !Number.isSafeInteger(pages.total) || pages.total < 0 || pages.total > 100 ||
        (total !== undefined && total !== pages.total) ||
        (pages.items !== undefined && (!Number.isSafeInteger(pages.items) || pages.items < 0)) ||
        (page > 1 && count !== pages.items) || (!pages.total && data.items.length) ||
        (page < pages.total && !data.items.length)) throw invalid(ctx);
    total = pages.total;
    count = pages.items;
    for (const item of data.items) {
      const record = project(ctx, item);
      const view = record.view;
      if (seen.has(view.id) || (type && view.type !== type)) throw invalid(ctx);
      seen.add(view.id);
      if ((type ? typesFor(ctx) : displayTypes(ctx))?.has(view.type)) result.push(record);
    }
    if (page >= total) break;
  }
  if (count !== undefined && count !== seen.size) throw invalid(ctx);
  return result;
}

function appliedPolicies(records, types) {
  const applied = [];
  for (const type of [...types].sort()) {
    const ofType = records.filter(({view}) => view.type === type).map(({view}) => view);
    const matches = ofType.filter(p => p.enabled && !p.base && (p.direct || p.inherited || p.userDirect || p.userGroup))
      .sort((a, b) => b.priority - a.priority || a.name.localeCompare(b.name));
    const chosen = matches[0] || ofType.find(p => p.base && p.enabled);
    if (!chosen) continue;
    const source = !matches[0] ? "base"
      : chosen.direct ? "device"
      : chosen.inherited ? "group"
      : chosen.userDirect ? "user"
      : "user-group";
    applied.push({ id: chosen.id, name: chosen.name, type: chosen.type, base: !!chosen.base,
      source, priority: chosen.priority });
  }
  return applied;
}

async function readPolicies(ctx) {
  const records = await inventory(ctx);
  const warnings = [warning];
  if (records.some(({kind,view}) => kind === "user" && view.enabled && !view.base)) warnings.push(userWarning);
  if (!typesFor(ctx)) warnings.push("Sophos has no supported device-policy categories for this endpoint type and platform.");
  const unknown = new Set(records.filter(({kind,view}) => kind === "unknown" && !view.base).map(r => r.view.type));
  const items = records.filter(({kind,view}) => kind === "device" || view.base || view.direct || view.inherited)
    .map(({view}) => view);
  const highest = new Map();
  for (const item of items) {
    if (item.enabled && (item.direct || item.inherited)) {
      highest.set(item.type, Math.max(highest.get(item.type) ?? -Infinity, item.priority));
    }
  }
  for (const item of items) {
    if (unknown.has(item.type)) {
      item.selectable = false;
      item.reason ||= "Incomplete assignment information for this category";
    }
    if (highest.get(item.type) > item.priority) item.warnings.push("Another assigned device policy has higher priority.");
  }
  items.sort((a,b) => a.type.localeCompare(b.type) || b.priority - a.priority || a.name.localeCompare(b.name));
  const applied = appliedPolicies(records.filter(({view}) => displayTypes(ctx).has(view.type)), displayTypes(ctx));
  return {items, applied, warnings};
}

async function category(ctx, type) {
  if (!typesFor(ctx)?.has(type)) throw input(ctx);
  const records = await inventory(ctx, type);
  if (records.some(({kind,view}) => kind === "unknown" && !view.base)) throw invalid(ctx);
  return records.map(r => ({...r.view, updatedAt:r.updatedAt}));
}

const memberships = (items, flag, omit) => items.filter(p => p[flag] && p.id !== omit).map(p => p.id).sort();
const equalIds = (a,b) => a.length === b.length && a.every((id,i) => id === b[i]);
function matchesBaseline(items, receipt) {
  return equalIds(memberships(items,"direct",receipt.policyId), receipt.beforeDirectIds) &&
    equalIds(memberships(items,"inherited"), receipt.beforeInheritedIds);
}

function validateReceipt(ctx, r) {
  const list = value => Array.isArray(value) && value.every(isId) && new Set(value).size === value.length;
  // A group move can preserve the same inherited assignments. Compare the current
  // memberships with the receipt baseline before removing our direct assignment.
  if (!r || r.version !== 1 || !same(r.tenantId,ctx.tenantId) || !same(r.endpointId,ctx.endpointId) ||
      (r.groupId !== null && !isId(r.groupId)) || !isId(r.policyId) || !typesFor(ctx)?.has(r.policyType) ||
      !["pending","accepted","removing"].includes(r.phase) || !list(r.beforeDirectIds) ||
      !list(r.beforeInheritedIds) || (r.groupId === null && r.beforeInheritedIds.length > 0) ||
      r.beforeDirectIds.includes(r.policyId) || r.beforeInheritedIds.includes(r.policyId)) {
    throw conflict(ctx, "This restore record does not match the current endpoint and assignment.");
  }
}

const ambiguousWrite = failure => !failure?.sophos || failure.sophos === "write-unverified";
const uncertain = (receipt) => outcome("unverified",
  "Sophos has not confirmed the assignment change. Check the policy in Fusion before another change.", receipt);

async function switchPolicy(ctx, args) {
  const {policyId, policyType, saveReceipt} = args;
  if (!isId(policyId)) throw input(ctx);
  const items = await category(ctx, policyType);
  const policy = items.find(p => same(p.id, policyId));
  if (!policy || policy.base || policy.locked || !policy.enabled) throw input(ctx);
  if (policy.direct || policy.inherited) return outcome("unchanged", "This device already has the selected policy assignment.");
  if (!policy.selectable) throw input(ctx);
  const pending = {version:1,tenantId:ctx.tenantId,endpointId:ctx.endpointId,groupId:ctx.groupId ?? null,
    policyType,policyId:policy.id,beforeDirectIds:memberships(items,"direct"),
    beforeInheritedIds:memberships(items,"inherited"),phase:"pending"};
  await saveReceipt(pending);
  let reply;
  try {
    reply = await ctx.writeOnce("PATCH", ROOT + "/" + policy.id, {addAppliesTo:{endpoints:[ctx.endpointId]}});
  } catch (failure) {
    if (ambiguousWrite(failure)) return uncertain(pending);
    await saveReceipt(null);
    throw failure;
  }
  let receipt;
  try {
    const ack = project(ctx, reply);
    if (!ack.view.direct || ack.view.id !== policy.id || ack.view.type !== policyType) return uncertain(pending);
    receipt = {...pending, phase:"accepted", policyUpdatedAt:ack.updatedAt};
    await saveReceipt(receipt);
  } catch {
    // Keep the already durable pending receipt when ownership could not be recorded.
    return uncertain(pending);
  }
  try {
    const after = await category(ctx, policyType);
    const current = after.find(p=>p.id === policy.id);
    if (current?.direct && (!receipt.policyUpdatedAt || current.updatedAt === receipt.policyUpdatedAt) && matchesBaseline(after, receipt)) {
      return outcome("verified", "Sophos confirmed the new direct device assignment. Endpoint enforcement is unverified.", receipt);
    }
  } catch { /* Keep the receipt for reconciliation after a failed read. */ }
  return uncertain(receipt);
}

async function restorePolicy(ctx, {receipt, saveReceipt}) {
  validateReceipt(ctx, receipt);
  const items = await category(ctx, receipt.policyType);
  if (!matchesBaseline(items, receipt)) {
    throw conflict(ctx, "Device assignments changed since the switch. Review this category in Fusion before restoring.");
  }
  const target = items.find(p=>p.id === receipt.policyId);
  if (!target?.direct) return outcome("unchanged", receipt.phase === "pending"
    ? "Sophos currently shows the previous device assignments. The earlier change remains unverified."
    : "Sophos already shows the previous device assignments.");
  if (receipt.phase === "pending") return uncertain(receipt);
  if (receipt.phase === "removing") return uncertain(receipt);
  if (receipt.policyUpdatedAt && target.updatedAt !== receipt.policyUpdatedAt) {
    throw conflict(ctx, "The policy changed after the switch. Review the latest membership in Fusion before restoring.");
  }
  if (target.base || target.locked) throw conflict(ctx, "Sophos now protects this policy from assignment changes.");

  const removing = {...receipt, phase:"removing"};
  await saveReceipt(removing);
  try {
    await ctx.writeOnce("PATCH", ROOT + "/" + target.id, {removeAppliesTo:{endpoints:[ctx.endpointId]}});
  } catch (failure) {
    if (ambiguousWrite(failure)) return uncertain(removing);
    await saveReceipt(receipt);
    throw failure;
  }
  try {
    const after = await category(ctx, receipt.policyType);
    if (!after.find(p=>p.id === target.id)?.direct && matchesBaseline(after, receipt)) {
      return outcome("verified", "Sophos confirmed the previous device assignments. Endpoint enforcement is unverified.");
    }
  } catch { /* The removing receipt survives an unavailable read-back. */ }
  return uncertain(removing);
}

async function actPolicy(ctx, action, args) {
  checkScope(ctx);
  if (!args || typeof args.saveReceipt !== "function") throw input(ctx);
  if (action === "switch-policy" && Object.keys(args).every(k=>["policyId","policyType","saveReceipt"].includes(k))) {
    return switchPolicy(ctx, args);
  }
  if (action === "restore-policy" && Object.keys(args).every(k=>["receipt","saveReceipt"].includes(k))) {
    return restorePolicy(ctx, args);
  }
  throw input(ctx);
}

module.exports = {readPolicies, actPolicy};
