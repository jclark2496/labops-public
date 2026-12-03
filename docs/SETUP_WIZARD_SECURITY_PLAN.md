# Setup wizard: bounded implementation and security plan

## Slice shipped here

This slice keeps the approved LabOps shell and adds an authenticated, read-only Proxmox onboarding flow under **Settings**:

1. a local owner generates a short-lived, one-use pairing code;
2. the browser uses that code at the configured named HTTPS origin before it may create the first administrator;
3. an authenticated administrator stores one HTTPS Proxmox origin and a dedicated API token in a private server-side dotenv file;
4. **Test connection** performs only fixed Proxmox `GET` requests with verified TLS and reports transport/TLS, authentication, effective read privileges, and discovered node/VM/storage resources truthfully;
5. the administrator selects an explicit node, VM/template, and storage allowlist and reviews the resulting read-only configuration before saving it.

The slice never enables mutations, changes listeners, installs certificates, edits DNS/firewalls/routers, creates Proxmox ACLs, accepts root passwords, follows redirects, or connects to a real host during tests.

## Storage and process boundary

`LABOPS_SETTINGS_FILE` is a server-owned dotenv file compatible with `scripts/manage-settings.py --config`. Browser writes use the same fixed key set, mode-`0600` atomic replacement, directory fsync, and mode-`0700`/`0600` timestamped private backups as the local settings manager. Secrets are accepted only in request bodies, are never returned by status/test/review responses, and are excluded from audit fields and errors. The UI clears the token-secret field after submission and uses no browser storage.

After the administrator saves a scope, **Validate and apply read-only settings** repeats the fixed-path HTTPS diagnostics, verifies that the saved scope is a subset of the discovered resources, and hot-switches the in-process operations adapter. The private settings file records that activation and the API restores it on restart. This browser path always writes `LABOPS_MUTATIONS_ENABLED=false`; restored wizard settings keep mutations disabled even if the process environment requests mutations. Existing browser accounts remain in the same private state volume.

## LAN origin and first-owner trust

LAN support is based on a configured canonical origin, not client IP or the API's loopback socket:

- `LABOPS_PUBLIC_ORIGIN=https://labops.example.lan` is an exact, named HTTPS origin. The API rejects a mismatched `Host` or browser `Origin` for session-changing requests.
- `LABOPS_SECURE_COOKIES=true` is mandatory for pairing/LAN mode; session/setup cookies remain `HttpOnly; SameSite=Strict; Secure`.
- `compose.lan.yml` packages a Caddy `tls internal` edge on an explicitly required LAN bind address. Caddy alone publishes the LAN HTTPS port, forwards only on the Compose `frontend` network, and leaves the API/database unpublished. The base frontend remains explicitly bound by `LAB_BIND_ADDRESS`; the documented safe LAN overlay keeps that base publish on loopback.
- Source and Compose validation do not enable the listener, install or trust Caddy's local CA, create DNS, or change a firewall. Those actions remain operator-controlled deployment gates.
- `LABOPS_SETUP_MODE=pairing` disables the old frontend-marker claim path. `make lan-pairing` runs the bundled `scripts/setup-pairing.js` inside the API image against the private state volume; it writes only a salted hash and expiry and prints the one-use code once. The browser exchanges the code for a short-lived setup cookie/CSRF grant. Successful account creation consumes the pairing record. There is no default password or remotely retrievable bootstrap secret.

The existing local-marker setup remains for the current loopback-only development path. It must not be treated as LAN trust and is not the documented LAN mode.

## Endpoint/SSRF threat model

The Proxmox destination is not a generic proxy:

- only an HTTPS origin with no credentials, path, query, or fragment is accepted;
- only ports `443` and `8006` are accepted;
- redirects are never followed;
- requests use a fixed bounded method/path set and discard unneeded response fields;
- hostname resolution occurs before connection; all answers must be unicast, must not be loopback/link-local/multicast/unspecified, and must not equal an address assigned to the LabOps host;
- private RFC1918/ULA addresses are intentionally allowed because private Proxmox is the product use case;
- localhost names and common cloud metadata names/addresses are blocked;
- the validated address is pinned into the TLS request while certificate hostname verification remains against the configured hostname, limiting DNS-rebinding/time-of-check changes;
- response size and time are bounded, TLS verification cannot be disabled. Trust comes from either an operator-configured private CA path or a certificate an administrator confirmed in the browser by SHA-256 fingerprint (see "Administrator-confirmed certificate" below).

These controls cannot identify every sensitive service on a private network. Port restriction, fixed Proxmox paths, required Proxmox-shaped JSON, authentication, and owner-only access are additional layers; operators should still use a dedicated management VLAN and narrow egress policy.

## Diagnostics contract

The test returns separate states instead of a single green badge:

- **TLS/transport:** verified, or a generic certificate/network/timeout failure;
- **authentication:** accepted only after a Proxmox API response using the token;
- **permissions:** reports the effective audit privileges observed from `/access/permissions`; LabOps never offers to grant them;
- **resources:** sanitized node, QEMU VM/template, and storage identifiers found by fixed read-only calls.

A partial result stays partial. No result implies mutation readiness. `LABOPS_MUTATIONS_ENABLED=false` is written on every browser save.

## Administrator-confirmed certificate

Added on `redesign/lab-library-flow` at the owner's direction, so that a stock Proxmox install can be connected without a terminal. It replaces the earlier rule that trust is only ever operator-provisioned.

- The connection test reports a transport failure as a fixed reason code (`certificate-untrusted`, `certificate-name`, `certificate-expired`, `certificate-changed`, `refused`, `timeout`, `unreachable`, `not-https`, `not-proxmox`, `ca-file`, `failed`). Raw error text is not returned.
- For the certificate reasons, LabOps performs one TLS handshake that sends no request and no token, and returns the presented certificate's SHA-256 fingerprint, subject, issuer and validity for the administrator to compare with Proxmox.
- `PUT /settings/proxmox/certificate` requires an administrator session and CSRF, accepts only a SHA-256 value, and stores it only if it equals the certificate presented at that moment. It is written to the private settings file as `PROXMOX_CERT_SHA256` and audited. Saving a different address clears it.
- With a confirmed certificate, LabOps opens the TLS socket itself, compares the presented certificate with the stored value in constant time, and only then hands the socket to the HTTP client. A mismatch closes the socket before any request is written.
- The only two handshakes that skip chain verification are the read-only probe and that pre-checked socket. `tests/test_distribution.py::test_server_security_contract` pins this: exactly two occurrences, each in a function that never writes to the socket or references the token.
- A confirmed certificate is not re-verified for name or expiry; identity rests on the exact certificate. When Proxmox renews it, the connection stops and the administrator confirms again.
- Still excluded: disabling verification, trusting on first use without confirmation, creating Proxmox ACLs, and accepting a Proxmox password. The token commands shown in the interface are text for the operator to run.

Verified against a fake Proxmox over HTTPS with an unvouched certificate (`tests/test_proxmox_certificate.py`, `tests/test_setup_connect_browser.py`). Not verified against a real Proxmox server, and the `pveum` commands were not run on one.

## Management enabled from the browser

Added on `redesign/lab-library-flow` at the owner's direction. It replaces the earlier rules that every browser save writes `LABOPS_MUTATIONS_ENABLED=false` and that restored settings stay read-only.

- `GET /settings/management` and `PUT /settings/management` require an administrator session; the PUT also requires CSRF. The service key is refused.
- Enabling requires the exact phrase `ENABLE MANAGEMENT` and the administrator's current password, checked with the same hash and address rate limit as sign-in. A wrong password is audited. Disabling needs neither.
- It applies only to a browser-made connection that is currently active. Demo mode and a server-file connection are refused.
- Enabling writes `LABOPS_MUTATIONS_ENABLED=true` to the private settings file and installs it. It makes two Proxmox reads at most (permissions and the resource list) and no writes.
- The optional range for new instances (`LABOPS_NEW_VM_IDS`) must be at most 10,000 IDs, contain no selected template, and, when it is a new range, contain no existing Proxmox guest. Deleting (`LABOPS_DELETE_NEW_VMS`) is limited to that range; for a browser-made connection the environment's delete allowlist is not used.
- The range stays in the VM allowlist after management is turned off, so instances made through LabOps remain visible; every change route still refuses while management is off.
- Saving a connection, confirming a certificate, saving scope, or applying always writes management off.
- The switch persists across restart. A browser-made connection ignores the process-level `LABOPS_MUTATIONS_ENABLED` in both directions.
- Per-action confirmation phrases, allowlist checks and task semantics are unchanged.
- The token permission report treats a privilege as present if the token has it on any path, so it can be optimistic for narrowly scoped tokens. It is advice; Proxmox makes the decision.

Covered by `tests/test_management_enablement.py` and `tests/test_setup_connect_browser.py` against a fake Proxmox. Not exercised against a real Proxmox server.

## Sign-in key and console settings from the browser

Added on `redesign/lab-library-flow` at the owner's direction. Two earlier rules change: the encryption key no longer has to be provisioned outside the state volume, and a console no longer requires `LABOPS_CONSOLE_ENABLED` plus a hand-edited credentials file.

- **Key.** With no `LABOPS_GUEST_CREDENTIAL_KEY_FILE`, the first saved sign-in creates 32 random bytes in an owner-only file, `guest-credential.key`, beside the state file. This protects saved sign-ins when the encrypted store is copied or backed up alone. It does not protect against someone who can read the whole state directory; an operator-provided key elsewhere remains the stronger option and takes precedence. A store without its key still fails closed at startup.
- **Console settings.** `GET/PUT/DELETE /vms/{id}/console-target` and `GET /console-targets` require an administrator session (and CSRF for changes). The VM must be in scope. Settings are encrypted in the same store under a `console:{id}` binding. Passwords are never returned.
- **Address.** Entered or picked by the administrator, never chosen by LabOps. Loopback, link-local, metadata and the LabOps host's own addresses are refused, as are the names of the stack's own services.
- **Sign-in.** RDP can reference the instance's saved Windows sign-in, resolved at connect time, or carry its own. VNC carries a password.
- **Opening a console** is otherwise unchanged: exact `OPEN CONSOLE {id}` confirmation, a running in-scope VM, a per-session broker user limited to one connection, expiry and cleanup.
- **RDP certificate.** `ignore-cert` is `false` unless an administrator set `acceptSelfSignedCertificate` on that instance's browser-saved RDP settings. It is off by default, per instance, RDP only, shown in the interface, and recorded in the audit log when saved and on each session (`certificateChecked`). It does not apply to the server-file mapping, to VNC, or to any Proxmox, WinRM or broker connection.
- **Availability.** A console is offered when the broker settings are valid. `LABOPS_CONSOLE_ENABLED=true` with a credentials file still works and is used for instances with no browser-saved settings.

- **Broker network path.** guacd is attached to `guacd-net` (internal, shared with the Guacamole web application) and to `console-egress`, a bridge that only guacd is on, with inter-container traffic disabled, used to reach instances over RDP or VNC. Nothing is published from guacd; port 4822 stays unpublished, and the broker and database networks stay internal. On a Linux Docker host, processes on the host itself can still reach a container's bridge address, as with any bridge network. `tests/test_compose_networks.py` pins this layout.

Covered by `tests/test_console_setup.py` and `tests/test_setup_connect_browser.py` against fake Proxmox and Guacamole services. Not exercised against a real Guacamole broker or a real Windows guest.

## Remaining gates

- run the packaged Caddy/nginx overlay on a disposable host, enroll Caddy's local CA on a separate client, and verify the named HTTPS origin from that client before calling LAN access accepted;
- document and test platform-specific DNS/certificate-trust/firewall procedures without silently changing the host;
- CA file upload remains unbuilt; an administrator-confirmed certificate (below) now covers the common self-signed case, and `PROXMOX_CA_FILE` still works;
- complete a disposable real-Proxmox read-only acceptance run; hermetic tests use a temporary CA and mock HTTPS server only;
- review multi-admin authorization and settings-change audit/rotation before adding account management or any mutation onboarding.

## Candidate verification boundary

Verified locally on 2026-11-22 without starting the Compose stack or contacting Proxmox:

- `LABOPS_FORBIDDEN_TERM=<externally supplied> make validate`: **PASS**, 72 tests, no skips.
- The authenticated synthetic journey passed against a disposable CA and mock HTTPS Proxmox service: save a masked token, perform fixed `GET` diagnostics, save scope, apply read-only settings, read inventory through the active adapter, restart, and restore the active settings while forcing mutations off.
- Pairing tests cover exact named HTTPS `Host`/`Origin`, secure `HttpOnly; SameSite=Strict` cookies, CSRF, one-use setup grants, and deletion of the pairing record only after first-admin creation succeeds.
- `docker compose -f docker-compose.yml -f compose.lan.yml config --quiet` passed with synthetic required values. Parsed topology assertions confirmed only Caddy has the explicit LAN publish, nginx's base publish is loopback in the checked configuration, API/database services are unpublished, and internal broker/database networks remain internal.
- Gitleaks 8.30.1 found no leaks in 13 reachable commits or the working tree; the case-insensitive supplied forbidden-term scan found no matches; `git diff --check` and `git diff --cached --check` passed.
- The existing synthetic Settings screenshot was visually inspected for the preserved dark UI and secret-free fields. It is demo-mode UI evidence only, not proof of the authenticated apply journey or packaged LAN runtime.

Not verified: container image build/pull/start, Caddy certificate issuance or client trust, a real LAN listener/client, DNS/firewall behavior, or a real Proxmox host. The LAN deliverable remains a source/configuration candidate until those separately approved runtime checks are completed.

## Guest setup under one authorization

For a connection made in the browser, guest setup has no switch or ID list of its own. `guestPolicy()` in `api/server.js` is the single place this is decided:

- **Browser-made connection.** Guest setup is allowed when management is on and the settings file carries `LABOPS_GUEST_SETUP=true`. It applies to the instances and image builds the connection's scope already covers. `LABOPS_GUEST_JOBS_ENABLED`, `LABOPS_GUEST_JOB_VM_IDS` and `LABOPS_TEMPLATE_PREPARATION_VM_IDS` are not consulted.
- **Connection from the server's configuration file.** Those three variables apply exactly as before.

`LABOPS_GUEST_SETUP` is written only when an administrator turns management on with their password and the phrase, in a version whose dialog names guest setup. A settings file from an earlier version has management on without it, so guest setup stays off until the administrator reviews management once. Turning management off, or changing the connection, certificate or scope, removes it.

What was consolidated, and what was kept:

| Gate | Browser-made connection |
| --- | --- |
| `LABOPS_GUEST_JOBS_ENABLED` | Replaced by management |
| `LABOPS_GUEST_JOB_VM_IDS` | Replaced by the connection's instance scope |
| `LABOPS_TEMPLATE_PREPARATION_VM_IDS` | Replaced by the connection's template scope |
| `LABOPS_WINRM_CA_FILE` | Optional. A certificate confirmed per guest is used when there is none |
| `LABOPS_*_ARTIFACT_URL` / `_SHA256` | Optional. Installers can be added in the browser |
| Deleting (ID range, own checkbox) | Kept as its own boundary |
| Typed phrases for delete, rollback, reset, Sysprep, guest changes | Kept |
| Fixed list of guest changes, no free-form command | Kept |

### Trusting a guest's WinRM certificate

A Windows guest's WinRM HTTPS listener normally presents a certificate it made for itself, reached by IP address. Neither a chain check nor a name check can succeed, so LabOps verifies the certificate itself:

- `POST …/guest-setup/check` opens a TLS handshake to port 5986, reads the certificate and closes. No request is sent.
- `PUT …/guest-setup/certificate` stores the SHA-256 only if the guest presents that certificate at that moment. It is kept per instance in `guest-setup.json` (owner-only, not secret) beside the state file.
- For a job, the runner opens a listener on loopback inside the API container. Each connection through it is forwarded to the guest only after the guest's certificate matches the stored SHA-256, compared in constant time. Ansible talks to that listener. If the certificate differs, nothing is forwarded and the job fails.
- An operator-installed certificate authority (`LABOPS_WINRM_CA_FILE`) still works and is used for any guest without a confirmed certificate. Verification is never switched off.

The loopback hop between Ansible and the listener is plain HTTP inside the container; the hop to the guest is TLS. This has been exercised against a fixture, not against a real Windows guest.

### Address

A guest job's destination is never taken from the request. It is the single IPv4 address the QEMU guest agent reports, or the address an administrator saved for that instance's remote console, or one of those chosen by the administrator when there are several.

### Sign-in check

The check signs in once with `ansible.windows.win_ping` and reports `accepted`, `rejected`, `unreachable` or `unknown`. The runner reads the playbook output only to tell those apart; it is not logged or returned. The result is held in memory and cleared when the sign-in is replaced.

### Installers

An installer is an `https://` address with no embedded sign-in, a SHA-256, and for the agent the `https://` server it reports to. Values from the server's configuration win and are never echoed. Adding one in the browser needs an administrator session and the password again. Guest-setup option listings report only whether an installer is present.

### Turning WinRM on through the guest agent

`POST …/guest-setup/winrm` asks Proxmox to run one fixed PowerShell script in the guest through the QEMU guest agent (`agent/exec`). It needs management on, an administrator session and the phrase. The script is a constant in `api/server.js`; nothing from the request reaches it. It enables remoting, creates a self-signed certificate and an HTTPS listener if there is none, opens port 5986 in Windows Firewall, and prints the SHA-256 of the listener's certificate. It does not enable Basic authentication, unencrypted traffic or the HTTP port in the firewall.

The reported SHA-256 arrives over the already-verified Proxmox connection. LabOps then reads the certificate presented on port 5986 and stores the fingerprint only if the two match. This replaces the manual comparison; it does not skip it. A mismatch, a failed script or a listener that does not answer leaves the guest untrusted.

This is the one place LabOps runs something in a guest through Proxmox instead of over WinRM or SSH. It is unverified against a real Windows guest. The first real run confirmed that Proxmox refuses `agent/exec` for a token without the guest agent privilege.

### One-time Proxmox administrator sign-in

`POST /settings/proxmox/admin-setup` needs an administrator session and CSRF token like the rest of `/settings/proxmox`. It takes a Proxmox user name and password, and for a first connection the address and, when no authority vouches for the certificate, the fingerprint the person confirmed. It does a fixed sequence over the same verified or fingerprint-pinned transport as every other Proxmox call:

1. `POST /access/ticket`. An untrusted certificate fails the handshake, so the password is not sent before the fingerprint is confirmed. A two-factor challenge is refused, not worked around.
2. Read `/version` and `/access/roles`. The privileges LabOps wants are a constant list; names this Proxmox version does not have are dropped by comparing with its `Administrator` role.
3. Create the role `LabOps`, or add what it lacks. It never loses a privilege here.
4. First connection: create `labops@pve` if missing, create a token for it (a new name if `labops` is taken, since another install may be using it), grant the role on `/`, and save the connection read-only with nothing in scope, exactly as a hand-typed token is saved.
5. Repair: grant the role on `/` to the user of the token in use, and to the token itself when it has separated privileges. No LabOps setting is written. In Proxmox a grant on a more specific path replaces what is inherited, so the role is also added at every path where that user or token already has an entry of its own (for example `/vms` or a pool). The first real run failed without this: the role was granted on `/` while the token had a narrower role lower down, and Proxmox kept refusing. Management's privilege list applies the same rule, counting a VM privilege only when it is present on every path where the token can see VMs.

Unless the person chooses to keep it, the password is held for the one sign-in request and not stored. It is never logged, audited or returned, and the ticket is discarded when the request ends.

**Keeping the sign-in.** The dialog offers to keep the administrator sign-in on the server (ticked by default, because this is built for test labs). It is then sealed with the server's own key, the same AES-256-GCM sealing used for guest sign-ins, in `proxmox-admin.json` (0600) beside the state file. It is tied to the one Proxmox address it was given for and ignored for any other. It is used only for the fixed repair steps above: when the owner clicks **Fix permissions**, and when Proxmox refuses the WinRM guest agent request for a missing permission, in which case LabOps repairs and retries once. If Proxmox rejects it, LabOps deletes it and asks again. `DELETE /settings/proxmox/admin-credential` and the **Forget the sign-in** button under System remove it. This is a root-level Proxmox credential at rest on the LabOps server, protected by a key on the same disk; anyone who can read both can use it. Clear the box to avoid that. The token secret goes only into the private settings file. Failed sign-ins count against the same rate limit as LabOps logins. The audit record names the LabOps user, the Proxmox administrator, the token ID and the number of privileges.

What this does not do: it does not turn management on, widen what LabOps can see, or act on any VM. The role is granted across Proxmox (`/`), which suits a lab; limiting it to a pool is not built. A password vault integration (1Password, Bitwarden, macOS Keychain or similar) for this sign-in and the other stored secrets is on the backlog below.

### Backlog

- **Secret vault.** Let LabOps read the Proxmox administrator sign-in, Windows and Linux guest sign-ins, the Sophos credential and installer secrets from a vault (1Password, Bitwarden, macOS Keychain, or a generic provider) instead of typing them in, and optionally keep its own token there.
- **Scope the Proxmox role to a pool** instead of `/` when setting up or repairing permissions.
- **Template ID range and bridges from the browser**, so image builds work on a browser-made connection.
