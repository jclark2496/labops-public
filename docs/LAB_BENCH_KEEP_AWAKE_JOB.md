# Lab Bench keep-awake guest job

## Implemented boundary

This slice adds one browser-triggered outcome only: apply or restore Windows keep-awake settings. It does not expose an arbitrary command, script, URL, package, or QEMU Guest Agent execution API.

The authenticated owner selects one allowlisted running VM, selects the keep-awake toggle, and confirms the exact VM ID. Session authentication, same-origin checks, and CSRF apply before dispatch. The API resolves the address from the existing read-only QEMU Guest Agent network-interface result; a real job requires exactly one usable discovered address.

The allowlisted playbook uses WinRM HTTPS on port 5986 with certificate validation enabled. Apply retains the active scheme's standby/display AC/DC values and the current user's screensaver values in an administrator/SYSTEM-only guest file. Restore reapplies those values and removes the retained file. It does not change power state, firewall, Defender, UAC, update policy, authentication policy, agents, vendors, applications, or Sysprep state.

The API image now packages the fixed runner, fixed playbook, `ansible-core` 2.19.15, `ansible.windows` 3.9.2, `pywinrm` 0.5.0, `requests-ntlm` 1.3.0, and `pyspnego` 0.12.4. The Node/Alpine base image is digest-pinned. The image has no Docker socket and the runner cannot accept an executable or playbook path from a request.

## Per-target credential workflow

Windows credentials are entered in authenticated LabOps from **Windows access** on an allowlisted VM, image-build VM, or template. The status API returns only `saved` or `not-configured` plus a timestamp; username, domain, password, ciphertext, nonce, and authentication results are never returned. Password fields are write-only and cleared after every submit/error. A save is storage status only—not proof that WinRM authentication succeeds.

Each record is bound to one exact allowlisted resource. Clone inheritance is explicit, off by default, and copies a template credential only to the exact requested clone target after successful clone completion. When an image-build VM is successfully finalized, its credential is re-encrypted under the resulting template binding and the image-build binding is removed; a stale template binding is cleared when the image had no credential. LabOps never applies one password globally.

The API encrypts the full username/domain/password payload with Node's platform `AES-256-GCM` implementation, a fresh 96-bit nonce, and authenticated additional data containing the exact target binding. The encrypted store is mode `0600` in the existing persistent LabOps state volume. The separate 32-byte key is read-only, must be mode `0600`, and must live outside the repository/state volume. If an encrypted store exists but its key is missing, wrong, or cannot authenticate every record, API startup fails without rewriting the store.

Safe first deployment (paths are examples; do not run against live until approved):

```bash
install -d -m 0700 "$HOME/.local/share/labops-secrets"
umask 077
openssl rand 32 > "$HOME/.local/share/labops-secrets/guest-credential.key"
chmod 0600 "$HOME/.local/share/labops-secrets/guest-credential.key"
# Copy only the reviewed PUBLIC WinRM CA PEM to an owner-controlled path.
# Never put a guest password in .env, Compose, argv, chat, or this repository.
```

Set `LABOPS_GUEST_CREDENTIAL_KEY_FILE_HOST` and `LABOPS_WINRM_CA_FILE_HOST` to those absolute host paths, then preserve the mandatory base + LAN override and add the credential mount override:

```bash
docker compose -p <project> \
  -f docker-compose.yml \
  -f compose.lan.yml \
  -f compose.guest-credentials.yml \
  config --quiet
```

Use `compose.lan-existing.yml` instead of `compose.lan.yml` when that is the already-deployed LAN override; never omit the deployment's existing override. Back up the encrypted state volume and key separately. Losing either makes the credentials unrecoverable by design.

The selected VM's credential is decrypted only when dispatching the fixed runner. Credential values travel to the runner over stdin and to Ansible through a private inherited file descriptor; they are absent from API responses, durable task progress, logs, and process arguments. WinRM stays HTTPS/5986 with certificate validation mandatory and the CA path controlled only by the server.

## Why QEMU Guest Agent is not the executor

The current Proxmox adapter and documented token role use only `GET agent/network-get-interfaces` with `Sys.Audit` and `VM.Audit`. The service is explicitly not granted guest-agent command execution. The reviewed original source used Ansible/WinRM, while its insecure HTTP transport, ignored certificate validation, browser credentials, and broad command payload were rejected. This slice does not silently add `guest-exec` or broaden the Proxmox token.

## Durable phases and restart behavior

Redacted progress is persisted as `queued → preflight → preparing → verifying → complete/failed`. If the API restarts while submission or execution is in flight, the job becomes `manual-reconciliation` with outcome `ambiguous`; LabOps never automatically repeats it. No task progress contains the username, password, address, CA material, or command output.

## Remaining real-guest gate

Implemented and locally verified: authenticated/CSRF-protected save and update, honest status, per-resource IDOR checks, AES-256-GCM encryption at rest, restart persistence, fail-closed key loss, explicit clone inheritance, write-only browser behavior, and fixed-runner resolution for the selected VM through a disposable certificate-validated HTTPS fixture.

Not performed in this slice: live deployment, live credential entry, VM power/change, network change, or real WinRM authentication. There is intentionally no connection-test button: a safe bounded real-guest test was outside this no-live-change slice. Before real acceptance, an owner must install the separate encryption key and reviewed public CA, enable the Compose override and guest-job flag through the complete existing base + LAN Compose file set, enter the credential directly in the HTTPS LabOps UI, and separately approve one exact disposable allowlisted VM job. Saved status must never be interpreted as proven authentication.

## Packaged readiness

The local API image build completed successfully, followed by installed dependency/version checks, an Ansible playbook syntax check, and the packaged runner against a disposable certificate-validated loopback HTTPS fixture. The full base + LAN + guest-credential Compose merge also validated with an isolated generated env file and disposable key/certificate paths; no production `.env` was read. Missing/disabled credential configurations return explicit unavailable states, and the fixture credential was absent from runner output. These checks establish packaging readiness only; they do not establish live Windows/WinRM acceptance. Live WinRM remains blocked on the approval items above.
