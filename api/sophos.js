"use strict";
/* Sophos integration (Sophos Fusion, formerly Sophos Central).

   This module is the only place LabOps talks to Sophos. It keeps three things apart:
     - the client: token, tenant and region discovery, bounded retries, and which hosts may be called;
     - lab scope: the Sophos device group LabOps installs into, and the link between a Proxmox VM
       and its Sophos record, made by network card address;
     - named operations. There is no pass-through to the Sophos API.

   The client secret is sealed with the server's credential key and is never returned. The access
   token is held in memory only. Installer links carry a registration token, so they are passed to
   the guest job and never logged or returned. */
const http = require("http"), https = require("https"), fs = require("fs"), nodePath = require("path");

const { readPolicies, actPolicy } = require("./fusion-policies");
const httpIngest = require("./ai-http-ingest");
const { lookupAiActivity, listAiActivities } = require("./ai-activity");
const batchReadback = require("./fusion-batch-evidence");
const fusionLicenses = require("./fusion-licenses");

const ID_BASE = "https://id.sophos.com", GLOBAL_BASE = "https://api.central.sophos.com";
const FUSION_BASE = "https://api.taegis.sophos.com";
const REGIONAL_HOST = /^api(-[a-z0-9]{2,12})?\.central\.sophos\.com$/;
const GROUP_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;

const PRODUCT_CODES = new Set(["coreAgent", "interceptX", "xdr", "endpointProtection", "deviceEncryption", "mtr", "ztna"]);
const INSTALLER_TYPES = [["windows", "computer"], ["windows", "server"], ["linux", "server"]];
const CATALOG_TTL_MS = 60000;
const RAIL_LICENSE_TTL_MS = 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const safeId = value => typeof value === "string" && UUID.test(value);
const bool = value => typeof value === "boolean" ? value : null;
const CLEAN_ACTIONS = ["cleanVirus", "cleanPua"];
const STALE_CHECK_IN_MS = 24 * 60 * 60 * 1000;
const sameTenant = (id, expected) => typeof id === "string" && typeof expected === "string" && id.toLowerCase() === expected.toLowerCase();
const knownProducts = (values) => [...new Set(Array.isArray(values) ? values.filter(code => PRODUCT_CODES.has(code)) : [])];

module.exports = function createSophos({ stateDir, test, testUrl, err, audit, seal, open, atomicWriteJson, validTime }) {
  const FILE = nodePath.join(stateDir, "sophos.json");
  const fixture = test && testUrl ? new URL(testUrl) : null;
  if (fixture && !["127.0.0.1", "localhost"].includes(fixture.hostname)) throw new Error("The Sophos test fixture is restricted to loopback");
  let state = { schemaVersion: 1, connection: null, secret: null, links: {} };
  let token = null, lastProblem = null, cache = { at: 0, key: "", rows: [] };

  let connectionGeneration = 0, connectAttempt = 0;
  let catalogCache = null, catalogPending = null, tokenPending = null;
  let railLicenseCache = null, railLicensePending = null;

  function load() {
    if (!fs.existsSync(FILE)) return;
    let parsed;
    try { parsed = JSON.parse(fs.readFileSync(FILE, "utf8")); } catch { throw new Error("Sophos settings file is unreadable or corrupt"); }
    const plain = (value) => value && typeof value === "object" && !Array.isArray(value);
    if (!plain(parsed) || parsed.schemaVersion !== 1 || !plain(parsed.links) || (parsed.connection !== null && !plain(parsed.connection)))
      throw new Error("Sophos settings file has an invalid schema");
    const c = parsed.connection;
    if (c && (typeof c.clientId !== "string" || typeof c.tenantId !== "string" || !GROUP_NAME.test(c.groupName || "") || !validTime(c.connectedAt) ||
        typeof c.apiBase !== "string" || !allowedBase(c.apiBase) || !plain(parsed.secret)))
      throw new Error("Sophos settings file has an invalid connection");
    for (const [vmid, link] of Object.entries(parsed.links))
      if (!/^\d+$/.test(vmid) || !plain(link) || typeof link.endpointId !== "string" || typeof link.mac !== "string" || !validTime(link.confirmedAt))
        throw new Error("Sophos settings file has an invalid link");
    if (c) {
      open("sophos:client", parsed.secret);
      c.licensedProducts = knownProducts(c.licensedProducts);
    }
    fs.chmodSync(FILE, 0o600);
    state = parsed;
  }
  const persist = () => atomicWriteJson(FILE, state);

  /* Only the fixed Sophos sign-in, global and Fusion hosts, and a validated
     regional host from tenant discovery may receive requests. */
  function allowedBase(base) {
    if (fixture) return base === fixture.origin;
    try { const url = new URL(base); return url.protocol === "https:" && !url.username && !url.password && !url.port && !url.search && !url.hash && url.pathname === "/" && REGIONAL_HOST.test(url.hostname); }
    catch { return false; }
  }
  const idBase = () => fixture ? fixture.origin : ID_BASE;
  const globalBase = () => fixture ? fixture.origin : GLOBAL_BASE;

  function raw(method, base, path, { headers = {}, form = null, json = null, discardBody = false } = {}) {
    return new Promise((resolve, reject) => {
      const url = new URL(path, base), body = form ? new URLSearchParams(form).toString() : json ? JSON.stringify(json) : null;
      const request = (url.protocol === "https:" ? https : http).request(url, {
        // IPv4 only. Sophos publishes IPv6 addresses too, and a container network without an IPv6
        // route (the Docker default) would otherwise wait on an address it can never reach.
        method, timeout: 15000, family: 4, ...(url.protocol === "https:" ? { rejectUnauthorized: true } : {}),
        headers: { Accept: "application/json", ...(body ? { "Content-Type": form ? "application/x-www-form-urlencoded" : "application/json", "Content-Length": Buffer.byteLength(body) } : {}), ...headers },
      }, (response) => {
        let text = "";
        response.on("data", (chunk) => { if (!discardBody && text.length < 4 * 1024 * 1024) text += chunk; });
        response.on("error", () => reject(problem("unreachable", "LabOps couldn’t reach Sophos")));
        response.on("end", () => { let data = null; try { data = text ? JSON.parse(text) : null; } catch { /* not JSON */ } resolve({ status: response.statusCode, data }); });
      });
      request.on("timeout", () => request.destroy(new Error("timeout")));
      request.on("error", () => reject(problem("unreachable", "LabOps couldn’t reach Sophos")));
      request.end(body);
    });
  }
  function problem(code, message, status = 502) {
    const failure = err(status, message);
    failure.sophos = code;
    return failure;
  }
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  /* Reads are retried a bounded number of times with jittered backoff when Sophos says it is busy.
     A write is never repeated: if its outcome is unknown, that is what gets reported. */
  async function send(method, base, path, options, checkCurrent) {
    for (let attempt = 0; ; attempt++) {
      checkCurrent?.();
      const response = await raw(method, base, path, options);
      checkCurrent?.();
      if (method !== "GET" || attempt >= 3 || !(response.status === 429 || response.status >= 500)) return response;
      await pause(Math.random() * Math.min(test ? 40 : 30000, (test ? 10 : 1000) * 2 ** attempt));
    }
  }
  async function requestToken(clientId, clientSecret) {
    const response = await raw("POST", idBase(), "/api/v2/oauth2/token", { form: { grant_type: "client_credentials", client_id: clientId, client_secret: clientSecret, scope: "token" } });
    if (response.status === 400 || response.status === 401) throw problem("credential-rejected", "Sophos didn’t accept that client ID and secret", 409);
    if (response.status === 429) checkResponse(response);
    if (response.status !== 200 || typeof response.data?.access_token !== "string") throw problem("sign-in-failed", "Sophos sign-in failed");
    const seconds = Number(response.data.expires_in) > 60 ? Number(response.data.expires_in) : 600;
    return { value: response.data.access_token, expiresAt: Date.now() + (seconds - 60) * 1000 };
  }
  const changedConnection = () => problem("connection-changed", "The Sophos connection changed. Try again.", 409);
  function requireCurrent(c) {
    if (c !== state.connection) throw changedConnection();
    if (!c) throw problem("not-connected", "Sophos isn’t connected", 409);
  }
  async function currentToken(c, fresh) {
    requireCurrent(c);
    if (!fresh && token && token.expiresAt > Date.now()) return token.value;
    const pending = tokenPending ||= requestToken(c.clientId, open("sophos:client", state.secret));
    try {
      const next = await pending;
      requireCurrent(c);
      token = next;
      return next.value;
    } finally {
      if (tokenPending === pending) tokenPending = null;
    }
  }
  /* What Sophos said about a failed call, made safe to show: its error code (letters, digits, underscores) and a
     short message with anything token-like removed. Never the raw body, headers or the credential. */
  const safeUpstreamText = (text, max = 200) => String(text == null ? "" : text)
    .replace(/Bearer\s+\S+/gi, "Bearer <hidden>").replace(/[A-Za-z0-9_\-+/=.]{32,}/g, "<id>")
    .replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
  const safeUpstreamCode = (code) => typeof code === "string" && /^[A-Za-z][A-Za-z0-9_.-]{1,59}$/.test(code) ? code : null;
  function upstreamFrom(response) {
    const data = response && response.data, first = Array.isArray(data?.errors) ? data.errors[0] : null;
    const code = safeUpstreamCode(first?.extensions?.code || data?.errorCode || (typeof data?.error === "string" ? data.error : null));
    const message = safeUpstreamText(first?.message || data?.message || data?.error_description || (typeof data?.error === "string" ? data.error : ""));
    return { status: response && Number.isInteger(response.status) ? response.status : null, code, message: message || null };
  }
  const describeUpstream = (u) => !u ? "" : [u.status ? "HTTP " + u.status : "", u.code, u.message].filter(Boolean).join(" · ");
  function checkResponse(response) {
    if (response.status === 401) throw problem("credential-rejected", "Sophos no longer accepts the saved credential. It may have expired or been removed.", 409);
    if (response.status === 403) throw problem("not-permitted", "The Sophos credential isn’t allowed to do that", 409);
    if (response.status === 429) throw problem("rate-limited", "Sophos is limiting requests right now. Try again in a minute.", 503);
    if (response.status < 200 || response.status >= 300) throw Object.assign(problem("failed", "Sophos returned an error"), {upstreamStatus:response.status, upstream: upstreamFrom(response)});
    return response.data;
  }
  /* Bind the credential, request and result to the same connection, including across token renewal. */
  async function tenant(method, path, json, c = state.connection, beforeDispatch, { guard, defaultSchema } = {}) {
    const check = () => { requireCurrent(c); guard?.(); };
    requireCurrent(c);
    // The Licensing API is global; everything else LabOps reads lives in the tenant's region.
    const base = path === "/graphql" ? (fixture?.origin || FUSION_BASE) : path.startsWith("/licenses/") ? globalBase() : c.apiBase;
    for (let attempt = 0; ; attempt++) {
      let response;
      try {
        check(); // Also guard the token exchange on a read's 401 retry.
        const value = await currentToken(c, attempt > 0);
        check();
        beforeDispatch?.();
        const headers = { Authorization: `Bearer ${value}`, "X-Tenant-ID": c.tenantId };
        if (defaultSchema) headers["X-GraphQL-Schema"] = "default";
        response = await send(method, base, path, { json, headers }, check);
      } catch (failure) {
        requireCurrent(c);
        if (failure.sophos) lastProblem = failure.sophos;
        throw failure;
      }
      requireCurrent(c);
      if (path === "/graphql" && response.status === 400 && !response.data?.data &&
          Array.isArray(response.data?.errors) && response.data.errors.length &&
          response.data.errors.every(e => e?.extensions?.code === "GRAPHQL_VALIDATION_FAILED"))
        return response.data;
      if (method === "POST" && path === "/common/v1/directory/users" && response.status >= 400) {
        if (response.status === 401) token = null;
        const properties = response.data?.properties;
        const fieldNames = Array.isArray(properties) ? properties.map(field => field?.name) : Object.keys(properties || {});
        const directoryFields = ["email", "name", "firstName", "lastName"].filter(field => fieldNames.includes(field));
        // Some validation responses identify the field only in their message. Never forward the raw text.
        if (response.status === 400 && response.data?.message === json?.email + " is not a valid email address" && !directoryFields.includes("email"))
          directoryFields.push("email");
        throw Object.assign(problem("directory-rejected", "Sophos Central returned a directory error."), {
          upstreamStatus: response.status, directoryFields,
          requestId: safeId(response.data?.requestId) ? response.data.requestId : null,
        });
      }
      if (response.status === 401 && beforeDispatch) {
        token = null;
        throw Object.assign(problem("credential-rejected", "Fusion rejected the connected credential. Check its access and configure again.", 403), { refused: true });
      }
      if (response.status === 401 && attempt === 0) continue;
      if (response.status === 401) lastProblem = "credential-rejected";
      const data = checkResponse(response);
      lastProblem = null;
      return data;
    }
  }

  function workdayRequest(tenantId, guard) {
    const c = state.connection;
    requireCurrent(c);
    if (!safeId(tenantId) || !sameTenant(c.tenantId, tenantId)) throw changedConnection();
    if (typeof guard !== "function") throw err(403, "Workday operations require an active owner session.");
    return async (method, path, json) => {
      const graphql = path === "/graphql";
      const read = method === "GET" || (graphql && json.query.startsWith("query "));
      let dispatched = false;
      const beforeWrite = () => { dispatched = true; };
      try {
        return await tenant(method, path, json, c, read ? undefined : beforeWrite, { guard, defaultSchema: graphql });
      } catch (failure) {
        // A stopped preflight or a transport-level 403 is a definite refusal.
        // After dispatch, a lost response must never authorize a second write.
        if (failure.sophos === "not-permitted") Object.assign(failure, { status: 403, refused: true });
        else if (!read && !dispatched) failure.refused = true;
        throw failure;
      }
    };
  }
  function workdayGraphql(tenantId, guard) {
    const request = workdayRequest(tenantId, guard);
    return async (query, variables) => {
      const body = await request("POST", "/graphql", { query, variables });
      if (!body?.data || (body.errors != null && (!Array.isArray(body.errors) || body.errors.length))) {
        if (Array.isArray(body?.errors) && body.errors.length) {
          const errors = body.errors;
          if (!body.data && errors.every(e => e?.extensions?.code === "GRAPHQL_VALIDATION_FAILED" && !e.path))
            throw Object.assign(problem("unsupported", "The connected Fusion API does not expose this workday operation.", 422), { refused: true });
          // Each workday document selects a single unaliased root field. An error reading
          // a nested result after createCase may occur after the write already succeeded.
          const root = query.match(/\{\s*(\w+)\(/)?.[1];
          const absent = body.data == null;
          const deniedRoot = absent || (Object.keys(body.data).length === 1 && body.data[root] === null);
          if (deniedRoot && errors.every(e => ((absent && !e?.path) ||
              (e?.path?.length === 1 && e.path[0] === root)) &&
              ["FORBIDDEN", "PERMISSION_DENIED", "ACCESS_DENIED", "UNAUTHENTICATED"].includes(e?.extensions?.code)))
            throw Object.assign(problem("not-permitted", "The connected credential lacks access to this Fusion workday operation.", 403), { refused: true });
        }
        throw problem("invalid-response", "Fusion did not confirm the workday operation.");
      }
      return body.data;
    };
  }
  function batchGraphql(tenantId, guard) {
    const request = workdayGraphql(tenantId, guard);
    return async (document, variables) => {
      try { return await request(document, variables); }
      catch (failure) {
        const operation = /^(?:query|mutation) (Batch[A-Za-z]+)/.exec(document)?.[1] || "BatchQuery";
        const category = ["not-permitted", "unsupported", "invalid-response", "unreachable", "rate-limited", "credential-rejected", "failed"].includes(failure.sophos)
          ? failure.sophos : "request failed";
        const http = Number.isInteger(failure.upstreamStatus) ? " (HTTP " + failure.upstreamStatus + ")" : "";
        failure.fusionDiagnostic = operation + " returned " + category + http + ".";
        throw failure;
      }
    };
  }
  const batchBaseline = (tenantId, guard) => batchReadback.batchBaseline(batchGraphql(tenantId, guard), tenantId);
  const batchEvidence = (tenantId, input, guard) => batchReadback.batchEvidence(batchGraphql(tenantId, guard), tenantId, input);

  async function checkAiActivity(event) {
    const c = state.connection;
    requireCurrent(c);
    if (!event?.tenantId || !sameTenant(c.tenantId, event.tenantId))
      throw problem("tenant-mismatch", "Connect the Sophos tenant selected for this event.", 409);
    const result = await lookupAiActivity(event, async (query, variables) => {
      const body = await tenant("POST", "/graphql", { query, variables }, c);
      if (Array.isArray(body?.errors) && body.errors.some(error =>
        ["UNAUTHENTICATED", "FORBIDDEN", "PERMISSION_DENIED", "ACCESS_DENIED"].includes(error?.extensions?.code)))
        throw problem("not-permitted", "The Sophos credential needs permission to read AI Defense activity.", 409);
      if (!body?.data || (body.errors !== undefined && (!Array.isArray(body.errors) || body.errors.length > 0)))
        throw problem("failed", "Sophos could not complete the AI Defense activity query.");
      return body.data;
    });
    requireCurrent(c);
    return result;
  }

  // Read-only: every AI Defense firewall activity in a time range (what AI Defense ingested, whether or not a finding
  // was created). Used by the AI Defense receipt check.
  async function aiActivitySearch({ tenantId, startTime, endTime }) {
    const c = state.connection;
    requireCurrent(c);
    if (!tenantId || !sameTenant(c.tenantId, tenantId))
      throw problem("tenant-mismatch", "Connect the Sophos tenant selected for this check.", 409);
    const result = await listAiActivities(async (query, variables) => {
      const body = await tenant("POST", "/graphql", { query, variables }, c);
      if (Array.isArray(body?.errors) && body.errors.some(error =>
        ["UNAUTHENTICATED", "FORBIDDEN", "PERMISSION_DENIED", "ACCESS_DENIED"].includes(error?.extensions?.code)))
        throw problem("not-permitted", "The Sophos credential needs permission to read AI Defense activity.", 409);
      if (!body?.data || (body.errors !== undefined && (!Array.isArray(body.errors) || body.errors.length > 0)))
        throw problem("failed", "Sophos could not complete the AI Defense activity query.");
      return body.data;
    }, { startTime, endTime });
    requireCurrent(c);
    return result;
  }

  function detectionFailure(upstream) {
    const said = describeUpstream(upstream);
    return Object.assign(problem("failed", "Sophos could not complete the detection search" + (said ? ". Sophos said: " + said : ".")), { upstream });
  }
  // Poll Fusion detections (read-only). Returns every detection since the given time, paged, with the fields
  // Check results needs to attribute a detection to a sim: detector, sensor types, MITRE techniques, threat
  // score, case (investigation) ids, how many events were folded into it and when the last one arrived, plus
  // the raw entity strings (host, user, process, command line). If the richer selection is refused by an
  // older schema (GraphQL validation), the original minimal selection is used so the check still works.
  const DETECTION_FIELDS_RICH = `id metadata { title severity created_at { seconds } creator { detector { detector_name } } }
        sensor_types attack_technique_ids threat_score_v2 investigation_ids { id }
        events_metadata { ended_at { seconds } total_events }
        entities { entities }`;
  const DETECTION_FIELDS_BASIC = `id metadata { title severity created_at { seconds } }
        entities { entities }`;
  const DETECTION_PAGE = 500, DETECTION_MAX = 5000;
  async function detectionSearch({ tenantId, since, host, limit = DETECTION_MAX }) {
    const c = state.connection;
    requireCurrent(c);
    if (!event_tenantOk(c, tenantId)) throw problem("tenant-mismatch", "Connect the Sophos tenant selected for this pilot.", 409);
    const earliest = Number.isFinite(Date.parse(since)) ? new Date(Date.parse(since)).toISOString() : "-1d";
    const safeHost = typeof host === "string" ? host.replace(/[^A-Za-z0-9_.-]/g, "") : "";
    const clauses = ["from alert"];
    if (safeHost) clauses.push(`where hostName = '${safeHost}'`);
    const cql = `${clauses.join(" ")} earliest='${earliest}'`;
    const max = Math.max(1, Math.min(Number(limit) || DETECTION_MAX, DETECTION_MAX));
    // `entities` is an object ({ entities: [String], relationships }) in Sophos' schema, so it needs a sub-selection.
    const queryFor = fields => `query LabOpsPilotDetections($in: SearchRequestInput) {
      detectionSearch(in: $in) { status reason alerts { total_results list {
        ${fields} } } } }`;
    async function page(fields, offset, size) {
      let body;
      try { body = await tenant("POST", "/graphql", { query: queryFor(fields), variables: { in: { cql_query: cql, limit: size, offset } } }, c); }
      catch (failure) {
        // A refused or failed HTTP call: say what Sophos said (status, code, message), never secrets.
        if (failure.upstream) throw detectionFailure(failure.upstream);
        throw failure;
      }
      if (Array.isArray(body?.errors) && body.errors.some(e =>
        ["UNAUTHENTICATED", "FORBIDDEN", "PERMISSION_DENIED", "ACCESS_DENIED"].includes(e?.extensions?.code)))
        throw Object.assign(problem("not-permitted", "The Sophos credential needs permission to read detections. In Sophos Fusion (Global Settings → Access Control → API Credentials), use a role that can run queries, such as Service Principal Read-Only or Super Admin. The Management role cannot.", 409),
          { upstream: upstreamFrom({ status: 200, data: body }) });
      if (!body?.data || (body.errors !== undefined && (!Array.isArray(body.errors) || body.errors.length > 0)))
        throw Object.assign(detectionFailure(upstreamFrom({ status: 200, data: body })),
          { validation: Array.isArray(body?.errors) && body.errors.some(e => e?.extensions?.code === "GRAPHQL_VALIDATION_FAILED") });
      const alerts = body.data.detectionSearch?.alerts || {};
      return { list: Array.isArray(alerts.list) ? alerts.list : [], total: Number(alerts.total_results) || 0 };
    }
    let fields = DETECTION_FIELDS_RICH;
    const all = [];
    for (let offset = 0; all.length < max;) {
      const size = Math.min(DETECTION_PAGE, max - all.length);
      let r;
      try { r = await page(fields, offset, size); }
      catch (e) {
        if (e.validation && fields === DETECTION_FIELDS_RICH && offset === 0) { fields = DETECTION_FIELDS_BASIC; continue; }
        throw e;
      }
      all.push(...r.list);
      offset += r.list.length;
      if (r.list.length < size || (r.total && offset >= r.total)) break;
    }
    requireCurrent(c);
    const secs = v => v && Number(v.seconds) ? new Date(Number(v.seconds) * 1000).toISOString() : null;
    return all.map(a => {
      const ents = (Array.isArray(a.entities?.entities) ? a.entities.entities : Array.isArray(a.entities) ? a.entities : [])
        .filter(e => typeof e === "string");
      const hostEnt = ents.find(e => e.startsWith("hostName:"));
      return { id: a.id, title: a.metadata?.title || "", severity: a.metadata?.severity ?? null,
        createdAt: secs(a.metadata?.created_at),
        host: hostEnt ? hostEnt.slice("hostName:".length) : null,
        detector: a.metadata?.creator?.detector?.detector_name || null,
        sensors: Array.isArray(a.sensor_types) ? a.sensor_types : [],
        mitre: Array.isArray(a.attack_technique_ids) ? a.attack_technique_ids : [],
        threatScore: typeof a.threat_score_v2 === "number" ? a.threat_score_v2 : null,
        caseIds: Array.isArray(a.investigation_ids) ? a.investigation_ids.map(x => x && x.id).filter(Boolean) : [],
        lastEventAt: secs(a.events_metadata?.ended_at),
        occurrences: Number(a.events_metadata?.total_events) || null,
        // Entity strings are kept short; they carry host, user, process and command line, never secrets of ours.
        entities: ents.slice(0, 40).map(e => e.slice(0, 300)) };
    });
  }
  function event_tenantOk(c, tenantId) { return tenantId && sameTenant(c.tenantId, tenantId); }

  // TenantV4 accepts the Fusion UUID. Regional XDR names are independent of Central data regions.
  async function uploadTenant() {
    const c = state.connection;
    requireCurrent(c);
    if (!safeId(c.tenantId)) throw problem("tenant-mismatch", "The connected Fusion tenant ID is invalid.", 409);
    const result = await tenant("POST", "/graphql", {
      query: `query LabOpsUploadDestination { tenant(id: ${JSON.stringify(c.tenantId)}) { id centralTenant { id } enabledAtEnvironments } }`,
    }, c);
    if ((result?.errors != null && (!Array.isArray(result.errors) || result.errors.length)) || !sameTenant(result?.data?.tenant?.centralTenant?.id, c.tenantId))
      throw problem("tenant-mismatch", "Fusion could not verify this tenant’s linked XDR environment.", 409);
    return result.data.tenant;
  }
  function savedUploadGrant() {
    const c = state.connection;
    if (!c?.uploadGrant) return null;
    return JSON.parse(open("sophos:upload:" + c.tenantId, c.uploadGrant));
  }
  function saveUploadGrant(grant) {
    const c = state.connection;
    requireCurrent(c);
    if (!sameTenant(grant.tenantId, c.tenantId)) throw changedConnection();
    const record = seal("sophos:upload:" + c.tenantId, JSON.stringify(grant));
    atomicWriteJson(FILE, { ...state, connection:{ ...c, uploadGrant:record } });
    c.uploadGrant = record;
  }

  function savedHttpIngest() {
    const c = state.connection;
    if (!c?.httpIngest) return null;
    return JSON.parse(open("sophos:http-ingest:" + c.tenantId, c.httpIngest));
  }
  async function configureHttpIngest(tenantId, beforeCreate) {
    const c = state.connection;
    requireCurrent(c);
    if (!safeId(tenantId) || !sameTenant(c.tenantId, tenantId)) throw changedConnection();
    const grant = await httpIngest.configure((query, variables, guard) =>
      tenant("POST", "/graphql", { query, variables }, c, guard), beforeCreate);
    requireCurrent(c);
    const record = seal("sophos:http-ingest:" + tenantId, JSON.stringify({ ...grant, tenantId }));
    atomicWriteJson(FILE, { ...state, connection: { ...c, httpIngest: record } });
    c.httpIngest = record;
  }

  function trustedDownload(value) {
    if (typeof value !== "string" || value.length > 2048 || /[\s\x00-\x1f\x7f'"`${}\\#]/.test(value)) return null;
    try {
      const url = new URL(value);
      if (url.username || url.password || !value.startsWith(url.protocol + "//")) return null;
      const trusted = fixture ? url.origin === fixture.origin :
        url.protocol === "https:" && !url.port && url.hostname.endsWith(".sophos.com");
      return trusted ? url : null;
    } catch { return null; }
  }
  const invalidDownloads = () => problem("invalid-response", "Sophos returned an invalid installer list");
  /* Select the same offer for display and for the guest job. Use only the safe projection in
     the cache. URLs and vendor descriptions remain local to this response. */
  function selectInstallers(data, tenantId) {
    if (!Array.isArray(data?.installers) || !Array.isArray(data.licensedProducts) ||
        (Object.hasOwn(data, "tenant") && !sameTenant(data.tenant?.id, tenantId))) throw invalidDownloads();
    const selected = new Map();
    let invalid = false;
    for (const entry of data.installers) {
      if (typeof entry?.platform !== "string" || typeof entry.type !== "string") { invalid = true; continue; }
      if (!INSTALLER_TYPES.some(([platform, type]) => platform === entry.platform && type === entry.type)) continue;
      const name = typeof entry.productName === "string" ? entry.productName : "";
      if (/\bxdr[- ]?sensor\b/i.test(name)) continue;
      const url = trustedDownload(entry.downloadUrl);
      if (!url) { invalid = true; continue; }
      let preferred = false;
      if (entry.platform === "linux") {
        if (/anti[- ]?virus for linux/i.test(name) || /\.(?:tgz|tar(?:\.gz)?)$|\/SophosInstall\.sh$/i.test(url.pathname)) continue;
        preferred = /\/SophosSetup\.sh$/i.test(url.pathname) || /Sophos Protection for Linux/i.test(name);
      }
      const key = entry.platform + "-" + entry.type, existing = selected.get(key);
      if (!existing || (preferred && !existing.preferred))
        selected.set(key, { preferred, downloadUrl: entry.downloadUrl, supportedProducts: knownProducts(entry.supportedProducts) });
    }
    if (!selected.size && invalid) throw invalidDownloads();
    return selected;
  }
  function catalogResult(tenantId, problemCode = null) {
    return { connected: Boolean(tenantId), tenantId, status: !tenantId ? "not-connected" : problemCode ? "unavailable" : "ready",
      checkedAt: tenantId ? new Date().toISOString() : null, problem: problemCode, installers: [], licensedProducts: [] };
  }
  async function readCatalog(tenantId, download) {
    try {
      const data = await download(), selected = selectInstallers(data, tenantId);
      const result = catalogResult(tenantId);
      result.licensedProducts = knownProducts(data.licensedProducts);
      for (const [platform, type] of INSTALLER_TYPES) {
        const offer = selected.get(platform + "-" + type);
        if (offer) result.installers.push({ platform, type, supportedProducts: offer.supportedProducts });
      }
      return result;
    } catch (failure) {
      return catalogResult(tenantId, failure.sophos || "failed");
    }
  }
  /* The tenant's licences, from the Licensing API. The installer list only names products that
     have an installer, so it is not the licence list. A credential that may not read licences
     leaves the card showing what it can, and saying so; it is not a connection problem. */
  async function readLicenses(c) {
    const before = lastProblem;
    try {
      const data = await tenant("GET", "/licenses/v1/licenses", null, c);
      lastProblem = before;
      if (!Array.isArray(data?.licenses) || (data.tenant?.id !== undefined && !sameTenant(data.tenant.id, c.tenantId))) throw problem("invalid-response", "Sophos returned an invalid licence list");
      const today = new Date().toISOString().slice(0, 10), seen = new Map();
      for (const item of data.licenses) {
        const code = typeof item?.product?.code === "string" ? item.product.code.slice(0, 64) : "";
        const name = typeof item?.product?.name === "string" && item.product.name.trim() ? item.product.name.trim().slice(0, 120) : code;
        if (!name) continue;
        const endDate = typeof item.endDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item.endDate) ? item.endDate : null;
        if (endDate && endDate < today) continue;
        const type = typeof item.type === "string" ? item.type.slice(0, 20) : null;
        const genericCode = typeof item.product?.genericCode === "string" ? item.product.genericCode.slice(0, 64) : "";
        const prior = seen.get(name);
        if (!prior || (prior.endDate && (!endDate || endDate > prior.endDate))) seen.set(name, { name, code, genericCode, type, endDate });
      }
      return { status: "ready", checkedAt: new Date().toISOString(), products: [...seen.values()].sort((a, b) => a.name.localeCompare(b.name)).slice(0, 60) };
    } catch (failure) {
      if (c !== state.connection) throw failure;
      lastProblem = before;
      return { status: failure.sophos === "not-permitted" ? "not-permitted" : "unavailable", problem: failure.sophos || "failed", checkedAt: new Date().toISOString(), products: [] };
    }
  }

  /* Firewall licences live on a separate Licensing API list. Used only to confirm Firewall
     on the Simulations rail. Failures leave Firewall unknown; they are not a connection problem. */
  async function readFirewallLicenses(c) {
    const before = lastProblem;
    try {
      const products = [];
      const seen = new Set();
      let page = 1;
      for (;;) {
        const data = await tenant("GET", "/licenses/v1/licenses/firewalls?page=" + page + "&pageSize=100", null, c);
        lastProblem = before;
        if (!Array.isArray(data?.items)) throw problem("invalid-response", "Sophos returned an invalid firewall licence list");
        const today = new Date().toISOString().slice(0, 10);
        for (const fw of data.items) {
          for (const item of (Array.isArray(fw?.licenses) ? fw.licenses : [])) {
            const code = typeof item?.product?.code === "string" ? item.product.code.slice(0, 64) : "";
            const genericCode = typeof item?.product?.genericCode === "string" ? item.product.genericCode.slice(0, 64)
              : (typeof item?.product?.genericProductCode === "string" ? item.product.genericProductCode.slice(0, 64) : "");
            const name = typeof item?.product?.name === "string" && item.product.name.trim() ? item.product.name.trim().slice(0, 120) : (code || genericCode);
            if (!name) continue;
            const endDate = typeof item.endDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item.endDate) ? item.endDate : null;
            if (endDate && endDate < today) continue;
            const key = name + "\0" + code + "\0" + genericCode;
            if (seen.has(key)) continue;
            seen.add(key);
            products.push({ name, code, genericCode, type: typeof item.type === "string" ? item.type.slice(0, 20) : null, endDate });
          }
        }
        const total = Number(data.pages?.total) || page;
        if (page >= total || page >= 5) break;
        page += 1;
      }
      return { status: "ready", checkedAt: new Date().toISOString(), products: products.slice(0, 80) };
    } catch (failure) {
      if (c !== state.connection) throw failure;
      lastProblem = before;
      return { status: failure.sophos === "not-permitted" ? "not-permitted" : "unavailable", problem: failure.sophos || "failed", checkedAt: new Date().toISOString(), products: [] };
    }
  }

  /* Rail licence status for Simulations. Cached for an hour. GET only; never writes to the tenant. */
  async function railLicenses(fresh = false) {
    const c = state.connection;
    if (!c) return fusionLicenses.assess({ status: "unavailable", products: [] });
    if (!fresh && railLicenseCache && Date.now() - railLicenseCache.at < RAIL_LICENSE_TTL_MS) return railLicenseCache.value;
    if (railLicensePending) return railLicensePending;
    const pending = Promise.all([readLicenses(c), readFirewallLicenses(c).catch(() => ({ status: "unavailable", products: [] }))]).then(([licenses, firewalls]) => {
      if (c !== state.connection) return railLicenses();
      const value = fusionLicenses.assess(licenses, firewalls);
      value.checkedAt = licenses.checkedAt || new Date().toISOString();
      railLicenseCache = { at: Date.now(), value };
      return value;
    });
    railLicensePending = pending;
    try { return await pending; }
    finally { if (pending === railLicensePending) railLicensePending = null; }
  }
  async function installerCatalog(fresh = false) {
    const c = state.connection;
    if (!c) return catalogResult(null);
    if (catalogPending) return catalogPending;
    if (!fresh && catalogCache && Date.now() - Date.parse(catalogCache.checkedAt) < CATALOG_TTL_MS) return catalogCache;
    const pending = Promise.all([readCatalog(c.tenantId, () => tenant("GET", "/endpoint/v1/downloads", null, c)), readLicenses(c).catch(() => null)]).then(([result, licenses]) => {
      if (c !== state.connection) return installerCatalog();
      if (result.connected) result.licenses = licenses || { status: "unavailable", problem: "failed", products: [] };
      catalogCache = result;
      return result;
    });
    catalogPending = pending;
    try { return await pending; }
    finally { if (pending === catalogPending) catalogPending = null; }
  }

  function status() {
    const c = state.connection;
    if (!c) return { connected: false };
    const products = catalogCache ? catalogCache.licensedProducts : c.licensedProducts;
    return { connected: true, tenant: { id: c.tenantId, name: c.tenantName || null, region: c.region || null }, credentialType: c.idType, clientId: c.clientId, uploadAuthorized: Boolean(c.uploadGrant), httpIngestConfigured: Boolean(c.httpIngest),
      groupName: c.groupName, connectedAt: c.connectedAt, problem: lastProblem,
      capabilities: { read: true, install: catalogCache ? catalogCache.installers.length > 0 : c.canInstall === true, licensedProducts: products,
        isolation: products.some((code) => ["xdr", "mtr"].includes(code)) } };
  }
  const regionOf = (base) => (new URL(base).hostname.match(/^api-([a-z0-9]+)\./) || [])[1] || null;

  /* Validates a credential, finds the tenant and its region, and saves the connection. With an
     organization or partner credential and no tenant chosen yet, returns the tenants to choose
     from and saves nothing. Connecting only reads from Sophos. */
  async function connect(payload, username) {
    if (!payload || typeof payload !== "object" || Object.keys(payload).some((key) => !["clientId", "clientSecret", "tenantId", "groupName", "password"].includes(key)))
      throw err(400, "Sophos connection contains unsupported fields");
    const clientId = typeof payload.clientId === "string" ? payload.clientId.trim() : "", clientSecret = typeof payload.clientSecret === "string" ? payload.clientSecret.trim() : "";
    if (!/^[A-Za-z0-9-]{16,80}$/.test(clientId)) throw err(400, "Enter the client ID exactly as Sophos shows it");
    if (clientSecret.length < 16 || clientSecret.length > 512 || /\s/.test(clientSecret)) throw err(400, "Enter the client secret exactly as Sophos shows it");
    const groupName = payload.groupName == null || payload.groupName === "" ? "LabOps" : payload.groupName;
    if (typeof groupName !== "string" || !GROUP_NAME.test(groupName)) throw err(400, "The device group name can use letters, numbers, dots, dashes and underscores");
    const attempt = ++connectAttempt;
    const checkAttempt = () => { if (connectAttempt !== attempt) throw changedConnection(); };
    const get = (base, path, headers) => send("GET", base, path, { headers }, checkAttempt);
    const access = await requestToken(clientId, clientSecret), bearer = { Authorization: `Bearer ${access.value}` };
    const who = await get(globalBase(), "/whoami/v1", bearer);
    if (who.status !== 200 || typeof who.data?.id !== "string" || !["tenant", "organization", "partner"].includes(who.data.idType)) throw problem("failed", "Sophos didn’t say which account this credential belongs to");
    let chosen;
    if (who.data.idType === "tenant") chosen = { id: who.data.id, name: null, apiBase: who.data.apiHosts?.dataRegion };
    else {
      const header = who.data.idType === "partner" ? "X-Partner-ID" : "X-Organization-ID", tenants = [];
      for (let page = 1, pages = 1; page <= pages && page <= 20; page++) {
        const list = await get(globalBase(), `/${who.data.idType}/v1/tenants?page=${page}${page === 1 ? "&pageTotal=true" : ""}`, { ...bearer, [header]: who.data.id });
        if (list.status !== 200 || !Array.isArray(list.data?.items)) throw problem("failed", "Sophos didn’t return the tenants this credential can manage");
        if (page === 1) pages = Number(list.data.pages?.total) || 1;
        tenants.push(...list.data.items.filter((item) => typeof item?.id === "string" && typeof item.apiHost === "string").map((item) => ({ id: item.id, name: String(item.name || item.id).slice(0, 120), apiBase: item.apiHost })));
      }
      checkAttempt();
      if (payload.tenantId == null) return { needsTenant: true, tenants: tenants.map(({ id, name, apiBase }) => ({ id, name, region: (() => { try { return regionOf(apiBase); } catch { return null; } })() })) };
      chosen = tenants.find((item) => sameTenant(item.id, payload.tenantId));
      if (!chosen) throw err(400, "Choose one of the tenants Sophos listed for this credential");
    }
    if (payload.tenantId != null && !sameTenant(payload.tenantId, chosen.id)) throw err(400, "That tenant doesn’t match this Sophos credential");
    const apiBase = String(chosen.apiBase || "").replace(/\/+$/, "");
    if (!allowedBase(apiBase)) throw problem("unexpected-host", "Sophos returned an address LabOps doesn’t recognise as a Sophos API host");
    const headers = { ...bearer, "X-Tenant-ID": chosen.id };
    const read = await get(apiBase, "/endpoint/v1/endpoints?pageSize=1", headers);
    if (read.status !== 200) throw problem("not-permitted", "That credential can’t read devices in this tenant", 409);
    const discovery = await readCatalog(chosen.id, async () => checkResponse(await get(apiBase, "/endpoint/v1/downloads", headers)));
    checkAttempt();
    const canInstall = discovery.installers.length > 0;
    const connection = { clientId, idType: who.data.idType, tenantId: chosen.id, tenantName: chosen.name, apiBase, region: fixture ? "test" : regionOf(apiBase), groupName,
      canInstall, licensedProducts: discovery.licensedProducts, connectedAt: new Date().toISOString() };
    if (sameTenant(state.connection?.tenantId, chosen.id) && state.connection.httpIngest) connection.httpIngest = state.connection.httpIngest;
    const secret = seal("sophos:client", clientSecret);
    state = { ...state, connection, secret };
    resetConnection(access, discovery);
    persist();
    audit("sophos.connected", { username, tenantId: chosen.id, credentialType: who.data.idType, region: state.connection.region, groupName, canInstall });
    return status();
  }
  function resetConnection(access, discovery) {
    connectionGeneration++;
    token = access;
    tokenPending = null;
    catalogCache = discovery;
    catalogPending = null;
    railLicenseCache = null;
    railLicensePending = null;
    lastProblem = null;
    cache = { at: 0, key: "", rows: [] };
  }
  /* Forgets the credential. Nothing is changed or deleted in Sophos, and the links are kept so a
     later reconnection shows the same picture. */
  function disconnect(username) {
    if (state.connection) audit("sophos.disconnected", { username, tenantId: state.connection.tenantId });
    connectAttempt++;
    state.connection = null; state.secret = null;
    resetConnection(null, null);
    persist();
    return status();
  }

  function normalMac(value) {
    if (typeof value !== "string" || !/^(?:[0-9a-f]{12}|(?:[0-9a-f]{2}:){5}[0-9a-f]{2}|(?:[0-9a-f]{2}-){5}[0-9a-f]{2}|(?:[0-9a-f]{4}\.){2}[0-9a-f]{4})$/i.test(value)) return "";
    return value.toLowerCase().replace(/[:.\-]/g, "");
  }
  // The group is optional. Distinguish an ungrouped endpoint from incomplete group
  // metadata when evaluating policy inheritance.
  function policyGroupId(endpoint) {
    if (endpoint.group == null) return null;
    return safeId(endpoint.group.id) ? endpoint.group.id.toLowerCase() : "";
  }
  function connectivity(endpoint) {
    const lastSeenAt = stamp(endpoint.lastSeenAt), age = Date.now() - Date.parse(lastSeenAt);
    let state = "unknown";
    if (endpoint.online === false) state = "offline";
    else if (age > STALE_CHECK_IN_MS) state = "stale";
    else if (endpoint.online === true && age >= -5 * 60 * 1000) state = "online";
    return { state, lastSeenAt };
  }
  function view(endpoint, strict) {
    const text = (value, max = 120) => typeof value === "string" ? value.slice(0, max) : null;
    return { id: text(endpoint.id, 64), hostname: text(endpoint.hostname), type: text(endpoint.type, 20), os: text(endpoint.os?.name),
      ...(strict ? { platform: text(endpoint.os?.platform, 32)?.toLowerCase() || null } : {}),
      health: text(endpoint.health?.overall, 20), threats: text(endpoint.health?.threats?.status, 20), services: text(endpoint.health?.services?.status, 20),
      lastSeenAt: validTime(endpoint.lastSeenAt) ? endpoint.lastSeenAt : null, online: typeof endpoint.online === "boolean" ? endpoint.online : null,
      connectivity: connectivity(endpoint), group: text(endpoint.group?.name), groupId: policyGroupId(endpoint) || null,
      inLabGroup: endpoint.group?.name === state.connection.groupName,
      isolated: endpoint.isolation?.status === "isolated", tamperProtectionEnabled: typeof endpoint.tamperProtectionEnabled === "boolean" ? endpoint.tamperProtectionEnabled : null,
      products: (Array.isArray(endpoint.assignedProducts) ? endpoint.assignedProducts : []).slice(0, 12).map((item) => ({ code: text(item?.code, 40), status: text(item?.status, 40) })),
      cloned: endpoint.cloned === true };
  }
  const invalidList = () => problem("incomplete-list", "Fusion did not return a complete, consistent list. Refresh and review the endpoint again.", 409);

  // Endpoint and alert APIs use an opaque pageFromKey cursor. Never follow a URL supplied by a response.
  async function collectPages(get, path, pageSize, collect, strict = true) {
    const query = path + "&pageTotal=true&pageSize=" + pageSize;
    const cursors = new Set(), ids = new Set();
    let cursor = "", expectedPages = null, expectedItems = null;
    for (let page = 1; page <= 20; page++) {
      const data = await get(query + (cursor ? "&pageFromKey=" + encodeURIComponent(cursor) : ""));
      const paging = data?.pages;
      if (!Array.isArray(data?.items) || data.items.length > pageSize || (strict || paging != null) &&
          (!paging || typeof paging !== "object" || Array.isArray(paging))) throw invalidList();
      for (const [key, expected] of [["total", expectedPages], ["items", expectedItems]]) {
        if (paging?.[key] !== undefined && (!Number.isSafeInteger(paging[key]) || paging[key] < 0 ||
            expected !== null && paging[key] !== expected)) throw invalidList();
      }
      expectedPages ??= paging?.total ?? null;
      expectedItems ??= paging?.items ?? null;
      for (const row of data.items) {
        if (typeof row?.id !== "string" || !row.id || ids.has(row.id.toLowerCase())) throw invalidList();
        ids.add(row.id.toLowerCase());
        collect(row);
      }
      cursor = paging?.nextKey;
      if (cursor == null || cursor === "") {
        if (expectedPages !== null && Math.max(expectedPages, 1) !== page || expectedPages === 0 && ids.size ||
            expectedItems !== null && expectedItems !== ids.size ||
            expectedPages === null && expectedItems === null && data.items.length === pageSize) throw invalidList();
        return;
      }
      if (typeof cursor !== "string" || cursor.length > 4096 || cursors.has(cursor) || !data.items.length) throw invalidList();
      cursors.add(cursor);
    }
    throw invalidList();
  }

  // The tenant MAC filter covers endpoints in any group. Batched queries may overlap
  // when a single endpoint reports multiple VM network addresses.
  async function recordsFor(c, macs, fresh, strict) {
    const wanted = [...new Set(macs.map(normalMac).filter((mac) => mac.length === 12))].sort();
    const key = String(strict) + ":" + wanted.join(",");
    if (!wanted.length) return [];
    if (!fresh && cache.key === key && Date.now() - cache.at < 30000) return cache.rows;
    const colon = (mac) => mac.match(/../g).join(":").toUpperCase(), found = new Map();
    const get = path => tenant("GET", path, null, c);
    const identity = item => JSON.stringify([item.tenant?.id?.toLowerCase(), item.group?.id, item.group?.name,
      item.type, item.os?.platform, item.cloned === true, item.macAddresses.map(normalMac).sort()]);
    const collect = item => {
      if (Object.hasOwn(item, "tenant") && !sameTenant(item.tenant?.id, c.tenantId)) throw invalidList();
      if (!Array.isArray(item.macAddresses)) { if (strict) throw invalidList(); return; }
      const id = item.id.toLowerCase(), previous = found.get(id);
      if (previous && identity(previous) !== identity(item)) throw invalidList();
      if (strict && (!safeId(item.id) || !sameTenant(item.tenant?.id, c.tenantId))) throw invalidList();
      found.set(id, item);
    };
    for (let index = 0; index < wanted.length; index += 40) {
      const query = encodeURIComponent(wanted.slice(index, index + 40).map(colon).join(","));
      await collectPages(get, "/endpoint/v1/endpoints?view=full&macAddresses=" + query, 500, collect, strict);
    }
    requireCurrent(c);
    const rows = [...found.values()].filter(item => item.macAddresses.some(mac => wanted.includes(normalMac(mac))));
    cache = { at: Date.now(), key, rows };
    return rows;
  }
  /* Protection state for a set of VMs, each given with the network card addresses Proxmox has for
     it. A VM is linked to the record seen most recently with one of its addresses; any other
     record with the same address is reported as superseded. Hostname is shown, never matched on. */
  async function protection(vms, fresh = false, strict = false) {
    const c = state.connection;
    if (!c) return { connected: false, instances: {} };
    let rows;
    try {
      rows = await recordsFor(c, vms.flatMap((vm) => vm.macs), fresh, strict);
      requireCurrent(c);
    } catch (failure) {
      if (!state.connection) return { connected: false, instances: {} };
      return { connected: true, problem: failure.sophos || "failed", instances: {} };
    }
    const instances = {}, firstVmByEndpoint = new Map();
    let changed = false;
    for (const vm of vms) {
      const mine = new Set(vm.macs.map(normalMac).filter(Boolean));
      const matches = rows.filter((item) => item.macAddresses.some((mac) => mine.has(normalMac(mac))))
        .sort((a, b) => String(b.lastSeenAt || "").localeCompare(String(a.lastSeenAt || "")));
      if (!mine.size) { instances[vm.vmid] = { state: "no-address", endpoint: null, superseded: 0 }; continue; }
      const previous = state.links[vm.vmid], previouslyLinked = sameTenant(previous?.tenantId, c.tenantId);
      if (!matches.length) { instances[vm.vmid] = { state: "not-enrolled", endpoint: null, superseded: 0, previouslyLinked }; continue; }
      const endpoint = matches[0], mac = endpoint.macAddresses.find((value) => mine.has(normalMac(value)));
      if (!strict && (!previouslyLinked || previous.endpointId !== endpoint.id)) {
        state.links[vm.vmid] = { tenantId: c.tenantId, endpointId: endpoint.id, mac: normalMac(mac), confirmedAt: new Date().toISOString() };
        changed = true;
      }
      const instance = { state: "enrolled", endpoint: view(endpoint, strict), linkedBy: mac, superseded: matches.length - 1 };
      instances[vm.vmid] = instance;
      if (strict) {
        instance.sharedEndpoint = false;
        for (const item of matches) {
          const id = item.id.toLowerCase(), first = firstVmByEndpoint.get(id);
          if (first) {
            first.sharedEndpoint = true;
            instance.sharedEndpoint = true;
          } else firstVmByEndpoint.set(id, instance);
        }
      }
    }
    if (changed) persist();
    return { connected: true, problem: null, groupName: state.connection.groupName, instances };
  }
  const stamp = value => validTime(value) ? new Date(value).toISOString() : null;
  const unsupported = message => problem("control-unavailable", message, 409);
  const actionResult = (status, message, extra = {}) => ({ status, message, ...extra });
  const unverified = () => actionResult("unverified", "Fusion could not verify the outcome. Check the endpoint before submitting another request.");
  const wrongEndpoint = () => problem("endpoint-changed", "Fusion could not confirm the reviewed endpoint identity. Refresh Protection.", 409);

  function checkedEndpoint(data, id, c, expectedMac) {
    if (!safeId(id) || !sameTenant(data?.id, id) || !sameTenant(data.tenant?.id, c.tenantId) ||
        normalMac(expectedMac).length !== 12 || !Array.isArray(data.macAddresses) ||
        !data.macAddresses.some(value => normalMac(value) === normalMac(expectedMac))) throw wrongEndpoint();
    return data;
  }
  function unavailableReason(endpoint) {
    if (!["computer", "server"].includes(endpoint.type)) return "This type of endpoint does not support LabOps controls.";
    if (endpoint.cloned === true) return "Fusion marks this endpoint as cloned. Review its identity before making changes.";
    return null;
  }

  function endpointContext(endpointId, expectedMac, assertCurrent) {
    const c = state.connection;
    requireCurrent(c);
    if (!safeId(endpointId)) throw wrongEndpoint();
    const path = "/endpoint/v1/endpoints/" + endpointId;
    const get = path => tenant("GET", path, null, c);
    let reviewed = null, sentAt = null, seenBeforeWrite = null;
    async function detail() {
      const endpoint = checkedEndpoint(await get(path + "?view=full"), endpointId, c, expectedMac);
      if (reviewed && (endpoint.type !== reviewed.type || endpoint.os?.platform !== reviewed.os?.platform)) throw wrongEndpoint();
      reviewed ||= endpoint;
      return endpoint;
    }
    async function guard() {
      if (typeof assertCurrent !== "function" || normalMac(expectedMac).length !== 12) throw wrongEndpoint();
      try { await assertCurrent(); }
      catch (failure) {
        // An authorization or identity change before sending is a definite rejection for the receipt journal.
        failure.sophos ||= "scope-changed";
        throw failure;
      }
      requireCurrent(c);
    }
    // No retry, even for 401. A lost response can mean the write already happened.
    // In particular a tamper update returns passwords, so its response body is discarded on receipt.
    async function writeOnce(method, path, body, { discardBody = false, validate } = {}) {
      const endpoint = await detail(), reason = unavailableReason(endpoint);
      if (reason) throw unsupported(reason);
      validate?.(endpoint);
      const value = await currentToken(c, false);
      await guard();
      requireCurrent(c);
      let response;
      try {
        seenBeforeWrite = Date.parse(endpoint.lastSeenAt);
        sentAt = Date.now();
        response = await raw(method, c.apiBase, path, { json: body, discardBody,
          headers: { Authorization: `Bearer ${value}`, "X-Tenant-ID": c.tenantId } });
        requireCurrent(c);
        if (response.status >= 500 || response.status === 408) throw Error();
      } catch {
        throw problem("write-unverified", "Fusion could not confirm whether it received the request.");
      }
      if (response.status === 400 || response.status === 422)
        throw problem("request-rejected", "Fusion rejected the reviewed change. Check the endpoint settings and access in Fusion.", 409);
      if (response.status === 404 || response.status === 409)
        throw problem("endpoint-changed", "The reviewed Fusion record changed or already has a request in progress.", 409);
      return checkResponse(response);
    }
    async function deviceReportAfterWrite() {
      try {
        const after = await detail(), seen = Date.parse(after.lastSeenAt);
        if (sentAt !== null && !unavailableReason(after) && connectivity(after).state === "online" &&
            seen >= sentAt && (!Number.isFinite(seenBeforeWrite) || seen > seenBeforeWrite)) return after;
      } catch { /* Fusion accepted the write. Endpoint confirmation is still pending. */ }
      return null;
    }
    return { c, path, get, detail, writeOnce, deviceReportAfterWrite };
  }

  const isolationStatus = row => ["isolated", "notIsolated"].includes(row?.isolation?.status) ? row.isolation.status : "unknown";
  async function isolationSettings(ctx) {
    const data = await ctx.get(ctx.path + "/isolation");
    if (typeof data?.enabled !== "boolean") throw unsupported("Fusion did not report the requested isolation setting.");
    return { enabled: data.enabled, lastEnabledAt: stamp(data.lastEnabledAt), lastDisabledAt: stamp(data.lastDisabledAt) };
  }
  // GET /tamper-protection returns the current password. Keep only `enabled` and drop the rest immediately.
  async function tamperSettings(ctx) {
    const data = await ctx.get(ctx.path + "/tamper-protection");
    if (typeof data?.enabled !== "boolean") throw unsupported("Fusion did not report the tamper protection setting.");
    return { enabled: data.enabled };
  }

  function projectAlert(row, endpointId, c) {
    if (!sameTenant(row.managedAgent?.id, endpointId)) return null;
    if (!safeId(row.id) || !sameTenant(row.tenant?.id, c.tenantId)) throw invalidList();
    const allowed = row.status === undefined || row.status === "open" ? row.allowedActions : [];
    return { id: row.id, description: typeof row.description === "string" ? row.description.slice(0, 300) : null,
      severity: ["high", "medium", "low"].includes(row.severity) ? row.severity : "unknown",
      raisedAt: stamp(row.raisedAt), actions: CLEAN_ACTIONS.filter(action => Array.isArray(allowed) && allowed.includes(action)) };
  }
  async function endpointAlerts(ctx, endpoint) {
    const rows = [];
    // Alerts are tenant-paged across products; their managedAgent identifies the actual device.
    const path = "/common/v1/alerts?fields=id,managedAgent.id,tenant.id,description,severity,raisedAt,allowedActions&sort=raisedAt:desc";
    await collectPages(ctx.get, path, 100, row => {
      const alert = projectAlert(row, endpoint.id, ctx.c);
      if (alert) rows.push(alert);
    });
    return rows;
  }
  function associatedPersonId(endpoint) {
    return safeId(endpoint.associatedPerson?.id) ? endpoint.associatedPerson.id.toLowerCase() : null;
  }
  function endpointGroupIds(endpoint) {
    const ids = [];
    const primary = policyGroupId(endpoint);
    if (primary) ids.push(primary);
    for (const row of Array.isArray(endpoint.groupHierarchy) ? endpoint.groupHierarchy : []) {
      if (!safeId(row?.id)) continue;
      const id = row.id.toLowerCase();
      if (!ids.includes(id)) ids.push(id);
    }
    return ids;
  }
  function policyScope(ctx, endpoint) {
    // The policy adapter may list policies and change one direct membership on this endpoint.
    // No caller-provided URL, tenant, endpoint list, settings or authentication headers cross here.
    // personId comes from the documented associatedPerson on the endpoint. User-group IDs are not
    // on that record, so appliesTo.userGroups can only match when the caller has them.
    return { endpointId: endpoint.id, tenantId: ctx.c.tenantId, endpointType: endpoint.type,
      groupId: policyGroupId(endpoint), groupIds: endpointGroupIds(endpoint),
      personId: associatedPersonId(endpoint), userGroupIds: [],
      platform: endpoint.os?.platform, problem,
      get(path) {
        if (typeof path !== "string" || !/^\/endpoint\/v1\/policies\?/.test(path)) throw invalidList();
        return ctx.get(path);
      },
      writeOnce(method, path, body) {
        const id = path?.split("/").pop(), keys = Object.keys(body || {}), change = keys[0], target = body?.[change];
        if (method !== "PATCH" || !safeId(id) || path !== "/endpoint/v1/policies/" + id ||
            keys.length !== 1 || !["addAppliesTo", "removeAppliesTo"].includes(change) ||
            Object.keys(target || {}).length !== 1 || !Array.isArray(target.endpoints) ||
            target.endpoints.length !== 1 || !sameTenant(target.endpoints[0], endpoint.id)) throw wrongEndpoint();
        return ctx.writeOnce(method, path, body, {
          validate(current) {
            if (policyGroupId(current) !== policyGroupId(endpoint))
              throw unsupported("The endpoint’s group changed. Review its current policy assignments before continuing.");
          },
        });
      } };
  }
  async function controls(endpointId, checkCurrent, expectedMac) {
    const ctx = endpointContext(endpointId, expectedMac, checkCurrent), endpoint = await ctx.detail();
    const problems = {}, reason = unavailableReason(endpoint);
    async function section(key, load, fallback) {
      try { return await load(); }
      catch (failure) { requireCurrent(ctx.c); problems[key] = failure.sophos || "failed"; return fallback; }
    }
    const [settings, alerts, policies, tamper] = await Promise.all([
      section("isolation", () => isolationSettings(ctx), { enabled: null, lastEnabledAt: null, lastDisabledAt: null }),
      section("alerts", () => endpointAlerts(ctx, endpoint), []),
      section("policies", () => readPolicies(policyScope(ctx, endpoint)), { items: [], applied: [], warnings: [] }),
      section("tamper", async () => ({ ...(await tamperSettings(ctx)), supported: bool(endpoint.tamperProtectionSupported) }),
        { enabled: null, supported: bool(endpoint.tamperProtectionSupported) }),
    ]);
    await checkCurrent?.();
    requireCurrent(ctx.c);
    const reportedAt = stamp(endpoint.lastSeenAt);
    const deviceGroup = { id: policyGroupId(endpoint) || null,
      name: typeof endpoint.group?.name === "string" ? endpoint.group.name.slice(0, 120) : null };
    return { checkedAt: new Date().toISOString(), actionable: !reason, reason, problems, connectivity: connectivity(endpoint), deviceGroup,
      isolation: { status: isolationStatus(endpoint), ...settings, selfIsolated: bool(endpoint.isolation?.selfIsolated),
        adminIsolated: bool(endpoint.isolation?.adminIsolated), reportedAt },
      tamper: { enabled: tamper.enabled, supported: tamper.supported, reportedAt },
      alerts, policies };
  }

  async function isolationAction(ctx, endpoint, isolate) {
    if (!status().capabilities.isolation) throw unsupported("Fusion has not reported an isolation-capable licence for this tenant.");
    const desired = await isolationSettings(ctx), target = isolate ? "isolated" : "notIsolated";
    const observed = isolationStatus(endpoint);
    if (observed === "unknown") throw unsupported("The endpoint has not reported its isolation state.");
    if (!isolate && endpoint.isolation.selfIsolated === true)
      throw unsupported("The endpoint isolated itself. Review its health in Fusion before releasing isolation.");
    if (desired.enabled === isolate) {
      if (observed === target && connectivity(endpoint).state === "online") return actionResult("confirmed", "The endpoint already reports the requested isolation state.");
      return actionResult("accepted", "Fusion already has the requested isolation setting. The endpoint has not confirmed it.");
    }
    if (observed === target) throw unsupported("Fusion and the endpoint report different isolation states. Refresh before making another change.");
    const response = await ctx.writeOnce("PATCH", ctx.path + "/isolation", { enabled: isolate }, {
      validate(current) {
        if (isolationStatus(current) !== observed || (!isolate && current.isolation.selfIsolated === true))
          throw unsupported("The endpoint isolation state changed. Review its current state in Fusion.");
      },
    });
    if (response?.enabled !== isolate) return unverified();
    const after = await ctx.deviceReportAfterWrite();
    if (isolationStatus(after) === target) return actionResult("confirmed", isolate ? "The endpoint reports that it is isolated." : "The endpoint reports that it is released from isolation.");
    return actionResult("accepted", "Fusion accepted the isolation change. Endpoint confirmation is pending.");
  }
  async function setTamper(ctx, endpoint, enabled) {
    if (endpoint.tamperProtectionSupported !== true)
      throw unsupported("Fusion has not confirmed that this endpoint supports a tamper protection change.");
    const current = await tamperSettings(ctx);
    const label = enabled ? "on" : "off";
    if (current.enabled === enabled) {
      return actionResult("confirmed", `Fusion already reports tamper protection ${label} for this endpoint.`);
    }
    await ctx.writeOnce("POST", ctx.path + "/tamper-protection", { enabled }, {
      discardBody: true,
      validate(row) {
        if (row.tamperProtectionSupported !== true)
          throw unsupported("The endpoint tamper protection state changed. Refresh Protection.");
      },
    });
    let after;
    try { after = await tamperSettings(ctx); }
    catch { after = null; }
    if (after?.enabled === enabled)
      return actionResult("confirmed", `Fusion reports tamper protection is ${label} for this endpoint.`);
    return actionResult("accepted", `Fusion accepted the request to turn tamper protection ${label}. Confirmation is pending.`);
  }
  async function cleanAlert(ctx, endpoint, { alertId, cleanAction }) {
    if (!safeId(alertId) || !CLEAN_ACTIONS.includes(cleanAction)) throw unsupported("Choose an available Fusion cleanup action.");
    const path = "/common/v1/alerts/" + alertId, row = await ctx.get(path);
    const alert = row && projectAlert(row, endpoint.id, ctx.c);
    if (!alert || !sameTenant(alert.id, alertId) || !alert.actions.includes(cleanAction))
      throw unsupported("Fusion no longer offers this cleanup action on the reviewed endpoint alert.");
    const result = await ctx.writeOnce("POST", path + "/actions", { action: cleanAction });
    if (!safeId(result?.id) || !sameTenant(result.alertId, alertId) || result.action !== cleanAction ||
        !["requested", "started", "completed"].includes(result.status)) return unverified();
    // The result field is vendor free text. A completed request can still describe a failed cleanup.
    if (result.status === "completed")
      return actionResult("unverified", "Fusion finished processing the alert action. Verify the cleanup result in Fusion.", { reportedAt: stamp(result.completedAt) });
    return actionResult("accepted", "Fusion accepted the alert cleanup request. Completion is pending.", { reportedAt: stamp(result.startedAt || result.requestedAt) });
  }
  async function act(endpointId, action, args, assertCurrent) {
    if (!["isolate", "release", "tamper-on", "tamper-off", "clean", "policy-apply", "policy-restore"].includes(action))
      throw unsupported("That endpoint control is unavailable.");
    const ctx = endpointContext(endpointId, args?.expectedMac, assertCurrent), endpoint = await ctx.detail();
    const reason = unavailableReason(endpoint);
    if (reason) throw unsupported(reason);
    try {
      if (action === "isolate" || action === "release") return await isolationAction(ctx, endpoint, action === "isolate");
      if (action === "tamper-on" || action === "tamper-off") return await setTamper(ctx, endpoint, action === "tamper-on");
      if (action === "clean") return await cleanAlert(ctx, endpoint, args);
      const restore = action === "policy-restore", saveReceipt = args.saveReceipt;
      const outcome = await actPolicy(policyScope(ctx, endpoint),
        restore ? "restore-policy" : "switch-policy", restore ? { receipt: args.receipt, saveReceipt } :
          { policyId: args.policyId, policyType: args.policyType, saveReceipt });
      const confirmed = ["verified", "unchanged"].includes(outcome.state);
      return actionResult(confirmed ? "confirmed" : "unverified", outcome.summary, { receiptCleared: confirmed && restore });
    } catch (failure) {
      if (failure.sophos === "write-unverified") return unverified();
      throw failure;
    }
  }

  /* Installer links for one platform, asked for at the moment of a job. They are returned to the
     caller for the guest job only. */
  async function installers(platform) {
    if (!["windows", "linux"].includes(platform)) throw err(400, "Unsupported Sophos installer platform");
    const c = state.connection;
    const data = await tenant("GET", `/endpoint/v1/downloads?platforms=${platform}`, null, c);
    requireCurrent(c);
    const selected = selectInstallers(data, c.tenantId);
    const links = { computerUrl: selected.get(platform + "-computer")?.downloadUrl || "",
      serverUrl: selected.get(platform + "-server")?.downloadUrl || "", group: c.groupName };
    if (!links.computerUrl && !links.serverUrl) throw problem("no-installer", `Sophos didn’t offer a ${platform === "linux" ? "Linux" : "Windows"} installer for this tenant`, 409);
    return links;
  }
  return { load, status, configureHttpIngest, savedHttpIngest, uploadTenant, savedUploadGrant, saveUploadGrant, connect, disconnect, protection, controls, act, installerCatalog, railLicenses, installers, checkAiActivity, aiActivitySearch, detectionSearch,
    batchBaseline, batchEvidence,
    connectionKey: () => connectionGeneration, connected: () => Boolean(state.connection) };
};
