# LabOps durability/parity-slice verification report

Verified: 2026-11-21 11:09 CST

Parent commit: `37766bb` (45-test parent suite previously verified)

Scope: bounded operator-run guest preparation/generalization restoration

## Outcome

The bounded slice passes offline verification. No real Proxmox host, Windows/Linux guest, remote Ansible execution, PowerShell mutation, Guacamole deployment, image pull, container start, deployment, target, or immutable-source write was used. These workflows are packaged for operator execution and are not live-guest verified.

Implemented and verified:

- Mode-`0600`, schema-validated task/session state written through atomic replacement plus file/directory sync; Compose stores it in a dedicated named volume.
- Persistent bounded task history and restart recovery for safe read-only Proxmox task polling.
- Clone submission and follow-up phases that record ambiguity before mutation windows, never blindly repeat an uncertain submission/configuration write, and expose `manual-reconciliation` through Tasks and `/api/recovery`.
- Durable console expiry and startup reconciliation limited to exact resources named in this state file under its random owner ID.
- Remote name verification before deletion; arbitrary Guacamole users/connections are neither wildcard-scanned nor removed.
- No guest password, platform key, broker credential, or Guacamole auth token in durable state or audit output.
- Corrupt state fails closed without replacing the evidence or starting the server.
- Public parity matrix now separates original **Implemented**, **Instructions only**, and **Not found** evidence from clean-product status. Persistent task history and multi-cluster support are explicitly **Not found** in the audited original, not claimed as original gaps.
- Private exact anchors were appended to the provenance report outside the repository; the public matrix contains sanitized structural anchors only.
- Running allowlisted QEMU VMs are queried through the read-only guest-interface endpoint; loopback, link-local, unspecified, invalid, and duplicate addresses are removed.
- Inventory clears addresses on absent-agent/upstream error, and the UI labels the source without claiming reachability or filling any connection target.
- Safe WinRM HTTPS bootstrap for execution inside one disposable Windows guest: Server Authentication certificate validation, non-exportable operator-owned key creation, exact ownership marker for certificate replacement, scoped Domain/Private firewall rule, Basic authentication disabled, and unencrypted WinRM disabled.
- Separate Windows preparation and destructive Sysprep generalization playbooks, each guarded by an exact per-host acknowledgement and validated WinRM HTTPS inventory settings. No Defender/UAC/firewall-profile/update weakening, embedded account, first-boot password, or download task was restored.
- Local `scripts/guest-preparation.py` entrypoint requires explicit `--execute`, rejects group/pattern target expressions, applies an Ansible host limit, supplies no password CLI field, suppresses child output, and writes only mode-`0600` JSONL lifecycle metadata beneath a mode-`0700` ignored directory.
- Linux preparation remains available as a bounded clean-product counterpart. No original Linux generalization workflow was source-backed, so none was invented or claimed as parity.
- Image-factory UI, README, operator guide, and parity matrix describe the actual entrypoint, destructive gate, workflow matrix, test boundary, and lack of real-guest validation.

## Verification evidence

| Gate | Result |
| --- | --- |
| Parent baseline suite | PASS — 45 tests at parent `37766bb` before this slice |
| Current unit/integration suite | PASS — 52 tests with externally supplied forbidden term; no skips |
| Guest runner boundary | PASS — review-only performs no subprocess call; bad acknowledgement and group/pattern targets refuse before dispatch; mocked execute suppresses stdout/stderr and retains only safe metadata |
| Ansible syntax | PASS — Windows preparation, Windows generalization, and Linux preparation playbooks parsed with `ansible-playbook --syntax-check`; no guest connection occurred |
| PowerShell | Static contract PASS; local PowerShell parser unavailable, and the bootstrap was not executed |
| Crash/restart tests | PASS — running task resumes; clone submission/follow-up ambiguity is retained and not repeated; expired console is revoked after restart |
| Corrupt-state test | PASS — startup fails closed and leaves the corrupt file unchanged |
| Owner-scope broker test | PASS — exact owned resources removed; unrelated user/connection preserved |
| Secret persistence/log tests | PASS — generated guest/broker credentials and auth tokens absent |
| State permissions | PASS — state file `0600`, parent directory `0700` |
| Fake Proxmox/Guacamole adapters | PASS — disposable local CAs, verified HTTPS, actual API boundary |
| Guest IP adapter | PASS — HTTPS fake Proxmox, exact QEMU endpoint, auth forwarding, IPv4/IPv6 normalization/filtering, absent-agent empty state |
| Compose config | PASS — generated scratch environment; config-only, no pull/start |
| JavaScript syntax | PASS — `make validate` Node checks |
| Diff hygiene | PASS — `git diff --check` |
| Gitleaks | PASS — all reachable Git history and working tree |
| Sanitization/deny scan | PASS — no private source paths/anchors, private-key blocks, or non-empty sensitive assignments in repository files |

## Source-backed remaining original parity backlog

1. WSL-specific setup/bootstrap.
2. Safe settings workflow without browser disclosure of stored secrets.
3. Platform update/rollback.
4. Real disposable-guest acceptance for the packaged WinRM/Ansible workflows (validation gap, not an unimplemented package).

## Ranked next bounded source-backed slices

1. WSL-specific prerequisite/bootstrap workflow without unexpected package installation or host-service changes.
2. Safe settings workflow without browser disclosure of stored secrets.
3. Platform update/rollback with durable rollback state and a separately reviewed operator gate.

## Wizard/LAN candidate close verification — 2026-11-22 19:42 CST

This later candidate check is source-only and supersedes the earlier test-count statement for the current working tree, not the historical durability-slice evidence above.

| Gate | Result |
| --- | --- |
| Full validation | PASS — `LABOPS_FORBIDDEN_TERM=<externally supplied> make validate`; 72 tests in 17.326s, no skips, plus Node syntax checks |
| Synthetic authenticated setup journey | PASS — disposable browser administrator session saved a masked dedicated token, used verified mock HTTPS and fixed read-only `GET` paths, saved allowlists, activated the adapter, read scoped inventory, restarted, restored settings, and kept mutations disabled despite `LABOPS_MUTATIONS_ENABLED=true` in the restart environment |
| Pairing/Host/Origin/cookie/CSRF | PASS — hermetic tests cover the named HTTPS origin, exact host/origin, secure strict cookies, setup CSRF, failed-account validation without pairing consumption, and pairing-file deletion after successful first-admin creation |
| Compose syntax/topology | PASS (config only) — synthetic required values, no secrets printed; explicit Caddy LAN publish, loopback base nginx publish, unpublished API/database, and internal broker/database networks asserted from rendered Compose JSON |
| Gitleaks | PASS — v8.30.1; 13 reachable commits and working tree, redacted mode, no leaks |
| Supplied forbidden-term scan | PASS — no case-insensitive matches |
| Diff hygiene | PASS — staged and unstaged diff checks |
| Browser evidence | LIMITED — existing synthetic Settings screenshot visually preserves the approved dark layout and contains no secret; demo-mode screenshot only |

The packaged Caddy/nginx stack was **not** started. No LAN listener, certificate issuance/trust, DNS, firewall, Dev deployment, remote push, real credentials, or Proxmox request occurred. Static Compose validation and mock HTTPS adapter tests do not establish LAN product acceptance; separate-client runtime verification remains blocked on deployment approval.

## Disposable LAN/browser acceptance — 2026-11-22 20:53 CST

This later run supersedes only the source-only LAN/browser limitation above. It did not alter either existing Dev installation, any trust store, network configuration, account, or real infrastructure.

| Host / purpose | Project path and Compose project | Verified binding |
| --- | --- | --- |
| Main (`Mac mini`, `192.0.2.194`) disposable fixture | `~/Documents/Projects/labops-lan-acceptance-a145749e`; `labops-lan-fixture` | `127.0.0.1:19444 -> 19444/tcp`; base nginx `127.0.0.1:18081 -> 8080/tcp` |
| Dev (`dev.local`, `192.0.2.69`) original LAN acceptance | `~/Documents/Projects/labops-lan-acceptance-a145749e`; `labops-lan-acceptance` | `192.0.2.69:19443 -> 443/tcp`; base nginx `127.0.0.1:18081 -> 8080/tcp` |
| Dev original stable isolated app | `/path/to/labops-clean`; `labops-dev-isolated` | `127.0.0.1:18080 -> 8080/tcp` |

- Main completed a fresh disposable pairing → administrator creation → login → dashboard → logout → login → Settings journey. Assertions confirmed no certificate interstitial, no rendered pairing code or password, visible synthetic-demo/read-only boundaries, and no unexpected console errors. The one pre-authentication `401` resource message was expected. Screenshots are in the private scratch evidence directory `labops-lan-browser-evidence/fixture/`.
- The fixture exposed a browser blocker in the setup username HTML pattern under Chromium's Unicode Sets (`v`) interpretation. The pattern now expresses hyphen as a separate alternative and has a regression test.
- Main used only Chromium's leaf-SPKI allowlist flag against the disposable fixture. This is a narrowly scoped certificate exception for automated acceptance, **not** OS/browser trust enrollment and **not** a normal trusted-browser result.
- Main separately reached the original Dev LAN origin with the original public CA file `~/.hermes/cache/scratch/labops-lan-acceptance-dev-local-root.crt`: HTTPS root returned `200`, `/api/health` returned `status=ok, mode=demo`, and the served root SHA-256 was `52f9db5aceb15857fac7abf49552befa5bb859b487825098c5423de9cf9ee545`.
- Original Dev public-root SHA-256 fingerprint: `F4:DA:46:27:B5:80:9B:5B:40:69:6B:0F:13:3D:6A:15:CE:DB:69:31:A2:E5:76:9A:DF:C0:27:43:3C:E4:D8:C1`. Disposable Main fixture root fingerprint: `30:C0:FE:B5:D0:B9:7F:50:82:71:8A:6E:01:D1:F5:8B:07:CC:A3:66:7D:35:14:91:33:29:08:24:C3:0D:F4:24`.
- Caddy logged `root certificate trust store installation disabled`; no CA was imported. The fixture HTTP bytes matched its checkout `nginx/html/index.html` SHA-256 (`7f625738097ce5704df71e7adad43ad5a78922a6a093c020aa0f462d72ea51ae`). After evidence capture, the Main fixture was torn down with its synthetic account, volumes, networks, and `18081`/`19444` listeners removed; both original Dev listeners remained up.
- The forbidden-term validation gate passed all 77 tests with no skips. No real Proxmox request was made.

The smallest remaining user gate is explicit approval to import the authenticated original Dev public root into the intended client's trust store, followed by the same journey in a fresh normal browser with no certificate flags. Real Proxmox read-only acceptance remains a separate later gate requiring an approved endpoint, dedicated token, private CA if applicable, and exact scope.

## Lab Bench keep-awake packaging close — 2026-11-23 14:12 CST

This local-only close packaged the already-reviewed keep-awake runner; it did not deploy or change a VM, Windows guest, Proxmox host, network, trust store, credential, or running Compose project.

| Gate | Result |
| --- | --- |
| API image build | PASS — `labops-api:lab-bench-packaging`, image ID `sha256:2b70698f90f3453f9941e8727d28ae25e0eddeba70198288f211744d5e4133ed`, non-root `node` user |
| Packaged runtime | PASS — `ansible-core` 2.19.15, `ansible.windows` 3.9.2, `pywinrm` 0.5.0, `requests-ntlm` 1.3.0, and `pyspnego` 0.12.4 found in the built image |
| Fixed playbook | PASS — packaged `lab-bench-keep-awake.yml` passed `ansible-playbook --syntax-check`; no guest connection was attempted |
| Packaged runner fixture | PASS — built-image runner completed against a disposable certificate-validated loopback HTTPS fixture; expected request body/auth arrived and the fixture secret was absent from stdout/stderr |
| Default-off/fail-closed | PASS — guest jobs are disabled by default; disabled and missing-credential states are explicit and unavailable |
| Compose | PASS — base, LAN, and existing-LAN merged configs render; the credential/config mount is read-only; existing overrides were not edited |
| Full validation | PASS — 87 tests with an externally supplied forbidden-term probe; no skips, plus Node syntax checks |
| Security/diff hygiene | PASS — Gitleaks found no leaks across 21 commits and the working tree; fixture leak scan and staged/unstaged diff checks passed |

Live Windows/WinRM acceptance remains pending credential-design approval, one privately provisioned NTLM reference and trusted CA, and explicit approval to use a disposable Windows guest. No credentials were invented or bootstrapped.
