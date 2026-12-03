# Lab Bench restoration deployment evidence

Deployment date: 2026-11-23 UTC

Reviewed source: `restore/source-labbench` at `6640f16ba6678a13491ab1e42be01bb7a0c39f9c`

Original source mirror revision: `bfa1cb9e8b4a43b613842bafb5d051ff21dea936`

## Scope and safety boundary

The reviewed Lab Bench runtime and UI were deployed to the existing `labops-dev-isolated` project at `https://labops.lab.example:19443`. No guest job was submitted, no VM action was requested, and no firewall, network, ACL, allowlist, account, credential, key, CA, or persistent-volume setting was changed. The existing VM job scope remains exactly `101`. Security-impacting selections still default off and the workflow does not start or reboot a guest.

The complete existing Compose order was retained:

1. `docker-compose.yml`
2. `compose.lan-existing.yml`
3. `compose.guest-credentials.yml`

The API retained the Dev-local `proxmox.lab.example:host-gateway` forwarder, the writable `labops-state` volume, and read-only mounts for the configuration directory, guest-credential key, and WinRM CA. The Caddy, nginx, Guacamole, guacd, and PostgreSQL containers were not recreated.

Private rollback backup:

`/path/to/labops-clean/.deploy-backups/lab-bench-restoration-20261123T231655Z`

The mode-`0700` backup contains a private project archive, the prior API image ID, and a copy of `/var/lib/labops` containing the existing account/state/encrypted credential records. External key and CA files were not modified.

## Candidate verification

- `make validate`: **99 passed, 1 skipped**. The skip is the optional externally supplied forbidden-secret/tenant test fixture, not a product path.
- Candidate API image build: exit 0.
- Candidate diff against `5a3cbca7e6f3428de2c81b2894ba3709b3904593`: clean under `git diff --check`.
- No critical deployment defect was found in the reviewed source or bounded deployment checks.

## Deployed source and runtime evidence

The installed source hashes equal the reviewed candidate. Key runtime hashes are:

- `api/server.js`: `0b6c4a2df8d6856758473004128c5cad9a0af744a6d4406be4ddced61b78dd24`
- `scripts/lab-bench-guest-runner.js`: `ac3c88e9063292c096fb84280ca8e3f81ba4beef6973d5dbccbac8ed361a9467`
- `proxmox/ansible/lab-bench-configure.yml`: `7a6d8723ed9f580d220422ad35dde7cfc6cabb856b192513e1fadc6932aca305`
- `nginx/html/index.html`: `f3081f94e17d57a0b7892a060ab1a238628a16c6445efc4a7a06c4bf63921f58`
- `nginx/html/shared.css`: `118bc4598a502d4590a37754533a4cec3c435481430f546b2c2de4baf749d8ee`
- `nginx/html/shared.js`: `d828742e46d2bfaf17c8b7fc06a0794e2cb8e44f2a015cd95f39fa44e0f61ea0`

The recreated API container uses image `sha256:b4e8c021472fcf7f1483b1c6e7aa9f1449f474212ffc5cc767e085295cbda1dd`, had restart count 0 at verification, and its packaged server, runner, and playbook hashes equal the installed source. Normal public TLS verification succeeded. `/api/health` returned HTTP success with real mode, and the public `index.html`, `shared.css`, and `shared.js` hashes equal the candidate.

Authenticated read-only service checks returned HTTP 200 for inventory and Lab Bench options. The scoped inventory returned running VMs `101`, `200`, and `202`, plus stopped VM `201`. VMs `100` and `102` are outside the application's current returned scope and were not independently queried. There were zero `lab-bench-configure` tasks after deployment.

## Restored controls and honest status

Both original profile labels are visible: **Unmanaged** and **Managed**. They are labels only; the original presets are not restored and no profile auto-selects controls.

All 15 original control names are exposed by the deployed authenticated options endpoint:

- Agent Setup: Deploy Security-Test Agent; Generate Demo Wallpaper; Install Endpoint Provider.
- OS Essentials: Enable RDP; Disable Windows Firewall; Disable Windows Defender; Disable Windows Update.
- Attack Readiness: Disable LSASS Protection; Disable Credential Guard; Disable SMB Signing; Disable UAC.
- Demo Polish: Enable Auto-Login; Disable Sleep / Screensaver; Archive Desktop Shortcuts; Install Browser.

The exact VM `101` reports deployment state `ready`, confirming that the existing target-bound encrypted credential record, external key, trusted CA, allowlist, and guest-job gate are present without exposing or decrypting the credential. This is readiness only, not proof of WinRM authentication or a Windows outcome.

The security-test agent, endpoint provider, and browser installer remain honestly unavailable because their artifact/provider bindings are unconfigured. The other 12 controls have packaged implementations, but all remain real-Windows unverified. Auto-login intentionally stores the supplied username and reversible password in the guest's Winlogon registry and is appropriate only for an isolated disposable image. Desktop cleanup archives `.lnk` shortcuts instead of deleting them. Ansible exit 0 would prove runner completion, not the requested Windows state; the outcome must be checked separately in the guest.

## Smallest remaining owner acceptance

Using the existing owner account, open the public URL, select **Lab Bench**, choose VM `101`, select one low-impact control such as **Disable Sleep / Screensaver**, review the warnings, and type the exact confirmation `DEPLOY LAB BENCH 101`. Then verify the resulting Windows power/screensaver state inside VM `101`; do not treat task completion alone as outcome acceptance. This owner-session/CSRF action was deliberately not bypassed during deployment.

Still absent by scope: original profile preset semantics, manual-IP targeting, QEMU-agent bootstrap, retry semantics, integrated one-click guest preparation/template finalization, and Lab Resources start/stop controls. Existing Image Factory finalization remains separate and does not prove guest preparation succeeded.
