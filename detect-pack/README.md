# LabOpsDetect — portable Windows detection pack

A self-contained PowerShell module that runs benign Sophos **endpoint** and **AI** detection scenarios on *any* Windows host. LabOps deploys it with its software-deploy feature and then just calls the CLI; it also works standalone.

> Safety: this pack uses **benign test artifacts only** — the EICAR test string, Microsoft's AMSI test string, inert LOLBin flag patterns (payload is `Write-Host 'labops-test'`), and Sophos's own test URLs. No real malware, no beacons, no persistence beyond a single self-deleting scheduled task. A real run requires an explicit test-lab acknowledgement.

## Layout
- `manifest.json` — **single source of truth** (metadata for both this package and the LabOps UI catalog).
- `LabOpsDetect/LabOpsDetect.psd1` / `.psm1` — the module (engine, interactive bridge, ledger, allowlist, guard).
- `LabOpsDetect/scenarios/*.ps1` — **one file per scenario**, self-registering via `Register-LabOpsScenario`.
- `LabOpsDetect/chains/*.json` — **attack chains**: ordered multi-step stories built from existing scenarios (data only).
- `labops-detect.ps1` — thin CLI shim (`list|categories|chains|run|status|cleanup|version`), JSON on stdout.
- `tools/check-manifest.js` — enforces manifest↔file parity + schema.
- `tests/` — Pester tests (fall back to syntax + dry-run where Pester is absent).

## CLI
```
pwsh ./labops-detect.ps1 list                         # JSON catalog (per scenario)
pwsh ./labops-detect.ps1 categories                   # categories + counts (the UI unit)
pwsh ./labops-detect.ps1 version
pwsh ./labops-detect.ps1 run -Id all -DryRun          # preview, nothing executed
pwsh ./labops-detect.ps1 run -Id eicar-av -TestLabAck # real run of one scenario (needs ack)
pwsh ./labops-detect.ps1 run -Category malware-av -TestLabAck   # real run of a whole category
pwsh ./labops-detect.ps1 run -Category ai-apps -DryRun          # preview the data-driven AI apps
pwsh ./labops-detect.ps1 chains                       # attack chains (steps, MITRE, expected Sophos case)
pwsh ./labops-detect.ps1 run -Chain ransomware-intrusion -DryRun      # preview a chain, no delays, nothing executed
pwsh ./labops-detect.ps1 run -Chain ransomware-intrusion -TestLabAck  # real chain run (per-step delays, one runId)
pwsh ./labops-detect.ps1 run -Chain ai-data-exfil -DryRun             # preview the AI data-exfil chain
pwsh ./labops-detect.ps1 status
pwsh ./labops-detect.ps1 cleanup -All
```
Real (non-dry) runs require `-TestLabAck` (or env `LABOPSDETECT_ALLOW=1`). The CLI exposes **no arbitrary-command surface**; each scenario only touches URLs/commands in its manifest `allowlist`.

## Lanes
- **endpoint** — a real safe action in the interactive user session → Sophos Endpoint detection.
- **ai** — a real AI-app visit through the real firewall → Sophos AI Defense activity/detection.

Network/cloud telemetry (FortiGate/PAN/Meraki/M365) is intentionally **not** in this package — it is synthetic log data injected on the LabOps side (HTTP Ingest now, a Sophos data-collector VM later).

## Categories
Detections are grouped into **categories** (the unit the LabOps UI shows, so one AI-apps row can cover
dozens of apps without cluttering the page). Categories live in `manifest.json` under `categories[]`; each
scenario names its `category`. Current categories: `ai-apps` (AI apps / GenAI), `malware-av` (Malware &
AMSI), `scripting` (Scripting / PowerShell), `credential-access` (Credential access), `lateral-movement`
(Lateral movement & discovery), `ransomware` (Ransomware behaviour), `web-url` (Web / URL), `exfiltration`
(Data exfiltration / AI tools). Filter runs with `run -Category <id>`.

### Test-lab safety (ATT&CK-style endpoint scenarios)
The credential-access, lateral-movement and ransomware categories are **test-lab safe by construction**: no
real malware, no real credential theft, nothing that damages the VM or persists after cleanup.
- `cred-dump-signature`: inert Mimikatz/sekurlsa strings on a command line (no LSASS access, no artifact).
- `cred-lsass-dump`: a comsvcs MiniDump attempt Sophos is expected to block; any dump is deleted at once and by cleanup.
- `lm-recon`: read-only discovery commands.
- `lm-remote-service`: sc/WMI process-create against **localhost only**; the dummy service is deleted immediately and by cleanup.
- `ransom-canary`: rapid encrypt/rename of a throwaway pack-created canary folder only; cleanup removes it.
- `ransom-vss-delete`: `vssadmin delete shadows` aimed at an **unused drive letter**, so no real shadow copies are deleted.
- `exfil-collect` / `exfil-stage`: create and compress a throwaway folder of **fake** confidential docs (documented test card numbers like `4111 1111 1111 1111`, invalid/test-range SSNs, `CONFIDENTIAL` project text) under `<DataRoot>\exfil-lab`; cleanup removes the tree. No real PII.
- `exfil-ai-web` / `exfil-cloud-web`: open GenAI apps / a personal file-sharing site in the console user's browser and (for AI) stage a **fake** snippet on the clipboard; **no account login, no real upload, nothing leaves the box**.
These follow documented Atomic Red Team/Sophos-recognised patterns (T1003, T1021/T1543, T1490, T1005/T1074/T1560, T1567).

## Execution model
One action externally ("run a scenario"); the module picks the right method internally:
- On-access AV (EICAR): writes the file directly (the scan fires regardless of session).
- Anything needing the real desktop (browser visits, AMSI, behavioural): bridged into the active console session via **one self-deleting ONLOGON scheduled task** that fires once and removes itself.

`status` reports the local ledger (`queued`/`ran`/`error`); **detected vs pending** is confirmed in Fusion by LabOps after the run.

## Adding a detection
**Add an AI app (the common case — a one-line data change, no new script):**
1. Add one entry to `LabOpsDetect/ai-apps.json` `apps[]`: `{ "id": "...", "name": "...", "url": "https://...", "risk": "medium" }`.
2. Run `node tools/check-manifest.js`. That's it — the `ai-apps` category count and the UI update automatically; the firewall sees the new app on the next run. This scales to ~30+ apps under one category.

`ai-apps.json` also carries run tuning: `dwellSeconds` (per-batch dwell), `batchSize` (apps opened in parallel per batch), and `closeBetweenBatches` (close the browser between batches so tabs don't pile up on the VM). Total runtime ≈ `ceil(apps / batchSize) * dwellSeconds`. The pack ships ~30 real public GenAI apps.

**Add a new kind of detection (new script):**
1. Add `LabOpsDetect/scenarios/<your-id>.ps1` that calls `Register-LabOpsScenario -Id '<your-id>' -Run { param($ctx) ... } [-Cleanup { ... }]`.
2. Add a matching entry to `manifest.json` (`id`, `file`, `title`, `lane`, `category`, `phase`, `mechanism`, `requiresInteractive`, `cleanup`, `confidence`, `needs`, `expect`, `allowlist`). Use an existing `category` or add one to `categories[]`.
3. Bump `packVersion` in `manifest.json` (and `ModuleVersion` in the `.psd1`).
4. Run `node tools/check-manifest.js` and the Pester tests.

Rules for new scenarios: benign artifacts only; every URL/command used must be in the scenario's `allowlist` (for `ai-apps`, the allowlist is `ai-apps.json`); provide a `-Cleanup` block if it leaves anything behind; honor `$ctx.dryRun`.

## Attack chains
A chain strings existing scenarios into one end-to-end story (e.g. *Ransomware intrusion*: web → payload →
encoded PowerShell → C2 → recon → credential theft → lateral movement → shadow-copy delete → encryption) so
Sophos XDR correlates the steps into **one case**. `run -Chain <id>` executes the steps in order in ONE
process on ONE host with ONE `runId`, resolves the console user once, sleeps each step's `delaySec`, and writes
one ledger line per step (`chainId`, `step`, `stepId`, `phase`, `mitre`, `plannedOffsetSec`, start/end, status).
Child processes inherit `LABOPS_CHAIN_ID` / `LABOPS_CHAIN_RUN` as a correlation marker. `-DryRun` previews every
step without sleeping or executing. `cleanup -All` covers chains too (every step is a pack scenario) plus the
`chain-tmp` scratch dir.

**Process isolation (0.5.1):** each endpoint step runs in its OWN short-lived child `powershell -ExecutionPolicy
Bypass` that imports the module directly (never the on-disk `labops-detect.ps1` shim, which Sophos tends to
convict by name). The orchestrator only spawns children, sleeps and writes the ledger, so it stays innocuous
and SURVIVES Sophos convicting/killing a step. A step whose child is terminated or whose files are quarantined
is recorded `blocked-by-sophos` (a detection) and the chain CONTINUES. Self-heal: the module tree is captured
at the start (and backed up on disk at install to `<DataRoot>\.pack-backup`), and restored before a step if it
went missing. `run -Chain <id> -Step <n>` runs a single isolated step and `-FromStep <n>` resumes, so LabOps can
also orchestrate a chain step-by-step as a separate guest exec (fully off-VM orchestrator). Limits: ≤120 s per step and ≤480 s total delay (fits the 13-minute guest job).

Steps either run on the VM (`"scenario"`) or are **container-lane log steps** (`"logVariant"`, an id from
`api/sim/logvariety/container-log-variety.json`). The pack skips log steps (ledger status `log-lane`); LabOps
sends them via HTTP Ingest at their planned offset when a grant is saved, otherwise reports `blocked-no-ingest`.

### Chain: Data leaving through AI tools (`ai-data-exfil`, chain #2)
Models an insider / workstation attacker moving sensitive data off the network through consumer AI tools and
personal cloud storage, in one correlated window. Steps: **collect** fake confidential files (`exfil-collect`,
T1083/T1005) → **stage/compress** them (`exfil-stage`, T1074.001/T1560.001) → **AI tools** open ChatGPT/Claude/
Gemini/Copilot and stage a fake snippet to paste (`exfil-ai-web`, T1567.002) → **personal cloud** open a
file-sharing site (`exfil-cloud-web`, T1567.002) → firewall **large-outbound** log lane (`fw-data-exfil`, T1041)
→ M365 **mass SharePoint download** log lane (`m365-mass-download`, T1213.002). Fake test data only.

**What Sophos can actually detect here (researched, Oct–Nov 2026 docs):**
- **Web Control — Generative AI category.** Sophos Endpoint Web Control (Web Filtering Profiles, Windows
  Endpoint 2026.1+) has a dedicated *Generative AI* website category that can allow / warn / **block**
  ChatGPT, Claude, etc.; Sophos Firewall also has GenAI app-control signatures and a GenAI web category.
  This is the reliable endpoint/AI-side alert the `exfil-ai-web` step drives.
- **Personal file-sharing visit is traffic only.** The visit to a personal file-sharing site (`exfil-cloud-web`)
  raises no Fusion detection: Central Web Control has no online-storage category, and Web Control events do not
  become Fusion detections. Check results reports it as *Traffic only*.
- **Firewall + M365 log lanes.** `fw-data-exfil` (large outbound transfer) and `m365-mass-download` (SharePoint
  mass download) give Central firewall and cloud alerts for the network/cloud side of the exfil.
- **Endpoint DLP — only on a real file transfer.** Sophos endpoint DLP matches SophosLabs Content Control Lists
  (credit-card, SSN) against monitored transfer channels: **browser file uploads**, webmail attachments and
  SharePoint uploads. A CCL-matching file genuinely uploaded to ChatGPT/Dropbox in a browser *would* be caught.

**Honest limitations (by design, and by what Sophos inspects):**
- **Prompt text is not DLP-inspected.** Sophos's own DLP limitations doc lists webmail/IM *message content* as
  **not scanned**; a prompt typed or pasted into a chat box is the same kind of in-page text. So pasting fake PII
  into ChatGPT does **not** produce an endpoint-DLP content hit — only an *uploaded file* would.
- **No real upload, no real login.** This chain visits the AI/cloud sites and stages data locally but performs
  **no actual upload** of the corpus to any external host (safe-lab: nothing leaves the box), and logs into no
  account. So a live endpoint-DLP content-rule hit is *not* expected from the browser steps; the network/cloud
  exfil signal comes from the `fw-data-exfil` / `m365-mass-download` lanes. To exercise a real DLP content-rule,
  a monitored browser upload of a CCL-matching file would be required (out of scope for safe-lab).
- **Interactive user required.** The two browser steps need a logged-on console user; with none, the step is
  reported as an error (not a detection).

### How to add a chain (data only — no code)
1. Copy `LabOpsDetect/chains/ransomware-intrusion.json` to `LabOpsDetect/chains/<your-id>.json` (file name = `id`).
2. Fill in `id` (lower-case, dashes), `name`, `story`, `description`, chain-level `mitre[]`, and
   `sophosShouldShow` (`case` + `detections[]` — what Central should show).
3. List `steps[]` in order. Each step: `id` (unique), `phase`, exactly one of `scenario` (a manifest scenario id)
   or `logVariant`, `delaySec` (seconds after the previous step), `mitre[]`, `narrative`, and optionally a
   per-step `sophosShouldShow` (defaults to the scenario's `expect`).
4. Run `node tools/check-manifest.js` (validates every reference, delays, duplicates) and the tests, then
   `pwsh ./labops-detect.ps1 run -Chain <your-id> -DryRun`.
5. Bump `packVersion`/`ModuleVersion` and redeploy the pack; the LabOps card lists the new chain automatically
   (Run now / Schedule work the same as categories).

## Status / scope
P0–P5 implemented: manifest + module (16 scenarios across 8 categories, with the data-driven `ai-apps` category), bridge, AMSI fix, ledger, dry-run, allowlist, guard, category runs, LabOps software-deploy + run-job wiring, and the two-lane Simulations UI (categories, multi-target, schedules). v0.5.0 adds data-driven attack chains (first chain: Ransomware intrusion); v0.5.1 adds per-step process isolation, blocked-by-sophos classification and self-heal; v0.6.0 adds the `exfiltration` category and the second chain, *Data leaving through AI tools* (`ai-data-exfil`). Signed packaging (zip/MSI) is still a later phase.
