"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { RAIL_IDS, mapLicense, assess } = require("../api/fusion-licenses.js");

const lic = (code, name, genericCode) => ({ code, name, genericCode });

test("maps known Sophos licence codes and names onto the Simulations rail", () => {
  assert.deepEqual(mapLicense(lic("CIXA", "Central Intercept X Advanced")).sort(), ["endpoint"]);
  assert.deepEqual(mapLicense(lic("CIXA", "Central Intercept X Advanced with XDR")).sort(), ["endpoint", "xdr"]);
  assert.deepEqual(mapLicense(lic("XDR", "Sophos XDR", "CXDR")).sort(), ["xdr"]);
  assert.deepEqual(mapLicense(lic("ITDR", "Identity Threat Detection and Response")), ["itdr"]);
  assert.deepEqual(mapLicense(lic("AIDEF", "AI Defense")), ["ai-defense"]);
  assert.deepEqual(mapLicense(lic("CEMA", "Central Email Advanced")), ["email"]);
  assert.deepEqual(mapLicense(lic("NDR", "Network Detection and Response")), ["ndr"]);
  assert.deepEqual(mapLicense(lic("XGS136", "XGS136 Security Appliance", "XGS136")), ["firewall"]);
  assert.deepEqual(mapLicense(lic("X-XS136", "XGS 136 Xstream Protection", "XSP")), ["firewall"]);
});

test("unrecognised licences are unmappable, not guessed", () => {
  assert.deepEqual(mapLicense(lic("MDR", "Sophos MDR")), []);
  assert.deepEqual(mapLicense(lic("ZTNA", "Sophos ZTNA")), []);
  assert.deepEqual(mapLicense(lic("OLD", "Expired Product")), []);
});

test("ready list: mapped products are licensed, the rest are not licensed", () => {
  const result = assess({
    status: "ready",
    checkedAt: "2026-12-04T18:00:00Z",
    products: [
      lic("CIXA", "Central Intercept X Advanced with XDR"),
      lic("ITDR", "Identity Threat Detection and Response"),
      lic("AIDEF", "AI Defense"),
    ],
  }, { status: "ready", products: [] });
  assert.equal(result.status, "ready");
  assert.deepEqual(result.products, {
    endpoint: "licensed",
    xdr: "licensed",
    itdr: "licensed",
    "ai-defense": "licensed",
    firewall: "not-licensed",
    email: "not-licensed",
    ndr: "not-licensed",
  });
  assert.equal(result.unmapped.length, 0);
});

test("unmapped leftovers hide unconfirmed products instead of marking them not licensed", () => {
  const result = assess({
    status: "ready",
    products: [lic("CIXA", "Central Intercept X Advanced"), lic("MDR", "Sophos MDR")],
  });
  assert.equal(result.products.endpoint, "licensed");
  assert.equal(result.products.xdr, "unknown");
  assert.equal(result.products.itdr, "unknown");
  assert.equal(result.unmapped[0].code, "MDR");
});

test("unavailable or forbidden licence lists hide every chip", () => {
  for (const status of ["unavailable", "not-permitted"]) {
    const result = assess({ status, products: [lic("ITDR", "ITDR")] });
    assert.equal(result.status, "unknown");
    for (const id of RAIL_IDS) assert.equal(result.products[id], "unknown", status + " " + id);
  }
});

test("firewall list failure leaves only Firewall unknown when the tenant list is otherwise complete", () => {
  const result = assess({
    status: "ready",
    products: [lic("ITDR", "Identity Threat Detection and Response")],
  }, { status: "not-permitted", products: [] });
  assert.equal(result.products.itdr, "licensed");
  assert.equal(result.products.endpoint, "not-licensed");
  assert.equal(result.products.firewall, "unknown");
});

test("the Simulations UI never shows Probably, hides unknown chips, and uses a compact header button", () => {
  const js = fs.readFileSync(path.join(__dirname, "../nginx/html/fusion-simulations.js"), "utf8");
  const css = fs.readFileSync(path.join(__dirname, "../nginx/html/shared.css"), "utf8");
  assert.doesNotMatch(js, /Probably licensed|probably licensed/);
  assert.match(js, /function spLicenseChip/);
  assert.match(js, /st === "not-licensed"/);
  assert.match(js, /return "";/);
  assert.match(js, /sp-toolbar/);
  assert.match(js, /id="simDpFusionCheck"/);
  assert.match(js, /class="btn small"/);
  assert.match(js, /spSetupLicenseList/);
  assert.doesNotMatch(js, /Marked licensed in the LabOps product list/);
  assert.match(css, /\.sp-sec-head \.btn\.small,\s*\.sp-toolbar \.btn\.small\{[^}]*min-height:1\.75rem/);
  assert.match(css, /\.sp-head-right\{[^}]*flex:none/);
});
