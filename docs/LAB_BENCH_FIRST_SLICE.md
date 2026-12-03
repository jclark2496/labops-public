# Lab Bench first vertical slice

## Scope

This slice restores only the original-style **target → profile → grouped outcomes → review** shell. It is a local preview and is not a full UI restoration, guest-preparation pipeline, template-finalization pipeline, or deployment.

The approved provisional profile names are **Demo Base** and **Managed Baseline**. Both are vendor-neutral placeholders. Managed Baseline does **not** mean protection is installed, configured, licensed, or detected.

## Capability state

### Working in this slice

- The authenticated, allowlisted VM inventory supplies the target picker.
- VM name, ID, power state, and discovered address state are shown without inventing reachability.
- Profile choice and review update locally.
- Profile and grouped-option definitions come from authenticated `GET /api/lab-bench/options`.
- Existing allowlisted template cloning remains available in its separate section when the existing mutation gate is enabled. Clone does not prepare the guest.
- The original deep-blue canvas, compact grouped controls, cyan state language, and orange deploy placement are preserved.

### Original first-slice boundary (superseded only for keep-awake)

- Deploy remains disabled unless the server-side credential reference is ready and the keep-awake outcome is selected. No other guest outcome has a request handler.
- Manual IP entry is omitted until address validation and credential ownership are designed.
- No browser credential fields exist.
- Remote Desktop preparation is labeled **operator-run · unverified**. The current playbook primitive exists, but the browser cannot dispatch it and no real guest acceptance has occurred.

### Added in the next bounded slice

- One owner-authenticated, CSRF-protected keep-awake apply/restore guest job with exact target confirmation.
- A mode-`0600` server-side credential-reference provider; no browser credential field or durable credential value.
- Certificate-validated WinRM execution through one fixed allowlisted playbook, plus a mocked HTTPS end-to-end fixture.
- The API image packages pinned Ansible/Windows/NTLM runtime dependencies, the fixed runner, and the fixed playbook. Compose keeps the separate guest-job gate default-off and mounts the private credential file read-only.
- Redacted durable progress and restart-to-ambiguous behavior with no automatic replay.

See `LAB_BENCH_KEEP_AWAKE_JOB.md`. The packaged image and loopback fixture are locally verified. Real guest acceptance remains blocked on one explicitly provisioned credential reference, its trusted CA, and owner approval to use a disposable booted guest.

### Still missing

- Windows eligibility, WinRM HTTPS trust, and guest reachability preflight.
- Wallpaper generation/application.

- File-preserving desktop organization. The planned outcome must move or group files only; it must never delete user files.
- Checksummed allowlisted application artifacts and installation.
- Preparation → generalization → verified shutdown → template conversion orchestration.
- Real disposable-Windows-guest acceptance and resulting desktop verification.

### Excluded

- Auto-login.
- Windows Update disabling or pausing.
- Firewall, endpoint security, credential-policy, UAC, or other security weakening.
- Agent deployment.
- Vendor integration, installer fetching, product state, and external vendor APIs.
- Attack tooling or attack-readiness controls.

## Existing backend primitives mapped

| Primitive | Current boundary | Possible later use |
| --- | --- | --- |
| Authenticated inventory and QEMU guest-agent address discovery | Read-only and allowlisted | Target resolution and preflight evidence |
| Operator-run Windows preparation playbook | HTTPS WinRM, exact acknowledgement, static/mocked acceptance only | Reviewed job runner after credentials and trust are designed |
| Operator-run Windows generalization | Separate destructive acknowledgement | Finalization phase after preparation succeeds |
| Durable infrastructure task store and redacted progress | Proxmox operations only | Reuse its state/restart semantics, not its mutation shortcuts |
| Stopped build-VM template conversion | Existing allowlisted API mutation | Final phase only after verified shutdown |
| Brokered RDP session | Existing private server-side mapping | Post-preparation inspection; not proof of preparation success |

## Next bounded vertical slice — credentials required separately

Do not enable Deploy until this slice is reviewed and a credential design is approved.

1. Define one allowlisted Windows guest-job schema: target VM ID, resolved address evidence, profile version, four safe optional outcomes, operator identity, and exact confirmation.
2. Choose credentials separately from the UI implementation:
   - preferred: server-side credential provider or external secret manager reference;
   - possible: one-use in-memory submission with no browser persistence, logs, command-line exposure, or durable plaintext;
   - prohibited: invented credentials, repository secrets, local/session storage, reversible image credentials, or disabled TLS verification.
3. Preflight Windows eligibility, running state, address freshness, WinRM HTTPS certificate validation, and allowlist membership without changing the guest.
4. Add durable redacted phases with restart-safe reconciliation: queued → preflight → preparing → verifying → complete/failed/ambiguous. Never repeat an uncertain mutation automatically.
5. Implement only approved non-destructive outcomes: wallpaper, keep-awake, file-preserving desktop organization, and checksummed allowlisted application install. Keep Remote Desktop scoped and off by default until real acceptance.
6. Test against a disposable guest, then add post-run evidence and RDP inspection. Only after this passes should the orange Deploy action become enabled.
7. Add template preparation/finalization as a later slice: prepare → generalize → verify stopped → convert. Keep phase-specific failure and manual reconciliation visible.

## Deployment hold

Do not deploy this slice before parent review of source, tests, and desktop/mobile screenshots. Any later deployment must preserve the current public HTTPS route and use the complete deployed Compose file set—both Compose files in their recorded order—rather than recreating from one file. No live VM, Proxmox, guest, network exposure, account, or production service was changed by this slice.
