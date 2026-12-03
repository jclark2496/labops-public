<div align="center">

# LabOps

**The lab manager for Proxmox.** Deploy machines from templates, build and manage images, and control Windows settings on each machine, all from one browser.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/jclark2496/labops-public?display_name=tag)](https://github.com/jclark2496/labops-public/releases)
[![Container image](https://img.shields.io/badge/ghcr.io-jclark2496%2Flabops-informational)](https://github.com/jclark2496/labops-public/pkgs/container/labops)

</div>

![The LabOps Lab overview: the Proxmox host's CPU and memory, and every instance with Connect, Start, Shut down and Manage buttons](docs/screenshots/lab-overview.png)

LabOps sits in front of a Proxmox server you already run. It shows your lab at a glance, deploys new machines from your templates, builds new images from installer ISOs, and manages each machine once it is running: power, snapshots, a remote desktop, local accounts, software, and the Windows settings that make a lab machine ready for its job. It does that without handing operators a hypervisor shell.

Nothing can change until an administrator turns management on. Every change then goes through an allowlist and an exact confirmation phrase, and it is recorded in an Activity log. See [Safety model](#safety-model).

LabOps also includes an optional set of harmless attack simulations and synthetic log data for security demos. That is one section of the product, not the whole of it. See [Simulations, Detect pack and Populate Fusion](#simulations-detect-pack-and-populate-fusion).

> All screenshots in this README come from the built-in synthetic preview (`make preview`), not from a real lab. The machines, names and numbers are made up.

## Contents

- [What you can do](#what-you-can-do)
  - [See the whole lab](#see-the-whole-lab)
  - [Deploy and provision](#deploy-and-provision)
  - [Build and manage images](#build-and-manage-images)
  - [Run each machine](#run-each-machine)
  - [Control Windows from LabOps](#control-windows-from-labops)
  - [People, roles and the Activity log](#people-roles-and-the-activity-log)
  - [Connect Proxmox](#connect-proxmox)
- [Quick start](#quick-start)
- [Requirements](#requirements)
- [Configuration](#configuration)
- [Upgrade and rollback](#upgrade-and-rollback)
- [Safety model](#safety-model)
- [Try it without Proxmox: preview mode](#try-it-without-proxmox-preview-mode)
- [Simulations, Detect pack and Populate Fusion](#simulations-detect-pack-and-populate-fusion)
- [Reference](#reference): [architecture](#architecture), [real-mode install](#real-mode-install-and-configuration), [Proxmox token](#least-privilege-proxmox-token), [security controls](#security-controls), [support matrix](#support-matrix), [validation](#validation), [versioning](#versioning-and-updates)
- [License](#license)

## What you can do

The interface has four places: **Lab** (your instances), **Library** (what you can deploy), **Activity** (every change and its outcome) and **System** (how this installation is connected and what it is allowed to do). Under 820 px wide the side rail becomes a bottom tab bar.

### See the whole lab

- The **Lab** page shows the Proxmox host's CPU and memory (the bar turns amber above 85%) and every instance in one list. It refreshes every 10 seconds.
- Each row shows the instance's address, CPU, memory and size, with **Connect**, **Start**, **Shut down** and **Manage** buttons.
- Search by name or ID, and filter to **Running** or **Stopped**.
- **Select for deletion** lets you pick stopped instances and delete them together. Deleting only works inside the VM ID range an administrator has set, and every target is checked first.
- **Lab services** (the DVWA and Juice Shop practice targets) have start and stop controls in the Library. They are unconfigured until you register them.
- Optional fixed HTTPS health checks roll up into one service-health status under System.

### Deploy and provision

![The Deploy an instance panel: a Windows template as the source, the instance name and VM ID, host, storage, CPU, memory and a full or linked copy](docs/screenshots/deploy.png)

- **Deploy** is always available. Pick a source, then choose the instance **name**, **VM ID** (the next free ID in your allowed range is suggested), **host**, **disk storage**, **CPU**, **memory**, and a **full copy** or a faster **linked copy**.
- The new instance is created **stopped**, remembers which template it came from, and the template is left unchanged.
- **Save defaults** gives a Proxmox template a name, a version and default sizing, so a deploy starts filled in. Saved templates show their version in the Library.
- **Reuse the template's guest sign-in** carries a saved Windows sign-in over to the copy.
- **Deploy instance** in the panel is the confirmation: the panel shows the source, name and VM ID before you press it, and LabOps sends the API the exact phrase that names the template, its version and the VM ID (`DEPLOY <name>@<version> TO <vmid>`). If the name matches an existing machine, the panel warns you but still lets you deploy.

### Build and manage images

![Build an image, step one of four: name, VM ID, a Windows or Linux preset, an installer ISO and a driver ISO](docs/screenshots/build-image.png)

Build a new template without leaving LabOps. The **Image builds** tab walks through four steps:

1. **Build an image.** Give it a name and a VM ID inside the template ID range (the next free one is suggested), choose a **Windows** preset (UEFI, TPM 2.0, VirtIO) or a **Linux** preset (standard SCSI), the installer ISO (driver and answer-file ISOs are left out of this list, and ISOs that match the preset come first), a VirtIO driver ISO for Windows, and the hardware and placement.
2. **Install the operating system** in the VM's remote console.
3. **Create a local user** in the guest, using the built-in Windows or Linux playbook.
4. **Make it a template.** Optionally run **Prepare with Sysprep** first: choose the changes up front, choose a **Base image** or a **Managed profile**, and the guest shuts down when it is done.

![Installer media: the ISO files and container templates already on the server's storage](docs/screenshots/installer-media.png)

**Installer media** lists the ISO files, container templates and disk images on your allowlisted storage. **Add media** has Proxmox download a file straight into that storage (Proxmox's `download-url`), and each download is a task in **Activity** with a clear error if it fails:

- **Built-in catalog.** Kali installer; Windows Server 2022, 2019 and 2016, Windows 11 Enterprise, Windows 11 LTSC 2024 and Windows 10 Enterprise 22H2 (Microsoft evaluation media); VirtIO drivers for Windows; and Ubuntu 24.04 and 26.04, server and desktop. LabOps works out the current file and its address when you choose it, over https only. Ubuntu and Kali are checked against their published SHA-256. Windows evaluation media asks you to accept Microsoft's evaluation terms and says when it expires (180 days for Server, 90 for client editions). Windows and VirtIO publish no checksum LabOps can read, so LabOps fingerprints the file once (trust on first use) and Proxmox checks later downloads of the same address against that SHA-256. VirtIO is pinned to its versioned archive address.
- **Your own address.** Any https address, with the SHA-256 you paste. LabOps won't download a custom file without one.
- **Disk images.** A `.qcow2`, `.raw` or `.vmdk` disk (Proxmox 8.4 or later) or an `.ova` appliance (Proxmox 8.3 or later) can be downloaded as import content. **Make a build VM** imports it with `import-from` into a new VM in the template ID range, with a Linux or Windows (UEFI, TPM) preset; an OVA uses the settings in its manifest. Then finish it as a template like any other build. LabOps checks the Proxmox version first and says what is needed when it is too old.

Uploading a file from your computer still happens in Proxmox (**Storage > ISO Images > Upload**). Without the two Library media privileges the Library still lists what is on storage and shows what to grant.

**Library entries** can be edited (name, version, notes, clone defaults) and removed; removing forgets the LabOps record and leaves the Proxmox template alone. **Save a VM as a new version** makes a full copy of a stopped VM, turns the copy into a template and adds it as the next version with a changelog; the entry lists its version history.

### Run each machine

![An instance's Overview tab: Shut down, Restart and Force stop, CPU and memory, configuration and access](docs/screenshots/instance.png)

Selecting an instance opens one panel with three tabs.

- **Overview:** **Shut down**, **Restart** and **Force stop**; CPU and memory use; where the instance was made from, its size and address; remote console and guest sign-in access; **Reset to baseline** (one configured snapshot); and **Delete**.
- **Snapshots:** list, take and roll back snapshots.
- **Manage:** Windows and software controls. See the next section.
- **Remote console.** **Connect** opens an RDP or VNC session in the browser through Guacamole. Each session uses a short-lived user scoped to one connection and is cleaned up when it expires. A per-instance option accepts a self-signed certificate.

![The Snapshots tab: a saved baseline and a form to take another](docs/screenshots/snapshots.png)

### Control Windows from LabOps

The **Manage** tab is where LabOps goes beyond Proxmox. It reaches into a running Windows machine and sets it up for its job.

![The Manage tab: Windows sign-in verified, software, Windows settings as switches, and Lower defences for attack testing](docs/screenshots/windows-settings.png)

**Connection.** Manage first shows whether Windows accepted the saved sign-in, with **Verify again** and **Connection details**.

- Windows machines are managed over **WinRM with HTTPS and a pinned certificate**. **Check connection** reads the certificate and shows its SHA-256 fingerprint so you can confirm it.
- **Turn it on for me** enables WinRM through the QEMU guest agent. A PowerShell fallback and an open-desktop button are also offered.
- A short guest-setup checklist shows five things: management on, running, address, Windows sign-in, and connection.
- **Linux machines** are managed over SSH with host-key pinning and a sudo-capable user. LabOps detects the operating system type.
- Windows sign-ins are **encrypted at rest** (AES-256-GCM), bound to one machine, and never sent back to the browser.

**Accounts.** List the guest's local accounts and create a user, disable a user or reset a password. Each action asks for its own typed phrase (`CREATE USER`, `DISABLE USER`, `RESET PASSWORD ON VM <id>`).

**Install software.** Install from a package or from a URL with a SHA-256 checksum.

| Item | What it does |
| --- | --- |
| Google Chrome | Built-in package |
| Install the security-test agent | Installs the agent you configured (checksum-checked). It keeps running after a restart |
| Install endpoint protection | Runs the endpoint installer you configured (checksum-checked) and leaves accounts alone |
| Install a custom browser | Installs the browser package you configured after a checksum check |

**Windows settings.** Each is a switch with a tooltip that says what it does. Choose the switches you want, then **Review changes** to see exactly what will be applied. Applying needs a typed phrase.

| Setting | What it does |
| --- | --- |
| Enable RDP | Turns on Remote Desktop and allows it through Windows Firewall |
| Set the demo wallpaper | Sets a plain LabOps wallpaper so lab machines are easy to recognise |
| Keep the screen awake | Stops the display sleeping or showing a screensaver during a demo |
| Always signed in for simulations | Keeps the lab user on the console so simulations can run any time. Turning it off restores the earlier sign-in settings |
| No automatic restarts while signed in | Stops Windows Update restarting while someone is signed in |
| Quiet browser first-run prompts | Hides Chrome and Edge welcome, default-browser, sign-in and sync prompts |
| Tidy desktop shortcuts | Moves desktop shortcuts into a dated folder under Public. Deletes nothing |

**Lower defences for attack testing.** For disposable lab machines only. These are high-impact, so they sit in their own section and are confirmed with a typed phrase.

| Setting | What it does |
| --- | --- |
| Disable Windows Firewall | Turns Windows Firewall off on every network profile |
| Disable Windows Defender | Turns off Defender real-time, download, behaviour and script scanning |
| Disable Windows Update | Stops Windows Update and keeps it disabled until you turn it back on |
| Disable LSASS protection | Turns off RunAsPPL on the sign-in process. A restart may be needed |
| Disable Credential Guard | Turns off isolation for sign-in secrets. A restart may be needed |
| Disable SMB signing | Stops requiring signed SMB traffic, which makes relay attacks possible |
| Disable UAC | Removes administrator approval prompts. A restart may be needed |
| Sign in automatically at startup | Saves the password in the registry so Windows signs in alone. Lab machines only |

Profiles named **Unmanaged** and **Managed** are labels only. An Activity label identifies the run.

![The Library Software tab: the built-in Google Chrome package and the custom installers](docs/screenshots/software.png)

### People, roles and the Activity log

- **People** (under System): **Owner** and **Operator** roles. Operators are assigned specific machines. Owners can add a user, reset a password, sign out a user's sessions and disable a user.
- Sessions use HttpOnly cookies with CSRF protection, and end after **30 minutes idle** or **8 hours** in total.
- **Activity** lists every confirmed change and its outcome, grouped into **needs you**, **in progress** and **finished**. A task that needs a manual check says what to verify.
- Every accepted change is a durable asynchronous task. If an outcome is ambiguous, it is marked `manual-reconciliation` and is never repeated automatically.

### Connect Proxmox

- **Set up Proxmox for me** asks once for a Proxmox administrator sign-in, creates a role named `LabOps`, the user `labops@pve` and an API token, then drops the password. It works with accounts that do not use two-factor sign-in.
- Prefer to do it yourself? The same step shows the manual `pveum` commands, with a scope picker and a **Fix permissions** action if access falls short.
- The Proxmox certificate is either verified against a certificate authority or confirmed by its SHA-256 fingerprint. There is no insecure toggle.
- **System** shows the Proxmox connection, storage pools, the ID ranges LabOps may use, the security-console connection, and software updates.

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

It builds and starts the stack (LabOps, Guacamole for remote consoles, PostgreSQL), then asks you, with input hidden, to create the first administrator. Nothing else is required: Proxmox, Sophos and everything else can be connected later from the app. If you stop at the administrator prompt, LabOps keeps running and `make setup-admin` finishes it. Use WSL on Windows. See [docs/TRUSTED_LAN_HTTPS.md](docs/TRUSTED_LAN_HTTPS.md).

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

More detail: [docs/INTERFACE_GUIDE.md](docs/INTERFACE_GUIDE.md).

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

`make init-config` writes a private `.env` (mode `0600`, ignored by Git) with generated secrets, plus private files under `config/`. Start from [`.env.example`](.env.example), which documents every setting. The ones you will touch most:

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
| `LABOPS_GUEST_JOBS_ENABLED`, `LABOPS_GUEST_JOB_VM_IDS` | Guest jobs, off by default, with their own machine allowlist |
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

**In the app.** **System → Software updates** checks GitHub Releases daily and on demand, shows a "vX available" badge with release notes, and has a **Stable / Beta** channel toggle. **What's new** shows each version's highlights from [CHANGELOG.md](CHANGELOG.md) before you upgrade, and once after. Upgrade and Roll back go through the small `labops-updater` helper that runs in every install (existing installs pick it up on their next `docker compose up -d`):

- **Upgrade** tags the running image as last-good, pulls the new image, recreates the API and checks `/health`. If the new version is unhealthy, it **rolls back automatically**. The web UI ships inside the image, so the UI and API always change together.
- **Roll back** restores the previous image. It is available after the first upgrade.
- The chosen image is recorded as `LABOPS_API_IMAGE` in `.env`, so a later `docker compose up -d` keeps it.
- The LabOps API itself never holds the Docker socket. Only the helper does, with no network, read-only project files except `.env`, and almost no capabilities. See [ops/updater/README.md](ops/updater/README.md).

![System: Software updates with the installed version, the Stable channel, Check for updates and Roll back](docs/screenshots/system-updates.png)

**By hand.** Settings and data live in Docker volumes and are kept.

```bash
git pull                                   # newer compose files and installer
python3 scripts/install.py                 # rebuilds and restarts with your saved settings
# or run a published image:
#   set LABOPS_API_IMAGE=ghcr.io/jclark2496/labops:<version> in .env, then: docker compose up -d
```

To roll back by hand, set `LABOPS_API_IMAGE` to the earlier version tag and run `docker compose up -d --no-deps api`.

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

## Simulations, Detect pack and Populate Fusion

LabOps includes an optional security-testing layer for a lab that already runs a security product. It is built from **test artifacts and fake data only**, and it is off unless an operator turns it on. Everything above works without it.

![The Simulations page: the Detect pack with twelve cards of detections, search and filter chips](docs/screenshots/detect-pack.png)

**Detect pack.** A PowerShell module (`detect-pack/`) deployed to a lab Windows machine. The Simulations page shows **12 cards**: an **Attack chains** card plus 11 categories, with search and filter chips. Open a card to choose individual detections, then run now or on a **daily**, **weekly** or **interval** schedule.

- **Attack chains**: the ordered multi-step stories below
- **AI apps / GenAI**: 31 popular AI apps
- **Malware and AMSI**, **Scripting / PowerShell**, **Credential access**, **Lateral movement and discovery**, **Ransomware behaviour**, **Web / URL**, **Data exfiltration / AI tools**
- **GenAI activity (logs)**: 47 log sources
- **Firewall logs**: 13 log sources
- **M365 and identity logs**: 9 log sources

The manifest holds 16 scenarios in 8 categories, plus a data-driven catalog of AI apps. Every scenario is a benign stand-in: the EICAR and AMSI test strings, inert LOLBin-style command lines whose payload is `Write-Host 'labops-test'`, and vendor test URLs. There is no real malware, no beacons and no persistence. A real run needs an explicit lab acknowledgement (`-TestLabAck`), dry-run previews are always available, and each scenario can only touch what its manifest allowlist names. See [detect-pack/README.md](detect-pack/README.md).

![The attack chains drawer with the ransomware intrusion opened to show its eleven steps](docs/screenshots/attack-chains.png)

**Attack chains.** Ordered stories built from the same scenarios and defined as data:

- `ai-data-exfil`: data leaving through AI tools (6 steps).
- `ransomware-intrusion`: from a blocked web page to encrypting a canary folder (11 steps).

The server runs one guest job per endpoint step, with bounded delays between steps.

**No lab is assumed.** You can browse every card before anything is connected; only sending needs a Sophos Fusion connection (**System → Sophos Fusion**). Runs go to the machines you pick from your running VMs. Under **Options**, **Default target** sets the VM that pilot runs and **Clean up** use; there is none until you choose one (or set `LABOPS_SIM_TARGET_VMID`).

![A ransomware intrusion chain running, with five steps done, step six in progress and a progress bar](docs/screenshots/chain-progress.png)

A **Progress** view shows each step as done, running or pending, with elapsed time. It survives a page reload, and a run the server lost track of is marked interrupted instead of spinning forever. A step is marked done only when the guest job finished.

![The firewall logs category open in a drawer with its log sources selected and a Populate Fusion button](docs/screenshots/populate-fusion.png)

**Populate Fusion.** Sends synthetic logs for a made-up company (a world file with **3 sites, 25 people and 21 devices**) through a saved HTTP Ingest connection:

- Firewall logs in Sophos SFOS, FortiGate CEF and Palo Alto formats
- Microsoft Entra sign-ins
- Microsoft 365 audit records

All records are fake and labelled `labops_simulation`. Variants include a port scan, a blocked command-and-control connection, impossible travel, MFA fatigue and a mass SharePoint download. The world uses the placeholder domain `contoso-labs.example`. Set `LABOPS_WORLD_DOMAIN` to make generated identities match your own tenant domain. A log step with no saved HTTP Ingest connection is reported as blocked, never faked. Populate Fusion runs in the background and the page shows its progress. Set `LABOPS_SIM_TARGET_IP` to the address your firewall sees for the default target so its made-up logs line up. See [docs/FUSION_POPULATE_UC1.md](docs/FUSION_POPULATE_UC1.md).

![The Populate Fusion menu](docs/screenshots/populate-menu.png)

The infrastructure side keeps its boundary. Detect pack runs go through fixed, allowlisted guest jobs, not a general command channel, and they stay behind `LABOPS_GUEST_JOBS_ENABLED` and the per-VM guest-job allowlist. The API has no arbitrary-command endpoint. Anything beyond the bundled scenarios and chains, such as offensive tooling, exploit payloads or vulnerable-target launchers, is not part of this repository.

## Reference

Detailed reference for operators and reviewers. Most people can stop above and start with the [Quick start](#quick-start).

### First-run setup details

On first open, LabOps presents a one-time administrator form with username, password, and confirmation. On a real-mode install with no Proxmox connection, the first owner sign-in continues to optional steps that connect Proxmox and then Sophos Fusion from the browser, each with **Skip and add later**; see [docs/INTERFACE_GUIDE.md](docs/INTERFACE_GUIDE.md). In demo mode it states that the inventory is synthetic and that no Proxmox host is connected. LabOps creates no default browser password and does not persist a plaintext password. After setup, the same page becomes the normal sign-in screen. `make setup-admin` remains a local hidden-input recovery option if browser setup is disabled or unavailable.

Browser setup is enabled only for the loopback address of `NGINX_PORT` and the exact origins in `LABOPS_SETUP_ALLOWED_ORIGINS`, requires the nginx private-frontend marker plus a short-lived HttpOnly setup cookie and CSRF value, and disappears permanently after the first account is created. Keep the published port on `127.0.0.1`; the API does not infer client locality from its reverse-proxy socket or from forwarded client-address headers. The generated setup token remains server-side and is used only by the recovery command. The browser receives an HttpOnly, SameSite session cookie; the generated platform API key remains server-to-server authentication and is not a browser login. The private `.env` is mode `0600` and ignored by Git.

### Architecture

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

### Real-mode install and configuration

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

### Least-privilege Proxmox token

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

### Security controls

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

### Support matrix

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

### Validation

```bash
make validate                              # Python suite (tests/run_tests.py) + Node tests + syntax checks
bash tests/install/ci-install.sh http-updater   # a real fresh install end to end (also: local, supplied, manual)
```

Every pull request runs the same checks in GitHub Actions ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)): the unit suites, Compose rendering for every overlay, a fresh install on each path (HTTP with the updater, local HTTPS including an installer re-run, your own certificate, the manual `make` path, and the manual path on a non-default web port) with **no Proxmox and no Sophos connected**, a browser pass over every page that skips each setup step, a real upgrade and rollback through the updater, `make preview` with its synthetic tenant and `make preview-reset`, and the bare-image hint. Tests listed in [`tests/QUARANTINE.txt`](tests/QUARANTINE.txt) are stale against current behaviour; they are skipped and counted in every run until they are rewritten. Browser tests save screenshots outside the repository unless `LABOPS_SCREENSHOT_DIR` is set.

The test suite starts the actual Node HTTP app on loopback in both demo and real modes. Real-mode tests create disposable local CAs and HTTPS fake-Proxmox and fake-Guacamole services outside the repository. When Docker Engine and the already-present benign `alpine:latest` image are available, the actual Lab Resources provider test creates only uniquely named, label-scoped fixture containers, exercises verified-HTTPS provider and full LabOps status/start/stop plus ownership denial, and removes only those fixtures without pulling images or deleting volumes. The wider suite exercises QEMU-only filtering, authorization forwarding, read-only guest-interface discovery and address filtering, absent-agent clearing, cloning and autonomous follow-up, power, snapshots, baseline reset, Linux and Windows image presets (including second-media/resource rejection), actual task-log retrieval and sanitization, fixed HTTPS service checks and unknown/error states, image finalization, scoped console creation, TTL cleanup, simulated process crashes/restarts, corrupt-state fail-closed behavior, non-repeated ambiguous clone follow-up, owner-only console reconciliation, preservation of arbitrary broker resources, and secret-free state/errors/logs. All endpoints are isolated to loopback; the suite never contacts a real Proxmox/Guacamole host and does not retain certificates or credentials.

Before any handoff, also run the repository denylist scan supplied by the reviewer and Gitleaks against both the working tree and Git history.

### Versioning and updates

LabOps follows [semantic versioning](https://semver.org). The running version is stored in the
[`VERSION`](VERSION) file, baked into the container image at build time, shown in **System ->
Software updates**, and returned by `GET /api/version`:

```json
{ "name": "LabOps", "version": "0.9.0", "packVersion": "0.6.1",
  "channel": "stable", "image": "ghcr.io/jclark2496/labops", "repo": "jclark2496/labops-public" }
```

#### Releases (maintainers)

Pushing a `v*.*.*` tag triggers `.github/workflows/release.yml`, which builds a multi-arch image
(`linux/amd64,linux/arm64`), pushes it to `ghcr.io/jclark2496/labops:<version>` (and `:latest` for a
non-prerelease), and creates a GitHub Release whose notes are that version's section of [CHANGELOG.md](CHANGELOG.md), plus the Detect pack bundle. Pushing
to `main` publishes a `:beta` image for the beta channel. The workflow uses only the built-in
`GITHUB_TOKEN`.

Cut a release by bumping `VERSION`, adding its `## <version>` section to `CHANGELOG.md` (the release fails without one), committing, then:

```bash
git tag v0.9.0 && git push origin v0.9.0   # tag must match the VERSION file
```

### Run a Fusion validation from the terminal

An owner can approve one fixed validation job per connected Sophos tenant. It uses two batches totaling four Microsoft 365 and three security source records. The job runs on LabOps after the command exits and does not require a saved simulation plan.

From a client with Python 3.9 or later, use the installation's HTTPS origin and a server certificate trusted by the client's Python installation. Replace the example tenant ID and HTTP Ingest integration number with the destination you intend to approve. LabOps must already have that destination connected.

```bash
python3 scripts/fusion-validation.py start --origin https://labops.example.lan --tenant-id YOUR_TENANT_ID --integration-id 9
python3 scripts/fusion-validation.py status --origin https://labops.example.lan
```

Each invocation prompts for the LabOps owner username and password with input hidden. For unattended use, inject `LABOPS_OWNER_USERNAME` and `LABOPS_OWNER_PASSWORD` into the process environment through your secret manager. LabOps allows one active session per username. Either command replaces that owner's previous session, including a browser session. An approved job continues across sign-ins.

`start` checks the selected tenant and integration before requesting the job. Both commands print the job as JSON. `{"job": null}` means the connected tenant has no recorded job. If the start response is interrupted, run `status` to see whether LabOps recorded the approval.


### Documentation

- [docs/INTERFACE_GUIDE.md](docs/INTERFACE_GUIDE.md): the interface, first-run setup and guest setup
- [docs/OPERATOR_MANAGEMENT.md](docs/OPERATOR_MANAGEMENT.md): management workflows
- [docs/LIBRARY_WORKFLOW.md](docs/LIBRARY_WORKFLOW.md): the Library: templates, versions, media and disk images
- [docs/TRUSTED_LAN_HTTPS.md](docs/TRUSTED_LAN_HTTPS.md): the Caddy LAN HTTPS overlay and certificate trust
- [docs/LAB_BENCH_KEEP_AWAKE_JOB.md](docs/LAB_BENCH_KEEP_AWAKE_JOB.md): the fixed guest job
- [docs/LAB_RESOURCES_RESTORATION.md](docs/LAB_RESOURCES_RESTORATION.md): Lab services
- [docs/FUSION_POPULATE_UC1.md](docs/FUSION_POPULATE_UC1.md): Populate Fusion
- [docs/FEATURE_PARITY.md](docs/FEATURE_PARITY.md): the source-audited feature record
- [detect-pack/README.md](detect-pack/README.md): the Detect pack
- [ops/updater/README.md](ops/updater/README.md): the updater sidecar
- [PRODUCT.md](PRODUCT.md) and [DEPLOY-PILOT.md](DEPLOY-PILOT.md)

## License

LabOps is released under the [MIT License](LICENSE). Copyright (c) 2026 Jason Clark.
