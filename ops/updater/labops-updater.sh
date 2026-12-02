#!/usr/bin/env sh
# LabOps updater sidecar.
# The ONLY component granted the Docker socket. It watches a shared intent file written by the LabOps
# API (which has no socket) and performs a safe compose upgrade/rollback with health verification.
#
# Flow for an "upgrade" intent:
#   1. Tag the currently-running api image as labops-local-https:rollback-auto (last-good).
#   2. docker pull the target image.
#   3. Recreate the api service (compose up -d) pointing at the target image.
#   4. Poll the health endpoint; on success write status=success.
#   5. On any failure, retag last-good back and recreate -> auto-rollback, status=rolled-back.
# A "rollback" intent recreates from labops-local-https:rollback-auto on demand.
#
# Env:
#   LABOPS_UPDATE_DIR   shared dir with intent.json/status.json (default /updates)
#   LABOPS_COMPOSE_DIR  host project dir mounted read-only-ish for compose files
#   LABOPS_COMPOSE_PROJECT compose -p name
#   LABOPS_HEALTH_URL   health check URL (default http://api:8081/health)
#   LABOPS_API_SERVICE  compose service name (default api)
#   LABOPS_POLL_SECONDS interval (default 5)
set -eu

DIR="${LABOPS_UPDATE_DIR:-/updates}"
INTENT="$DIR/intent.json"
STATUS="$DIR/status.json"
COMPOSE_DIR="${LABOPS_COMPOSE_DIR:-/compose}"
PROJECT="${LABOPS_COMPOSE_PROJECT:-labops}"
HEALTH_URL="${LABOPS_HEALTH_URL:-http://api:8081/health}"
SERVICE="${LABOPS_API_SERVICE:-api}"
POLL="${LABOPS_POLL_SECONDS:-5}"
ROLLBACK_TAG="labops-local-https:rollback-auto"

log() { echo "[labops-updater] $(date -u +%FT%TZ) $*"; }

write_status() {
  state="$1"; msg="$2"; id="${3:-}"
  tmp="$STATUS.tmp.$$"
  printf '{"state":"%s","message":"%s","intentId":"%s","updatedAt":"%s"}\n' \
    "$state" "$msg" "$id" "$(date -u +%FT%TZ)" > "$tmp"
  mv "$tmp" "$STATUS"
}

running_image() {
  docker inspect --format '{{.Config.Image}}' "$(docker compose -p "$PROJECT" ps -q "$SERVICE" 2>/dev/null)" 2>/dev/null || echo ""
}

health_ok() {
  for _ in 1 2 3 4 5 6 7 8 9 10 11 12; do
    code="$(docker run --rm --network "container:$(docker compose -p "$PROJECT" ps -q "$SERVICE")" curlimages/curl:8.10.1 -sk -o /dev/null -w '%{http_code}' "$HEALTH_URL" 2>/dev/null || echo 000)"
    [ "$code" = "200" ] && return 0
    sleep "$POLL"
  done
  return 1
}

recreate() { ( cd "$COMPOSE_DIR" && docker compose -p "$PROJECT" up -d --no-deps "$SERVICE" ); }

do_upgrade() {
  id="$1"; image="$2"
  write_status "upgrading" "pulling $image" "$id"
  cur="$(running_image)"
  [ -n "$cur" ] && docker tag "$cur" "$ROLLBACK_TAG" || true
  if ! docker pull "$image"; then write_status "failed" "pull failed" "$id"; return 1; fi
  # Point the service at the new image via an override env the compose file honors.
  export LABOPS_API_IMAGE="$image"
  if recreate && health_ok; then
    write_status "success" "upgraded to $image" "$id"; return 0
  fi
  log "health failed, auto-rolling back to $cur"
  export LABOPS_API_IMAGE="$cur"
  recreate || true
  if health_ok; then write_status "rolled-back" "upgrade failed; restored $cur" "$id";
  else write_status "failed" "upgrade AND rollback health failed; manual attention" "$id"; fi
  return 1
}

do_rollback() {
  id="$1"
  write_status "rolling-back" "restoring $ROLLBACK_TAG" "$id"
  export LABOPS_API_IMAGE="$ROLLBACK_TAG"
  if recreate && health_ok; then write_status "rolled-back" "restored $ROLLBACK_TAG" "$id";
  else write_status "failed" "rollback health failed" "$id"; fi
}

log "watching $INTENT (project=$PROJECT service=$SERVICE)"
last=""
while true; do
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
