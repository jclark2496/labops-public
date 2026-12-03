#!/usr/bin/env python3
"""Validate and atomically update the private local LabOps dotenv file."""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import getpass
import os
from pathlib import Path
import re
import stat
import sys
import secrets
from urllib.parse import urlparse

SECRET_KEYS = {
    "PLATFORM_API_KEY", "PROXMOX_TOKEN_SECRET", "GUAC_ADMIN_PASSWORD", "GUAC_DB_PASSWORD",
}
ALLOWED_KEYS = {
    "LAB_BIND_ADDRESS", "NGINX_PORT", "PLATFORM_API_KEY", "LABOPS_DEMO_MODE",
    "LABOPS_MUTATIONS_ENABLED", "LABOPS_ALLOWED_NODES", "LABOPS_ALLOWED_VM_IDS",
    "LABOPS_ALLOWED_TEMPLATE_IDS", "LABOPS_ALLOWED_DELETE_VM_IDS", "LABOPS_ALLOWED_STORAGES",
    "LABOPS_ALLOWED_BRIDGES", "LABOPS_RESET_SNAPSHOT", "LABOPS_CONSOLE_ENABLED",
    "LABOPS_CONSOLE_TTL_MS", "LABOPS_CONSOLE_CREDENTIALS_FILE", "GUACAMOLE_INTERNAL_URL",
    "GUACAMOLE_CA_FILE", "GUAC_ADMIN_USER", "GUAC_ADMIN_PASSWORD", "GUAC_DB_PASSWORD",
    "LABOPS_TASK_POLL_MS", "LABOPS_TASK_TIMEOUT_MS", "LABOPS_HEALTH_ENDPOINTS",
    "LABOPS_HEALTH_TIMEOUT_MS", "LABOPS_HEALTH_CA_FILE", "LABOPS_STATE_FILE",
    "ALLOWED_ORIGINS", "PROXMOX_URL", "PROXMOX_TOKEN_ID", "PROXMOX_TOKEN_SECRET",
    "PROXMOX_CA_FILE",
}
BOOLEAN_KEYS = {"LABOPS_DEMO_MODE", "LABOPS_MUTATIONS_ENABLED", "LABOPS_CONSOLE_ENABLED"}
INTEGER_RANGES = {
    "NGINX_PORT": (1, 65535), "LABOPS_CONSOLE_TTL_MS": (60000, 3600000),
    "LABOPS_TASK_POLL_MS": (100, 60000), "LABOPS_TASK_TIMEOUT_MS": (1000, 3600000),
    "LABOPS_HEALTH_TIMEOUT_MS": (100, 30000),
}
NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
SAFE_VALUE = re.compile(r"^[^\x00\r\n]*$")


def parse(text: str) -> tuple[list[str], dict[str, str]]:
    lines = text.splitlines()
    values = {}
    for line in lines:
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        if "=" not in line:
            raise ValueError("configuration contains a non-comment line without '='")
        key, value = line.split("=", 1)
        key = key.strip()
        if not NAME.fullmatch(key):
            raise ValueError("configuration contains an invalid key")
        if key in values:
            raise ValueError(f"configuration contains duplicate key {key}")
        values[key] = value
    return lines, values


def validate(key: str, value: str) -> str:
    if key not in ALLOWED_KEYS:
        raise ValueError(f"unsupported setting: {key}")
    if not SAFE_VALUE.fullmatch(value) or len(value) > 4096:
        raise ValueError("value contains a newline, NUL, or exceeds 4096 characters")
    if key in BOOLEAN_KEYS and value not in {"true", "false"}:
        raise ValueError(f"{key} must be true or false")
    if key in INTEGER_RANGES:
        try:
            number = int(value)
        except ValueError as error:
            raise ValueError(f"{key} must be an integer") from error
        low, high = INTEGER_RANGES[key]
        if not low <= number <= high:
            raise ValueError(f"{key} must be between {low} and {high}")
    if key == "PROXMOX_URL" and value:
        parsed = urlparse(value)
        if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment:
            raise ValueError("PROXMOX_URL must be an HTTPS origin without credentials, query, or fragment")
    if key == "PLATFORM_API_KEY" and value and len(value) < 32:
        raise ValueError("PLATFORM_API_KEY must be at least 32 characters")
    return value


def status(path: Path) -> list[dict[str, str]]:
    _, values = parse(path.read_text())
    result = []
    for key in sorted(ALLOWED_KEYS):
        value = values.get(key, "")
        if key in SECRET_KEYS:
            display = "configured (masked)" if value else "unset"
        elif value:
            display = value
        else:
            display = "unset"
        result.append({"key": key, "status": display})
    return result


def updated_text(text: str, key: str, value: str) -> str:
    lines, values = parse(text)
    validate(key, value)
    replacement = f"{key}={value}"
    if key in values:
        lines = [replacement if line.split("=", 1)[0].strip() == key and not line.lstrip().startswith("#") else line for line in lines]
    else:
        lines.append(replacement)
    return "\n".join(lines) + "\n"


def private_dir(path: Path) -> None:
    path.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(path, stat.S_IRWXU)


def atomic_update(path: Path, key: str, value: str, backup_dir: Path | None = None) -> Path:
    if not path.is_file():
        raise FileNotFoundError(f"private config does not exist: {path}")
    original = path.read_text()
    replacement = updated_text(original, key, value)
    backup_dir = backup_dir or path.parent / ".labops" / "settings-backups"
    private_dir(backup_dir)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    nonce = secrets.token_hex(6)
    backup = backup_dir / f"{stamp}-{nonce}.env"
    suffix = 0
    while backup.exists():
        suffix += 1
        backup = backup_dir / f"{stamp}-{nonce}-{suffix}.env"
    _atomic_write(backup, original)
    _atomic_write(path, replacement)
    return backup


def _atomic_write(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
    fd = os.open(temporary, flags, 0o600)
    try:
        with os.fdopen(fd, "w") as handle:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
        os.chmod(path, stat.S_IRUSR | stat.S_IWUSR)
        directory = os.open(path.parent, os.O_RDONLY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        if temporary.exists():
            temporary.unlink()


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Inspect or update local settings; stored secrets are never printed or served to the browser.")
    parser.add_argument("--config", type=Path, default=Path(__file__).resolve().parents[1] / ".env")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("status")
    set_parser = sub.add_parser("set")
    set_parser.add_argument("key", choices=sorted(ALLOWED_KEYS))
    set_parser.add_argument("--value", help="nonsecret value; secret values reject this option and use hidden input")
    set_parser.add_argument("--backup-dir", type=Path)
    args = parser.parse_args(argv)
    if args.command == "status":
        for row in status(args.config):
            print(f"{row['key']}: {row['status']}")
        return 0
    if args.key in SECRET_KEYS:
        if args.value is not None:
            raise ValueError("secret values must use hidden interactive input, not command-line arguments")
        value = getpass.getpass(f"New {args.key} (hidden): ")
        confirmation = getpass.getpass(f"Confirm {args.key} (hidden): ")
        if value != confirmation:
            raise ValueError("hidden values did not match")
    else:
        if args.value is None:
            raise ValueError("--value is required for nonsecret settings")
        value = args.value
    backup = atomic_update(args.config, args.key, value, args.backup_dir)
    print(f"Updated {args.key}; previous private config retained at {backup}. Values were not printed.")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, ValueError) as error:
        print(f"Refused: {error}", file=sys.stderr)
        raise SystemExit(2)
