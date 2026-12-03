# Library: audit and proposal (HER-27, phase 1)

Status: **proposal only.** Nothing here ships in a release. `proposal.css` and `panes.js` are a static mock
(synthetic data) rendered inside the real app by `shoot.py`, so it uses the live design tokens.
Screenshots: `lib-before-*` (v0.8.2 today) and `lib-proposal-*`.

## Audit of v0.8.2

Library has six tabs plus a duplicate "Library section" drop-down for narrow screens.

| Tab | What it really is | Where it is used | What is confusing |
| --- | --- | --- | --- |
| Templates | Proxmox VM templates. Some are saved in LabOps with a name, version and default sizes ("entries"); the rest are "loose". | Deploy a machine; Save as new version | "Add template" is a three-way menu where two choices live in other tabs. "Save defaults" and "Guest sign-in" are unexplained. Entries and loose templates look different for no visible reason. |
| Software | Three unrelated sources on one page: built-in (Chrome), Sophos (from the connected tenant), custom (web address + SHA-256 for an agent, endpoint software or browser). | A machine's software install, build prep, the deploy sheet's "Install software" | "Installers" means software here but OS files in the next-but-one tab. Custom items say "Not added" with no hint what they are for. Chrome asks for a target before anything else. |
| Guest sign-ins | Saved Windows/Linux accounts, stored encrypted. | Reused for building, configuring and installing software in machines; also set per template | "Guest" is jargon. The same idea appears as a per-template "Guest sign-in" button and a credential row on each machine. |
| Image builds | A workflow, not a catalog: a VM being built from an ISO, on its way to becoming a template. | Template creation | Looks like an item list but is empty most of the time ("No images are being built"). "Image" is used for builds, disks, ISOs and templates. |
| Installer media | ISOs, drivers (VirtIO), container templates, disk images for import, read from Proxmox storage. Add media downloads from a catalog or a web address. | Image builds (Build an image / Make a build VM) | Called "Installer media" but also holds disk images and container templates. Downloads are only tracked in Activity. Using a file already on Proxmox is a footnote ("upload it under ISO Images and refresh"). |
| Lab services | Services (for example DVWA, Juice Shop) registered by the server, with start/stop. | Lab page (the same list appears there) | Not a Library item at all; shows "Unconfigured" with no way to configure it here. |

Cross-cutting issues: the word "installer" means three different things (OS media, software, Sophos); "image"
means four; every tab uses a different header pattern and empty state; the rail count only counts templates;
nothing says what each section is for or what to do first; the list column ignores most of the page.

The live Mini (v0.8.2) serves the same UI. Its Library data sits behind an owner session, which the agent
doesn't hold, so the live tabs were audited by code and by the demo preview, not on the Mini itself.

## Proposed structure

Four categories, shown as cards that double as the navigation and each say what they are for:

1. **Operating systems.** Installer files for Windows and Linux, drivers, and ready-made disks. Where every machine starts.
2. **Machine templates.** Ready-made machines you deploy copies of. Includes builds in progress ("Being built"
   with plain steps) and Proxmox templates not yet saved in LabOps ("Not saved in LabOps", one click to set up).
3. **Software.** Programs LabOps installs: Built in, From Sophos, Your own. One list, a source label, one action: "Install on a machine".
4. **Sign-ins.** Saved accounts LabOps uses to set machines up.

Lab services leave the Library. They are attack-simulation tools (for example Caldera or Atomic Red Team), so they move to the Lab page as an **Attack tools** section with a one-line purpose; `#/library/apps` redirects there. The per-machine piece (the security-test agent an attack tool runs on targets) stays under Software.

| Today | Proposed |
| --- | --- |
| Templates + Image builds | Machine templates (builds are a "Being built" group) |
| Installer media | Operating systems |
| Software (Built-in, Sophos, Custom installers) | Software (Built in, From Sophos, Your own) |
| Guest sign-ins | Sign-ins |
| Lab services | Lab page → Attack tools (old address redirects) |

### Key UX changes
- Each section has a title, one sentence on what it is for, and "Used when you…" tags.
- One primary **Add** per category, with a clear choice per way of adding. For operating systems:
  **Choose from the catalog**, **Use a web address** (with its SHA-256), **Use a file already in Proxmox** (check storage, it appears).
- Status pills use the 0.8.2 pill style: Ready, Downloading, Download failed (with Try again), Not saved in LabOps, Not added.
- Downloads and builds show progress in the list: state and a bar now, bytes when Proxmox reports them; Activity stays as the log.
- First-run empty state is a three-step guide: get an operating system, make it a template, deploy copies. Each other
  category has its own plain empty state with the one thing to do.
- Plain words only: "machine" for a VM, "web address" for URL, no "guest", "ISO", "entry" or "Proxmox template" in headings.
- Drop-downs and focus rings follow 0.8.2: `:focus-visible` only, no container outlines, `select` styled like inputs.
- Counts on each card and one consistent count in the rail.

### Not in the mock (phase 2 if approved)
Real wiring, routes (`#/library/os` etc. with redirects from the old tab names), the download progress bytes, narrow-screen layout,
sign-ins and the Add sheets restyled to match, a keyboard test for the category tabs, and docs/screenshots.

## Built in 0.9.0

The structure above shipped as the 0.9.0 draft: real sections and routing (`#/library/os`, `templates`, `software`,
`signins`, with old addresses `media`, `builds`, `guests`, `installers` and `apps` redirected), the Add operating system
menu (catalog, web address with SHA-256, file already in Proxmox), New template, the first-run guide, status pills,
in-list progress for downloads (state and bar, no byte counts) and builds (steps and bar), and Attack tools on the Lab
page. The static mock in this folder is kept for reference only.
