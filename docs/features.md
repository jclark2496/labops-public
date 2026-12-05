# LabOps features

The full tour of what LabOps does. The [README](../README.md) has the short version.

> All screenshots here come from the built-in synthetic preview (`make preview`), not from a real lab. The machines, names and numbers are made up.

The interface has four places: **Lab** (your instances), **Library** (what you can deploy), **Activity** (every change and its outcome) and **System** (how this installation is connected and what it is allowed to do). Under 820 px wide the side rail becomes a bottom tab bar.

## See the whole lab

- The **Lab** page shows the Proxmox host's CPU and memory (the bar turns amber above 85%) and every instance in one list. It refreshes every 10 seconds.
- Each row shows the instance's address, CPU, memory and size, with **Connect**, **Start**, **Shut down** and **Manage** buttons.
- Search by name or ID, and filter to **Running** or **Stopped**.
- **Delete an instance** from that machine's own page: the **Danger zone** at the bottom of its Overview and Manage tabs. There is no bulk selection on the Lab overview. Deleting only works inside the VM ID range an administrator has set, and every target is checked first.
- **Lab services** (the DVWA and Juice Shop practice targets) have start and stop controls in the Library. They are unconfigured until you register them.
- Optional fixed HTTPS health checks roll up into one service-health status under System.

## Deploy and provision

![The Deploy an instance panel: a Windows template as the source, the instance name and VM ID, host, storage, CPU, memory and a full or linked copy](screenshots/deploy.png)

- **Deploy** is always available. Pick a source, then choose the instance **name**, **VM ID** (the next free ID in your allowed range is suggested), **host**, **disk storage**, **CPU**, **memory**, and a **full copy** or a faster **linked copy**.
- The new instance is created **stopped**, remembers which template it came from, and the template is left unchanged.
- **Save defaults** gives a Proxmox template a name, a version and default sizing, so a deploy starts filled in. Saved templates show their version in the Library.
- **Reuse the template's guest sign-in** carries a saved Windows sign-in over to the copy.
- **Deploy instance** in the panel is the confirmation: the panel shows the source, name and VM ID before you press it, and LabOps sends the API the exact phrase that names the template, its version and the VM ID (`DEPLOY <name>@<version> TO <vmid>`). If the name matches an existing machine, the panel warns you but still lets you deploy.

## Build and manage images

![Build an image, step one of four: name, VM ID, a Windows or Linux preset, an installer ISO and a driver ISO](screenshots/build-image.png)

Build a new template without leaving LabOps. The **Image builds** tab walks through four steps:

1. **Build an image.** Give it a name and a VM ID inside the template ID range (the next free one is suggested), choose a **Windows** preset (UEFI, TPM 2.0, VirtIO) or a **Linux** preset (standard SCSI), the installer ISO (driver and answer-file ISOs are left out of this list, and ISOs that match the preset come first), a VirtIO driver ISO for Windows, and the hardware and placement.
2. **Install the operating system** in the VM's remote console.
3. **Create a local user** in the guest, using the built-in Windows or Linux playbook.
4. **Make it a template.** Optionally run **Prepare with Sysprep** first: choose the changes up front, choose a **Base image** or a **Managed profile**, and the guest shuts down when it is done.

![Installer media: the ISO files and container templates already on the server's storage](screenshots/installer-media.png)

**Installer media** lists the ISO files, container templates and disk images on your allowlisted storage. **Add media** has Proxmox download a file straight into that storage (Proxmox's `download-url`), and each download is a task in **Activity** with a clear error if it fails:

- **Built-in catalog.** Kali installer; Windows Server 2022, 2019 and 2016, Windows 11 Enterprise, Windows 11 LTSC 2024 and Windows 10 Enterprise 22H2 (Microsoft evaluation media); VirtIO drivers for Windows; and Ubuntu 24.04 and 26.04, server and desktop. LabOps works out the current file and its address when you choose it, over https only. Ubuntu and Kali are checked against their published SHA-256. Windows evaluation media asks you to accept Microsoft's evaluation terms and says when it expires (180 days for Server, 90 for client editions). Windows and VirtIO publish no checksum LabOps can read, so LabOps fingerprints the file once (trust on first use) and Proxmox checks later downloads of the same address against that SHA-256. VirtIO is pinned to its versioned archive address.
- **Your own address.** Any https address, with the SHA-256 you paste. LabOps won't download a custom file without one.
- **Disk images.** A `.qcow2`, `.raw` or `.vmdk` disk (Proxmox 8.4 or later) or an `.ova` appliance (Proxmox 8.3 or later) can be downloaded as import content. **Make a build VM** imports it with `import-from` into a new VM in the template ID range, with a Linux or Windows (UEFI, TPM) preset; an OVA uses the settings in its manifest. Then finish it as a template like any other build. LabOps checks the Proxmox version first and says what is needed when it is too old.

Uploading a file from your computer still happens in Proxmox (**Storage > ISO Images > Upload**). Without the two Library media privileges the Library still lists what is on storage and shows what to grant.

**Library entries** can be edited (name, version, notes, clone defaults) and removed; removing forgets the LabOps record and leaves the Proxmox template alone. **Save a VM as a new version** makes a full copy of a stopped VM, turns the copy into a template and adds it as the next version with a changelog; the entry lists its version history.

## Run each machine

![An instance's Overview tab: Shut down, Restart and Force stop, CPU and memory, configuration and access](screenshots/instance.png)

Selecting an instance opens one panel with three tabs.

- **Overview:** **Shut down**, **Restart** and **Force stop**; CPU and memory use; where the instance was made from, its size and address; remote console and guest sign-in access; **Reset to baseline** (one configured snapshot); and **Delete**.
- **Snapshots:** list, take and roll back snapshots.
- **Manage:** Windows and software controls. See the next section.
- **Remote console.** **Connect** opens an RDP or VNC session in the browser through Guacamole. Each session uses a short-lived user scoped to one connection and is cleaned up when it expires. A per-instance option accepts a self-signed certificate.

![The Snapshots tab: a saved baseline and a form to take another](screenshots/snapshots.png)

## Control Windows from LabOps

The **Manage** tab is where LabOps goes beyond Proxmox. It reaches into a running Windows machine and sets it up for its job.

![The Manage tab: Windows sign-in verified, software, Windows settings as switches, and Lower defences for attack testing](screenshots/windows-settings.png)

**Connection.** Manage first shows whether Windows accepted the saved sign-in, with **Verify again** and **Connection details**.

- Windows machines are managed over **WinRM with HTTPS and a pinned certificate**. **Check connection** reads the certificate and shows its SHA-256 fingerprint so you can confirm it.
- **Turn it on for me** enables WinRM through the QEMU guest agent. A PowerShell fallback and an open-desktop button are also offered.
- A short guest-setup checklist shows five things: management on, running, address, Windows sign-in, and connection.
- **Linux machines** are managed over SSH with host-key pinning and a sudo-capable user. LabOps detects the operating system type.
- Windows sign-ins are **encrypted at rest** (AES-256-GCM), bound to one machine, and never sent back to the browser.

**Accounts.** List the guest's local accounts and create a user, disable a user or reset a password. Each action asks for its own typed phrase (`CREATE USER`, `DISABLE USER`, `RESET PASSWORD ON VM <id>`).

**Install software.** Install from a package, an uploaded file, or a web address.

- **Your own installers** (Library, Software). **Add installer** defaults to **Upload a file**: a `.msi`, `.exe` or `.ps1` for Windows, or a `.deb`, `.rpm` or `.sh` for Linux, up to 1 GB (raise it, up to 4 GB, with `LABOPS_INSTALLER_UPLOAD_MAX_MB` on the API). LabOps stores the file in its state volume (`/var/lib/labops/installers/<id>/`, owner-only), computes the SHA-256 itself and checks it again before every install. The runner copies the file to the machine over the same WinRM or SSH connection that manages it, into a private folder that is deleted afterwards, so nothing on the lab network needs to reach LabOps. WinRM copies are slower than SSH; a 1 GB file can take several minutes.
- **From a web address** downloads on the machine itself over https. The SHA-256 is optional: with none, the installer shows **Not verified** and Activity says the download wasn't checked.
- An uploaded or unverified installer can be run on a machine, but cannot be set as **Use as** the security-test agent, endpoint protection or browser installer, which need a web address and a checksum.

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

![The Library Software tab: the built-in Google Chrome package and the custom installers](screenshots/software.png)

## People, roles and the Activity log

- **People** (under System): **Owner** and **Operator** roles. Operators are assigned specific machines. Owners can add a user, reset a password, sign out a user's sessions and disable a user.
- Sessions use HttpOnly cookies with CSRF protection, and end after **30 minutes idle** or **8 hours** in total.
- **Passkeys & devices** (account menu): add, rename and remove passkeys, and sign in with one on a stable HTTPS name. **Remember this device for 30 days** keeps a browser signed in (sliding, revocable from the device list). Owners can also switch on **Tailscale auto-login** (off by default) under System → People. See the README, "Passkeys and easy sign-in".
- **Activity** lists every confirmed change and its outcome, grouped into **needs you**, **in progress** and **finished**. A task that needs a manual check says what to verify.
- Every accepted change is a durable asynchronous task. If an outcome is ambiguous, it is marked `manual-reconciliation` and is never repeated automatically.

## Connect Proxmox

- **Set up Proxmox for me** asks once for a Proxmox administrator sign-in, creates a role named `LabOps`, the user `labops@pve` and an API token, then drops the password. It works with accounts that do not use two-factor sign-in.
- Prefer to do it yourself? The same step shows the manual `pveum` commands, with a scope picker and a **Fix permissions** action if access falls short.
- The Proxmox certificate is either verified against a certificate authority or confirmed by its SHA-256 fingerprint. There is no insecure toggle.
- **System** shows the Proxmox connection, storage pools, the ID ranges LabOps may use, the security-console connection, and software updates.

## Simulations, Detect pack and Populate Fusion

LabOps includes an optional security-testing layer for a lab that already runs a security product. It is built from **test artifacts and fake data only**, and it is off unless an operator turns it on. Everything above works without it.

**Simulations navigation (1.1.0).** The page has four parts: **Demo data** (the default), **Live attacks**, **Customize** (the product-by-product view, with every earlier control) and **Setup**.

- **Demo data** has one button, **Light up Fusion**. It never touches a VM. It refreshes the Organization (the fictional company's people and devices) only when it is new or has changed since the last run, then sends every log simulation for the products the tenant is licensed for. A product whose licence LabOps cannot read is included. An Organization failure does not stop the log sims; it shows in the run summary. A schedule (off, every 6 hours, daily at a time, or one time, for example before a demo) is saved on the server and is **off** until you choose one. If LabOps was down when a run was due and it is more than 30 minutes late, that run is skipped and shown as missed rather than run late; a one-time schedule turns itself off after it runs. The last run shows its time, events sent, result and duration.
- **Live attacks** runs the two attack chains, or a single technique, on the VM you pick. One run per VM at a time; different VMs can run in parallel, and Run is disabled on a busy VM. VMs without the Sophos agent or the Detect pack are greyed out with the reason in a tooltip. A step timeline follows the run, and **Check results** opens Fusion.

![The Simulations page: the Detect pack with twelve cards of detections, search and filter chips](screenshots/detect-pack.png)

**Detect pack.** A PowerShell module (`detect-pack/`) deployed to a lab Windows machine. The Simulations page shows **12 cards**: an **Attack chains** card plus 11 categories, with search and filter chips. Open a card to choose individual detections, then run now or on a **daily**, **weekly** or **interval** schedule.

- **Attack chains**: the ordered multi-step stories below
- **AI apps / GenAI**: 31 popular AI apps
- **Malware and AMSI**, **Scripting / PowerShell**, **Credential access**, **Lateral movement and discovery**, **Ransomware behaviour**, **Web / URL**, **Data exfiltration / AI tools**
- **GenAI activity (logs)**: 47 log sources
- **Firewall logs**: 13 log sources
- **M365 and identity logs**: 9 log sources

The manifest holds 16 scenarios in 8 categories, plus a data-driven catalog of AI apps. Every scenario is a benign stand-in: the EICAR and AMSI test strings, inert LOLBin-style command lines whose payload is `Write-Host 'labops-test'`, and vendor test URLs. There is no real malware, no beacons and no persistence. A real run needs an explicit lab acknowledgement (`-TestLabAck`), dry-run previews are always available, and each scenario can only touch what its manifest allowlist names. See [detect-pack/README.md](../detect-pack/README.md).

![The attack chains drawer with the ransomware intrusion opened to show its eleven steps](screenshots/attack-chains.png)

**Attack chains.** Ordered stories built from the same scenarios and defined as data:

- `ai-data-exfil`: data leaving through AI tools (6 steps).
- `ransomware-intrusion`: from a blocked web page to encrypting a canary folder (11 steps).

The server runs one guest job per endpoint step, with bounded delays between steps.

**No lab is assumed.** You can browse every card before anything is connected; only sending needs a Sophos Fusion connection (**System → Sophos Fusion**). Runs go to the machines you pick from your running VMs. Under **Options**, **Default target** sets the VM that pilot runs and **Clean up** use; there is none until you choose one (or set `LABOPS_SIM_TARGET_VMID`).

![A ransomware intrusion chain running, with five steps done, step six in progress and a progress bar](screenshots/chain-progress.png)

A **Progress** view shows each step as done, running or pending, with elapsed time. It survives a page reload, and a run the server lost track of is marked interrupted instead of spinning forever. A step is marked done only when the guest job finished.

![The firewall logs category open in a drawer with its log sources selected and a Populate Fusion button](screenshots/populate-fusion.png)

**Populate Fusion.** Sends synthetic logs for a made-up company (a world file with **3 sites, 25 people and 21 devices**) through a saved HTTP Ingest connection:

- Firewall logs in Sophos SFOS, FortiGate CEF and Palo Alto formats
- Microsoft Entra sign-ins
- Microsoft 365 audit records

All records are fake and labelled `labops_simulation`. Variants include a port scan, a blocked command-and-control connection, impossible travel, MFA fatigue and a mass SharePoint download. The world uses the placeholder domain `contoso-labs.example`. Set `LABOPS_WORLD_DOMAIN` to make generated identities match your own tenant domain. A log step with no saved HTTP Ingest connection is reported as blocked, never faked. Populate Fusion runs in the background and the page shows its progress. Set `LABOPS_SIM_TARGET_IP` to the address your firewall sees for the default target so its made-up logs line up. See [docs/FUSION_POPULATE_UC1.md](FUSION_POPULATE_UC1.md).

![The Populate Fusion menu](screenshots/populate-menu.png)

The infrastructure side keeps its boundary. Detect pack runs go through fixed, allowlisted guest jobs, not a general command channel, and they stay behind `LABOPS_GUEST_JOBS_ENABLED` and the per-VM guest-job allowlist. The API has no arbitrary-command endpoint. Anything beyond the bundled scenarios and chains, such as offensive tooling, exploit payloads or vulnerable-target launchers, is not part of this repository.
