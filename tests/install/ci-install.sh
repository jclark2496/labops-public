#!/usr/bin/env bash
# Fresh-install checks with nothing connected (no Proxmox, no Sophos). Used by CI and the release matrix.
#   tests/install/ci-install.sh http-updater|local|supplied|manual|manual-port [workdir]
# Runs in the current checkout. Needs Docker with Compose v2, Python 3 with Playwright + Chromium.
set -euo pipefail
path="$1"
work="${2:-$(mktemp -d)}"
cd "$(dirname "$0")/../.."
root="$PWD"
mkdir -p "$work"
pw="$work/admin-password"
printf 'ci-%s-correct-horse\n' "$(openssl rand -hex 6)" > "$pw"
chmod 600 "$pw"
export LABOPS_ADMIN_USERNAME=owner LABOPS_ADMIN_PASSWORD_FILE="$pw"
shots="$work/shots-$path"
smoke() { python3 tests/install/smoke.py --user owner --password-file "$pw" "$@"; }
ui() { python3 tests/install/ui_smoke.py --user owner --password-file "$pw" --shots "$shots" "$@"; }
cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then docker compose ps -a || true; docker compose logs --tail=80 api nginx updater 2>/dev/null || true; fi
  docker compose down -v --remove-orphans >/dev/null 2>&1 || true
  exit "$status"
}
trap cleanup EXIT

case "$path" in
  http-updater)
    python3 scripts/install.py --mode http --port 18080 --updater
    smoke --url http://127.0.0.1:18080
    ui --url http://127.0.0.1:18080
    current="$(tr -d '[:space:]' < VERSION)"
    next="$(echo "$current" | awk -F. '{print $1"."$2+1".0"}')"
    repo="$(grep -o 'LABOPS_UPDATE_IMAGE_REPO:-[^}]*' docker-compose.yml | head -1 | cut -d- -f2-)"
    echo "Building a test release image $repo:$next"
    docker build -q -f api/Dockerfile --build-arg LABOPS_VERSION="$next" -t "$repo:$next" . >/dev/null
    smoke --url http://127.0.0.1:18080 --expect-version "$current" --upgrade-to "$next" --rollback
    ui --url http://127.0.0.1:18080
    ;;
  local)
    python3 scripts/install.py --mode local --port 18443
    smoke --url https://127.0.0.1:18443 --ca .labops/network/tls/root-ca.crt --host localhost
    echo "Re-running the installer on the same checkout (must be idempotent)"
    python3 scripts/install.py
    smoke --url https://127.0.0.1:18443 --ca .labops/network/tls/root-ca.crt --host localhost
    ui --url https://127.0.0.1:18443 --ignore-https-errors
    ;;
  supplied)
    tls="$work/tls"; mkdir -p "$tls"
    openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=LabOps CI test CA" \
      -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign" \
      -keyout "$tls/ca.key" -out "$tls/ca.pem" 2>/dev/null
    openssl req -newkey rsa:2048 -nodes -subj "/CN=labops.test" -keyout "$tls/leaf.key" -out "$tls/leaf.csr" 2>/dev/null
    printf 'subjectAltName=DNS:labops.test\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n' > "$tls/ext"
    openssl x509 -req -in "$tls/leaf.csr" -CA "$tls/ca.pem" -CAkey "$tls/ca.key" -CAcreateserial -days 2 \
      -extfile "$tls/ext" -out "$tls/leaf.pem" 2>/dev/null
    cat "$tls/leaf.pem" "$tls/ca.pem" > "$tls/chain.pem"
    python3 scripts/install.py --mode supplied --port 18444 --hostname labops.test --cert "$tls/chain.pem" --key "$tls/leaf.key"
    smoke --url https://127.0.0.1:18444 --ca "$tls/ca.pem" --host labops.test
    ui --url https://127.0.0.1:18444 --ignore-https-errors
    ;;
  manual)
    make init-config
    make up
    make setup-admin
    smoke --url http://127.0.0.1:18080
    ui --url http://127.0.0.1:18080
    ;;
  manual-port)
    # A non-default web port with an .env that still lists the default setup origin (the old example
    # value): first-admin setup must still work.
    make init-config
    sed -i.bak -e 's/^NGINX_PORT=.*/NGINX_PORT=18555/' -e 's|^LABOPS_SETUP_ALLOWED_ORIGINS=.*|LABOPS_SETUP_ALLOWED_ORIGINS=http://127.0.0.1:18080|' .env
    make up
    make setup-admin
    smoke --url http://127.0.0.1:18555
    ui --url http://127.0.0.1:18555
    ;;
  *) echo "unknown path $path" >&2; exit 2 ;;
esac
echo "INSTALL PATH $path PASS"
