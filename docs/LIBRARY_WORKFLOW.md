# LabOps Library

## Implemented boundary

The Library is a persisted catalog over existing, allowlisted Proxmox QEMU templates. A catalog entry stores:

- a LabOps name and version;
- the source Proxmox template VMID plus its observed node/name at registration;
- reviewed clone defaults: target node, image storage, CPU, memory, and full/linked clone mode.

Registration performs a fresh allowlisted template lookup. Every Library read validates the source again and reports missing or changed source metadata without deleting the catalog record. LabOps stores only the catalog record in its owner-private durable state file. The source template and all source disks remain in Proxmox; registration accepts no host path or URL, and LabOps never deletes a source template.

Deployment requires an authenticated administrator session, same-origin CSRF, mutation enablement, allowlists, and the exact `DEPLOY <name>@<version> TO <vmid>` confirmation. It dispatches the existing template clone adapter rather than introducing another clone implementation. The resulting durable clone task carries both `libraryEntryId` and `instanceId`. The persisted instance moves from `deploying` to `ready`, `failed`, or `manual-reconciliation` with that task. An ambiguous clone submission blocks another dispatch to the same VMID until the existing evidence-based reconciliation workflow resolves it. Failed or ambiguous instances, catalog metadata, and source templates are retained.

Fixture tests are not live infrastructure acceptance. The browser test uses synthetic demo inventory. The adapter contract tests use a disposable certificate-validated fake Proxmox HTTPS API and assert the real request path/fields. No live Proxmox, VM, container, SSH, credential store, or provider download is touched; media tests use local fixtures for the catalog sources.

## Editing, removing and versions

- **Edit** (`PUT /api/library/<id>`, confirmation `UPDATE <name>@<version>`) changes the name, version, changelog and clone defaults. Only the LabOps record changes, and the defaults are checked against the same allowlists as registration.
- **Remove** (`DELETE /api/library/<id>`, confirmation `REMOVE <name>@<version>`) forgets the record. The response names the template LabOps left in Proxmox (`templateRetained`). Instances already deployed keep running.
- **Save a VM as a new version** (`POST /api/library/<id>/versions`, confirmation `SAVE <vmid> AS <name>@<version>`) needs a stopped, allowlisted VM, a free ID in the template range, a new version and a changelog. LabOps asks Proxmox for a full clone on the entry's storage, converts the clone to a template, then records a new entry linked to the previous one (`family`, `previousEntryId`, `changelog`, `madeFromVmid`) with the same clone defaults. The source VM is not changed. Each step is part of one durable `template-version` task in Activity. If Proxmox refuses the conversion, the task fails, says so, and no version is added. If LabOps restarts while submitting the conversion, the task waits for manual reconciliation instead of guessing.
- Every entry returns its `history`, newest first. The Templates list shows the newest version of each entry and how many versions it has.

## Media: catalog, custom addresses and disk images

**Add media** asks Proxmox to download a file into an allowlisted storage with `download-url`. Proxmox fetches the file itself; LabOps never stores it. Every download is a durable `media-download` task in Activity. Failures keep the reason Proxmox gave, for example a checksum mismatch, a refused address or a full storage.

The built-in catalog (`GET /api/media/catalog`) is fixed in `api/media.js`. It holds the Kali installer; Windows Server 2022, 2019 and 2016, Windows 11 Enterprise, Windows 11 LTSC 2024 and Windows 10 Enterprise 22H2 evaluation media; the VirtIO drivers for Windows; and Ubuntu 24.04 and 26.04 server and desktop. When you choose an entry, LabOps resolves the current file over https, checking every redirect against the source's own hosts:

| Source | How the file and checksum are found |
| --- | --- |
| Ubuntu | The release's `SHA256SUMS`, newest point release |
| Kali | The current installer from the image index; the SHA-256 from Kali's own mirror redirector |
| Windows evaluation | Microsoft's evaluation link, followed to a Microsoft host. You must accept the evaluation terms; the panel shows the expiry (180 days for Server, 90 for client editions) |
| VirtIO | The stable version, pinned to its versioned archive address |

Windows and VirtIO publish no checksum LabOps can read. For those, LabOps streams the file once and records its SHA-256 for that exact address (trust on first use). Later downloads of the same address pass that SHA-256 to Proxmox, which refuses a file that doesn't match. Choosing **Fingerprint it again** replaces the record when a vendor publishes a new file at the same address.

**A custom address** must be https and comes with a pasted SHA-256, or LabOps refuses it. Its confirmation is `ADD MEDIA <filename> TO <storage>`; catalog downloads use `ADD MEDIA <catalog id> TO <storage>`.

**Disk images** (`qcow2`, `raw`, `vmdk`, or an `ova` appliance) are downloaded as `import` content. Disk images need Proxmox 8.4 or later and OVA needs 8.3 or later. LabOps reads the version and explains what is needed if it is too old. **Make a build VM** (`POST /api/image-builds/from-disk`, confirmation `IMPORT <file> AS <vmid>`) creates a VM in the template range with the disk attached using `import-from`. The Linux preset uses SCSI; the Windows preset uses UEFI, an EFI disk and TPM 2.0 and boots from SATA. An optional cloud-init drive can be added. For an OVA, LabOps uses Proxmox's `import-metadata` and keeps only validated settings and disks inside that OVA; Proxmox's warnings are shown on the task. From there it is a normal image build.

Uploading a file from a browser is not part of LabOps; use Proxmox's own upload.

### Permissions

Downloading needs `Datastore.AllocateTemplate` on the target storage and `Sys.AccessNetwork` on the node. Proxmox versions without `Sys.AccessNetwork` accept `Sys.Audit` plus `Sys.Modify` on `/`. **Set up Proxmox for me** adds both privileges to the LabOps role, and **Fix permissions** checks them. Without them the Library still lists media and points to the fix.

## In the interface

Open **Library**. The **Templates** tab lists library entries first, then Proxmox templates that are not in the library yet. **Add to library** on a template (or the button at the top) opens a panel for the name, version, and clone defaults. **Deploy** on an entry opens the deploy panel with a suggested VM ID and those defaults filled in; the interface sends the `DEPLOY <name>@<version> TO <vmid>` phrase when you press the panel's button. The new instance appears on **Lab** as deploying, then ready, and names the entry it came from. The entry's panel lists its instances and version history and has **Edit**, **Remove** and **Save a VM as a new version**; a stopped instance has **Save as new version** too. The **Installer media** tab has **Add media** and, for disk images, **Make a build VM**. See [INTERFACE_GUIDE.md](INTERFACE_GUIDE.md).

## Next stages (not implemented)

### Dedicated Linux Proxmox VM for LabOps hosting

Provision a dedicated Linux VM only after explicit live approval. Define sizing, OS source, network/TLS origin, backup/restore, application data mounts, encryption-key placement, Proxmox API-token scope, updates, and rollback. Package and smoke-test the complete runtime there, then perform owner-session browser acceptance separately from live deployment authorization. This repository does not claim that VM exists or that LabOps is hosted in it.
