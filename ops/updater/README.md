# LabOps updater

The updater applies new LabOps versions to a running Docker Compose stack with a rollback safety net.
It is part of the default stack (`docker-compose.yml`), so every install, whether through the installer,
the manual `make` path or an upgrade of an existing install, runs it. **Upgrade** and **Roll back** in
System -> Software updates work with no command line.

## Existing installs

Nothing to do. `ops/updater/compose.updater.yml` is now an empty stub so an older `COMPOSE_FILE` that
still names it keeps working, and the installer drops it from `COMPOSE_FILE` on its next run. The next
`docker compose up -d` (or the installer) starts the `updater` service.

## What the helper can reach

The helper holds the Docker socket, which is root-equivalent on the host, so it is boxed in as far as
Docker allows:

- **No network** (`network_mode: none`). It can't reach the internet or your LAN; image pulls are done by
  the Docker daemon, not the container.
- **Read-only project files.** The checkout is mounted read-only at `/compose`. The only writable host
  file is `.env`, where it records `LABOPS_API_IMAGE` after a good upgrade or rollback.
- **Only the `updates/` folder** of the state volume is read or written; that's how it talks to the API.
- **Minimal capabilities.** All Linux capabilities are dropped except `CHOWN`, `DAC_OVERRIDE` and `FOWNER`
  (to write status files the API can read), and `no-new-privileges` is set.
- **One service, one image family.** It only ever recreates the `api` service of its own Compose project
  and refuses any image outside `LABOPS_UPDATE_IMAGE_REPO` (default `ghcr.io/jclark2496/labops:<semver>`)
  or the local `labops-api:rollback` tag.
- **The script is mounted read-only** from `ops/updater/labops-updater.sh` and runs on the stock
  `docker:27-cli` image.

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
| `updater.json` | updater | heartbeat every few seconds; tells the UI the helper is running |
| `update-settings.json` | API | channel and the last release check |

## Alternative: host-side runner (no socket in any container)

If you prefer not to mount the Docker socket into any container, set `updater` to `scale: 0` in a local
override (or `docker compose stop updater`) and run `labops-updater.sh` directly on the host
under launchd or systemd with `LABOPS_UPDATE_DIR` pointing at the same `updates/` directory and
`LABOPS_COMPOSE_DIR` at the checkout. The API side is identical.
