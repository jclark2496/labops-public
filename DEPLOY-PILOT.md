# Detections-first pilot — deploy & rollback (for Hermes)

Branch: `feature/fig-operations-sim`, based on `labops-clean` branch
`deployed/2026-11-30-2fb5b4f` (commit 18952e41631c9dcf0af3c2b08db822c472da8f53).

The pilot reuses the ONE existing Fusion Simulations job engine. No secrets live in code:
the HTTP Ingest grant, the Fusion GraphQL credential and the guest transport are all read
from the existing `.env` / connected-tenant config and injected at construction time.

## What changed
Edited existing files:
- `api/fusion-simulations.js` — composes the pilot; adds a shared `deliverRecords()` claim path;
  exposes `pilotCatalog / pilotPreview / pilotRun / pilotPoll`; new optional ctor deps
  `runGuest`, `collectorConfigured` (both default off/null).
- `api/sophos.js` — adds read-only `detectionSearch({tenantId, since, host})` over the US-West
  Fusion GraphQL endpoint (`api.taegis.sophos.com/graphql`, routed by tenant context).
- `api/server.js` — routes `/sophos/simulations/pilot/{catalog,preview,run,poll}` (owner-gated);
  passes `runGuest`/`collectorConfigured` into `simulationOptions`.
- `api/Dockerfile` — `COPY api/fusion-pilot.js` and `COPY api/sim/` into the image.
- `nginx/html/fusion-simulations.js` — adds the "Detections pilot" card (built in JS; no
  index.html layout change). Bind-mounted, so no image rebuild needed for the UI.

New files:
- `api/fusion-pilot.js` — the pilot batch engine (preview / run-batch / poll expected-vs-seen).
- `api/sim/**` — the dependency-free sim engine + `scenarios/detections-pilot.js` pack.
- `tests/fusion-pilot.test.js` (7) + `tests/sim/*.test.js` (35) — all green.

## Pre-flight (on the box, already done here)
- `node --test tests/*.test.js tests/sim/*.test.js` → 201 pass / 0 fail.
- Secret scan clean; no tenant UUID, ingest token, or endpoint URL baked into source.

## Delivery behaviour (what runs today vs. what's gated)
- Firewall-AI visits + web-filter/EICAR/AMSI/PowerShell endpoint triggers run on VM 200 / TARGET1
  through the guest runner. This is GATED: `runGuest` ships as `null`, so a batch PREPARES each
  trigger and returns its exact script (incl. the self-deleting ONLOGON scheduled task) for review.
  To enable live execution, wire `simulationOptions.runGuest` in server.js to the resolved VM 200
  target (same path `runGuestRunnerOnce(..., "software-chrome", ...)` already uses for browse jobs).
- FortiGate/PAN synthetic records deliver via HTTP Ingest today (the proven path);
  they switch to the collector once `collectorConfigured` is set true (future collector VM).
- `pilotPoll` reads detections back from Fusion GraphQL and marks expected-vs-seen.

## Deploy
1. On the deploy host, fetch and check out the branch:
   `git fetch origin && git checkout feature/fig-operations-sim`
2. Confirm `.env` has the Fusion tenant + HTTP Ingest already configured (no new vars required).
3. Rebuild only the api image; the nginx html is bind-mounted:
   `docker compose build api && docker compose up -d api`
   (If you changed nothing in nginx, no nginx restart is needed; otherwise `docker compose up -d nginx`.)
4. Smoke test (owner session): open Fusion Simulations → "Detections pilot" card →
   Preview batch (should list 12 scenarios), Run batch, then Poll Fusion after ~1 min.
5. To enable live endpoint/browse triggers, set `runGuest` in `simulationOptions` and redeploy api.

## Rollback
1. `git checkout deployed/2026-11-30-2fb5b4f`
2. `docker compose build api && docker compose up -d api`
3. `docker compose up -d nginx` (restores the previous bind-mounted fusion-simulations.js).
The pilot adds only new routes/exports and two optional ctor deps; reverting the branch removes
them cleanly with no state migration.

## Exact push steps (I did NOT push)
From `/workspace/labops-feature` (reconstructed base = deployed/2026-11-30-2fb5b4f):
```
git remote add origin git@github.com:jclark2496/labops-public.git   # or the https URL
git push origin feature/fig-operations-sim
```
Then open a PR against `deployed/2026-11-30-2fb5b4f` (or the mainline the team merges to).
