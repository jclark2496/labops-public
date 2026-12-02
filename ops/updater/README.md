# LabOps updater

The updater applies new LabOps versions to a running Docker Compose stack with a rollback safety net.

## Safety model

The **API container is never given the Docker socket.** Instead:

1. In **System -> Updates**, an owner clicks **Upgrade**.
2. The API validates the target (real semver, strictly newer) and writes an *intent file*
   (`intent.json`) to a shared volume (`LABOPS_UPDATE_DIR`, default `/var/lib/labops/updates`).
3. A small, separately reviewed **`labops-updater` sidecar** — the only component with the Docker
   socket — watches that file and performs:
   - tag the currently-running image as `labops-local-https:rollback-auto` (last-good),
   - `docker pull` the target image,
   - recreate the `api` service (`compose up -d --no-deps api`),
   - poll `/health`; on HTTP 200 -> `status=success`,
   - on failure -> retag last-good and recreate (**auto-rollback**) -> `status=rolled-back`.
4. The sidecar writes `status.json`, which the UI reads to show progress and the **Roll back** button.

This confines Docker-socket privilege to one tiny auditable unit (`labops-updater.sh`, ~120 lines)
instead of the whole application API.

## Enabling the sidecar (opt-in)

```sh
docker compose -f docker-compose.yml -f ops/updater/compose.updater.yml up -d
```

The override mounts `/var/run/docker.sock`, the compose project read-only, and the shared updates
volume. It is **not** part of the default compose file, so the socket is never mounted unless an
operator explicitly turns the updater on.

## Alternative: host-side runner (no socket in any container)

If you prefer not to mount the Docker socket into any container, run `labops-updater.sh` directly on
the host under launchd/systemd, pointed at the same `LABOPS_UPDATE_DIR`. The API side is identical;
only the execution environment differs. This is the recommended option on a single-host Mac mini
deployment where launchd is already managing the stack.
