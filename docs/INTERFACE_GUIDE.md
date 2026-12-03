# Interface guide

This describes the browser interface on the `redesign/lab-library-flow` branch. It replaces the eight-section navigation recorded in [UI_RESTORATION.md](UI_RESTORATION.md). The API, authentication, allowlists, confirmation phrases and task semantics are unchanged; only the browser layer moved.

Dated evidence files in this folder (`DEPLOYMENT_CLOSURE_*`, `LAB_BENCH_DEPLOYMENT_EVIDENCE.md`, `VERIFICATION_REPORT.md`) describe what was deployed and verified at the time, using the earlier section names. They are records and are left as written. Until this branch is deployed, the running installation still shows the earlier navigation.

## Two kinds of thing

| | Source | Instance |
| --- | --- | --- |
| What it is | Something reusable: a template, an image build on its way to becoming one, installer media | A VM made from a source |
| Where it lives | Library | Lab |
| How it is drawn | Hexagon | Status dot (running, stopped, busy, needs attention) |
| What deploying does | Nothing; the source stays as it is | A new instance appears |

Each instance row names the source it came from. Each library entry lists the instances made from it.

## The four places

**Lab** is what you have and what is running. It shows nodes, anything that needs attention, and the instance list with search, a running/stopped filter and a select mode for deleting several stopped instances together. Selecting an instance opens its panel.

**Library** is what you can deploy. It has four tabs:

- *Templates*: library entries, plus Proxmox templates not yet added to the library.
- *Image builds*: installer VMs being turned into templates, each shown as four steps with the next action.
- *Installer media*: ISOs and disk images on allowlisted storage. **Add media** downloads one from the built-in catalog or an https address with its SHA-256.
- *Apps*: the two registered lab resources and their start/stop controls.

**Activity** is every change you confirmed, in plain language, grouped into needs you, in progress and finished. A task that needs a manual check says what to verify and warns against repeating the operation.

**System** is how this installation is connected and what it is allowed to do: service health, mode and gates, storage, the Proxmox connection steps, and the capability list.

The **Deploy** button is always available. It opens the same panel as deploying from a library entry or a template, starting with a source picker.

Under 820 px the side rail becomes a bottom tab bar, Deploy becomes a round button above it, and panels open full width.

### Workbench layout

On a screen 981px or wider, the machine list lives in the left column in every view, above Deploy and the
Library, Activity and System links. Choosing a machine opens it as the page beside the list, with no scrim;
Escape or the close button returns to the Lab overview. Filters and search appear in the list once there are
more than eight machines. Below 981px the list stays in the Lab view and a machine opens as a panel over it.
Deploy, library entries and management still open as a side panel at every width. The interface follows the
system light or dark setting and uses colour only for state.

### The Lab list

Every instance is one row with the same columns: status and name, address, size, Sophos protection when Sophos is connected, and actions. The columns have fixed widths, so they line up from row to row whatever buttons a row has. The address column shows IPv4 addresses and counts the others ("+3 more"); the full list is in the row's tooltip and in the instance panel. A row says where an instance came from only when it was deployed from the library. Host CPU and memory sit in one strip under the summary and turn amber from 85%. Below about 1240px wide the facts move to a second line, and on a phone the actions take a full-width row. A running row offers **Connect** (when its console is set up) and **Shut down**; a stopped row offers **Start**. An instance Sophos doesn’t know is marked “Not in Sophos” in grey; amber is kept for protection that needs attention. Addresses that can’t be reached from another machine (link-local and loopback) aren’t counted.

In the Library, every Proxmox template is a source you can deploy straight away. **Save defaults** gives one a name, a version and default sizing; saved ones show their version and stay separate records. On System, a working Proxmox connection is shown as a summary, with **Change connection** opening the form, and **Fix permissions** stands out only when the token is missing something. In an instance’s Guest setup, the changes that weaken the guest are grouped under **Lower defences for attack testing** with one warning; the typed confirmation before applying is unchanged.

## First-run setup

Setup is three steps. The first creates the administrator, and you stay signed in. The second, **Connect your Proxmox server**, appears straight after that (or at the first owner sign-in) on a real-mode install that has no connection yet. It is the same connection section that lives under System, shown on its own. The third, **Connect Sophos Fusion**, is optional. Both have **Skip and add later**, and nothing else in LabOps needs them. After setup, Lab shows a **Getting started** list of anything skipped, which you can dismiss. An installation that is already connected skips the steps. In the synthetic demo there is nothing to connect, so the steps do not appear.

The connection form checks the address, token ID and secret before sending anything and points at the field to fix. If Proxmox refuses the connection, what you typed (including the secret) stays in the form; editing any field clears messages about the previous attempt.

Nothing records that the step was skipped. It is offered once, after the administrator is created; from then on the server's real connection state decides what is shown. While LabOps is not connected, Lab shows a single **Connect a Proxmox server** prompt that opens the same section.

Connecting works like this:

1. **Token.** **Set up Proxmox for me** asks for the Proxmox address and an administrator sign-in such as `root@pam`. LabOps signs in once, creates a role named `LabOps`, the user `labops@pve` and an API token with the permissions its features use, saves the token, and drops the password. If the certificate is self-signed, it shows the fingerprint first and sends the sign-in only after you confirm it. Accounts with two-factor sign-in can't be used. "I'd rather create the token myself" still shows four `pveum` commands that make a read-only token by hand; with that path LabOps never sees a Proxmox password.
2. **Address and token.** An address without a scheme or port is completed to `https://…:8006`. **Connect** saves and checks in one click.
3. **What happened.** The result names the cause: nothing answered, unreachable, not HTTPS, not Proxmox, token rejected, or missing read privileges.
4. **Certificate.** If no certificate authority vouches for the Proxmox certificate, which is the normal case for a new Proxmox install, LabOps shows the certificate's SHA-256 fingerprint and where to find the same value in Proxmox. After you confirm it, LabOps accepts only that exact certificate. The token is not sent until a certificate is verified or confirmed.
5. **Scope.** Everything Proxmox reported is ticked; untick what LabOps should not show. **Save and connect** applies it and returns to Lab.

The connection starts read-only.

## From connected to ready to manage

A connected installation can see the lab but cannot change it. While that is so, Lab shows one prompt and the instance panel shows one explanation with a **Turn on management** button, in place of rows of disabled actions.

**Management** (from that button, or System) is where an administrator decides what LabOps may change:

- **What becomes possible.** Power actions and snapshots on the instances LabOps can see, deploying, deleting, and changing settings inside guests. Each line shows whether the Proxmox token has the permissions for it. If any are missing, the panel gives the `pveum` commands that add them. Missing permissions do not block turning management on; Proxmox refuses those actions until they are added.
- **New instances.** An ID range that LabOps creates instances in. A new range must have nothing in it in Proxmox, and a free one is suggested. Deploy picks the next free ID from it.
- **Deleting.** Optional, and only ever inside that range. An instance outside it is never offered for deletion.
- **Confirmation.** Your LabOps password and the phrase `ENABLE MANAGEMENT`.

Turning management on sends Proxmox nothing but reads. It does not start, stop, reset or modify a VM, and it sends nothing to any guest. Turning it off is one click, takes effect at once, and keeps the range so instances made in it stay visible. Changing the connection, its certificate, or what LabOps can see also turns it off.

This applies when the connection was made in the browser. A connection defined in the server's configuration file keeps using `LABOPS_MUTATIONS_ENABLED` and its own allowlists, and the panel says so.

### Windows sign-in and remote console

Both are set up from the instance panel, and neither needs management to be on, because they change LabOps's own settings and not the VM.

- **Windows sign-in.** **Set** saves a username and password for that instance. The first time one is saved, LabOps creates its own encryption key in its state directory; an operator-provided key file is used instead when one is configured.
- **Remote console.** **Set up** asks how to connect (RDP or VNC), the instance's address and the sign-in. The address is never filled in for you; addresses the guest reported are offered to pick from. For RDP it can reuse the saved Windows sign-in. **Connect** then appears for that instance when it is running, and only for instances that have console settings.
- Connect opens a session through the console broker that lasts a few minutes and is removed afterwards, as before. The sign-in goes from LabOps to the broker and is never sent to the browser.

For RDP, the broker only connects when it trusts the instance's certificate. A default Windows install uses a self-signed certificate, which the broker refuses. The setup dialog has a per-instance option, off by default, to accept that instance's self-signed certificate. With it on, the broker connects to that instance without checking the certificate, so the connection is not protected against interception on the lab network, and the instance's console row keeps the details, including that the certificate is not checked, in an info tip.

### Guest setup

Guest setup changes Windows settings inside a running guest over WinRM: enabling RDP, installing an agent, and the security-testing changes that deliberately weaken a lab guest. It is part of management. There is no separate switch or list of approved VMs for it when the connection was made in the browser.

The **Guest setup** tab shows what stands between this instance and a guest change, each with the action that resolves it:

1. **Management.** Off: a button to turn it on. On: done.
2. **Running.** A button to start the instance.
3. **Address.** What the QEMU guest agent reports, or the address saved for this instance's remote console. If there are several, you choose. A request never carries an address of its own.
4. **Windows sign-in.** Saving one does not prove it works, and the page says so until it has been tried.
5. **Connection.** **Check connection** reads the certificate the guest's WinRM listener presents and changes nothing.
   - **Turn it on for me** turns WinRM over HTTPS on from LabOps, with nothing to do inside the guest. LabOps asks Proxmox to run one fixed setup through the QEMU guest agent. The guest reports which certificate it created, and LabOps trusts the listener only if that is the certificate it sees on the network, so there is nothing to compare by hand. It is offered when the guest agent is running, and needs the Proxmox token to be allowed to run guest agent commands.
   - If nothing is listening and the guest agent isn't available, the page gives the PowerShell commands to run in the guest, and a button to open its desktop.
   - If a certificate is presented, the page shows its SHA-256 and how to see the same value in the guest. After you trust it, LabOps accepts only that exact certificate for that instance, on every connection.
   - With the certificate trusted, the check also signs in once and reports whether Windows accepted or rejected the saved sign-in.

When all five are done, the changes appear. A change that needs an installer LabOps does not have offers **Add installer**. **Review changes** lists what will be changed, and applying asks for the typed phrase. The result in Activity says "Ran without errors": every step ran, and LabOps did not inspect the guest afterwards.

**Installers** (also under System) are a download address and the SHA-256 the file must match, for the security-test agent, the endpoint provider and the browser. Adding one asks for your LabOps password, because the guest runs it with administrator rights.

#### After an upgrade

An installation where management was already on keeps everything it could do, and guest setup stays off. Lab and the Management panel show one prompt, **Review management**, which asks for the password and phrase again and names guest setup in what is being authorized. Accounts, the Proxmox connection, saved sign-ins, console settings and task history are untouched.

### Sophos protection

**System → Sophos** connects LabOps to a Sophos tenant (Sophos Fusion, formerly Sophos Central) with an API credential. Connecting asks for the LabOps password, only reads from Sophos, and shows the tenant, the lab device group and what the credential can do. With an organization or partner credential you choose the tenant.

Once connected:

- **Lab** shows a protection indicator on each instance, and each instance has a **Protection** tab.
- An instance is matched to its Sophos device by the network card address Proxmox has for it, never by name. A clone has its own address; a rollback keeps it. If Sophos has older records with the same address, LabOps uses the most recent and deletes nothing.
- **Install Sophos protection** runs Sophos's installer for the connected tenant in a Windows guest, using the same sign-in and certificate as Guest setup. The device joins the lab group. A checkbox installs in Sophos's gold image mode for a VM that will become a template.
- The install reports separate stages: requested, installer finished in the guest, device appears in Sophos. LabOps checks Sophos for the device for up to 20 minutes. "Installed, not enrolled" is a possible outcome and is shown as one.

**Linux instances.** Guest setup shows whether LabOps treats a guest as Windows or Linux. It follows the operating system type set on the VM in Proxmox, and a button switches it. A Linux guest is reached over SSH with a saved user that can sign in with a password and use sudo. **Check connection** reads the guest's SSH host key; after you trust it, LabOps accepts only that key for that instance. Installing Sophos on Linux downloads Sophos's installer over HTTPS and runs it with sudo; Sophos publishes no checksum or signature for it. For a VM that will become a template, LabOps deregisters it after installing, as Sophos documents, so each clone registers itself. The Windows settings changes do not apply to Linux.

Not built yet: macOS installs, scan, isolate, tamper protection, alerts and policy profiles.

Checked only against a fake Sophos server and a fixture guest (`tests/test_sophos_integration.py`, `tests/test_sophos_browser.py`, `tests/test_linux_guest.py`). No real Sophos tenant has been contacted. For Linux, the fixture has no SSH server: the confirm-then-verify logic and the jobs are tested, while reading a real host key and running Ansible over SSH are not. The API image was built once and the playbooks pass a syntax check inside it.

### What still needs the server

- **Image builds.** Creating one needs a template ID range and a network bridge allowlist (`LABOPS_ALLOWED_TEMPLATE_IDS`, `LABOPS_ALLOWED_BRIDGES`), which a browser-made connection does not set. Guided preparation of an existing build follows management like guest setup does.
- **Apps.** Starting and stopping DVWA and Juice Shop needs the lab resources provider configured on the server.
- **A console broker.** The Docker Compose install always runs one. A direct-process install without Guacamole has no console, and the panel says so.
- **A connection defined in the server's configuration file** keeps its own switches for guest setup (`LABOPS_GUEST_JOBS_ENABLED`, `LABOPS_GUEST_JOB_VM_IDS`, `LABOPS_TEMPLATE_PREPARATION_VM_IDS`), unchanged.

## Where the earlier sections went

| Earlier section | Now |
| --- | --- |
| Overview | Lab (summary line, nodes, needs attention) |
| Virtual machines / Lab Manager | Lab, with actions in the instance panel |
| Lab Bench | Instance panel, **Guest setup** tab |
| Image Factory | Library, **Image builds** tab |
| Library | Library, **Templates** tab |
| Storage & Images | Installer media under Library; storage pools under System |
| Lab Resources | Library, **Apps** tab; running apps are also listed on Lab |
| Tasks | Activity |
| Settings | System, **Proxmox connection** |
| Support | System, **Features** |

## The instance panel

One panel holds everything about an instance: address and connect, start, shut down, restart and force stop, snapshots and rollback, guest setup, the saved Windows sign-in, reset to baseline, and delete. Graceful shutdown is the default way to stop; force stop is described as cutting power.

## Confirmation

The API requires the exact confirmation phrase on every change, as before. The interface decides how much ceremony each one gets:

| Tier | Actions | What you do |
| --- | --- | --- |
| Immediate | Start an instance | One click |
| Review in the panel | Deploy, add a template to the library, start an image build, take a snapshot, connect | Fill in the panel and press its button |
| One-click review | Shut down, restart, force stop, start or stop an app, check that a failed clone left nothing behind | Read the dialog and confirm |
| Typed phrase | Delete (one or several), reset to baseline, roll back to a snapshot, Sysprep preparation, make a template, apply guest changes | Type the phrase shown |

For the first three tiers the interface sends the phrase itself. To require typing everywhere, change the `typed = danger` default in `showAction` in `nginx/html/shared.js`.

## What is stated instead of shown

Operations the server does not support are described in one sentence where you would look for them, with no control: uploading media or importing disks, container templates, editing or removing a library entry, and apps that are not registered. When changes are disabled on the server, actions are disabled with the reason.

## Local preview

```bash
make preview
# open http://127.0.0.1:18180
```

This runs the synthetic demo with changes enabled and throwaway state under `data/preview` (git-ignored). No Proxmox host is contacted. First-run setup creates a local administrator. Set `NGINX_PORT` to use another port, or `LABOPS_PREVIEW_DIR` to keep state elsewhere. `make demo` is unchanged.

`scripts/preview.sh` sets `LABOPS_PREVIEW_LOCAL_SETUP=true`, which makes `scripts/demo-server.js` add the local-setup header nginx normally adds. Nothing else sets it.

### Fixing Proxmox permissions

A token made by hand, or before a feature existed, can lack a privilege that feature needs. Management lists what the token is missing, including the guest agent privilege that **Turn it on for me** uses (`VM.Monitor` on Proxmox 8, `VM.GuestAgent.Unrestricted` on Proxmox 9). **Fix permissions**, there, on the guest setup step and under System, asks for a Proxmox administrator sign-in once and gives the `LabOps` role to the token in use. It changes nothing in LabOps: scope, management and every VM stay as they are. The dialog offers to keep the sign-in, encrypted on the server. With it kept, **Fix permissions** is one click, and **Turn it on for me** fixes a missing permission by itself and carries on. System shows that a sign-in is kept and has **Forget the sign-in**. The `pveum` commands are still offered for people who would rather not type an administrator password into LabOps.

## What has and has not been checked

Checked in a browser against the synthetic demo, at desktop and phone widths: first-run setup, adding a template to the library, deploying, the pending-then-ready instance with its source, start, snapshot, the guest setup tab, the reset, shutdown and bulk-delete dialogs, starting an image build, Activity and System. Screenshots are in [screenshots/redesign](screenshots/redesign). The full test suite passes.

The setup, connect and turn-on-management journey is checked in a browser against a real-mode API and a fake Proxmox over HTTPS with an unvouched certificate (`tests/test_setup_connect_browser.py`), including that connecting and enabling send Proxmox no writes.

The administrator sign-in, both for a first connection and for fixing permissions, is checked in a browser and at the API against the fake Proxmox (`tests/test_proxmox_admin_browser.py`, `tests/test_proxmox_admin_setup.py`). It has not been run against a real Proxmox server, so the ticket sign-in, the role and token calls, and the privilege names for each version are unverified there.

The guest setup journey is checked in a browser the same way, with a loopback HTTPS fixture standing in for the guest (`tests/test_guest_setup_browser.py`).

Not checked against the real thing: a real Proxmox server, a real Guacamole broker, and a real Windows guest. In particular, signing in to Windows through a fingerprint-confirmed certificate, the sign-in check, and the PowerShell commands shown for turning WinRM on have only been exercised against fixtures.
