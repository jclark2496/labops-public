#!/bin/sh
# Take an installer (downloaded over https, or already copied here by LabOps), check its SHA-256 when there is one,
# run it, and print one result line:
#   LABOPS_SOFTWARE_INSTALL_<base64 of {"status","exitCode","reason"}>
# The address, checksum, type and arguments arrive as environment variables and are never put into a command line
# that a shell would re-read. The script always exits 0 once it has reported; the exit code that matters is the installer's.
set -u
url=${LABOPS_URL:-}; staged=${LABOPS_STAGED:-}; want=${LABOPS_SHA256:-}; kind=${LABOPS_KIND:-}; args=${LABOPS_ARGS:-}
report() { # status exitCode reason
  json=$(printf '{"status":"%s"' "$1")
  [ -n "$2" ] && json="$json$(printf ',"exitCode":%s' "$2")"
  [ -n "$3" ] && json="$json$(printf ',"reason":"%s"' "$3")"
  printf 'LABOPS_SOFTWARE_INSTALL_%s\n' "$(printf '%s}' "$json" | base64 | tr -d '\n')"
  exit 0
}
case "$kind" in deb|rpm|sh) ;; *) report failed "" unsupported ;; esac
command -v sha256sum >/dev/null 2>&1 || report failed "" tool
if [ -n "$staged" ]; then
  # LabOps copied the file here. Only its own private folder under /tmp is accepted, and the folder is removed afterwards.
  case "$staged" in *..*) report failed "" unsupported ;; esac
  case "$staged" in /tmp/labops-install.*/installer.deb|/tmp/labops-install.*/installer.rpm|/tmp/labops-install.*/installer.sh) ;; *) report failed "" unsupported ;; esac
  dir=$(dirname "$staged")
  trap 'rm -rf "$dir"' EXIT
  file="$staged"
  [ -f "$file" ] || report failed "" download
  # A file LabOps holds always has a checksum.
  [ -n "$want" ] || report failed "" checksum
else
  command -v curl >/dev/null 2>&1 || report failed "" tool
  dir=$(mktemp -d /tmp/labops-install.XXXXXX 2>/dev/null) || report failed "" start
  trap 'rm -rf "$dir"' EXIT
  file="$dir/installer.$kind"
  curl --proto '=https' --tlsv1.2 -fsSL --connect-timeout 20 --max-time 900 -o "$file" "$url" >/dev/null 2>&1 || report failed "" download
fi
# With no checksum saved for a web address, the download is run as it arrived (the API says so in the result).
if [ -n "$want" ]; then
  have=$(sha256sum "$file" 2>/dev/null | cut -d' ' -f1 | tr 'A-F' 'a-f')
  want=$(printf '%s' "$want" | tr 'A-F' 'a-f')
  [ -n "$have" ] && [ "$have" = "$want" ] || report failed "" checksum
fi
chmod 0644 "$file"
case "$kind" in
  deb)
    export DEBIAN_FRONTEND=noninteractive
    if command -v apt-get >/dev/null 2>&1; then apt-get install -y "$file" >/dev/null 2>&1
    elif command -v dpkg >/dev/null 2>&1; then dpkg -i "$file" >/dev/null 2>&1
    else report failed "" tool; fi ;;
  rpm)
    if command -v dnf >/dev/null 2>&1; then dnf install -y "$file" >/dev/null 2>&1
    elif command -v yum >/dev/null 2>&1; then yum install -y "$file" >/dev/null 2>&1
    elif command -v zypper >/dev/null 2>&1; then zypper --non-interactive install --allow-unsigned-rpm "$file" >/dev/null 2>&1
    elif command -v rpm >/dev/null 2>&1; then rpm -i "$file" >/dev/null 2>&1
    else report failed "" tool; fi ;;
  sh)
    # The arguments are split on spaces, with no globbing and no further shell processing.
    set -f
    # shellcheck disable=SC2086
    sh "$file" $args >/dev/null 2>&1 ;;
esac
rc=$?
case "$rc" in
  0) report installed 0 "" ;;
  3010) report reboot-required 3010 "" ;;
  *) report failed "$rc" exit-code ;;
esac
