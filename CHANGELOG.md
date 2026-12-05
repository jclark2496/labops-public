# What's new in LabOps

Each section below is what LabOps shows in **System → Software updates → What's new**, and the release
notes for that version. Write it for people using LabOps: what they can do now, in plain words.

## Unreleased

### Check results in Fusion works again, and says why when it can't
- **Check results in Fusion** no longer fails with "Sophos could not complete the detection search". Sophos changed how a detection lists the machines and users it involves, and LabOps's search asked for it the old way. LabOps now asks the new way and still understands the old one. Nothing needs to change in Sophos Central.
- When Sophos does refuse the search, the message under the button now includes Sophos's own error code and wording (never a key or token), and says which Central role to use if it is a permission problem. A role that can run queries, such as Service Principal Read-Only or Super Admin, is needed; Management cannot.

### See whether anyone is signed in on a VM
- **Live attacks** has a new **Console session** panel for the selected Windows VM. It shows **Signed in**, **Locked**, **Disconnected** or **Signed out**, who is signed in, and when LabOps last checked. **Check session** looks at the VM right now.
- The check only reads the VM's console over the same connection LabOps already uses. It never signs anyone in, unlocks the screen or changes the VM.
- Before a technique or attack chain starts, LabOps checks the VM's console and tells you if nobody is signed in or the screen is locked, so you know why a scenario that needs the desktop might not run. The run still goes ahead.

## 1.3.0

### Add installer: upload a file
- **Software → Your own → Add installer** now starts with **Upload a file**. Drop or choose a `.msi`, `.exe`, `.ps1`, `.deb`, `.rpm` or `.sh` (up to 1 GB). LabOps keeps the file, works out its SHA-256 itself, and copies it to the machine over the connection it already uses to manage it, so a machine never has to reach LabOps or the internet. The name and the operating system are filled in from the file name.
- **From a web address** is still there, and its SHA-256 checksum is now optional. Leave it blank and the installer is marked **Not verified**: the machine downloads and runs whatever is at the address, and the result in Activity says the download wasn't checked.
- An uploaded file or an installer with no checksum can be run on any machine, but it can't be used in place of LabOps's own agent, endpoint or browser installer; that still needs a web address and a checksum. Removing an uploaded installer deletes the file LabOps holds.

### Clear Activity
- Owners can clear **Activity** now. Hover a finished item and click its **×** to clear it, or use **Clear all** at the top (it asks first). Cleared items stay cleared after a restart and on every browser.
- Anything still running, queued or needing you (a manual check, an outcome LabOps couldn't confirm, a clone the Library is still deploying) has no **×**, and **Clear all** leaves it in place and says how many it kept.
- LabOps still keeps only the newest 200 items, so older finished ones drop off on their own. Clearing only tidies Activity; the audit log records each clear and is never cleared.

### Light up Fusion shows its progress clearly
- While **Light up Fusion** runs, its button stays in full colour with a spinner and a count (**Sending… 18/65**) instead of looking disabled. The two steps show where the run is: **Organization** is ticked when done or marked skipped when it is up to date, and **Log sims** fills up as sims are sent, with the count inside it. The separate progress bar is gone.
- **Last run** shows the run in progress (when it started, how many sims were sent and accepted, and which product is being sent) and then the summary. There is no Stop: a run cannot be cancelled once it starts.
- The step tooltips open below the steps, so they no longer cover the text above, and the Schedule date and time field shows the full date and time.

### Light up runs appear in Activity
- Every finished Light up Fusion run, manual or scheduled, is now listed in **Activity** with its result and a short summary. **View in Activity** on Demo data opens that run. The last run from before this update is listed too, and a run can be cleared like any other finished item.

## 1.2.1

### Getting started remembers simulation setup everywhere
- **Check simulation setup** on the Lab overview's Getting started card is now saved for the installation, not per browser. Once an owner opens **Simulations → Setup**, it stays ticked on every address (for example your Tailscale name), browser and device. A browser that had already ticked it moves that to the server the next time an owner signs in.

## 1.2.0

### Sign in with a passkey
- Add a passkey (Touch ID, Windows Hello, a phone or a security key) under the account menu, **Passkeys & devices**. You confirm with your password, and can rename or remove passkeys there. The sign-in page then offers **Sign in with a passkey**, including autofill. The password still works.
- Passkeys need a stable domain name over HTTPS: your own domain, or your Tailscale name with a Tailscale certificate. A passkey is tied to that name, so pick one and keep it. On an IP address or plain HTTP the button is disabled and says why.

### Remember this device
- Tick **Remember this device for 30 days** when you sign in. That browser stays signed in, and each visit renews the 30 days. See your devices under **Passkeys & devices**, sign one out, or choose **Sign out other devices**. Ordinary sign-ins work as before.

### Tailscale auto-login (off by default)
- When LabOps is served with `tailscale serve`, an owner can switch on **Tailscale auto-login** under **System → People** and list which tailnet logins map to which LabOps accounts. Anyone who can use a listed person's tailnet device is signed in without a password, so it is off until you turn it on, and the setting warns about it. LabOps believes the Tailscale header only from the local proxy and records each automatic sign-in in the audit log.
- To use it, add `compose.tailscale.yml` to `COMPOSE_FILE`. Setup for a domain or Tailscale is in the README, "Passkeys and easy sign-in".

## 1.1.0

### Simulations opens on Demo data
- Simulations now has four parts: **Demo data** (the new default), **Live attacks**, **Customize** and **Setup**. Customize is the product-by-product view from 1.0, with everything it did before.

### Light up Fusion
- On Demo data, **Light up Fusion** makes a Fusion tenant look busy in one click. It never touches a VM: it sends every log simulation for the products the tenant is licensed for (from the licence status added in 1.0.1; a product whose licence cannot be read is included). Email & cloud counts toward the XDR tile.
- It refreshes the Organization (the fictional company's people and devices) first, but only when it has never been sent or has changed since the last run. If that step fails, the log sims still go out and the run summary says so.
- Coverage tiles show what each product gets, and the last run shows its time, events sent, result and duration.

### Scheduling
- Light up Fusion can run on a schedule saved on the server: off, every 6 hours, daily at a time, or one time (for example before a demo). The schedule is **off** until you choose one, so nothing runs on its own after upgrading.
- If LabOps was down when a run was due and it is more than 30 minutes late, that run is skipped and shown as missed rather than run late. A one-time schedule switches itself off after it runs.

### Live attacks
- **Live attacks** runs the ransomware and AI-tools attack chains, or any single technique (EDR & process, Ransomware, Other VM sims), on the VM you pick, with a step timeline and a compact **Check results** button.
- One run per VM at a time: Run is disabled on a busy VM (also for runs started from Customize or a schedule), while different VMs can run in parallel. VMs without the Sophos agent or the Detect pack are greyed out, with the reason in a tooltip.

## 1.0.1

### A smaller Check results in Fusion button
- On a product page, Check results in Fusion is now a compact button in the header, the same size as the other buttons on that row.

### Licence status from the tenant, not a guess
- Simulations no longer shows “Probably licensed”. LabOps reads the tenant’s licence list from Sophos (read-only) and shows Licensed when a product is on that list, or Not licensed when it is not. If LabOps cannot read the list, the chip is hidden rather than guessed.

## 1.0.0

### Simulations organized by Sophos product
- Simulations now has a product rail: Endpoint, XDR, ITDR, AI Defense, Firewall, Email & cloud and NDR, each with its count. Email & cloud and NDR are dimmed while they have few or no simulations. The overview shows coverage by product and recent runs.

### Product pages and attack chains
- On a product page you can select simulations, preview the expected detection and the log records that will be sent, then Send to Fusion for log simulations or Run on VM for Detection Pack scenarios.
- The ChatGPT firewall single event is on the AI Defense product page.
- Attack chains tag each step with the Sophos product it exercises.
- The ⋯ menu, Options and the old Detect pack card are gone.

### Setup and Result in Fusion
- Simulations → Setup shows the Detection Pack status on each running VM (Install/Update, Check, Clean up), an Organization summary, and Fusion delivery status.
- Each product page has a Result in Fusion column and a Check results in Fusion button. LabOps reads your local run history and does one read-only Sophos detection search. It does not change anything on the Sophos tenant. Results are Detected, Waiting, Not seen, Not run or Unavailable.

### Organization card loads from the navigation
- The Organization card on System → Sophos Fusion now loads when you open that page from in-app navigation, not only after a full reload.

## 0.9.9

### Turn tamper protection off, as well as on
- The Protection tab now shows whether tamper protection is on or off, and uses a switch to change it. Turning it off asks you to confirm, and names the VM, the same way isolation does.

### See which Fusion policies apply to a VM
- The Protection tab lists the Sophos Fusion policies that apply to the endpoint, by type, with the policy name and whether it is the base policy. If nothing more specific is assigned, LabOps shows the base policy.

## 0.9.8

### Drop-downs that match the theme
- Open combo boxes use the same dark or light colours as the rest of LabOps, including the Machine list on **Install on a machine**.

### Guest jobs are on by default
- A new install can install or check the Detection Pack, and run other allowlisted in-guest work, without first flipping a hidden switch. Set `LABOPS_GUEST_JOBS_ENABLED=false` to turn them off. You still choose which machines to use.


## 0.9.7

### Your own installers, in fewer words
- The empty **Add any installer** card now says **Run your own installer on any machine.** Supported types, the web address and SHA-256, and the check before it runs sit in the info tip next to the title.

### No one-click OS switch on a machine
- LabOps takes Windows or Linux from Proxmox (the VM’s ostype or the guest agent) when either is clear. If the OS is still unknown, **This isn’t Windows?** (or Linux) asks you to confirm, and names the machine and the new OS, before it changes anything.

### A clean Simulations search
- The **Search categories** field is the same height as the filter chips, with one rounded border and a single focus ring in light and dark.


## 0.9.6

### Edit the Fusion organization in System
- **Organization, in System → Sophos Fusion.** Owners can change the company name, domain and timezone, and add, edit or remove sites, people and devices that Populate Fusion uses to generate logs.
- **Map a device to a lab VM.** Each device can be mapped to a VM, using an address LabOps observed for it or one you type. The hero rotation follows the mapped VM.
- **Reset to default.** One click, behind a confirm, removes the saved Organization changes and returns to the bundled Contoso Labs world.
- **Domain and target IP live here now.** A domain or target IP saved in Organization wins; `LABOPS_WORLD_DOMAIN` and `LABOPS_SIM_TARGET_IP` are still used when Organization hasn’t set them.
- CSV import for people and devices comes in a later update.

### Install the Detection Pack from LabOps
- **See which VMs have the pack.** Each Windows VM in the Simulations target picker, and the **Detection Pack** row in a VM's Manage → Software list, shows a chip: **vX** when the bundled version is installed, **Update to vX** when the VM has an older one, **Not installed**, or **Not checked**. LabOps asks each Windows VM for its pack version when you open Simulations, and you can check one VM again with **Check**.
- **Install or update in one click.** **Install** (or **Update**) on the VM's Software row, or **Install on selected (n)** in Simulations, copies the Detection Pack bundled with this LabOps to the VM. Only an owner can do this.
- **Run tells you when the pack is missing.** Running detections or an attack chain on a VM without the pack stops with **The Detection Pack isn’t installed on …** and an **Install detection pack** button, right in the run bar. LabOps never installs the pack on its own.
- **Linux VMs are marked Windows only.** The Detection Pack runs on Windows only, so Linux targets can’t be picked, and hovering one explains why.

## 0.9.5

### A tidier machine page
- **One address, the rest on request.** The Overview shows the primary IPv4. Extra addresses, including IPv6, sit behind a small **+n** chip. Open it to copy any of them. The QEMU and reachability note is gone.
- **Access in one line.** Remote console reads **RDP · 192.0.2.10:3389**, with a small status dot, **Change** and **Remove**. Sign-in, certificate checking and temporary access details are in an info tip.
- **Protection matches.** The same row now says **Online · Healthy** (or the one thing that needs attention), with last-seen and health detail in an info tip, and **Open**.

### Lab overview, menus and Simulations search
- **Delete lives on the machine.** The **Select for deletion** button under Instances on the Lab overview is gone. Each machine's **Danger zone**, at the bottom of its Overview and Manage tabs, has **Delete this instance**. It still only works when the machine is stopped and inside the deletion range, and it still asks you to confirm.
- **No more partial edge highlights.** The light-blue bar on the left of the active menu button is gone, along with the coloured top stripe on cards, the coloured left stripes on hints and activity rows, and the underline on the active tab. The active or selected item now uses a background fill.
- **Attack tools are Caldera and Atomic Red Team.** The Lab page's **Attack tools** section lists MITRE Caldera and Atomic Red Team, each with links to its latest upstream release (Caldera's latest GitHub release and container image; Atomic Red Team's repository and Invoke-AtomicRedTeam on the PowerShell Gallery). DVWA and Juice Shop are vulnerable targets, so they no longer appear there. They only show, under **Vulnerable targets**, if an administrator has registered them with the lab-resource provider.
- **A normal Simulations search.** The category search on Fusion Simulations is a compact input, the same height as the filter chips, and sits inline with them.

### Dark mode you can actually read
- **Fusion Simulations is readable at night.** Detect pack titles, the "Detect pack" heading, the latest-run name, search and filter chips used a light-only palette, so they almost disappeared on a dark page. They now use the same theme colours as the rest of LabOps.
- **Checkboxes match the theme.** The bright white boxes on the detect pack are gone. Selected checks use the theme's accent and the contrast-safe mark colour.
- **Borders you can see.** In dark mode the stronger line colour is light enough to pick out search boxes, chips and other controls (WCAG AA for UI).
- **The sidebar stays readable in light mode too.** Machine names in the rail sit on a dark strip; their captions now use the on-dark text colour instead of the light-page dim colour.

## 0.9.4

### Manage tab fixes
- **Read accounts returns the account list.** The account job itself succeeded, but the API rejected the runner's progress lines that come before its result and reported result-invalid. Those progress lines are now accepted for account reads.

## 0.9.3

### Manage tab fixes
- **Read accounts works again.** Refreshing accounts on a machine was reporting an incomplete or invalid result because the guest runner rejected the account job as an unknown type. The runner now runs the Windows and Linux account playbooks and returns the list the API already knew how to read.
- **The apply bar stays in Settings.** The Apply selected bar sits at the bottom of the Settings section. It no longer floats over Software as you scroll.

## 0.9.2

### A calmer Manage tab
- **One status card instead of a wall of checks.** The top of a machine's **Manage** tab says **Ready to manage**, or names the one thing in the way (for example *Machine is stopped* or *No sign-in saved*) with the button that fixes it. Steps that are fine are no longer listed with green ticks.
- **Connection details when you want them.** A small **Connection details** link shows management, system, address, certificate or host key, and sign-in as plain facts. **Edit sign-in**, **Forget certificate** (or **Forget host key**), **Check connection** and **Verify again** are there, quietly.
- **The operating system, plainly.** The card says what LabOps found, for example *Linux · reached over SSH*, with a small **Wrong OS? Use Windows** if it guessed wrong. The old row that showed *Windows guest* with a tick beside **It's Linux** is gone, and the wording follows the system: SSH and port 22 for Linux, WinRM and port 5986 for Windows.

### Settings you can read and apply together
- **Real settings, in four sections.** Setup, OS settings, Attack readiness and Demo polish replace the *What you'll be able to change* list. Each setting is a row with its switch and what LabOps knows about it.
- **What a row can say.** *On* or *Off* for a setting LabOps switched itself (**Always signed in**), *Applied* with when for the last successful run, *Last run failed*, or *Not checked yet*. LabOps can't read these settings back from the guest, so it doesn't pretend to.
- **Select several, apply once.** Switch on what you want and press **Apply selected (n)**. **Clear** drops the selection. The confirm step and the guest job are unchanged.
- **Locked, with a reason.** If the machine is stopped, has no sign-in, or can't be reached, the sections are greyed out and the status card explains why and offers **Start** or **Choose sign-in**.
- **Linux machines** show only what applies to them (endpoint protection) instead of Windows settings.

### Software and accounts, in order
- **Status, then Settings, then Software, then Accounts.** Software lists Chrome and your own installers for this machine's operating system, each with **Install…**. It opens the installer with this machine already chosen. **Add an installer** is at the bottom.

## 0.9.1

### Every Library row opens
- **Click any row in the Library.** Operating systems, templates, builds, downloads, software and sign-ins all open a panel with a plain one-line purpose, the details, and what uses them. Rows have a hover state and an arrow, and work with the keyboard.
- **Drivers and setup files are explained.** The Windows VirtIO drivers, the unattended-setup disk and the Sophos NDR seed each say what they're for. The VirtIO drivers are attached to Windows machines as a second CD drive when you build one.
- **One row for duplicate drivers.** Several copies of the VirtIO drivers show as one row with the version. The other copies are in its panel.
- **Delete files you don't need, safely.** A file's panel can delete it after a confirm step. LabOps reads Proxmox first and won't delete a file a template or machine still uses, or when it can't tell, and says why.

### Software that does something
- **Sophos licences moved.** The licensed products, tenant and last check are now on **System → Sophos Fusion**, as a short list with a Refresh button.
- **From Sophos and Chrome are rows.** Open one to see what it installs, then choose a machine under **Install on a machine**.
- **Your own installers.** The three placeholder slots are gone. **Add installer** takes a name, the operating system, a web address and a SHA-256 checksum (it can work the checksum out from a file you pick). You can optionally say it replaces the security-test agent, endpoint protection or the browser. Installers you'd already set up appear as rows.

### Run any installer
- **No role needed.** Any installer you add can be installed on a running Windows or Linux machine from its own panel, under **Install on a machine**. Saying it replaces the agent, endpoint protection or browser is optional.
- **The right type, quietly.** On Windows an `.msi` runs with `msiexec /i /qn /norestart`, an `.exe` runs with the silent switches you give it (they start as `/S`, with presets for Inno Setup, NSIS and InstallShield), and a `.ps1` runs with the arguments you give it. On Linux a `.deb` or `.rpm` goes through the machine's package manager, and a `.sh` runs with your arguments. You can save default arguments when you add the installer and change them each time.
- **Checked before it runs.** The machine downloads the file over https, LabOps checks its SHA-256, and only then runs it. A confirm step names the machine and the arguments first.
- **A clear result.** An exit code of 0 is success, and 3010 is success that needs a restart (LabOps tells you, and doesn't restart the machine for you). Anything else, a checksum mismatch or a failed download says so plainly in the panel and in **Activity**, with **Try again**.
- **Preview.** The demo's machines are synthetic, so the preview only shows what each result looks like.

## 0.9.0

### A clearer Library
- **Four sections that say what they're for:** Operating systems, Machine templates, Software and Sign-ins. Each one explains itself in a line and shows where it's used.
- **One obvious way to add things.** Add operating system offers the catalog, a web address with its SHA-256 checksum, or a file that's already in Proxmox. New template walks you from an installer to a finished template.
- **Progress where you're looking.** Downloads and machines being built show their state and a progress bar right in the list, and every item has a status pill.
- **A guide for your first machine.** A new install shows the three steps from an operating system to deployed copies.

### Attack tools on the Lab page
- Attack-simulation tools such as Caldera or Atomic Red Team now sit on the Lab page under **Attack tools**, next to your machines. Old Library links still take you there.

### Polish
- Plainer words throughout the Library, consistent drop-downs, and focus rings only when you use the keyboard, in light and dark mode.

## 0.8.2

### Updates from inside LabOps
- **Upgrade and Roll back work out of the box.** The updater now runs in every install, including existing ones after this upgrade. There's nothing to set up on the server.
- **What's new.** This panel shows the highlights of a new version before you upgrade, and once more after an upgrade.

### A cleaner System page
- The Overview, Proxmox, People and Sophos Fusion tabs share one card layout with clear titles, status pills and actions.
- Drop-downs match the other fields, and focus rings appear only when you use the keyboard.

## 0.8.1

### Clearer status
- **Software updates** says "Up to date" once you're on the latest version and links to the release notes.
- **Proxmox permissions** say "All permissions OK" or name exactly what's missing, with **Fix permissions** right next to it.
- **Sophos Fusion** lists your tenant's licensed products from Sophos, not just the ones that have installers.

### Polish
- Every drop-down has the same arrow and spacing, in light and dark mode.

## 0.8.0

### Library media
- **Add media** downloads installer ISOs straight into your Proxmox storage: Kali, Windows Server 2022, 2019 and 2016, Windows 11 Enterprise and LTSC 2024, Windows 10 Enterprise, VirtIO drivers, and Ubuntu 24.04 and 26.04 (server and desktop).
- Use **your own address** for anything else, with its SHA-256 checksum.
- Each download is checked and shows up in **Activity**.

### Disk images
- Import a **qcow2, raw, vmdk or OVA** disk image as a new build VM, then turn it into a template.

### Template versions
- **Edit** or **Remove** a Library entry.
- **Save a VM as a new version** with a note about what changed, and see each template's version history.
