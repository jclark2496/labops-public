#!/usr/bin/env bash
# Local UI preview: synthetic inventory, throwaway state under data/preview, no Proxmox access.
# Changes are enabled so every flow can be exercised against the in-memory demo lab.
set -euo pipefail
cd "$(dirname "$0")/.."
need() { command -v "$1" >/dev/null 2>&1 || { echo "make preview needs $1. Fix: $2" >&2; exit 1; }; }
need node "install Node.js 20 or later (https://nodejs.org, or: sudo apt-get install -y nodejs / brew install node)"
need openssl "sudo apt-get install -y openssl (or: brew install openssl)"
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 20 ? 0 : 1)' \
  || { echo "make preview needs Node.js 20 or later (found $(node --version))." >&2; exit 1; }
dir="${LABOPS_PREVIEW_DIR:-data/preview}"
port="${NGINX_PORT:-18180}"
if [ "${1:-}" = "--reset" ]; then
  # Start over: forget the preview administrator, settings and simulated history (preview state only).
  case "$dir" in ""|/|.|..) echo "Refusing to reset LABOPS_PREVIEW_DIR=$dir" >&2; exit 1 ;; esac
  rm -rf -- "$dir"
  echo "Preview state cleared ($dir). Run make preview to start fresh."
  exit 0
fi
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
export LABOPS_UPDATE_DIR="${LABOPS_UPDATE_DIR:-$dir/updates}"
export LABOPS_SETUP_ALLOWED_ORIGINS="http://127.0.0.1:$port,http://localhost:$port"
export LABOPS_STATE_FILE="$dir/state.json"
export LABOPS_AUTH_FILE="$dir/auth.json"
export LABOPS_GUEST_CREDENTIAL_KEY_FILE="$dir/credential.key"
export LABOPS_MUTATIONS_ENABLED=true
# A synthetic Sophos Fusion tenant and simulated guest jobs, so every page has something to show.
export LABOPS_PREVIEW_SYNTHETIC=true
# Show the guest (Windows) setup panels for the synthetic machines.
export LABOPS_GUEST_JOBS_ENABLED=true
export LABOPS_GUEST_JOB_VM_IDS="${LABOPS_GUEST_JOB_VM_IDS:-201,202}"
exec node scripts/demo-server.js
