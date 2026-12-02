"use strict";

const https = require("node:https");

const NAME = "LabOps AI Defense pilot";
const PRODUCT = 1700;
const LIST = "query LabOpsIngestList { listApiIntegrations { name } }";
const CREATE = `mutation LabOpsConfigureHttpIngest($productId: Int!, $name: String!, $parameters: [ApiIntegrationParameterInput!]!) {
  createApiIntegration(productId: $productId, name: $name, parameters: $parameters) {
    id name product { id } parameters { name value }
  }
}`;
const failure = (status, message) => Object.assign(new Error(message), { status });
const permission = "Fusion denied integration access. Check that the saved API credential can read and create integrations and that this tenant has Next-Gen SIEM.";

function destination(value) {
  const invalid = () => failure(502, "Sophos returned an unrecognized HTTP Ingest URL.");
  if (typeof value !== "string" || value.length > 2048 || /[\s\\]/.test(value)) throw invalid();
  let url;
  try { url = new URL(value); } catch { throw invalid(); }
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.search || url.hash ||
      !/\.(?:secureworks\.com|sophos\.com)$/.test(url.hostname) ||
      !/^\/http-endpoint\/v1\/[a-zA-Z0-9_-]+\/?$/.test(url.pathname)) throw invalid();
  return url;
}

async function configure(graphql, beforeCreate) {
  async function call(query, variables, beforeDispatch) {
    let body;
    try { body = await graphql(query, variables, beforeDispatch); }
    catch (error) {
      if (error.sophos !== "not-permitted") throw error;
      throw Object.assign(failure(403, permission), { refused: true });
    }
    const errors = body?.errors;
    if (Array.isArray(errors) && errors.length && !body?.data?.createApiIntegration &&
        errors.every(e => (!e?.path || e.path.length === 1) &&
          ["FORBIDDEN", "ACCESS_DENIED", "PERMISSION_DENIED", "UNAUTHENTICATED", "GRAPHQL_VALIDATION_FAILED"].includes(e?.extensions?.code))) {
      if (errors.some(e => e.extensions.code === "GRAPHQL_VALIDATION_FAILED"))
        throw Object.assign(failure(422, "The connected Fusion API does not expose this integration operation."), { refused: true });
      throw Object.assign(failure(403, permission), { refused: true });
    }
    if (!body?.data || (errors != null && (!Array.isArray(errors) || errors.length)))
      throw failure(502, "Fusion could not confirm the HTTP Ingest operation.");
    return body.data;
  }
  const { listApiIntegrations } = await call(LIST, {});
  if (!Array.isArray(listApiIntegrations)) throw failure(502, "Fusion did not return its configured integrations.");
  if (listApiIntegrations.some(item => item?.name === NAME))
    throw failure(409, "A LabOps AI Defense pilot integration already exists in Fusion. Restore its saved LabOps configuration or review it in Configured integrations before creating another.");
  const created = (await call(CREATE, { productId: PRODUCT, name: NAME, parameters: [] }, beforeCreate)).createApiIntegration;
  if (!Number.isSafeInteger(created?.id) || created.id <= 0 || created.name !== NAME || created.product?.id !== PRODUCT || !Array.isArray(created.parameters))
    throw failure(502, "Fusion did not confirm the requested HTTP Ingest integration.");
  function parameter(name) {
    const matches = created.parameters.filter(p => p?.name === name);
    return matches.length === 1 ? matches[0].value : null;
  }
  const url = destination(parameter("URL")).href;
  const key = parameter("INTEGRATION_KEY");
  if (typeof key !== "string" || !/^[\x21-\x7e]{1,4096}$/.test(key)) throw failure(502, "Fusion did not return the integration key.");
  return { integrationId: created.id, url, key };
}

// One HTTPS request, without following redirects or reading provider diagnostics into logs.
function post(url, options, bytes) {
  return new Promise((resolve, reject) => {
    const request = https.request(url, options, response => {
      response.on("error", reject);
      response.on("end", () => resolve(response.statusCode));
      response.resume();
    });
    request.on("error", reject);
    request.end(bytes);
  });
}
function hasReservedLabel(text) {
  return /taegis|secureworks|scwx|pov[ _-]*studio/i.test(text);
}

function validateSimulationBody(bytes) {
  if (hasReservedLabel(bytes.toString("utf8")))
    throw failure(400, "The simulation record contains a reserved vendor label.");
}

function prepareHttpIngest({ grant, raw, contentType = "text/plain" }, request = post) {
  const bytes = Buffer.from(raw, "utf8");
  validateSimulationBody(bytes);
  // make preview: a synthetic tenant's grant. Accept locally; nothing leaves the machine.
  if (grant.preview === true) return { send: async () => ({ status: "accepted", httpStatus: 200, preview: true }) };
  const url = destination(grant.url);
  return { send: async () => {
    const httpStatus = await request(url, { method: "POST", agent: false, signal: AbortSignal.timeout(15000),
      headers: { Authorization: "Bearer " + grant.key, "Content-Type": contentType, "Content-Length": bytes.length } }, bytes);
    let status = "uncertain";
    if (httpStatus === 200) status = "accepted";
    else if ([400, 401, 403, 413, 415].includes(httpStatus)) status = "rejected";
    return { status, httpStatus };
  } };
}

module.exports = { configure, prepareHttpIngest, validateSimulationBody, hasReservedLabel };
