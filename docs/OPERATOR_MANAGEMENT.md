# Operator management workflows

These workflows preserve the original operator outcomes while removing browser-side secret editing, in-process Git/shell execution, automatic host installation, and live checkout reset. They are local operator tools; the API has no route that invokes them.

## WSL prerequisite review/bootstrap

From an existing clone inside WSL:

```bash
make wsl-review
```

Review is the default and changes nothing. The report verifies WSL, warns about `/mnt/<drive>` clones, reports a small prerequisite set, and gives Docker Desktop WSL Integration guidance. It does not enable WSL, install Docker Desktop, clone a repository, build images, generate config, or start services.

If the report identifies missing apt prerequisites, review the exact list and use the acknowledgement printed by the helper:

```bash
python3 scripts/wsl-bootstrap.py --execute \
  --ack "INSTALL LABOPS WSL PREREQUISITES"
```

Execution refuses non-WSL and Windows-mounted repository paths. It installs only missing `make`, `git`, or `python3` packages. Windows feature enablement and initial distribution creation remain explicit Microsoft/Docker prerequisite procedures because they require host elevation and often a reboot.

## Secret-safe local settings

```bash
make settings-status
python3 scripts/manage-settings.py set PROXMOX_URL --value https://proxmox.example.invalid:8006
python3 scripts/manage-settings.py set PROXMOX_TOKEN_SECRET
```

Secret values are accepted only through hidden, repeated terminal input. Status reports only `configured (masked)` or `unset` for secret fields. The helper validates a fixed key schema and selected types/ranges, rejects newline/NUL injection, writes a mode-`0600` temporary file, fsyncs it, and atomically replaces `.env`. The prior file is retained mode `0600` under ignored mode-`0700` `.labops/settings-backups/`.

Backups contain the prior private configuration and must stay on the operator workstation. Do not copy `.labops`, `.env`, generated console mappings, certificates, or other private runtime material into Git, release archives, or staged update checkouts. After a change, run `make preflight`; restart separately only after review and approval.

The System view intentionally provides nonsecret mode/gate status and these operator instructions only. There are no secret fields, reveal controls, save routes, test-credential routes, or update buttons.

## Reviewed platform update and rollback

The update helper never fetches, pulls, switches or resets the live checkout, starts services, or deploys. The target must already exist in the local object database and be supplied as a full lowercase 40-character commit SHA.

1. Review the exact revision and changed paths:

   ```bash
   python3 scripts/platform-update.py review --revision <40-character-commit-sha>
   ```

2. Stage the exact revision after using the printed acknowledgement:

   ```bash
   python3 scripts/platform-update.py stage --revision <sha> --execute \
     --ack "STAGE LABOPS UPDATE <first-12-sha-characters>"
   ```

   This requires a clean live checkout, creates an ignored separate worktree in `.labops/updates/`, runs the full validation suite, validates Compose, and performs `docker compose build --pull=false`. It does not copy `.env` or other ignored private runtime files. A failed staging checkout is retained for inspection rather than erased.

3. After reviewing the staged checkout and results, retain immutable rollback/approval refs:

   ```bash
   python3 scripts/platform-update.py approve --revision <sha> --execute \
     --ack "APPROVE LABOPS REVISION <first-12-sha-characters>"
   ```

   This creates `refs/labops/rollback/<timestamp>-<old-sha>` and `refs/labops/approved/<target-sha>`. It still does not activate the revision. Activation is deliberately a separate site-specific deployment procedure because service ownership, persistence, health checks, and traffic cutover are not source-backed by this repository.

4. To prepare a retained rollback candidate, stage and validate the retained ref in another separate worktree:

   ```bash
   python3 scripts/platform-update.py rollback --ref refs/labops/rollback/<retained-ref> --execute \
     --ack "STAGE LABOPS ROLLBACK <first-12-resolved-characters>"
   ```

   This does not run `git reset`, overwrite the live tree, or deploy. Inspect the candidate and use the same separately approved site-specific cutover procedure.

## Intentional interaction changes

| Original interaction | Clean interaction | Parity qualification |
| --- | --- | --- |
| Windows batch file elevated itself, enabled/installed WSL, cloned/pulled, then handed off to installation | Existing WSL clone runs a no-change review; a gated helper installs only missing apt prerequisites; Windows feature/Docker enablement and clone remain explicit | **Outcome-preserving safe replacement**, not restored one-click Windows host installation |
| WSL helper installed packages and automatically ran the product installer | WSL helper never builds, generates config, starts containers, or deploys | **Prerequisite/bootstrap parity only**, with automatic handoff intentionally removed |
| Settings UI accepted and saved environment fields, including secrets | Local schema-validated helper uses hidden secret input and masked status; browser shows nonsecret status/guidance only | **Settings-management outcome restored through local workflow**, not browser editing parity |
| Update API executed fetch/pull/Compose directly in the live repository | Operator supplies an exact existing commit; separate worktree validates and builds; approval retains refs | **Review/stage/rollback outcome restored**, not in-product one-click update parity |
| Rollback overwrote the live tree from a stored hash | Retained Git ref is staged and preflighted in a separate checkout; live cutover remains separately approved | **Rollback preparation restored**; live activation/rollback is an acceptance/deployment gap |

No UI control is presented as a working editor or updater when the action is intentionally operator-run.
