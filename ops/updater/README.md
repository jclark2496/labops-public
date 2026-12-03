# LabOps updater

The updater applies new LabOps versions to a running Docker Compose stack with a rollback safety net.
It is optional: without it, System -> Software updates still checks for releases and shows how to update by hand.

## Turn it on

```sh
python3 scripts/install.py --updater
```

This adds `ops/updater/compose.updater.yml` to `COMPOSE_FILE` in `.env` and starts the `updater` service,
so every later `docker compose up -d` keeps it. To do it by hand, append `:ops/updater/compose.updater.yml`
to `COMPOSE_FILE` in `.env` and run `docker compose up -d`.

## Safety model

The **API container is never given the Docker socket.** Instead:

1. In **System -> Software updates**, an owner clicks **Upgrade**.
2. The API checks that the updater is running (its heartbeat in `updater.json`), that the target is a real
   semver strictly newer than the running version, and that the image is `ghcr.io/jclark2496/labops:<version>`.
   It then writes an *intent file* (`intent.json`) into the shared state volume (`/var/lib/labops/updates`).
3. The **`labops-updater` sidecar**, the only component with the Docker socket, watches that file and:
   - tags the image the api container runs now as `labops-api:rollback` (last good),
   - pulls the target image (or uses it if it is already loaded locally, for offline hosts),
   - recreates the `api` service on it (`docker compose up -d --no-deps api`),
   - waits for `/health`; on success records `LABOPS_API_IMAGE=<image>` in `.env` and writes `state=success`,
   - on failure recreates the last good image (**auto-rollback**) and writes `state=rolled-back`.
4. **Roll back** recreates `labops-api:rollback`. It is offered once an upgrade has happened.

The web UI ships inside the API image and is published into the `labops-web` volume that nginx serves, so
an upgrade or rollback always changes the UI and API together. The sidecar refuses any image outside
`LABOPS_UPDATE_IMAGE_REPO` (default `ghcr.io/jclark2496/labops`).

## Files in the state volume (`updates/`)

| File | Written by | Purpose |
| --- | --- | --- |
| `intent.json` | API | the requested upgrade or rollback |
| `status.json` | updater | progress and result of the last request |
| `updater.json` | updater | heartbeat every few seconds; tells the UI the helper is installed |
| `update-settings.json` | API | channel and the last release check |

## Alternative: host-side runner (no socket in any container)

If you prefer not to mount the Docker socket into any container, run `labops-updater.sh` directly on the host
under launchd or systemd with `LABOPS_UPDATE_DIR` pointing at the same `updates/` directory and
`LABOPS_COMPOSE_DIR` at the checkout. The API side is identical.
