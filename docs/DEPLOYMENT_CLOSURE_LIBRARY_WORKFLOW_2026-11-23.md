# Deployment closure: template Library workflow

## Scope and source

- Reviewed candidate: `eeb54de269f27dc93901ce333de080e9f59377dc` against live source baseline `695fc038`.
- Reviewed `docs/LIBRARY_WORKFLOW.md` before deployment. The delivered boundary is a persisted catalog over existing allowlisted Proxmox QEMU templates with fresh source validation and the existing clone adapter. ISO upload, application-owned media storage, and VM disk ingestion remain unimplemented.
- Live affected files exactly matched the reviewed `695fc038` blobs before deployment. Existing unrelated Compose overrides and operations files were retained.
- Parent-supplied candidate validation evidence: `make validate` ran 110 tests: 109 passed, 1 skipped.

## Reversible deployment

- Target: `deploy@dev.example`, `/path/to/labops-clean`, Compose project `labops-dev-isolated`.
- Private backup: `/path/to/labops-clean/.deploy-backups/library-eeb54de-20261124T050233Z`.
- The backup contains a private full source/config tar and private copies of `auth.json`, `guest-credentials.enc.json`, and `state.json`, plus SHA-256 evidence.
- Preserved the discovered Compose order: `docker-compose.yml`, `compose.lan-existing.yml`, `compose.guest-credentials.yml`.
- Updated only `docker-compose.yml`, `api/server.js`, `nginx/html/index.html`, `nginx/html/shared.css`, and `nginx/html/shared.js`. UI files were copied without deletion. Built and force-recreated only `api`; nginx, Caddy, Guacamole, guacd, and PostgreSQL were not recreated.
- Lab Resources remained unconfigured and action-disabled. The provider script was not installed or started.

## Readback evidence

- Normal public TLS health: HTTP success, `status=ok`, `mode=real`.
- API container retained the full three-file Compose label order, `proxmox.lab.example:host-gateway`, both expected networks, state/config mounts, external guest credential key, and WinRM CA mounts.
- Guest execution scope remains `101`; template-preparation scope remains empty. Existing mutation configuration was not broadened.
- Authenticated service-key reads succeeded for config, inventory, templates, tasks, Lab Resources, and Library. Library contains 0 entries and 0 instances; nothing was seeded.
- Current Proxmox inventory remained: VM 101 running, VM 200 running, VM 201 stopped, VM 202 running. Available templates: VMID 100 `Victim1` on `pm1` stopped; VMID 102 `unmanaged-endpoint-template` on `pm1` stopped.
- Existing durable tasks remained 2 clone tasks. Semantic SHA-256 values for the user records, encrypted credential records, and old tasks matched the pre-deployment backup. Credential bindings remain `vm:101` and `vm:200`; no credential was decrypted. The on-disk schema-1 state remains unchanged until a later write, while the new process applies empty `library` and `instances` defaults in memory and serves the empty Library.
- Guest credential key, WinRM CA, public TLS certificate, and public TLS key hashes were unchanged.
- Isolated unauthenticated browser verification showed the login dialog and loaded the deployed Library tab/section/button plus `shared.css` and `shared.js`. No owner Library workflow was executed.

## Installed/source/served SHA-256

| File | SHA-256 |
|---|---|
| `docker-compose.yml` | `152fe428c330e264c14af253e7ebd165f24ca3c12fd793423ada499426799fe9` |
| `api/server.js` (source and `/app/server.js`) | `9be7e80973cdac0ece6ca6122739ee07241acbf11ce412f7dfd93bacd73bdd97` |
| `nginx/html/index.html` (source and served) | `d7d59a11a7209e52090c442daa44d6de90a67afd7e6e8acdce88a3fed8a127dc` |
| `nginx/html/shared.css` (source and served) | `82b60d54dcb9008fa0514be58b12887dd0aab66d4d004820c04363ef4d18dd50` |
| `nginx/html/shared.js` (source and served) | `aefd1475e3bb221dad2699f340514cd13649b6b0b16c6bc6bb29fd2d84c27862` |
| `compose.lan-existing.yml` (preserved) | `776a8038ddca3cc1a86d53cf6c701129cef8a96ada163877b65f556fabef3033` |
| `compose.guest-credentials.yml` (preserved) | `99e132a13e4b8f6bd35bf911891807e012aef0a54b4ea92f964f9d6d2bb5c46f` |

## User navigation and remaining gates

1. Open `https://labops.lab.example:19443`.
2. Sign in with the existing administrator account.
3. Select **Library** from the top tab row or the menu.
4. The Library is intentionally empty. Choose **Add existing template** only after selecting either current template VMID 100 or 102 and reviewing name, version, target node/storage, CPU, memory, and clone mode. Registration and deployment are separate confirmed actions.

No registration, deployment, clone/job submission, VM/container action, permission change, network change, provider setup, upload work, or disk-ingestion work was performed. Owner-session registration/deployment remains unexecuted.

## Verification caveat

An initial browser read accidentally reused an existing authenticated local browser profile. It performed only page-load/read activity and no Library or infrastructure action, but refreshed auth-session metadata, so the whole `auth.json` file hash changed. A fresh isolated browser session was then used for the required unauthenticated login/asset check. The administrator user-record semantic hash still exactly matches the private pre-deployment backup.
