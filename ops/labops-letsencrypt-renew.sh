#!/bin/bash
set -euo pipefail
umask 077

# Site-specific values come from an untracked ops.env (see ops/ops.env.example).
[ -f "${OPS_ENV:-$(dirname "$0")/ops.env}" ] && . "${OPS_ENV:-$(dirname "$0")/ops.env}"

DOMAIN="${LABOPS_TLS_DOMAIN:-labops.lab.example}"
DEV="${LABOPS_DEPLOY_SSH:-deploy@host.example}"
DEV_IP="${LABOPS_DEPLOY_IP:-192.0.2.69}"
LEGO="/opt/homebrew/bin/lego"
OPENSSL="/opt/homebrew/bin/openssl"
BWS="$HOME/.hermes/tools/bws-2.0.0-darwin-arm64/bws"
ACME_DIR="$HOME/.hermes/secrets/labops-acme"
CERT_DIR="$ACME_DIR/certificates"
CERT="$CERT_DIR/$DOMAIN.crt"
KEY="$CERT_DIR/$DOMAIN.key"
ISSUER="$CERT_DIR/$DOMAIN.issuer.crt"
LOCK="$HOME/.hermes/cache/labops-letsencrypt-renew.lock"
CHECK_ONLY="${CHECK_ONLY:-0}"
FORCE_RENEW="${FORCE_RENEW:-0}"
ISSUE_ONLY="${ISSUE_ONLY:-0}"

mkdir -p "$CERT_DIR" "$(dirname "$LOCK")" "$HOME/.hermes/logs/letsencrypt"
chmod 700 "$ACME_DIR" "$CERT_DIR"
mkdir "$LOCK" 2>/dev/null || { echo "LabOps certificate job is already running." >&2; exit 1; }
cleanup() { unset HOSTINGER_API_TOKEN || true; rmdir "$LOCK" 2>/dev/null || true; }
trap cleanup EXIT HUP INT TERM

validate_material() {
  test -s "$CERT" && test -s "$KEY" && test -s "$ISSUER"
  test "$("$OPENSSL" x509 -in "$CERT" -pubkey -noout | "$OPENSSL" sha256)" = "$("$OPENSSL" pkey -in "$KEY" -pubout | "$OPENSSL" sha256)"
  "$OPENSSL" x509 -in "$CERT" -noout -ext subjectAltName | grep -Fq "DNS:$DOMAIN"
  "$OPENSSL" verify -CAfile /etc/ssl/cert.pem -untrusted "$ISSUER" "$CERT" >/dev/null
  chmod 600 "$CERT" "$KEY" "$ISSUER" "$CERT_DIR/$DOMAIN.json"
}

check_served() {
  "$OPENSSL" x509 -in "$CERT" -checkend $((30*86400)) -noout >/dev/null
  curl --fail --silent --show-error --connect-timeout 10 --max-time 20 \
    --resolve "$DOMAIN:19443:$DEV_IP" -o /dev/null "https://$DOMAIN:19443/"
  local expected served
  expected=$("$OPENSSL" x509 -in "$CERT" -noout -fingerprint -sha256)
  served=$(printf '\n' | "$OPENSSL" s_client -connect "$DEV_IP:19443" -servername "$DOMAIN" 2>/dev/null | "$OPENSSL" x509 -noout -fingerprint -sha256)
  test "$expected" = "$served"
}

deploy() {
  local stage backup fullchain
  stage=".local/share/labops-public-tls.stage.$$"
  backup=".local/share/labops-public-tls.backup.$(date -u +%Y%m%dT%H%M%SZ)"
  fullchain=$(mktemp "$HOME/.hermes/cache/labops-fullchain.XXXXXX")
  cat "$CERT" "$ISSUER" >"$fullchain"
  ssh -o BatchMode=yes -o StrictHostKeyChecking=yes "$DEV" "set -eu; umask 077; mkdir -p '$stage'; test ! -e .local/share/labops-public-tls || cp -a .local/share/labops-public-tls '$backup'"
  scp -q -o BatchMode=yes -o StrictHostKeyChecking=yes "$fullchain" "$DEV:$stage/fullchain.pem"
  scp -q -o BatchMode=yes -o StrictHostKeyChecking=yes "$KEY" "$DEV:$stage/privkey.pem"
  rm -f "$fullchain"
  ssh -o BatchMode=yes -o StrictHostKeyChecking=yes "$DEV" "set -euo pipefail; chmod 600 '$stage/'*.pem; test \"\$(/usr/bin/openssl x509 -in '$stage/fullchain.pem' -pubkey -noout | /usr/bin/openssl sha256)\" = \"\$(/usr/bin/openssl pkey -in '$stage/privkey.pem' -pubout | /usr/bin/openssl sha256)\"; /usr/bin/openssl x509 -in '$stage/fullchain.pem' -noout -ext subjectAltName | grep -Fq 'DNS:$DOMAIN'; rm -rf .local/share/labops-public-tls.previous; test ! -e .local/share/labops-public-tls || mv .local/share/labops-public-tls .local/share/labops-public-tls.previous; mv '$stage' .local/share/labops-public-tls; cd "${LABOPS_REMOTE_PROJECT_DIR:-/path/to/labops-clean}"; /Applications/Docker.app/Contents/Resources/bin/docker compose -p labops-dev-isolated -f docker-compose.yml -f compose.lan-existing.yml exec -T caddy caddy reload --config /etc/caddy/Caddyfile"
}

validate_material 2>/dev/null || true
if test "$CHECK_ONLY" = 1; then validate_material; check_served; exit; fi

test -x "$LEGO" && test -x "$OPENSSL" && test -x "$BWS"
if test -z "${BWS_ACCESS_TOKEN:-}" && test -f "$HOME/.hermes/.env"; then
  BWS_ACCESS_TOKEN=$(/usr/bin/python3 -c 'import pathlib,sys; p=pathlib.Path(sys.argv[1]); rows=[x.split("=",1)[1].strip().strip("\"\047") for x in p.read_text().splitlines() if x.startswith("BWS_ACCESS_TOKEN=")]; assert len(rows)==1 and rows[0]; print(rows[0],end="")' "$HOME/.hermes/.env")
  export BWS_ACCESS_TOKEN
fi
test -n "${BWS_ACCESS_TOKEN:-}" || { echo "BWS_ACCESS_TOKEN is unavailable." >&2; exit 1; }
SECRET_ID=$($BWS secret list -o json | python3 -c 'import json,sys; m=[x for x in json.load(sys.stdin) if (x.get("key") or x.get("name"))=="Hostinger_Key"]; assert len(m)==1; print(m[0]["id"])')
HOSTINGER_API_TOKEN=$($BWS secret get "$SECRET_ID" -o json | python3 -c 'import json,sys; v=json.load(sys.stdin).get("value"); assert isinstance(v,str) and len(v)>=16; sys.stdout.write(v)')
export HOSTINGER_API_TOKEN
unset SECRET_ID
ARGS=(run --path "$ACME_DIR" --server letsencrypt --email "${LABOPS_ACME_EMAIL:-admin@lab.example}" --accept-tos --domains "$DOMAIN" --dns hostinger --dns.resolvers 1.1.1.1:53 --key-type EC256 --renew-days 30)
test "$FORCE_RENEW" = 1 && ARGS+=(--renew-force --no-random-sleep)
LOG="$HOME/.hermes/logs/letsencrypt/labops-$(date -u +%Y%m%dT%H%M%SZ).log"
"$LEGO" "${ARGS[@]}" >"$LOG" 2>&1
chmod 600 "$LOG"
unset HOSTINGER_API_TOKEN
validate_material
test "$ISSUE_ONLY" = 1 && exit
deploy
check_served
