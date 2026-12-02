# Use case 1 — Populate Fusion (research notes)

## What Fusion parses over HTTP Ingest

**Verified (Sophos docs + LabOps emitter registry / prior runs):**
- HTTP Ingest is a **transport**. Supported native log types normalize to their integration schemas; anything else falls back to `generic` ([HTTP Ingest overview](https://docs.sophos.com/fusion/Customer/help/en-us/ManageYourProducts/XDRSecOps/Integrations/Custom/HTTPIngest/index.html)).
- Custom parser formats: CEF, LEEF, JSON, XML, unstructured ([Custom parsers](https://docs.sophos.com/fusion/Customer/help/en-us/ManageYourProducts/XDRSecOps/Integrations/CustomParsers/index.html)).
- **SFOS** content-filter logs via HTTP Ingest — LabOps emitter marked `proven: true` (HTTP / Sophos SFOS).
- **Entra** SignInLogs JSON via the scoped Entra parser — emitter `proven: true`.
- **M365** Management Activity–shaped JSON (Cloud Audit) via HTTP Ingest — emitter `proven: true`; native M365 path is Management API ([docs](https://docs.sophos.com/fusion/Customer/help/en-us/ManageYourProducts/XDRSecOps/Integrations/Products/Microsoft365/ManagementAPI/index.html)).
- Lab tenant already has the HTTP Ingest integration configured (`httpIngestConfigured: true`).

**Assumed (docs say “supported types normalize”; not re-proven on this tenant for every variant):**
- FortiGate CEF / Palo Alto threat JSON posted to HTTP Ingest without a dedicated FortiGate/PAN collector may land as **generic** unless a matching native/custom parser is present. Prefer SFOS for GenAI demo certainty; FGT/PAN still useful for Data Lake volume.
- Microsoft **CopilotInteraction** (RecordType ~261, Workload `Copilot`) and Purview **DLPRuleMatch** records over HTTP Ingest — schema from Microsoft Learn; Fusion normalization to cloud-audit/detections is **assumed**, not proven on this tenant.
- Generative-AI category names on third-party firewalls (`Generative AI`, `artificial-intelligence`) matching Sophos detectors is **assumed**.

## Fields that matter (practical)
- Timestamps near “now” (`CreationTime` / `time` / CEF `FTNTFGTeventtime`).
- Stable org/tenant ids, user UPN, src/dst IPs, destination host/URL, category/action, bytes for volume stories.
- `labops_simulation: true` on JSON emitters for lab hygiene.

## Inject
`POST /api/sophos/simulations/detect-pack/populate-fusion` (owner session) paces POSTs (~250ms) through the saved HTTP Ingest grant.
