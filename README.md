<h1 id="labops">
  <picture>
    <source media="(max-width: 650px) and (prefers-color-scheme: dark)" srcset="docs/readme/cover-mobile-dark.jpg">
    <source media="(max-width: 650px)" srcset="docs/readme/cover-mobile-light.jpg">
    <source media="(prefers-color-scheme: dark)" srcset="docs/readme/cover-dark.jpg">
    <img src="docs/readme/cover-light.jpg" alt="LabOps: the lab manager for Proxmox, beside the Lab overview with the host's CPU and memory and every instance with Connect, Start, Shut down and Manage buttons">
  </picture>
</h1>

**LabOps is the lab manager for Proxmox.** Deploy machines from templates, build and manage images, and control Windows settings on each machine, all from one browser.

LabOps sits in front of a Proxmox server you already run. It shows your lab at a glance, deploys new machines from your templates, builds new images from installer ISOs, and manages each machine once it is running: power, snapshots, a remote desktop, local accounts, software, and the Windows settings that make a lab machine ready for its job. It does that without handing operators a hypervisor shell. Nothing can change until an administrator turns management on.

LabOps also includes an optional set of harmless attack simulations and synthetic log data for security demos. That is one section of the product, not the whole of it.

| Stage | Runs on | Tested | License |
| --- | --- | --- | --- |
| Demo, v1.3.1 | Proxmox VE, Docker Compose, Node.js | Every pull request: unit suites, fresh installs with nothing connected, a real upgrade and rollback | MIT |

**[Try the preview](#quickstart)** · [Install, configure and upgrade](docs/install.md) · [Build note on forkthis](https://forkthis.ai/labops/)

<a id="what-you-can-do"></a>

## What it can do

The interface has four places: **Lab** (your instances), **Library** (what you can deploy), **Activity** (every change and its outcome) and **System** (how this installation is connected and what it is allowed to do). The [full feature tour](docs/features.md) has every option.

- **See the whole lab.** The Lab page shows the Proxmox host's CPU and memory and every instance in one list, refreshed every 10 seconds. Search, filter to Running or Stopped, and Connect, Start, Shut down or Manage from the row. Select stopped instances and delete them together, inside the VM ID range an administrator has set.
- **Deploy from a template.** Choose the name, VM ID (the next free one is suggested), host, disk storage, CPU, memory, and a full or a faster linked copy. The new instance is created stopped and the template is left unchanged. Save defaults on a template so a deploy starts filled in.
- **Build and manage images.** Four steps: create a build VM from a Windows (UEFI, TPM 2.0, VirtIO) or Linux preset and an installer ISO, install the operating system in the console, create a local user, then make it a template, with Sysprep first if you want it. **Installer media** lists what is on storage and can have Proxmox download Windows evaluation media, Ubuntu, Kali, VirtIO drivers or your own checksum-checked file.
- **Run each machine.** Shut down, restart or force stop; take, list and roll back snapshots; reset to a baseline; and open an RDP or VNC session in the browser through Guacamole.
- **Control Windows from LabOps.** Over WinRM with HTTPS and a pinned certificate (LabOps can turn WinRM on through the QEMU guest agent), switch Windows settings per machine: enable RDP, set the demo wallpaper, keep the screen awake, stay signed in for simulations and more. A separate section lowers defences for attack testing on disposable machines. Install software from a package or a checksum-checked URL, and manage local accounts. Linux machines use SSH with a pinned host key.
- **People and Activity.** Owner and Operator roles, with operators assigned specific machines. Activity lists every confirmed change and its outcome.
- **Connect Proxmox from the app.** **Set up Proxmox for me** creates a `LabOps` role, a `labops@pve` user and an API token, then drops the administrator password. The manual `pveum` commands are shown too.
- **Upgrade from the page.** System checks for releases on a Stable or Beta channel, upgrades, and rolls back on its own if the new version fails its health check.

<a id="simulations-detect-pack-and-populate-fusion"></a>

**Optional: simulations and demo data.** The Detect pack runs harmless stand-ins (test strings, inert command lines, vendor test URLs) on a lab Windows machine: twelve cards, including two attack chains (data leaving through AI tools, 6 steps; a ransomware intrusion, 11 steps), on demand or on a schedule. Simulations opens on **Demo data**, where **Light up Fusion** fills a Fusion tenant with log data for your licensed products in one click (or on a schedule), and **Live attacks** runs the chains or single techniques on a lab VM. Populate Fusion sends made-up firewall, Entra sign-in and Microsoft 365 audit logs for a fictional company through a saved HTTP Ingest connection. Details are in the [feature tour](docs/features.md#simulations-detect-pack-and-populate-fusion).

## See it

All screenshots come from the built-in synthetic preview (`make preview`), not from a real lab. The machines, names and numbers are made up.

![The Deploy an instance panel: a Windows template as the source, the instance name and VM ID, host, storage, CPU, memory and a full or linked copy](docs/screenshots/deploy.png)

![Build an image, step one of four: name, VM ID, a Windows or Linux preset, an installer ISO and a driver ISO](docs/screenshots/build-image.png)

![The Manage tab: Windows sign-in verified, software, Windows settings as switches, and Lower defences for attack testing](docs/screenshots/windows-settings.png)

<a id="quick-start"></a>
<a id="try-it-without-proxmox-preview-mode"></a>

## Quickstart

### Try it without Proxmox

```bash
git clone https://github.com/jclark2496/labops-public.git && cd labops-public
make preview
# open http://127.0.0.1:18180
```

The preview runs the whole interface on synthetic machines with throwaway local state, and cannot reach a real host. It needs Node.js 20+ and `openssl`, and nothing else. `make preview-reset` starts it over.

### Install it (Docker Compose)

```bash
git clone https://github.com/jclark2496/labops-public.git && cd labops-public
python3 scripts/doctor.py          # optional: checks prerequisites and prints the fix for anything missing
python3 scripts/install.py         # also starts the updater, so System can upgrade and roll back
```

The installer asks how people will connect (HTTPS with a generated certificate, your own certificate, or HTTP on a trusted network), builds and starts the stack, then asks you to create the first administrator with input hidden. Proxmox and everything else can be connected later from the app. Then turn **management** on from System with your password and the typed phrase `ENABLE MANAGEMENT`, and choose the VM ID range LabOps may create in.

<a id="requirements"></a>
<a id="configuration"></a>
<a id="upgrade-and-rollback"></a>

You need a Proxmox VE server with API access (QEMU virtual machines), Docker with Compose v2, Python 3.9+, and `git`, `openssl` and `make`. Use WSL on Windows. The [install guide](docs/install.md) covers requirements, the manual `make` path, first run, every `.env` setting, upgrade and rollback, and a least-privilege Proxmox token.

### Passkeys and easy sign-in

Optional, and the password always keeps working. Sign in with a **passkey** (Touch ID, Windows Hello, a phone or a security key) once LabOps has a stable HTTPS name, such as your own domain or your Tailscale name (`machine.tailnet.ts.net`). Tick **Remember this device for 30 days** to stay signed in, and see or sign out your devices from the account menu. When LabOps runs behind `tailscale serve`, an owner can also switch on **Tailscale auto-login** for named tailnet users. It is off by default and trusts the Tailscale header only from the local proxy. Setup for a domain or `tailscale serve`, and the security notes, are in [Passkeys and easy sign-in](docs/install.md#passkeys-and-easy-sign-in).

## How it’s built

```text
browser ──same-origin──> nginx ──private network──> Node API ──verified TLS──> Proxmox API
      └──────────────────────> Guacamole ──> guacd ──> allowlisted guest console
                                      └────> PostgreSQL (isolated network)
```

<a id="safety-model"></a>
<a id="architecture"></a>

- **The console.** Static HTML, CSS and JavaScript served by nginx, which also proxies `/api`. The UI ships inside the API image, so the two always change together.
- **The API.** Dependency-free Node code that owns sign-in, allowlists, confirmation checks and task state. Every accepted change is a durable task in a private state file; an ambiguous outcome is marked for manual reconciliation and never repeated.
- **Proxmox connection.** A limited token over HTTPS, with the certificate verified or confirmed by its SHA-256 fingerprint before the token is sent. Nodes, storage, bridges, VM IDs and template IDs are allowlisted, and deletion has its own narrower range.
- **Guest management.** WinRM over HTTPS for Windows and SSH for Linux, with pinned certificates or host keys. Windows sign-ins are encrypted at rest and never sent back to the browser. The only guest-agent command is the fixed script that turns WinRM on.
- **Remote desktop.** Guacamole, with a short-lived user scoped to one connection for each session.
- **Detect pack.** A PowerShell module in [`detect-pack/`](detect-pack/README.md): one manifest, one file per scenario, chains written as data, run through allowlisted guest jobs.
- **Updater.** A small sidecar is the only part with the Docker socket. It tags the running image as last-good, pulls the new one and rolls back if `/health` fails. See [ops/updater/README.md](ops/updater/README.md).

The [reference](docs/reference.md) has the full architecture, the safety model, the support matrix, validation and the release process.

## One design decision

**Nothing changes until you confirm it exactly.** A lab manager that can delete machines and switch off Windows protections should not be quick on the trigger. Management is off until an administrator turns it on. Each change then needs an exact phrase at the API, such as `DEPLOY <name>@<version> TO <vmid>`, and stays inside allowlisted machines and a VM ID range. A simulation step is only marked done when the guest job finished, and a log step with no saved HTTP Ingest connection is reported as blocked, never faked.

## Known limits

From the [support matrix](docs/reference.md#support-matrix):

- **QEMU virtual machines only.** LXC containers are not managed.
- **One Proxmox API address per installation, and one API replica.** Local state is single-writer.
- **No VM migration, no arbitrary commands, no arbitrary URL downloads.**
- **Guest preparation workflows are operator-run** and have static and mocked-runner coverage only; they are not validated against a real guest. Linux generalization is not supported.

## Credits and license

[MIT License](LICENSE). Copyright (c) 2026 Jason Clark. Remote consoles use [Apache Guacamole](https://guacamole.apache.org/).

---

<p><img src="docs/readme/fork.svg" width="18" height="18" alt=""> <b>Part of <a href="https://forkthis.ai/">forkthis</a></b> · projects and proofs of concept · <a href="https://forkthis.ai/labops/">LabOps’s build note</a></p>
