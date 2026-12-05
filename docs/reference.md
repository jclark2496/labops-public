# LabOps reference

How LabOps is built and checked, for operators and reviewers. The [README](../README.md) has the short version.

## Safety model

LabOps is read-only until an administrator opts in, and it is built so that a mistake or a stolen session cannot reach past the lab.

| Control | What it means |
| --- | --- |
| Read-only by default | Every change is off until management is turned on with the administrator's password and the typed phrase `ENABLE MANAGEMENT` |
| Scoped ID ranges | LabOps creates only inside the range you choose, and deletes only inside a separate, narrower range. Templates and builds are excluded |
| Exact confirmations | The API requires an exact phrase for each change, for example `DEPLOY <name>@<version> TO <vmid>`. The UI uses four tiers: immediate, review in a panel, one-click review, and typed phrase |
| Allowlists | Nodes, storage, bridges, VM IDs and template IDs are mandatory in real mode |
| Verified TLS | A certificate is verified or fingerprint-confirmed before the API token is sent. There is no insecure toggle |
| No back doors | No arbitrary command, no arbitrary URL download, no raw Proxmox proxy endpoint, and no Docker socket for the API |
| Encrypted guest secrets | Windows sign-ins are encrypted at rest, bound to one resource, and never returned to the browser |
| Sessions | HttpOnly cookies, CSRF protection, 30-minute idle and 8-hour absolute limits |
| Roles | Owner and Operator. Operators get only the machines assigned to them |
| Durable tasks | Every accepted change is a recorded task. Ambiguous outcomes are held for manual reconciliation, never repeated |
| Benign simulations | Test artifacts and fake data only. A real run needs an explicit lab acknowledgement |

The full list is under [Security controls](#security-controls).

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

The detailed, source-audited parity record is [docs/FEATURE_PARITY.md](FEATURE_PARITY.md). The table below summarizes this tested slice.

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

## Validation

```bash
make validate                              # Python suite (tests/run_tests.py) + Node tests + syntax checks
bash tests/install/ci-install.sh http-updater   # a real fresh install end to end (also: local, supplied, manual)
```

Every pull request runs the same checks in GitHub Actions ([`.github/workflows/ci.yml`](../.github/workflows/ci.yml)): the unit suites, Compose rendering for every overlay, a fresh install on each path (HTTP with the updater, local HTTPS including an installer re-run, your own certificate, the manual `make` path, and the manual path on a non-default web port) with **no Proxmox and no Sophos connected**, a browser pass over every page that skips each setup step, a real upgrade and rollback through the updater, `make preview` with its synthetic tenant and `make preview-reset`, and the bare-image hint. Tests listed in [`tests/QUARANTINE.txt`](../tests/QUARANTINE.txt) are stale against current behaviour; they are skipped and counted in every run until they are rewritten. Browser tests save screenshots outside the repository unless `LABOPS_SCREENSHOT_DIR` is set.

The test suite starts the actual Node HTTP app on loopback in both demo and real modes. Real-mode tests create disposable local CAs and HTTPS fake-Proxmox and fake-Guacamole services outside the repository. When Docker Engine and the already-present benign `alpine:latest` image are available, the actual Lab Resources provider test creates only uniquely named, label-scoped fixture containers, exercises verified-HTTPS provider and full LabOps status/start/stop plus ownership denial, and removes only those fixtures without pulling images or deleting volumes. The wider suite exercises QEMU-only filtering, authorization forwarding, read-only guest-interface discovery and address filtering, absent-agent clearing, cloning and autonomous follow-up, power, snapshots, baseline reset, Linux and Windows image presets (including second-media/resource rejection), actual task-log retrieval and sanitization, fixed HTTPS service checks and unknown/error states, image finalization, scoped console creation, TTL cleanup, simulated process crashes/restarts, corrupt-state fail-closed behavior, non-repeated ambiguous clone follow-up, owner-only console reconciliation, preservation of arbitrary broker resources, and secret-free state/errors/logs. All endpoints are isolated to loopback; the suite never contacts a real Proxmox/Guacamole host and does not retain certificates or credentials.

Before any handoff, also run the repository denylist scan supplied by the reviewer and Gitleaks against both the working tree and Git history.

## Versioning and updates

LabOps follows [semantic versioning](https://semver.org). The running version is stored in the
[`VERSION`](../VERSION) file, baked into the container image at build time, shown in **System ->
Software updates**, and returned by `GET /api/version`:

```json
{ "name": "LabOps", "version": "1.3.1", "packVersion": "0.6.1",
  "channel": "stable", "image": "ghcr.io/jclark2496/labops", "repo": "jclark2496/labops-public" }
```

### Releases (maintainers)

Pushing a `v*.*.*` tag triggers `.github/workflows/release.yml`, which builds a multi-arch image
(`linux/amd64,linux/arm64`), pushes it to `ghcr.io/jclark2496/labops:<version>` (and `:latest` for a
non-prerelease), and creates a GitHub Release whose notes are that version's section of [CHANGELOG.md](../CHANGELOG.md), plus the Detect pack bundle. Pushing
to `main` publishes a `:beta` image for the beta channel. The workflow uses only the built-in
`GITHUB_TOKEN`.

Cut a release by bumping `VERSION`, adding its `## <version>` section to `CHANGELOG.md` (the release fails without one), committing, then:

```bash
git tag v1.3.1 && git push origin v1.3.1   # tag must match the VERSION file
```

## Run a Fusion validation from the terminal

An owner can approve one fixed validation job per connected Sophos tenant. It uses two batches totaling four Microsoft 365 and three security source records. The job runs on LabOps after the command exits and does not require a saved simulation plan.

From a client with Python 3.9 or later, use the installation's HTTPS origin and a server certificate trusted by the client's Python installation. Replace the example tenant ID and HTTP Ingest integration number with the destination you intend to approve. LabOps must already have that destination connected.

```bash
python3 scripts/fusion-validation.py start --origin https://labops.example.lan --tenant-id YOUR_TENANT_ID --integration-id 9
python3 scripts/fusion-validation.py status --origin https://labops.example.lan
```

Each invocation prompts for the LabOps owner username and password with input hidden. For unattended use, inject `LABOPS_OWNER_USERNAME` and `LABOPS_OWNER_PASSWORD` into the process environment through your secret manager. LabOps allows one active session per username. Either command replaces that owner's previous session, including a browser session. An approved job continues across sign-ins.

`start` checks the selected tenant and integration before requesting the job. Both commands print the job as JSON. `{"job": null}` means the connected tenant has no recorded job. If the start response is interrupted, run `status` to see whether LabOps recorded the approval.

## Documentation

- [docs/INTERFACE_GUIDE.md](INTERFACE_GUIDE.md): the interface, first-run setup and guest setup
- [docs/OPERATOR_MANAGEMENT.md](OPERATOR_MANAGEMENT.md): management workflows
- [docs/LIBRARY_WORKFLOW.md](LIBRARY_WORKFLOW.md): the Library: templates, versions, media and disk images
- [docs/TRUSTED_LAN_HTTPS.md](TRUSTED_LAN_HTTPS.md): the Caddy LAN HTTPS overlay and certificate trust
- [docs/LAB_BENCH_KEEP_AWAKE_JOB.md](LAB_BENCH_KEEP_AWAKE_JOB.md): the fixed guest job
- [docs/LAB_RESOURCES_RESTORATION.md](LAB_RESOURCES_RESTORATION.md): Lab services
- [docs/FUSION_POPULATE_UC1.md](FUSION_POPULATE_UC1.md): Populate Fusion
- [docs/FEATURE_PARITY.md](FEATURE_PARITY.md): the source-audited feature record
- [detect-pack/README.md](../detect-pack/README.md): the Detect pack
- [ops/updater/README.md](../ops/updater/README.md): the updater sidecar
- [PRODUCT.md](../PRODUCT.md): the product brief
