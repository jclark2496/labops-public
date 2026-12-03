#!/usr/bin/env sh
# LabOps updater sidecar.
# The ONLY component granted the Docker socket. It watches a shared intent file written by the LabOps
# API (which has no socket) and performs a safe compose upgrade/rollback with a health check.
#
# Upgrade intent:
#   1. Tag the image the api container runs now as labops-api:rollback (last good).
#   2. Pull the target image (or use it if it is already loaded locally, for offline installs).
#   3. Recreate the api service on the target image and record LABOPS_API_IMAGE in .env.
#   4. Wait for /health; on success write state=success.
#   5. On any failure, recreate on the last good image again (auto-rollback), state=rolled-back.
# Rollback intent: recreate on labops-api:rollback.
#
# Env:
#   LABOPS_UPDATE_DIR        shared dir with intent.json / status.json / updater.json (default /state/updates)
#   LABOPS_COMPOSE_DIR       project directory mounted into this container (default /compose)
#   LABOPS_COMPOSE_PROJECT   compose project name
#   LABOPS_API_SERVICE       compose service name (default api)
#   LABOPS_UPDATE_IMAGE_REPO only images from this repository are accepted (default ghcr.io/jclark2496/labops)
#   LABOPS_POLL_SECONDS      interval (default 5)
set -eu

DIR="${LABOPS_UPDATE_DIR:-/state/updates}"
INTENT="$DIR/intent.json"
STATUS="$DIR/status.json"
HEARTBEAT="$DIR/updater.json"
COMPOSE_DIR="${LABOPS_COMPOSE_DIR:-/compose}"
PROJECT="${LABOPS_COMPOSE_PROJECT:-labops}"
SERVICE="${LABOPS_API_SERVICE:-api}"
REPO="${LABOPS_UPDATE_IMAGE_REPO:-ghcr.io/jclark2496/labops}"
POLL="${LABOPS_POLL_SECONDS:-5}"
ROLLBACK_TAG="labops-api:rollback"
UPDATER_VERSION=2

log() { echo "[labops-updater] $(date -u +%FT%TZ) $*"; }

json_escape() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g' | tr -d '\n\r'; }

write_status() {
  state="$1"; msg="$(json_escape "$2")"; id="${3:-}"
  tmp="$STATUS.tmp.$$"
  printf '{"state":"%s","message":"%s","intentId":"%s","rollbackAvailable":%s,"updatedAt":"%s"}\n' \
    "$state" "$msg" "$id" "$(rollback_available)" "$(date -u +%FT%TZ)" > "$tmp"
  chmod 0644 "$tmp"; mv "$tmp" "$STATUS"
}

heartbeat() {
  tmp="$HEARTBEAT.tmp.$$"
  printf '{"updater":"labops-updater","version":%s,"project":"%s","rollbackAvailable":%s,"seenAt":"%s"}\n' \
    "$UPDATER_VERSION" "$(json_escape "$PROJECT")" "$(rollback_available)" "$(date -u +%FT%TZ)" > "$tmp"
  chmod 0644 "$tmp"; mv "$tmp" "$HEARTBEAT"
}

rollback_available() { docker image inspect "$ROLLBACK_TAG" >/dev/null 2>&1 && echo true || echo false; }

# Compose resolves relative bind mounts (./config, ./nginx/conf) against the project directory, and the
# Docker daemon needs those as host paths. Expose the mounted project at its real host path.
HOST_DIR=""
prepare_project_dir() {
  # Host-side runner (launchd/systemd): the project directory is already the real host path.
  if [ ! -f /.dockerenv ]; then HOST_DIR="$COMPOSE_DIR"; return 0; fi
  self="$(hostname)"
  HOST_DIR="$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "'"$COMPOSE_DIR"'"}}{{.Source}}{{end}}{{end}}' "$self" 2>/dev/null || true)"
  if [ -z "$HOST_DIR" ]; then log "cannot find the host path of $COMPOSE_DIR; is the updater running under compose?"; return 1; fi
  if [ "$HOST_DIR" != "$COMPOSE_DIR" ] && [ ! -e "$HOST_DIR" ]; then
    mkdir -p "$(dirname "$HOST_DIR")"
    ln -s "$COMPOSE_DIR" "$HOST_DIR"
  fi
}

compose() { ( cd "$HOST_DIR" && docker compose --project-directory "$HOST_DIR" -p "$PROJECT" "$@" ); }

api_container() { compose ps -q "$SERVICE" 2>/dev/null | head -1; }

running_image() {
  c="$(api_container)"; [ -n "$c" ] || { echo ""; return; }
  docker inspect --format '{{.Config.Image}}' "$c" 2>/dev/null || echo ""
}

health_ok() {
  for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18; do
    c="$(api_container)"
    if [ -n "$c" ] && docker exec "$c" node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" >/dev/null 2>&1; then
      return 0
    fi
    sleep "$POLL"
  done
  return 1
}

# Record the image in .env so a later plain `docker compose up -d` keeps it.
persist_image() {
  envfile="$COMPOSE_DIR/.env"; [ -f "$envfile" ] || return 0
  tmp="$(mktemp)"
  grep -v '^LABOPS_API_IMAGE=' "$envfile" > "$tmp" || true
  printf 'LABOPS_API_IMAGE=%s\n' "$1" >> "$tmp"
  cat "$tmp" > "$envfile"; rm -f "$tmp"
}

recreate() {
  export LABOPS_API_IMAGE="$1"
  compose up -d --no-deps --no-build "$SERVICE"
}

valid_target() {
  case "$1" in
    "$REPO":*) tag="${1#"$REPO":}" ;;
    *) return 1 ;;
  esac
  printf '%s' "$tag" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$|^(latest|beta)$'
}

do_upgrade() {
  id="$1"; image="$2"
  if ! valid_target "$image"; then write_status "failed" "refused image $image (only $REPO:<version> is allowed)" "$id"; return 1; fi
  write_status "upgrading" "pulling $image" "$id"
  cur="$(running_image)"
  if [ -z "$cur" ]; then write_status "failed" "the api service is not running" "$id"; return 1; fi
  docker tag "$cur" "$ROLLBACK_TAG"
  if ! docker pull "$image" >/dev/null 2>&1; then
    if docker image inspect "$image" >/dev/null 2>&1; then log "pull failed; using the locally loaded $image"
    else write_status "failed" "could not pull $image" "$id"; return 1; fi
  fi
  write_status "upgrading" "starting $image" "$id"
  if recreate "$image" && health_ok; then
    persist_image "$image"
    write_status "success" "upgraded to $image" "$id"; return 0
  fi
  log "health check failed, rolling back to $cur"
  recreate "$ROLLBACK_TAG" || true
  if health_ok; then persist_image "$ROLLBACK_TAG"; write_status "rolled-back" "upgrade failed; restored the previous version" "$id"
  else write_status "failed" "upgrade and rollback health checks failed; check docker compose logs api" "$id"; fi
  return 1
}

do_rollback() {
  id="$1"
  if [ "$(rollback_available)" != true ]; then write_status "failed" "no earlier version to roll back to" "$id"; return 1; fi
  write_status "rolling-back" "restoring the previous version" "$id"
  if recreate "$ROLLBACK_TAG" && health_ok; then persist_image "$ROLLBACK_TAG"; write_status "rolled-back" "restored the previous version" "$id"
  else write_status "failed" "rollback health check failed; check docker compose logs api" "$id"; fi
}

if [ ! -d "$DIR" ]; then
  mkdir -p "$DIR"
  # The API runs as an unprivileged user and must be able to write intent.json here.
  chown "$(stat -c %u:%g "$(dirname "$DIR")")" "$DIR" && chmod 0700 "$DIR"
fi
prepare_project_dir
log "watching $INTENT (project=$PROJECT service=$SERVICE host_dir=$HOST_DIR)"
last="$(sed -n 's/.*"intentId"[: ]*"\([^"]*\)".*/\1/p' "$STATUS" 2>/dev/null | head -1 || true)"
while true; do
  heartbeat || true
  if [ -f "$INTENT" ]; then
    id="$(sed -n 's/.*"id"[: ]*"\([^"]*\)".*/\1/p' "$INTENT" | head -1)"
    if [ -n "$id" ] && [ "$id" != "$last" ]; then
      action="$(sed -n 's/.*"action"[: ]*"\([^"]*\)".*/\1/p' "$INTENT" | head -1)"
      image="$(sed -n 's/.*"image"[: ]*"\([^"]*\)".*/\1/p' "$INTENT" | head -1)"
      log "intent $id action=$action image=$image"
      case "$action" in
        upgrade)  do_upgrade "$id" "$image" || true ;;
        rollback) do_rollback "$id" || true ;;
        *) write_status "failed" "unknown action $action" "$id" ;;
      esac
      last="$id"
    fi
  fi
  sleep "$POLL"
done
