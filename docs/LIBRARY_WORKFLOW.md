# LabOps Library: template-backed first slice

## Implemented boundary

The Library is a persisted catalog over existing, allowlisted Proxmox QEMU templates. A catalog entry stores:

- a LabOps name and version;
- the source Proxmox template VMID plus its observed node/name at registration;
- reviewed clone defaults: target node, image storage, CPU, memory, and full/linked clone mode.

Registration performs a fresh allowlisted template lookup. Every Library read validates the source again and reports missing or changed source metadata without deleting the catalog record. LabOps stores only the catalog record in its owner-private durable state file. The source template and all source disks remain in Proxmox; this workflow accepts no host path or URL and never automatically deletes a source.

Deployment requires an authenticated administrator session, same-origin CSRF, mutation enablement, allowlists, and the exact `DEPLOY <name>@<version> TO <vmid>` confirmation. It dispatches the existing template clone adapter rather than introducing another clone implementation. The resulting durable clone task carries both `libraryEntryId` and `instanceId`. The persisted instance moves from `deploying` to `ready`, `failed`, or `manual-reconciliation` with that task. An ambiguous clone submission blocks another dispatch to the same VMID until the existing evidence-based reconciliation workflow resolves it. Failed or ambiguous instances, catalog metadata, and source templates are retained.

Fixture tests are not live infrastructure acceptance. The browser test uses synthetic demo inventory. The adapter contract tests use a disposable certificate-validated fake Proxmox HTTPS API and assert the real request path/fields. No live Proxmox, VM, container, SSH, credential store, or provider download is touched.

## In the interface

Open **Library**. The **Templates** tab lists library entries first, then Proxmox templates that are not in the library yet. **Add to library** on a template (or the button at the top) opens a panel for the name, version, and clone defaults. **Deploy** on an entry opens the deploy panel with a suggested VM ID and those defaults filled in; the interface sends the `DEPLOY <name>@<version> TO <vmid>` phrase when you press the panel's button. The new instance appears on **Lab** as deploying, then ready, and names the entry it came from. The entry's panel lists its instances. Entries cannot be edited or removed, because no API exists for it, and the panel says so. See [INTERFACE_GUIDE.md](INTERFACE_GUIDE.md).

## Next concrete stages (not implemented)

### 1. ISO upload and application-owned media storage

Define one configured, allowlisted Proxmox content storage as the destination; stream authenticated uploads directly to a fixed adapter without accepting arbitrary host paths or remote URLs; enforce filename/type/size/quota; compute SHA-256 while ingesting; persist provenance, uploader, storage volume ID, and lifecycle state; verify the resulting Proxmox volume; and expose explicit owner-confirmed deletion with reference checks. Never auto-delete media when a catalog entry or instance fails.

### 2. VM disk ingestion

Add a separately reviewed ingestion job for supported disk formats. Stage into application-owned storage, checksum and inspect before import, bind import to one allowlisted target VM and storage, track conversion/import as durable tasks, and retain both source and catalog evidence on failure. Do not expose arbitrary server filesystem paths, shell commands, or download URLs.

### 3. Dedicated Linux Proxmox VM for LabOps hosting

Provision a dedicated Linux VM only after explicit live approval. Define sizing, OS source, network/TLS origin, backup/restore, application data mounts, encryption-key placement, Proxmox API-token scope, updates, and rollback. Package and smoke-test the complete runtime there, then perform owner-session browser acceptance separately from live deployment authorization. This repository does not claim that VM exists or that LabOps is hosted in it.
