# What's new in LabOps

Each section below is what LabOps shows in **System → Software updates → What's new**, and the release
notes for that version. Write it for people using LabOps: what they can do now, in plain words.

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
