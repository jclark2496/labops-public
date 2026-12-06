"use strict";
// make preview only: a synthetic Sophos Fusion tenant, so the Sophos and Simulations pages can be explored
// without a Sophos account. Nothing here talks to Sophos. HTTP Ingest sends are accepted locally and
// discarded (the body is still validated), and every value says it is synthetic.
const PREVIEW_TENANT = Object.freeze({ id: "00000000-0000-4000-8000-0000000000aa", name: "Preview tenant (synthetic)", region: "preview" });

function createPreviewSophos(real, { now = () => Date.now() } = {}) {
  const connectedAt = new Date(now()).toISOString();
  const grant = Object.freeze({ preview: true, url: "https://preview.invalid/ingest", key: "preview-not-a-key",
    integrationId: "preview-ingest", tenantId: PREVIEW_TENANT.id });
  const refuse = () => { throw Object.assign(new Error("The preview uses a synthetic Sophos tenant. Install LabOps to connect a real one."), { status: 409 }); };
  return {
    ...real,
    load: () => {},
    connected: () => true,
    connectionKey: () => "preview",
    status: () => ({ connected: true, preview: true, tenant: { ...PREVIEW_TENANT }, credentialType: "tenant", clientId: "preview",
      uploadAuthorized: false, httpIngestConfigured: true, groupName: "LabOps preview", connectedAt, problem: null,
      capabilities: { read: true, install: false, licensedProducts: ["endpointProtection", "xdr"], isolation: true } }),
    savedHttpIngest: () => ({ ...grant }),
    configureHttpIngest: async () => ({ ...grant }),
    connect: refuse,
    disconnect: refuse,
    installerCatalog: async () => {
      const checkedAt = new Date(now()).toISOString();
      return { connected: true, tenantId: PREVIEW_TENANT.id, status: "ready", preview: true,
        checkedAt, problem: null, installers: [], licensedProducts: ["endpointProtection", "xdr"],
        licenses: { status: "ready", checkedAt, products: [
          { name: "Central Intercept X Advanced with XDR", code: "CIXA", genericCode: "CIXA", type: "term", endDate: null },
          { name: "Identity Threat Detection and Response", code: "ITDR", genericCode: "ITDR", type: "term", endDate: null },
          { name: "AI Defense", code: "AIDEF", genericCode: "AIDEF", type: "term", endDate: null },
        ] } };
    },
    railLicenses: async () => {
      const fusionLicenses = require("./fusion-licenses");
      const checkedAt = new Date(now()).toISOString();
      const value = fusionLicenses.assess({ status: "ready", checkedAt, products: [
        { name: "Central Intercept X Advanced with XDR", code: "CIXA", genericCode: "CIXA" },
        { name: "Identity Threat Detection and Response", code: "ITDR", genericCode: "ITDR" },
        { name: "AI Defense", code: "AIDEF", genericCode: "AIDEF" },
      ] }, { status: "ready", products: [] });
      value.preview = true;
      return value;
    },
    installers: async () => refuse(),
    protection: async () => ({ connected: true, preview: true, instances: {} }),
    detectionSearch: async () => [],
    checkAiActivity: async () => ({ preview: true, events: [] }),
    aiActivitySearch: async () => ({ rows: [], complete: true }),
  };
}
module.exports = { createPreviewSophos, PREVIEW_TENANT };
