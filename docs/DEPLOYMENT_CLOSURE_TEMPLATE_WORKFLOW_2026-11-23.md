# Template Workflow Deployment Closure — 2026-11-23

## Scope and source

- Candidate deployed: `695fc03823ad4c0d44b7856b29c1daf1dc554fdd` (`Fail closed template preparation scope`).
- Source checkout: `~/Documents/Projects/labops-restoration-candidate`.
- Target: `deploy@dev.example:/path/to/labops-clean`, Compose project `labops-dev-isolated`.
- Public origin: `https://labops.lab.example:19443`.
- Deployment copied only the candidate runtime/UI files changed after the installed `6640f16` baseline: `docker-compose.yml`, `api/Dockerfile`, `api/server.js`, `nginx/html/index.html`, `nginx/html/shared.css`, `nginx/html/shared.js`, and `scripts/lab-bench-guest-runner.js`.
- The live runtime files matched commit `6640f16` byte-for-byte before deployment. The pre-existing `.labops-install-source-sha` marker was stale at `5c842afdddc9332e7d0730999e2da3062bbea0cf`; it is now `695fc03823ad4c0d44b7856b29c1daf1dc554fdd`.
- No push, network/firewall change, VM/template operation, job submission, account impersonation, or cookie access occurred.

## Reversible backup

- Private backup: `/path/to/labops-clean/.deploy-backups/template-workflow-20261123T234822Z`
- Backup manifest: `b9c99f7e8ac205c84e66a03919c7b1ebbe3a4510453442e1993982bd1be3cf70`
- Backup contains the affected runtime/UI files, all three Compose files, private `.env`, source marker, config directory, encrypted state-volume archive, guest credential key, and WinRM CA. Directory and contents are owner-only.

## Independent source verification

- `make validate`: 104 tests, 103 passed, 1 skipped (the intentionally optional external-secret test).
- API image build from repository-root context: passed.
- Packaged runtime smoke check: Ansible executable, fixed guest runner, Lab Bench playbook, and Windows generalization playbook present; Node syntax checks passed.
- Local verification image manifest: `sha256:7cfcf99f7529eb1e02cdb0718c85ecbe94702fb800b551c600f61d30f4bacc70`.
- Remote deployed API image manifest: `sha256:94576180bc735dc97b6584802a870a2526e325afecaa56f8ce877c0560b738a8`.

## Deployment and preservation

- Full Compose invocation retained, in this order: `docker-compose.yml`, `compose.lan-existing.yml`, `compose.guest-credentials.yml`.
- Full merged Compose config validated before recreation.
- Only the API container was rebuilt/recreated; nginx serves the updated bind-mounted UI. All six project services are running.
- Dev-local Proxmox forwarder mapping remains `proxmox.lab.example:host-gateway`.
- Config, credential key, WinRM CA, and state mounts remain present with the key/CA/config read-only.
- `LABOPS_TEMPLATE_PREPARATION_VM_IDS=` is explicitly empty.
- `LABOPS_GUEST_JOB_VM_IDS=101` is unchanged.
- Encrypted credential store was preserved without decryption: pre/post SHA-256 `2a518003d4cc5cc6b2eefdc69a0a06805bce20d8ffa194364da547ca2fdaccfc`, mode `0600`, size 590 bytes.
- Guest credential key was preserved: pre/post SHA-256 `aa691509984f61b693334879e34fb9a2a5b63699e6f5145a8bc882cc1a8562ca`, mode `0600`, size 32 bytes.
- WinRM CA was preserved: pre/post SHA-256 `cdf9dcb368c6c5ced70eb7f81f9982a5f52288d62593b9359b7ae731f2a1e940`, mode `0600`, size 1484 bytes.

## Live verification

- Public normal-trust TLS health: HTTP success, `status=ok`, `mode=real`.
- Authenticated read-only inventory: HTTP 200, 1 node, 4 VMs (`101,200,201,202`).
- Authenticated config: HTTP 200, real mode, existing global mutations gate reports enabled; template preparation capability reports `false` because its dedicated scope is empty.
- Existing VM 101 guest-deployment status remains `ready`; no job was submitted.
- Provider bindings are all unconfigured: agent `false`, endpoint `false`, browser `false`.
- Task readback: 2 existing tasks, 0 template-preparation tasks, 0 manual-reconciliation tasks.
- Packaged runner and both required playbooks are readable in the deployed API container.

### Served/source SHA-256

| File | SHA-256 |
|---|---|
| `docker-compose.yml` | `aa95f467b7010305e9debdafaaa5309de5c15a54cc6c8eee21c8fd2eb8710650` |
| `api/Dockerfile` | `dca37b532299bb8b5afd56aa0c7af82040ce948a0d308dc10ac47ab28b2323f5` |
| `api/server.js` | `4d06ccead2a80e6a22d2e7987977cb6b6882df276dcdfe0aeffaba698922e8db` |
| `nginx/html/index.html` (also publicly served) | `c8092be2c98bb3c53bb2336d7acda145d8a91e388547b3e13836a50c4e4500c4` |
| `nginx/html/shared.css` (also publicly served) | `46e86468786fd5bbccb48c35e7fc42f4a271f09d1cf85863eaa13bdf3b825db1` |
| `nginx/html/shared.js` (also publicly served) | `1498b52fe09e8b2b0aa9dbebd6c714eecf6ab0994a816b27fe2800fc770b4a74` |
| `scripts/lab-bench-guest-runner.js` | `b7e03be7e238e8f51fbdc8ace9a4b0217a61fce7222f1f60e0b592f6a9e42445` |
| `compose.lan-existing.yml` | `776a8038ddca3cc1a86d53cf6c701129cef8a96ada163877b65f556fabef3033` |
| `compose.guest-credentials.yml` | `99e132a13e4b8f6bd35bf911891807e012aef0a54b4ea92f964f9d6d2bb5c46f` |
| `proxmox/ansible/lab-bench-configure.yml` | `7a6d8723ed9f580d220422ad35dde7cfc6cabb856b192513e1fadc6932aca305` |
| `proxmox/ansible/generalize-windows.yml` | `2d46026d40a8f759b89dab79ee456d72c3f479d1d7d720f7541a1c99e3929237` |

## Remaining gates

- Template preparation remains unavailable until a VM is deliberately added to the dedicated preparation allowlist; VM 101 was not added.
- Agent, endpoint, and browser providers remain unconfigured.
- No live Windows preparation/Sysprep acceptance has been run.
- An interrupted/ambiguous preparation blocks finalization, but no owner-audited preparation-specific recovery action exists yet.
- Global mutation capability was already enabled and remains enabled; this deployment did not broaden any allowlist or exercise any mutation.
