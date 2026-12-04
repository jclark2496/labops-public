# Install, configure and upgrade LabOps

Everything needed to run LabOps on your own Proxmox server. The [README](../README.md) has the short version.

## Quick start

### Try it in one command (no Proxmox needed)

```bash
git clone https://github.com/jclark2496/labops-public.git && cd labops-public
make preview
# open http://127.0.0.1:18180
```

The preview runs the whole interface on synthetic machines with local, disposable state. It needs Node.js 20+ and `openssl`, and nothing else. See [preview mode](#try-it-without-proxmox-preview-mode).

### Install LabOps (Docker Compose)

```bash
git clone https://github.com/jclark2496/labops-public.git && cd labops-public
python3 scripts/doctor.py          # optional: checks prerequisites and prints the fix for anything missing
python3 scripts/install.py         # also starts the updater, so System can upgrade and roll back
```

The installer asks how people will connect:

1. HTTPS with a locally generated certificate (recommended). Trust its public root once on each client.
2. HTTPS with your own certificate and private key.
3. HTTP on a trusted network, or behind your own HTTPS proxy. Direct HTTP carries sign-ins in cleartext.

It builds and starts the stack (LabOps, Guacamole for remote consoles, PostgreSQL), then asks you, with input hidden, to create the first administrator. Nothing else is required: Proxmox, Sophos and everything else can be connected later from the app. If you stop at the administrator prompt, LabOps keeps running and `make setup-admin` finishes it. Use WSL on Windows. See [docs/TRUSTED_LAN_HTTPS.md](TRUSTED_LAN_HTTPS.md).

Non-interactive installs (CI, automation): `python3 scripts/install.py --mode http --port 18080`, with `LABOPS_ADMIN_USERNAME` and `LABOPS_ADMIN_PASSWORD_FILE` set for the administrator.

Prefer to do it by hand?

```bash
make init-config      # generates .env and private credentials; nothing is started
# edit .env, keeping LABOPS_MUTATIONS_ENABLED=false for the first connection
make up               # checks .env and Compose configuration, builds and starts the stack
make setup-admin      # create the first administrator from a hidden prompt
```

`make preflight` additionally runs the developer test suite first. To run a published release image instead of building from the checkout, set `LABOPS_API_IMAGE=ghcr.io/jclark2496/labops:<version>` in `.env`. The `ghcr.io/jclark2496/labops` image is the LabOps API plus its web UI and is started by Compose; it is not meant to be run on its own with `docker run`.

### First run

1. Open LabOps and create the **administrator** (username, password, confirmation). LabOps creates no default password, and you stay signed in. (If you created the administrator in the terminal, sign in once.)
2. **Connect your Proxmox server.** No API token yet? Choose **Skip and add later**.
3. **Connect Sophos Fusion** (optional). Choose **Skip and add later** if you don't use it.
4. Lab shows a **Getting started** list with anything you skipped, one click from each setup page. Dismiss it when you're done. Everything works with nothing connected; empty pages say what is missing and link to the right setup step.
5. Turn **management** on from System. It needs your password and the typed phrase `ENABLE MANAGEMENT`, and you choose the ID range LabOps may create instances in. Deleting only works inside that range.

More detail: [docs/INTERFACE_GUIDE.md](INTERFACE_GUIDE.md).

## Requirements

| Need | Details |
| --- | --- |
| Proxmox | A Proxmox VE server with API access. QEMU virtual machines only. LXC containers are not managed. One Proxmox API address per LabOps installation. The Proxmox guest-agent privilege differs between Proxmox 8 (`VM.Monitor`) and Proxmox 9 (`VM.GuestAgent.Unrestricted`) |
| Docker | Docker Engine or Docker Desktop with Compose v2, for the container stack. The `ghcr.io/jclark2496/labops` image is published for `linux/amd64` and `linux/arm64`. The bundled Guacamole images are `amd64`, which Docker Desktop can emulate on Apple silicon |
| Python | Python 3.9 or later to run `scripts/install.py` and the helper scripts. On Windows, use a WSL Linux shell with Docker available |
| git, openssl, make | `git` to clone, `openssl` for the HTTPS certificates (not needed with `--mode http`), and `make` for the shortcuts (`sudo apt-get install -y git openssl make` on Debian/Ubuntu; fresh Debian has no `make`). `python3 scripts/doctor.py` checks all of these |
| Node.js | Node.js 20 or later, only for local validation, `make demo` and `make preview` |
| Windows guests | The QEMU guest agent for **Turn it on for me**. WinRM over HTTPS for management |
| Linux guests | SSH with a sudo-capable user |
| Browser | A current browser. HTTPS or `localhost` for features that need a secure connection |

## Configuration

`make init-config` writes a private `.env` (mode `0600`, ignored by Git) with generated secrets, plus private files under `config/`. Start from [`.env.example`](../.env.example), which documents every setting. The ones you will touch most:

| Setting | Purpose |
| --- | --- |
| `LABOPS_DEMO_MODE` | `true` for the synthetic demo, `false` for a real Proxmox connection |
| `LABOPS_MUTATIONS_ENABLED` | Master switch for changes. Keep `false` until you have reviewed the allowlists |
| `LABOPS_ALLOWED_NODES`, `LABOPS_ALLOWED_VM_IDS`, `LABOPS_ALLOWED_TEMPLATE_IDS`, `LABOPS_ALLOWED_DELETE_VM_IDS` | The nodes and ID ranges LabOps may touch. The delete range is separate and narrower |
| `LABOPS_ALLOWED_STORAGES`, `LABOPS_ALLOWED_BRIDGES` | The storage and network bridges LabOps may use |
| `LABOPS_RESET_SNAPSHOT` | The one snapshot name used by **Reset to baseline** (default `baseline`) |
| `PROXMOX_URL`, `PROXMOX_TOKEN_ID`, `PROXMOX_TOKEN_SECRET`, `PROXMOX_CA_FILE` | A connection defined in `.env`. You can instead connect from the browser |
| `LAB_BIND_ADDRESS`, `NGINX_PORT` | Where the web interface listens. Keep `127.0.0.1` unless an authenticated private ingress has been reviewed |
| `LABOPS_SETUP_ALLOWED_ORIGINS`, `LABOPS_PUBLIC_ORIGIN`, `LABOPS_SECURE_COOKIES` | Extra origins for first-run setup (the loopback address of `NGINX_PORT` is always allowed, so changing the port needs nothing else), and secure cookies for HTTPS |
| `LABOPS_CONSOLE_ENABLED`, `LABOPS_CONSOLE_TTL_MS` | Remote consoles, off until reviewed, with a short session lifetime |
| `LABOPS_GUEST_JOBS_ENABLED`, `LABOPS_GUEST_JOB_VM_IDS` | Guest jobs, on by default (unset means on; `false` disables them), with their own machine allowlist |
| `LABOPS_AGENT_ARTIFACT_URL` / `_SHA256`, `LABOPS_ENDPOINT_ARTIFACT_URL` / `_SHA256`, `LABOPS_BROWSER_ARTIFACT_URL` / `_SHA256` | The installers offered under **Install software**, each a URL plus a SHA-256 |
| `LABOPS_UPDATE_CHANNEL` | `stable` or `beta` |
| `LABOPS_WORLD_DOMAIN` | Optional. Sets the domain used for Populate Fusion's made-up company |
| `LABOPS_SIM_TARGET_VMID` / `_HOST` / `_IP` | Optional. The default simulation target: its Proxmox VM ID, its Windows host name and the address your firewall sees for it. You can also pick the target in **Simulations**; a choice saved there wins. With none set, nothing runs on a VM until you pick one |
| `LABOPS_API_IMAGE` | Optional. Run a published image (`ghcr.io/jclark2496/labops:<version>`) instead of building from the checkout. The updater sets it when it upgrades or rolls back |
| `LABOPS_API_DNS` | Optional, with `compose.dns.yml` added to `COMPOSE_FILE`: the DNS server the API uses, when your Proxmox name only resolves through a specific resolver |

Files under `config/`:

| File | Purpose |
| --- | --- |
| `console-credentials.example.json` | Example remote-console map (protocol, host, port, user) per VM ID. Copy only the VMs you need into `config/console-credentials.json`, which `make init-config` creates empty |
| `lab-resources-provider.example.json` | Example for the optional Lab services provider |
| `guest-credentials.json` | Created empty and private for guest jobs. Never commit it |

Example `.env` values for a first real connection:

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
```

Details for each setting are in [Real-mode install and configuration](#real-mode-install-and-configuration) below.

## Upgrade and rollback

**In the app.** **System → Software updates** checks GitHub Releases daily and on demand, shows a "vX available" badge with release notes, and has a **Stable / Beta** channel toggle. **What's new** shows each version's highlights from [CHANGELOG.md](../CHANGELOG.md) before you upgrade, and once after. Upgrade and Roll back go through the small `labops-updater` helper that runs in every install (existing installs pick it up on their next `docker compose up -d`):

- **Upgrade** tags the running image as last-good, pulls the new image, recreates the API and checks `/health`. If the new version is unhealthy, it **rolls back automatically**. The web UI ships inside the image, so the UI and API always change together.
- **Roll back** restores the previous image. It is available after the first upgrade.
- The chosen image is recorded as `LABOPS_API_IMAGE` in `.env`, so a later `docker compose up -d` keeps it.
- The LabOps API itself never holds the Docker socket. Only the helper does, with no network, read-only project files except `.env`, and almost no capabilities. See [ops/updater/README.md](../ops/updater/README.md).

![System: Software updates with the installed version, the Stable channel, Check for updates and Roll back](screenshots/system-updates.png)

**By hand.** Settings and data live in Docker volumes and are kept.

```bash
git pull                                   # newer compose files and installer
python3 scripts/install.py                 # rebuilds and restarts with your saved settings
# or run a published image:
#   set LABOPS_API_IMAGE=ghcr.io/jclark2496/labops:<version> in .env, then: docker compose up -d
```

To roll back by hand, set `LABOPS_API_IMAGE` to the earlier version tag and run `docker compose up -d --no-deps api`.

## Try it without Proxmox: preview mode

```bash
make init-config
make preview
# open http://127.0.0.1:18180
```

The preview runs the same synthetic demo with changes enabled and **throwaway state** under the git-ignored `data/preview`, so you can try every flow without touching your own `.env`. Demo startup deletes all Proxmox connection variables before the API loads, so it cannot reach a real host. The screenshots in this README were taken from it.

Every page has something to show in the preview:

- **Sophos Fusion** shows a synthetic tenant, *Preview tenant (synthetic)*. It can't be disconnected or replaced, and it has no installers or enrolled devices.
- **Simulations** lists the synthetic machines as targets. Runs, chains and Populate Fusion complete locally: events are built and checked, then discarded. Nothing leaves the machine.
- **Manage guest** on each machine shows the Windows setup steps with a documentation-range address (192.0.2.x). Checks explain that the preview has no live guest to reach.
- The machine **console** needs a real guest and Guacamole, so it is not available in the preview.

To start over (a new administrator, default settings, no simulated history), run `make preview-reset`, then `make preview`. It removes only the preview state directory.

For a loopback-only demo that uses your `.env`, run `make demo` (open `http://127.0.0.1:18080`). Demo changes affect only the in-memory synthetic inventory and disappear when the process exits. To allow them, run `LABOPS_MUTATIONS_ENABLED=true make demo`.

## First-run setup details

On first open, LabOps presents a one-time administrator form with username, password, and confirmation. On a real-mode install with no Proxmox connection, the first owner sign-in continues to optional steps that connect Proxmox and then Sophos Fusion from the browser, each with **Skip and add later**; see [docs/INTERFACE_GUIDE.md](INTERFACE_GUIDE.md). In demo mode it states that the inventory is synthetic and that no Proxmox host is connected. LabOps creates no default browser password and does not persist a plaintext password. After setup, the same page becomes the normal sign-in screen. `make setup-admin` remains a local hidden-input recovery option if browser setup is disabled or unavailable.

Browser setup is enabled only for the loopback address of `NGINX_PORT` and the exact origins in `LABOPS_SETUP_ALLOWED_ORIGINS`, requires the nginx private-frontend marker plus a short-lived HttpOnly setup cookie and CSRF value, and disappears permanently after the first account is created. Keep the published port on `127.0.0.1`; the API does not infer client locality from its reverse-proxy socket or from forwarded client-address headers. The generated setup token remains server-side and is used only by the recovery command. The browser receives an HttpOnly, SameSite session cookie; the generated platform API key remains server-to-server authentication and is not a browser login. The private `.env` is mode `0600` and ignored by Git.

## Real-mode install and configuration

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
[docs/TRUSTED_LAN_HTTPS.md](TRUSTED_LAN_HTTPS.md). The container uses
Caddy's supported `skip_install_trust` global option and never enrolls a root
certificate into the host trust store.

`make init-config` also creates a mode-`0600` empty `config/console-credentials.json` and a private Guacamole broker bootstrap. Copy only the required VM entries from `config/console-credentials.example.json`, keep console mode disabled until that map is reviewed, and never commit either generated file. The bundled Compose topology keeps the database and broker networks internal and does not publish Guacamole or guacd. guacd has one additional outbound-only network, used to reach lab instances for console sessions.

It also creates a mode-`0600` empty `config/guest-credentials.json`. The file is mounted into the API read-only. Guest jobs are on by default after install (`LABOPS_GUEST_JOBS_ENABLED` unset or `true`); set it to `false` to turn them off. You still choose which machines they may run on (`LABOPS_GUEST_JOB_VM_IDS`, or pick a VM in the UI). See [docs/LAB_BENCH_KEEP_AWAKE_JOB.md](LAB_BENCH_KEEP_AWAKE_JOB.md).

For a connection made in the browser, guest setup is part of management and needs nothing in `.env`: the Guest setup tab of an instance walks through the sign-in, the guest's WinRM certificate and a connection check. See [docs/INTERFACE_GUIDE.md](INTERFACE_GUIDE.md#guest-setup).

Image creation uses only ISOs already visible on the selected allowlisted node/storage. The `linux-standard` preset retains the generic single-ISO SCSI path. The `windows-virtio` preset requires a distinct second driver ISO and adds q35, host CPU, UEFI with pre-enrolled keys, TPM 2.0, and VirtIO SCSI. The preset appears in the exact confirmation phrase. LabOps does not upload or download images.

Guest preparation remains an operator-run package, not an API route. Start with `make guest-workflow-help` and read `proxmox/ansible/README.md`. Windows WinRM HTTPS bootstrap runs inside the disposable guest; the local runner then dispatches one explicitly limited Ansible host only after `--execute` and an exact per-host acknowledgement. Windows preparation and destructive Sysprep generalization are separate workflows. The runner suppresses Ansible output and stores only mode-`0600` structured lifecycle records under ignored `.labops/`; credentials must come from private inventory, Ansible Vault, or another reviewed provider, never command-line password arguments. Linux preparation is packaged as a bounded clean-product counterpart, but no source-backed Linux generalization workflow was found, so none is claimed. These guest workflows have static and mocked-runner coverage only and are **not real-guest validated**. After separately verifying guest shutdown/generalization, use the UI's exact `FINALIZE TEMPLATE <id>` confirmation. Finalization only converts the stopped QEMU VM and does not prove guest preparation succeeded.

`LABOPS_HEALTH_ENDPOINTS` is an optional semicolon-separated list of `safe-name=https://fixed/path` checks (maximum 12). Checks are authenticated as a LabOps UI route, use GET with verified TLS and bounded timeouts, discard response bodies, and return only name/state/status/latency. They are not a URL proxy and do not use a Docker socket. With no configured checks the aggregate state is honestly `unknown`; failed checks are `error` and mixed results are `degraded`. Use `LABOPS_HEALTH_CA_FILE` for a private CA in direct-process deployments.

Lab Resources restores the original two attack-target cards without restoring the original Docker-socket control path. With no registration, both cards report `unconfigured` and every action is disabled. To bind the included independently run provider, set `LABOPS_LAB_RESOURCES` to an explicit semicolon-separated subset such as `dvwa=https://dvwa.lab.example/;juice-shop=https://juice.lab.example/`, set one HTTPS origin in `LABOPS_LAB_RESOURCE_PROVIDER_URL`, provide a server-side token of at least 32 characters in `LABOPS_LAB_RESOURCE_PROVIDER_TOKEN`, and install private CA trust with `LABOPS_LAB_RESOURCE_CA_FILE` when needed. Then separately set `LABOPS_LAB_RESOURCE_ACTIONS_ENABLED=true` to permit owner-session actions.

The provider contract is narrow: `GET /v1/resources/{dvwa|juice-shop}` returns exactly the matching `id` and a state of `running`, `stopped`, `starting`, or `stopping`; `POST /v1/resources/{id}/actions/{start|stop}` performs only that fixed operation and returns the same status shape. LabOps sends a bearer header server-side, accepts no browser-supplied provider ID, URL, image, or command, requires CSRF plus `START LAB RESOURCE <ID>` / `STOP LAB RESOURCE <ID>`, and preflights current state. The provider loads only full immutable IDs from an owner-private registry and revalidates fixed owner/resource labels on every operation. It cannot create, delete, pull, exec, register, or proxy arbitrary Docker operations. Run it as a separate operator service; never mount a Docker socket into LabOps API. Container creation/deployment remains external. Runtime requirements, privilege caveats, source anchors, and actual local-Docker execution evidence are recorded in [docs/LAB_RESOURCES_RESTORATION.md](LAB_RESOURCES_RESTORATION.md).

`make preflight` validates code and Compose configuration; it does not start anything. After reviewing the rendered Compose config, routes, certificate trust, token scope, and allowlists, start only with separate operator approval:

```bash
make up
```

No container, image, VM, or host is changed by `make validate` or `make preflight`.

## Least-privilege Proxmox token

The quickest path is **Set up Proxmox for me** in the connect step: sign in once as a Proxmox administrator and LabOps creates its own `LabOps` role, `labops@pve` user and token, then drops the password. That role is granted on `/` and includes everything in the table below (including the two Library media privileges, `Datastore.AllocateTemplate` and `Sys.AccessNetwork`) plus the guest agent privilege used to turn WinRM on in a guest (`VM.Monitor` on Proxmox 8, `VM.GuestAgent.Unrestricted` on Proxmox 9). It is meant for test labs. For a tighter setup, create the token by hand as described here.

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
| Library media: store installer ISOs and disk images | `Datastore.AllocateTemplate` on the allowlisted storage |
| Library media: let Proxmox download them from a URL | `Sys.AccessNetwork` on the node, or (on a Proxmox without it) `Sys.Audit` plus `Sys.Modify` on `/` |

Exact ACL paths vary by pool and storage layout. Validate with a non-production token against disposable resources before setting `LABOPS_MUTATIONS_ENABLED=true`. Do not grant console, host shell or network reconfiguration permissions to this service. Grant the two Library media privileges only if you want LabOps to download installer media and disk images into storage; without them the Library still lists what is already on storage and explains what to add. Grant guest-agent command execution only if you want LabOps to turn WinRM on inside guests for you. Grant deletion only when the separate deletion allowlist is configured and only on the dedicated disposable VM scope. Inventory uses only the read-only `agent/network-get-interfaces` endpoint for running, allowlisted QEMU VMs.
