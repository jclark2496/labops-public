"use strict";
// Maps Sophos Licensing API products onto the Simulations rail (Endpoint, XDR, ITDR,
// AI Defense, Firewall, Email, NDR). GET-only. A product is "licensed" only when a
// licence maps to it, "not-licensed" only when the list is complete and nothing maps
// to it, and "unknown" (the UI hides the chip) when the API is unavailable, not
// permitted, or leftover licences cannot be mapped.

const RAIL_IDS = Object.freeze(["endpoint", "xdr", "itdr", "ai-defense", "firewall", "email", "ndr"]);

function norm(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function compact(value) {
  return norm(value).replace(/\s+/g, "");
}

function wordish(blob, pattern) {
  return pattern.test(blob);
}

// Returns the rail ids a single licence covers, or [] if we cannot map it.
function mapLicense(product) {
  const code = norm(product && product.code);
  const generic = norm(product && product.genericCode);
  const name = norm(product && product.name);
  const codes = [compact(code), compact(generic)].filter(Boolean);
  const blob = [code, generic, name].filter(Boolean).join(" ");
  if (!blob) return [];
  const hits = new Set();

  if (codes.some(c => /^(aidef|aidefense|aidefence|aid)$/.test(c) || c.startsWith("aid")) ||
      wordish(blob, /\bai(?: native)? defense\b/) || wordish(blob, /\bai(?: native)? defence\b/))
    hits.add("ai-defense");

  if (codes.some(c => c === "itdr") || wordish(blob, /\bitdr\b/) ||
      wordish(blob, /\bidentity threat detection\b/))
    hits.add("itdr");

  if (codes.some(c => c === "ndr") || wordish(blob, /(^|\s)ndr(\s|$)/) ||
      wordish(blob, /\bnetwork detection(?: and response)?\b/))
    hits.add("ndr");

  if (codes.some(c => /^(cema|cems|ces|email)$/.test(c)) ||
      wordish(blob, /\b(?:central )?email(?: advanced| standard| security| plus| protection)?\b/) ||
      wordish(blob, /\bemail and cloud\b/))
    hits.add("email");

  if (codes.some(c => /^(xf|xg|xgs|xgfw|sfos|sfcc|fw)$/.test(c) || c.startsWith("xgs")) ||
      wordish(blob, /\b(?:sophos )?firewall\b/) || wordish(blob, /\bxgs\b/) ||
      wordish(blob, /\bxstream protection\b/))
    hits.add("firewall");

  if (codes.some(c => /^(xdr|cxdr|cixadr)$/.test(c) || c.includes("xdr")) ||
      wordish(blob, /(^|\s)xdr(\s|$)/) || wordish(blob, /\bextended detection\b/) ||
      wordish(blob, /\bcentral xdr\b/))
    hits.add("xdr");

  if (codes.some(c => /^(cep|cix|cixa|cixae|endpoint)$/.test(c) || c.startsWith("cep") || c.startsWith("cix")) ||
      wordish(blob, /\bintercept x\b/) || wordish(blob, /\bendpoint protection\b/) ||
      wordish(blob, /\bcentral endpoint\b/) || wordish(blob, /\bsophos endpoint\b/) ||
      wordish(blob, /\bcore agent\b/))
    hits.add("endpoint");

  return RAIL_IDS.filter(id => hits.has(id));
}

function emptyProducts(status) {
  return Object.fromEntries(RAIL_IDS.map(id => [id, status]));
}

function assess(licenses, firewalls) {
  const rawStatus = licenses && licenses.status;
  if (rawStatus !== "ready") {
    return {
      status: "unknown",
      reason: rawStatus === "not-permitted" ? "not-permitted" : (rawStatus || "unavailable"),
      checkedAt: licenses && licenses.checkedAt || null,
      products: emptyProducts("unknown"),
      mapped: [],
      unmapped: [],
    };
  }
  const items = [];
  for (const item of (licenses.products || [])) items.push(item);
  const fwUnknown = firewalls && firewalls.status && firewalls.status !== "ready";
  if (firewalls && firewalls.status === "ready") {
    for (const item of (firewalls.products || [])) items.push(item);
  }

  const mapped = [];
  const unmapped = [];
  const licensed = new Set();
  for (const item of items) {
    const rails = mapLicense(item);
    if (!rails.length) unmapped.push({ code: item.code || "", name: item.name || "", genericCode: item.genericCode || "" });
    else {
      rails.forEach(id => licensed.add(id));
      mapped.push({ code: item.code || "", name: item.name || "", genericCode: item.genericCode || "", rails });
    }
  }

  const products = emptyProducts("not-licensed");
  for (const id of RAIL_IDS) {
    if (licensed.has(id)) products[id] = "licensed";
    else if (unmapped.length) products[id] = "unknown";
    else if (id === "firewall" && fwUnknown) products[id] = "unknown";
    else products[id] = "not-licensed";
  }

  return {
    status: "ready",
    reason: null,
    checkedAt: licenses.checkedAt || null,
    products,
    mapped,
    unmapped,
  };
}

module.exports = { RAIL_IDS, mapLicense, assess };
