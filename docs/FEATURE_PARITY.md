# Generic operations feature parity

Baseline: the immutable original-source audit at the approved revision. This public matrix contains sanitized file/symbol anchors only. Exact line anchors and the immutable checkout location remain in the private provenance report outside this repository.

This matrix covers generic lab operations only. Scenario execution, payloads, security-product integrations, AI helpers, and intentionally vulnerable targets are outside this operations product and are not counted as gaps.

## Classification

**Original evidence** classifies only the audited original revision:

- **Implemented** — an executable source path was found.
- **Instructions only** — an operator procedure was found, but no executable product path.
- **Not found** — targeted source, route, and configuration searches found neither an implementation nor a procedure. This is not evidence that the original had the feature, and it is not an original-parity gap.

**Clean status** describes this repository: **Implemented**, **Instructions only**, or **Missing**. A clean implementation can be a deliberate safety replacement rather than a byte-for-byte restoration.

| Generic capability | Original evidence | Sanitized original anchor | Clean status | Current clean behavior / evidence |
| --- | --- | --- | --- | --- |
| Authenticated operations UI | Implemented | `auth-gate/api/server.js`; platform login and API auth routes | Implemented | Same-origin administrator login with HttpOnly/SameSite session cookie, origin and CSRF checks; API rejects unauthenticated calls. |
| Proxmox node and QEMU VM inventory | Implemented | `api/server.js` VM inventory handler | Implemented | HTTPS adapter, node/VM ID allowlists, QEMU-only filtering, status and resources. |
| Guest IP discovery through the guest agent | Implemented | `handleListVMs`; `agent/network-get-interfaces` | Implemented | Read-only query for running allowlisted QEMU VMs; normalized unique IPv4/IPv6 results exclude loopback/link-local/unspecified addresses; absence and errors return explicit empty states. |
| Existing QEMU template inventory | Implemented | template-list handler and Lab Bench UI | Implemented | Template ID/node allowlists; LXC entries are rejected before dispatch. |
| Storage, ISO, and container-template browsing | Implemented | template/image workflow and storage-backed UI | Implemented | Read-only listing on allowlisted node/storage pairs. |
| Clone/provision from existing templates | Implemented | `proxmox/provision.sh`; Terraform VM resources | Implemented | Full/linked clone, explicit target/node/storage/name/CPU/memory, exact confirmation, autonomous follow-up. |
| Versioned template Library and instance linkage | Not found | No source-backed catalog layer found | Implemented (new product layer) | Persisted catalog metadata registers an existing allowlisted Proxmox template separately from its source media/disks; fresh source validation, resource defaults, authenticated deployment review, existing clone-adapter dispatch, and durable task/resulting-instance linkage. Catalog and source are retained on failure. ISO upload and VM-disk ingestion are explicitly not implemented. |
| Desired-state Terraform profiles | Implemented | `proxmox/terraform/main.tf`; `proxmox/provision.sh` apply/destroy | Implemented | Reusable count-based workstation/unmanaged/server module, isolated local state, saved-plan apply, and interactive stateful destroy; operator-run only. |
| Start, shutdown, force stop, and reboot | Implemented | VM action handler and Lab Manager controls | Implemented | Mutation gate, allowlists, exact confirmation, durable bounded task polling. |
| VM deletion and bulk teardown | Implemented | QEMU delete route; Terraform destroy workflow | Implemented | Separate deletion allowlist, stopped QEMU-only preflight, template/build exclusion, exact phrases, no purge flags, durable uncertain submissions, and explicit partial results. |
| Snapshot list/create/rollback | Instructions only | product tour directs operators to Proxmox for snapshots | Implemented | Validated names, exact confirmations, QEMU-only routes, async outcomes. |
| Reset to a known baseline snapshot | Not found | No generic QEMU snapshot-reset route found; simulation reset is a different workflow | Implemented | One server-configured snapshot, existence check, exact confirmation. |
| Create an installer VM from an existing ISO | Implemented | `proxmox/create-template.sh`; template guide | Implemented | Existing ISO only; selected node/storage/bridge/template-range ID and bounds are validated. |
| Windows second media and hardware presets | Implemented | `VIRTIO_ISO`; create-template and template-guide two-media workflow | Implemented | Reviewed `windows-virtio` preset adds a separately validated driver ISO, q35, host CPU, UEFI, EFI disk, TPM 2.0, and VirtIO SCSI; `linux-standard` preserves the generic single-ISO path. Every selected node/storage/bridge/media/ID/resource is server-validated and the preset is part of the exact confirmation phrase. |
| Guest-agent bootstrap of WinRM | Implemented | VM bootstrap handler | Implemented (safe replacement) | Operator runs `Bootstrap-WinRMHttps.ps1` inside one disposable Windows guest. HTTPS only, Basic/unencrypted transport disabled, scoped firewall rule, and owned non-exportable certificate; no API guest-command path. Static review only. |
| Guest preparation for Windows | Implemented | executable Ansible configuration playbook | Implemented, operator-run | `scripts/guest-preparation.py windows-prepare` limits one inventory host, requires an exact acknowledgement and explicit `--execute`, then runs reviewed Ansible over validated WinRM HTTPS. No embedded credentials or security weakening. |
| Guest preparation for Linux | Not found | No original Linux guest-preparation workflow found | Implemented, operator-run (not parity) | Bounded `linux-prepare` counterpart installs/enables QEMU Guest Agent and OpenSSH without changing authentication policy. |
| Guest generalization / Sysprep | Implemented | `finalize-template.yml`; `finalize-template.sh` | Implemented, operator-run | Separate `windows-generalize` exact destructive acknowledgement launches built-in Sysprep generalize/OOBE/shutdown. No insecure first-boot script, embedded account, or automatic template conversion. No Linux counterpart was source-backed. |
| Template finalization progress log | Implemented | finalize background job and finalize-log route | Implemented, bounded replacement | Infrastructure mutations expose sanitized Proxmox task lines. Operator-run guest workflows append mode-`0600` JSONL lifecycle records with no inventory path, acknowledgement, credential, or Ansible output. These records prove runner dispatch/result only, not guest success. |
| Convert a prepared VM into a template | Implemented | finalize script and template-conversion route | Implemented | Only stopped, template-range QEMU build VMs; exact confirmation; async conversion. |
| Browser remote console | Implemented | Guacamole token broker and console UI | Implemented | Per-session random user with `READ` on one generated connection and one-connection limits. |
| Durable console expiry and restart reconciliation | Not found | No owner metadata store or restart cleanup path found | Implemented | Owner-scoped metadata, TTL after restart, exact-resource verification, and no wildcard/arbitrary Guacamole cleanup. |
| Aggregate container/service status | Implemented | Docker container handler; `scripts/health-check.sh` | Implemented | Authenticated aggregate health checks a maximum of 12 fixed, server-configured HTTPS endpoints with verified TLS and bounded timeouts. It exposes no URL parameter, response body, Docker socket, or mutation path, and reports unconfigured as `unknown` plus check failures as `error`/`degraded`. |
| Lab Resources DVWA/Juice Shop status and start/stop | Implemented | Lab Bench cards plus fixed target table and Docker-socket handlers | Implemented (safe provider replacement) | Original cards/tabs/status/open/start/stop interaction plus a separate fixed HTTPS provider. Provider uses immutable registered IDs, revalidates ownership labels per operation, and exposes no create/delete/pull/exec/proxy path. LabOps API has no Docker socket. Real provider path is local-Docker fixture tested; real targets remain operator setup. |
| Local configuration generation | Implemented | Make/install configuration workflow | Implemented | `make setup` / `make init-config` generate private API/database/broker config without printing values. |
| Windows/WSL bootstrap installer | Implemented | `install-windows.bat`; `setup-wsl.sh` | Implemented, operator-run safe replacement | `scripts/wsl-bootstrap.py` reviews by default and installs only missing apt prerequisites after an exact acknowledgement. It does not elevate Windows, enable WSL, install Docker, clone, build, or start LabOps. |
| In-product environment/settings editor | Implemented | settings handlers and Settings UI | Implemented for bounded Proxmox onboarding plus local helper | The authenticated browser can save a dedicated Proxmox token write-only, run verified-TLS read diagnostics, choose scope, and activate read-only settings; responses mask the secret and private atomic backups are retained. `scripts/manage-settings.py` remains the broader local fixed-schema helper. |
| Platform self-update and rollback | Implemented | update routes; `scripts/update.sh` rollback state | Implemented as reviewed stage/rollback preparation; live cutover intentionally separate | `scripts/platform-update.py` requires a full exact existing commit, separate ignored worktree, validation/Compose preflight/build, exact acknowledgements, and retained rollback/approval refs. It never fetches, pulls, resets, switches the live checkout, starts services, or deploys. |
| Persistent task history and restart recovery | Not found | No task datastore/history/restart-reconciliation path found | Implemented | Owner-private atomic state persists the bounded task index; safe polls resume; ambiguous clone follow-up is never repeated and is reported for manual reconciliation. |
| Multiple Proxmox clusters | Not found | One `PROXMOX_URL`/`PROXMOX_NODE`; no cluster collection or selector found | Missing (not parity) | One API base URL per process. This is a possible future feature, not an original-parity claim. |
| LXC lifecycle/provisioning | Not found | No LXC API/resource workflow found | Missing (not parity) | QEMU-only by design; not in the source-backed parity backlog. |
| VM migration | Not found | No Proxmox migration route/workflow found | Missing (not parity) | Not exposed; not in the source-backed parity backlog. |

## Source-backed remaining original parity backlog

In the redesigned interface the Lab Bench controls below are the **Guest setup** tab of the instance panel; the target is the instance you opened rather than a separate picker ([INTERFACE_GUIDE.md](INTERFACE_GUIDE.md)). Statuses and boundaries are unchanged.

The backend rows above describe primitives, not complete product parity. Lab Bench acceptance also requires the original browser interaction and resulting guest outcome. The following matrix is part of the parity contract:

| Lab Bench GUI outcome | Current status | Evidence / boundary |
| --- | --- | --- |
| Choose an allowlisted VM target and inspect discovered address state | **Implemented for review** | Authenticated inventory populates the Lab Bench target picker. Synthetic and unavailable addresses remain labeled; manual addresses are not accepted. |
| Choose a named neutral profile and review its meaning | **Implemented for review** | Original `Unmanaged` and `Managed` labels are restored; neither auto-selects controls or implies protection. |
| Review grouped guest outcomes and capability state | **Implemented, provider-gated** | The original grouped controls are rendered default-off. Fixed/checksummed provider-dependent choices remain unavailable until configured; high-impact consequences are explicit. |
| Supply guest credentials without browser disclosure | **Implemented, not live-provisioned** | Authenticated per-target write-only entry is encrypted with AES-GCM under exact VM/template/image binding; passwords are never returned. Saving is separate from execution. No real credential is included. |
| Deploy preparation once and watch durable progress | **Implemented against HTTPS fixture; live acceptance missing** | Owner-session, CSRF, exact target/options confirmation, execution allowlists, certificate-validated runner boundary, redacted durable progress, and no-repeat restart ambiguity are integrated. No disposable real Windows guest has been accepted. |
| Produce and verify a prepared Windows desktop | **Missing** | No guest was changed or accepted. Existing Windows preparation and generalization remain operator-run and static/mocked only. |
| Prepare and finalize a reusable template as one browser workflow | **Implemented as two explicit browser confirmations; live acceptance missing** | Preparation/Sysprep and stopped-VM conversion are linked by the latest successful task ID; ambiguous preparation blocks finalization. Credential rebinding is durable. Runner exit zero is not presented as proof of Windows outcomes. |

The browser now carries the bounded target/profile/options execution path and linked template preparation/finalization path. Real disposable-Windows outcome acceptance remains the boundary; fixture success is not live guest proof. The Library template-backed vertical slice is documented in `docs/LIBRARY_WORKFLOW.md`.

Persistent task history, durable console reconciliation, multi-cluster support, LXC, migration, and generic baseline reset are not labeled original gaps without source evidence. The clean product may still implement a not-found item when it is required for safety or reliability.

## Remaining acceptance-only gaps and source-backed limits

1. WSL helper execution has mocked-runner/static coverage only; no Windows/WSL host installation was run. Windows feature enablement, distribution creation, Docker Desktop installation/integration, clone, build, and startup remain manual prerequisites rather than automated parity.
2. Settings writes have local filesystem tests only. Restart/cutover after a configuration change is site-specific and deliberately separate. The browser intentionally cannot edit or test credentials.
3. Update staging/build subprocesses are mocked in tests. No image build, fetch, update, deployment, live activation, or live rollback was run. The audited source did not provide a safe generic traffic cutover/health rollback mechanism, so activation remains a site-specific acceptance gap rather than a claimed restored UI action.
4. Guest workflows remain static/mocked only; no disposable Windows or Linux guest has been used for real acceptance.

The intentional interaction matrix and exact operator commands are documented in `docs/OPERATOR_MANAGEMENT.md`. Do not describe the removed browser/one-click interactions as restored without this qualification.
