# LabOps

LabOps is a small operations console for teams that need to see and safely manage an allowlisted Proxmox lab without handing operators a hypervisor shell. It puts inventory, template cloning, image-VM creation and finalization, lifecycle controls, baseline reset, snapshots, storage browsing, brokered remote consoles, and asynchronous task outcomes in one authenticated UI.

The product is deliberately narrow. It manages infrastructure state, and it can run a fixed, reviewed library of **benign detection tests** (the Detect pack) on lab Windows machines you own, plus synthetic log data for a simulated company (Populate Fusion). It does not ship real malware or exploit payloads, run raw or arbitrary commands, acquire external images, or expose arbitrary provisioning shortcuts. See [Detect pack, attack chains and Populate Fusion](#detect-pack-attack-chains-and-populate-fusion).

## What an operator can do

- Review allowed nodes and VMs with current status, CPU, memory, and uptime.
- Browse existing templates, storage pools, ISOs, and container templates.
- Register an existing allowlisted Proxmox template as a versioned Library entry with resource defaults, then deploy it through the same guarded clone adapter with durable instance linkage.
- Clone an existing VM template with an explicit target ID, name, node, storage, CPU, memory, and full/linked choice.
- Start, gracefully shut down, force-stop, reboot, or delete an explicitly deletion-allowlisted stopped VM.
- Bulk-delete selected stopped VMs only after every target passes preflight, with per-resource tasks and explicit uncertain outcomes.
- Create, list, and roll back snapshots.
- Reset a VM to one server-configured baseline snapshot.
- Create an installer VM with a reviewed Linux or Windows hardware preset; Windows uses separate installer and driver ISOs plus UEFI/TPM/VirtIO defaults.
- Review aggregate status from fixed server-configured HTTPS health endpoints.
- Review original DVWA and Juice Shop resource cards, read real provider status, and request fixed start/stop actions for explicitly registered resources.
- Open a short-lived RDP or VNC session through a per-session Guacamole user scoped to one connection.
- Follow every accepted mutation through a server-side asynchronous task record with sanitized Proxmox task-log progress.
- Review WSL prerequisites, manage validated local settings with masked secret status, and stage reviewed update/rollback candidates through explicit operator-run workflows.

Every mutation is off by default, constrained by server allowlists, and requires an exact confirmation phrase at the API. For a connection made in the browser, an administrator turns management on from the interface with their password and a typed phrase, and chooses the ID range LabOps may create and delete instances in; see [docs/INTERFACE_GUIDE.md](docs/INTERFACE_GUIDE.md). The interface asks you to type that phrase for destructive or irreversible changes and sends it after a one-click review for routine ones. Unsupported operations are stated in the UI rather than represented by controls that do nothing.

## Finding your way around

The interface has four places:

- **Lab**: your instances, what is running, and what needs attention. Selecting an instance opens one panel with power, snapshots, guest setup, reset, and delete.
- **Library**: reusable sources. Templates, image builds, installer media, and registered apps. Deploying a source makes a new instance and leaves the source unchanged.
- **Activity**: every change you confirmed and its outcome.
- **System**: service health, storage, the Proxmox connection, and what this installation is allowed to do.

[docs/INTERFACE_GUIDE.md](docs/INTERFACE_GUIDE.md) covers the layout, the confirmation tiers, and where each earlier section moved.

Management workflows are documented in [docs/OPERATOR_MANAGEMENT.md](docs/OPERATOR_MANAGEMENT.md). The bounded template-backed Library workflow and explicit ISO/disk/hosting next stages are documented in [docs/LIBRARY_WORKFLOW.md](docs/LIBRARY_WORKFLOW.md). Broader host setup and live in-product Git update/reset remain review-first local tools; the Proxmox onboarding UI stores its dedicated token write-only and never returns it.

## Run a Fusion validation from the terminal

An owner can approve one fixed validation job per connected Sophos tenant. It uses two batches totaling four Microsoft 365 and three security source records. The job runs on LabOps after the command exits and does not require a saved simulation plan.

From a client with Python 3.9 or later, use the installation's HTTPS origin and a server certificate trusted by the client's Python installation. Replace the example tenant ID and HTTP Ingest integration number with the destination you intend to approve. LabOps must already have that destination connected.

```bash
python3 scripts/fusion-validation.py start --origin https://labops.example.lan --tenant-id YOUR_TENANT_ID --integration-id 9
python3 scripts/fusion-validation.py status --origin https://labops.example.lan
```

Each invocation prompts for the LabOps owner username and password with input hidden. For unattended use, inject `LABOPS_OWNER_USERNAME` and `LABOPS_OWNER_PASSWORD` into the process environment through your secret manager. LabOps allows one active session per username. Either command replaces that owner's previous session, including a browser session. An approved job continues across sign-ins.

`start` checks the selected tenant and integration before requesting the job. Both commands print the job as JSON. `{"job": null}` means the connected tenant has no recorded job. If the start response is interrupted, run `status` to see whether LabOps recorded the approval.

## Safe synthetic demo

The demo uses labeled in-memory data. Demo startup deletes all Proxmox connection variables before the API is loaded, so it cannot reach a real host.

```bash
make init-config
make demo
# open http://127.0.0.1:18080
```

On first open, LabOps presents a one-time administrator form with username, password, and confirmation. On a real-mode install with no Proxmox connection, the first sign-in continues to a second step that connects Proxmox from the browser, with a skip option; see [docs/INTERFACE_GUIDE.md](docs/INTERFACE_GUIDE.md). In demo mode it states that the inventory is synthetic and that no Proxmox host is connected. LabOps creates no default browser password and does not persist a plaintext password. After setup, the same page becomes the normal sign-in screen. `make setup-admin` remains a local hidden-input recovery option if browser setup is disabled or unavailable.

Browser setup is enabled only for exact origins in `LABOPS_SETUP_ALLOWED_ORIGINS`, requires the nginx private-frontend marker plus a short-lived HttpOnly setup cookie and CSRF value, and disappears permanently after the first account is created. Keep the published port on `127.0.0.1`; the API does not infer client locality from its reverse-proxy socket or from forwarded client-address headers. The generated setup token remains server-side and is used only by the recovery command. The browser receives an HttpOnly, SameSite session cookie; the generated platform API key remains server-to-server authentication and is not a browser login. The private `.env` is mode `0600` and ignored by Git. Demo mutations remain disabled unless you explicitly run:

```bash
LABOPS_MUTATIONS_ENABLED=true make demo
```

Those mutations change only the in-memory synthetic inventory and disappear when the process exits.

To try every flow without touching your own `.env` or state, use the preview instead. It runs the same synthetic demo with mutations enabled and throwaway state under the git-ignored `data/preview`:

```bash
make preview
# open http://127.0.0.1:18180
```

## Architecture

```text
browser ──same-origin──> nginx ──private network──> Node API ──verified TLS──> Proxmox API
      └──────────────────────> Guacamole ──> guacd ──> allowlisted guest console
                                      └────> PostgreSQL (isolated network)
```

- **Browser:** static HTML/CSS/JavaScript. Passwords are submitted only to the same-origin auth endpoints; session and setup cookies are HttpOnly, and no platform or setup token is stored in browser storage.
- **nginx:** serves the UI, proxies `/api`, and sends restrictive browser security headers.
- **API:** uses dependency-free Node application code plus a pinned Ansible/WinRM runtime for one fixed Lab Bench keep-awake playbook. It exposes no request-selected executable, command, or playbook path. It owns authentication, server-side allowlists, confirmation checks, request validation, and task state.
- **Proxmox:** is contacted only in real mode over HTTPS. A certificate is always required to be verified or administrator-confirmed (see Security controls). A private CA can be provided to a direct API process with `PROXMOX_CA_FILE`; a container deployment should mount that PEM and set the variable to its container path.
- **Credentials:** Proxmox, broker, database, and guest-console credentials stay in server-side environment/private files. The browser receives only a short-lived token for a randomly named, one-connection user; it never receives the broker or guest credentials.

Task and temporary-console metadata are stored in one owner-private JSON state file using schema validation, mode-`0600` atomic replacement, file and directory sync, and a bounded 200-task history. Compose keeps it in the private `labops-state` named volume; direct processes use `LABOPS_STATE_FILE`. Guest passwords, broker credentials, platform keys, and Guacamole auth tokens are never written there.

The API resumes safe read-only Proxmox task polling after restart. Polling remains bounded to 15 minutes by default. Clone CPU/memory follow-up uses persisted `pending`, `applying`, and `applied` phases: after a crash in the ambiguous `applying` phase, the API does not repeat the mutation and reports `manual-reconciliation` through `/api/tasks` and `/api/recovery`.

Console expiry also survives restart. Startup reconciles only exact session names and connection IDs recorded under this state file's random owner ID, verifies the remote resource name before deletion, and never scans/deletes arbitrary Guacamole users or connections. Active sessions retain their original expiry; expired and partial sessions are revoked. Ambiguous cleanup remains recorded for manual reconciliation rather than being silently dropped or blindly retried.

## Isolated real-mode install

Prerequisites: Node.js 20+ for local validation/demo; Docker Engine/Desktop with Compose v2 only if you elect to run the container stack; a Proxmox API token scoped to a dedicated pool or equally narrow paths.

```bash
make init-config
# edit .env and keep LABOPS_MUTATIONS_ENABLED=false for first connection
make validate
make preflight
```

Set these values in `.env`:

```dotenv
LABOPS_DEMO_MODE=false
LABOPS_MUTATIONS_ENABLED=false
LABOPS_ALLOWED_NODES=lab-node-1
LABOPS_ALLOWED_VM_IDS=200-299
LABOPS_ALLOWED_TEMPLATE_IDS=9000-9099
LABOPS_ALLOWED_DELETE_VM_IDS=200-299
LABOPS_ALLOWED_STORAGES=lab-lvm,lab-iso
LABOPS_ALLOWED_BRIDGES=vmbr0
LABOPS_RESET_SNAPSHOT=baseline
LABOPS_HEALTH_ENDPOINTS=api=https://api.lab.invalid/health;broker=https://broker.lab.invalid/health
LABOPS_HEALTH_TIMEOUT_MS=3000
LABOPS_CONSOLE_ENABLED=false
PROXMOX_URL=https://proxmox.example.invalid:8006
PROXMOX_TOKEN_ID=
PROXMOX_TOKEN_SECRET=
```

Use a hostname covered by the certificate, or connect from the browser and confirm the certificate's fingerprint there. Do not disable TLS verification. Keep `LAB_BIND_ADDRESS=127.0.0.1` unless an authenticated private ingress has been separately reviewed.

For the reviewed Caddy LAN overlay, public-root export/fingerprint checks,
client trust approval boundary, and isolated browser-acceptance procedure, see
[docs/TRUSTED_LAN_HTTPS.md](docs/TRUSTED_LAN_HTTPS.md). The container uses
Caddy's supported `skip_install_trust` global option and never enrolls a root
certificate into the host trust store.

`make init-config` also creates a mode-`0600` empty `config/console-credentials.json` and a private Guacamole broker bootstrap. Copy only the required VM entries from `config/console-credentials.example.json`, keep console mode disabled until that map is reviewed, and never commit either generated file. The bundled Compose topology keeps the database and broker networks internal and does not publish Guacamole or guacd. guacd has one additional outbound-only network, used to reach lab instances for console sessions.

It also creates a mode-`0600` empty `config/guest-credentials.json`. The file is mounted into the API read-only, and for a connection defined in `.env`, Lab Bench guest jobs remain separately disabled by default (see [docs/LAB_BENCH_KEEP_AWAKE_JOB.md](docs/LAB_BENCH_KEEP_AWAKE_JOB.md)).

For a connection made in the browser, guest setup is part of management and needs nothing in `.env`: the Guest setup tab of an instance walks through the sign-in, the guest's WinRM certificate and a connection check. See [docs/INTERFACE_GUIDE.md](docs/INTERFACE_GUIDE.md#guest-setup).

Image creation uses only ISOs already visible on the selected allowlisted node/storage. The `linux-standard` preset retains the generic single-ISO SCSI path. The `windows-virtio` preset requires a distinct second driver ISO and adds q35, host CPU, UEFI with pre-enrolled keys, TPM 2.0, and VirtIO SCSI. The preset appears in the exact confirmation phrase. LabOps does not upload or download images.

Guest preparation remains an operator-run package, not an API route. Start with `make guest-workflow-help` and read `proxmox/ansible/README.md`. Windows WinRM HTTPS bootstrap runs inside the disposable guest; the local runner then dispatches one explicitly limited Ansible host only after `--execute` and an exact per-host acknowledgement. Windows preparation and destructive Sysprep generalization are separate workflows. The runner suppresses Ansible output and stores only mode-`0600` structured lifecycle records under ignored `.labops/`; credentials must come from private inventory, Ansible Vault, or another reviewed provider, never command-line password arguments. Linux preparation is packaged as a bounded clean-product counterpart, but no source-backed Linux generalization workflow was found, so none is claimed. These guest workflows have static and mocked-runner coverage only and are **not real-guest validated**. After separately verifying guest shutdown/generalization, use the UI's exact `FINALIZE TEMPLATE <id>` confirmation. Finalization only converts the stopped QEMU VM and does not prove guest preparation succeeded.

`LABOPS_HEALTH_ENDPOINTS` is an optional semicolon-separated list of `safe-name=https://fixed/path` checks (maximum 12). Checks are authenticated as a LabOps UI route, use GET with verified TLS and bounded timeouts, discard response bodies, and return only name/state/status/latency. They are not a URL proxy and do not use a Docker socket. With no configured checks the aggregate state is honestly `unknown`; failed checks are `error` and mixed results are `degraded`. Use `LABOPS_HEALTH_CA_FILE` for a private CA in direct-process deployments.

Lab Resources restores the original two attack-target cards without restoring the original Docker-socket control path. With no registration, both cards report `unconfigured` and every action is disabled. To bind the included independently run provider, set `LABOPS_LAB_RESOURCES` to an explicit semicolon-separated subset such as `dvwa=https://dvwa.lab.example/;juice-shop=https://juice.lab.example/`, set one HTTPS origin in `LABOPS_LAB_RESOURCE_PROVIDER_URL`, provide a server-side token of at least 32 characters in `LABOPS_LAB_RESOURCE_PROVIDER_TOKEN`, and install private CA trust with `LABOPS_LAB_RESOURCE_CA_FILE` when needed. Then separately set `LABOPS_LAB_RESOURCE_ACTIONS_ENABLED=true` to permit owner-session actions.

The provider contract is narrow: `GET /v1/resources/{dvwa|juice-shop}` returns exactly the matching `id` and a state of `running`, `stopped`, `starting`, or `stopping`; `POST /v1/resources/{id}/actions/{start|stop}` performs only that fixed operation and returns the same status shape. LabOps sends a bearer header server-side, accepts no browser-supplied provider ID, URL, image, or command, requires CSRF plus `START LAB RESOURCE <ID>` / `STOP LAB RESOURCE <ID>`, and preflights current state. The provider loads only full immutable IDs from an owner-private registry and revalidates fixed owner/resource labels on every operation. It cannot create, delete, pull, exec, register, or proxy arbitrary Docker operations. Run it as a separate operator service; never mount a Docker socket into LabOps API. Container creation/deployment remains external. Runtime requirements, privilege caveats, source anchors, and actual local-Docker execution evidence are recorded in [docs/LAB_RESOURCES_RESTORATION.md](docs/LAB_RESOURCES_RESTORATION.md).

`make preflight` validates code and Compose configuration; it does not start anything. After reviewing the rendered Compose config, routes, certificate trust, token scope, and allowlists, start only with separate operator approval:

```bash
make up
```

No container, image, VM, or host is changed by `make validate` or `make preflight`.

## Least-privilege Proxmox token

The quickest path is **Set up Proxmox for me** in the connect step: sign in once as a Proxmox administrator and LabOps creates its own `LabOps` role, `labops@pve` user and token, then drops the password. That role is granted on `/` and includes everything in the table below plus the guest agent privilege used to turn WinRM on in a guest (`VM.Monitor` on Proxmox 8, `VM.GuestAgent.Unrestricted` on Proxmox 9). It is meant for test labs. For a tighter setup, create the token by hand as described here.

Create a dedicated API token, keep privilege separation enabled, grant the role directly to that token, and scope access to a dedicated pool plus named storage rather than `/`. Start with a read-only role and add only the privileges needed for enabled mutations.

| Capability | Typical Proxmox privileges |
| --- | --- |
| Inventory, guest-agent network-interface discovery, and task status | `Sys.Audit`, `VM.Audit` |
| Storage/content browsing | `Datastore.Audit` on allowlisted storage |
| Power operations | `VM.PowerMgmt` |
| Snapshot create/list | `VM.Snapshot` |
| Snapshot rollback | `VM.Snapshot.Rollback` |
| Clone from template | `VM.Clone`, `VM.Allocate`, `Datastore.AllocateSpace` |
| Explicit CPU/memory options after clone | `VM.Config.CPU`, `VM.Config.Memory` |
| Delete stopped disposable VMs | `VM.Allocate` on only the dedicated disposable VM scope |
| Create image VM from existing ISO | `VM.Allocate`, `VM.Config.CDROM`, `VM.Config.Disk`, `VM.Config.Network`, `Datastore.AllocateSpace` |
| Convert stopped VM to template | `VM.Allocate` plus the Proxmox template-conversion privilege for the scoped VM |

Exact ACL paths vary by pool and storage layout. Validate with a non-production token against disposable resources before setting `LABOPS_MUTATIONS_ENABLED=true`. Do not grant console, host shell, network reconfiguration, or datastore upload permissions to this service. Grant guest-agent command execution only if you want LabOps to turn WinRM on inside guests for you. Grant deletion only when the separate deletion allowlist is configured and only on the dedicated disposable VM scope. Inventory uses only the read-only `agent/network-get-interfaces` endpoint for running, allowlisted QEMU VMs.

## Security controls

- Startup fails when the platform key is shorter than 32 characters.
- First-admin browser setup requires an explicit deployment flag, an exact configured Origin/Host pair, nginx's overwritten private-frontend marker, and a short-lived HttpOnly setup cookie plus CSRF value. It never trusts a loopback API socket as proof of a local browser.
- The first account is created once with atomic owner-private state replacement. Existing accounts cannot be replaced through either browser setup or the local recovery endpoint.
- Real mode fails unless all Proxmox connection fields exist and the URL is HTTPS.
- Demo mode fails if any Proxmox connection field is present.
- There is no insecure toggle. Every request to Proxmox is made over TLS to a certificate that is either verified against a certificate authority or equal to the one certificate an administrator confirmed by SHA-256 fingerprint. A confirmed certificate is checked before the HTTP client is given the connection, so the API token is never sent to any other peer. If Proxmox later presents a different certificate, requests stop until it is confirmed again.
- Mutations default off and are checked again in the API, not only the UI.
- Node, storage, bridge, VM ID, and template ID allowlists are mandatory in real mode.
- Installer and driver ISO volumes must both exist on the selected allowed node; disk storage must be active and accept VM images.
- Aggregate service health can contact only fixed HTTPS endpoints parsed at startup; the browser cannot supply a URL and receives no response body.
- Lab Resources can contact only one fixed HTTPS provider origin and the two compiled resource IDs. Mutations require explicit registration, a separate action gate, an administrator session, CSRF, exact confirmation, and valid current state; the API has no Docker socket.
- Names, numeric limits, actions, JSON size, and confirmation phrases are validated. Deletion has a separate allowlist, requires stopped QEMU guests, and rejects template/build ID ranges.
- Remote-console creation requires platform authentication, an exact per-VM confirmation, a running allowlisted QEMU VM, and console settings for that VM: either saved by an administrator in the browser (encrypted on the server) or an explicit private credential mapping with the console gate enabled.
- Temporary console users receive `READ` on one generated connection with one-connection limits; failure and TTL paths delete the user and connection.
- Audit events contain action metadata but no platform key, broker credential, guest password, token, or secret.
- The API exposes no arbitrary command, URL download, arbitrary purge flag, or raw proxy endpoint. Its only guest runner is the fixed keep-awake/restore playbook documented in `docs/LAB_BENCH_KEEP_AWAKE_JOB.md`; credentials reach the runner through stdin and a private inherited descriptor, never argv.

## Support matrix

The detailed, source-audited parity record is [docs/FEATURE_PARITY.md](docs/FEATURE_PARITY.md). The table below summarizes this tested slice.

| Area | Status | Notes |
| --- | --- | --- |
| Node/VM inventory, status, and guest IPs | Supported | Running allowlisted QEMU VMs only; loopback/link-local addresses filtered; reachability is not inferred |
| Template browsing | Supported | Existing QEMU templates |
| Storage and ISO/container-template browsing | Supported | Existing allowlisted content; read-only |
| Clone from existing template | Supported | Full or linked; explicit target/node/storage/CPU/memory |
| Terraform desired state | Supported, operator-run | Count profiles with isolated state; guarded saved-plan apply and interactive stateful destroy; never automatic |
| Start/shutdown/stop/reboot | Supported | Exact confirmation and mutation gate |
| Snapshot create/list/rollback | Supported | Exact confirmation; rollback is destructive |
| Async task status | Supported | Durable bounded polling; sanitized bounded Proxmox task logs; restart recovery; ambiguous follow-up is not repeated |
| Baseline reset | Supported | One configured snapshot; exact confirmation; allowlisted QEMU VM |
| Image VM creation | Supported | Linux single-ISO and Windows two-ISO hardware presets; node, media, storage, bridge, ID, and bounds validated |
| Aggregate service health | Supported with setup | Fixed server-side HTTPS endpoints only; verified TLS; honest unknown/error/degraded states |
| Lab Resources status and start/stop | Supported with setup | Original cards; fixed verified-HTTPS provider; immutable IDs plus ownership-label revalidation; owner-session exact confirmation; provider runs separately and does not create targets |
| Template finalization | Supported | Converts an already prepared, stopped image VM |
| Remote console | Supported with setup | RDP/VNC, per-session scoped user, bounded TTL; private mapping required |
| Windows WinRM HTTPS bootstrap | Packaged, operator-run | Run inside one disposable guest; encrypted transport, scoped firewall rule, owned non-exportable certificate; static review only |
| Windows guest preparation | Packaged, operator-run | Exact per-host gate; reviewed Ansible over validated WinRM HTTPS; mocked runner only, not real-guest verified |
| Windows generalization | Packaged, operator-run, destructive | Separate exact Sysprep acknowledgement; local redacted progress records; verify shutdown before conversion |
| Linux guest preparation | Packaged, operator-run | Bounded clean-product counterpart; no SSH authentication-policy change; not claimed as original parity |
| Linux guest generalization | Not supported | No bounded source-backed original workflow found |
| WSL prerequisite bootstrap | Supported, operator-run | Review-only default; exact gate installs only missing apt prerequisites; no Windows enablement, Docker install, clone, build, or startup |
| Local settings management | Supported, operator-run | Fixed schema, masked secret status, hidden secret input, private atomic backup writes; no browser secret editor |
| Platform update/rollback preparation | Supported, operator-run | Exact existing commit, separate worktree validation/build, retained rollback refs; no fetch, live switch/reset, service start, or deployment |
| Raw command or guest-agent execution | Not supported | No arbitrary-command path exists; the only guest execution is the fixed keep-awake/restore playbook and the allowlisted Detect pack bridge |
| Detect pack scenarios and attack chains | Supported with setup | Benign test artifacts only; explicit lab acknowledgement; per-VM guest-job allowlist; dry-run preview |
| Populate Fusion (synthetic logs) | Supported with setup | Fake data only; needs a saved HTTP Ingest connection; owner session |
| Arbitrary URL/image download | Not supported | Use separately reviewed Proxmox administration |
| VM deletion and bulk teardown | Supported with setup | Separate allowlist, exact typed phrases, stopped QEMU-only preflight, templates/builds excluded, partial/uncertain outcomes retained |
| VM migration | Not supported | No API route |
| LXC lifecycle/provisioning | Not supported | QEMU VMs only |
| Multi-cluster federation | Not supported | One Proxmox API base URL per API process |
| Persistent task history | Supported | Private atomic local state; bounded to 200 tasks |
| Multi-instance API | Not supported | Local state is single-writer; run one API replica |

## Detect pack, attack chains and Populate Fusion

LabOps includes a security-testing layer for a lab that already runs a security product. It is built from test artifacts and fake data only, and it is off unless an operator turns it on.

- **Detect pack** (`detect-pack/`, a PowerShell module deployed to a lab Windows VM). It has 16 scenarios in the manifest and a data-driven catalog of popular AI apps, shown in the UI as an Attack chains card plus 11 categories: AI apps, malware/AV, scripting, credential access, lateral movement, ransomware behaviour, web URLs, data exfiltration, and three log categories (GenAI activity, firewall, Microsoft 365 and identity). Every scenario is a benign stand-in: the EICAR and AMSI test strings, inert LOLBin-style command lines whose payload is `Write-Host 'labops-test'`, and vendor test URLs. No real malware, beacons or persistence. A real run needs an explicit lab acknowledgement (`-TestLabAck`), dry-run previews are always available, and each scenario can only touch what its manifest allowlist names. See [detect-pack/README.md](detect-pack/README.md).
- **Attack chains.** Ordered, multi-step stories built from those same scenarios and defined as data: `ai-data-exfil` (6 steps) and `ransomware-intrusion` (11 steps). The server runs one guest job per endpoint step, with a per-step status view and bounded delays between steps.
- **Populate Fusion.** Generates synthetic log lanes for a simulated company (a world file with 3 sites, 25 people and 21 devices) and sends them through a saved HTTP Ingest connection: firewall logs in Sophos SFOS, FortiGate CEF and Palo Alto formats, plus Microsoft Entra sign-ins and Microsoft 365 audit records. All records are fake and labelled `labops_simulation`. The world uses the placeholder domain `figops.example`; set `LABOPS_WORLD_DOMAIN` to make generated identities match your own tenant domain. See [docs/FUSION_POPULATE_UC1.md](docs/FUSION_POPULATE_UC1.md).

The infrastructure side keeps its boundary. Detect pack runs go through fixed, allowlisted guest jobs (the keep-awake/restore playbook and the Detect pack bridge), not a general command channel, and they stay behind `LABOPS_GUEST_JOBS_ENABLED` and the per-VM guest-job allowlist. The API has no arbitrary-command endpoint. Anything beyond the bundled scenarios and chains, such as offensive tooling, exploit payloads or vulnerable-target launchers, is not part of this repository.

## Validation

```bash
make validate
```

The test suite starts the actual Node HTTP app on loopback in both demo and real modes. Real-mode tests create disposable local CAs and HTTPS fake-Proxmox and fake-Guacamole services outside the repository. When Docker Engine and the already-present benign `alpine:latest` image are available, the actual Lab Resources provider test creates only uniquely named, label-scoped fixture containers, exercises verified-HTTPS provider and full LabOps status/start/stop plus ownership denial, and removes only those fixtures without pulling images or deleting volumes. The wider suite exercises QEMU-only filtering, authorization forwarding, read-only guest-interface discovery and address filtering, absent-agent clearing, cloning and autonomous follow-up, power, snapshots, baseline reset, Linux and Windows image presets (including second-media/resource rejection), actual task-log retrieval and sanitization, fixed HTTPS service checks and unknown/error states, image finalization, scoped console creation, TTL cleanup, simulated process crashes/restarts, corrupt-state fail-closed behavior, non-repeated ambiguous clone follow-up, owner-only console reconciliation, preservation of arbitrary broker resources, and secret-free state/errors/logs. All endpoints are isolated to loopback; the suite never contacts a real Proxmox/Guacamole host and does not retain certificates or credentials.

Before any handoff, also run the repository denylist scan supplied by the reviewer and Gitleaks against both the working tree and Git history.

## Versioning and updates

LabOps follows [semantic versioning](https://semver.org). The running version is stored in the
[`VERSION`](VERSION) file, baked into the container image at build time, shown in **System ->
Software updates**, and returned by `GET /api/version`:

```json
{ "name": "LabOps", "version": "0.6.1", "packVersion": "0.6.1",
  "channel": "stable", "image": "ghcr.io/jclark2496/labops", "repo": "jclark2496/labops-public" }
```

### Releases (maintainers)

Pushing a `v*.*.*` tag triggers `.github/workflows/release.yml`, which builds a multi-arch image
(`linux/amd64,linux/arm64`), pushes it to `ghcr.io/jclark2496/labops:<version>` (and `:latest` for a
non-prerelease), and creates a GitHub Release with generated notes and the Detect pack bundle. Pushing
to `main` publishes a `:beta` image for the beta channel. The workflow uses only the built-in
`GITHUB_TOKEN`.

Cut a release by bumping `VERSION`, committing, then:

```bash
git tag v0.7.0 && git push origin v0.7.0   # tag must match the VERSION file
```

### Installing

```bash
docker run -d --name labops -p 18080:8081 \
  -v labops-data:/var/lib/labops \
  ghcr.io/jclark2496/labops:latest
# or pin a version: ghcr.io/jclark2496/labops:0.6.1
```

For the full reviewed stack use Compose (see *Isolated real-mode install* above) and set the image
to `ghcr.io/jclark2496/labops:<version>`.

### In-app updates

**System -> Software updates** checks the GitHub Releases API daily and on demand, shows a
*"vX available"* badge with release notes, and offers a channel toggle (Stable / Beta).

One-click **Upgrade** tags the current image for rollback, pulls the new image, recreates the stack,
and verifies `/health` — auto-rolling-back if the new version is unhealthy. A manual **Roll back**
button restores the previous image. Upgrades are applied by the opt-in `labops-updater` sidecar (or an
equivalent host-side runner) so the API never holds the Docker socket; see
[ops/updater/README.md](ops/updater/README.md).

Data volumes (`/var/lib/labops`) are preserved across upgrades, and on-disk state is schema-versioned
and migrated forward automatically on start.
