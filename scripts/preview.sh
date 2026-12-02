#!/usr/bin/env bash
# Local UI preview: synthetic inventory, throwaway state under data/preview, no Proxmox access.
# Changes are enabled so every flow can be exercised against the in-memory demo lab.
set -euo pipefail
cd "$(dirname "$0")/.."
dir="${LABOPS_PREVIEW_DIR:-data/preview}"
port="${NGINX_PORT:-18180}"
mkdir -p "$dir"
chmod 700 "$dir"
secret() { [ -s "$dir/$1" ] || (umask 077; openssl rand "$2" "$3" > "$dir/$1"); }
secret service.key -hex 32
secret setup.token -hex 32
[ -s "$dir/credential.key" ] || (umask 077; openssl rand 32 > "$dir/credential.key")
export NODE_ENV=development
export NGINX_PORT="$port"
export DEMO_API_PORT="${DEMO_API_PORT:-$((port + 1))}"
export PLATFORM_API_KEY="$(cat "$dir/service.key")"
export LABOPS_SETUP_TOKEN="$(cat "$dir/setup.token")"
export LABOPS_BROWSER_SETUP_ENABLED=true
export LABOPS_PREVIEW_LOCAL_SETUP=true
export LABOPS_SETUP_ALLOWED_ORIGINS="http://127.0.0.1:$port,http://localhost:$port"
export LABOPS_STATE_FILE="$dir/state.json"
export LABOPS_AUTH_FILE="$dir/auth.json"
export LABOPS_GUEST_CREDENTIAL_KEY_FILE="$dir/credential.key"
export LABOPS_MUTATIONS_ENABLED=true
exec node scripts/demo-server.js
