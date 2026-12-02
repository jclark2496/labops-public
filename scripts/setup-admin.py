#!/usr/bin/env python3
"""Create the first local LabOps owner, or report whether setup is required."""
import argparse
from functools import partial
from getpass import getpass, GetPassWarning
from http.client import HTTPConnection, HTTPException
import ipaddress
import json
from pathlib import Path
import re
import subprocess
import warnings

ROOT = Path(__file__).resolve().parents[1]
ENV_FILE = ROOT / ".env"
NETWORK_MODES = ("local", "supplied", "http")


def load_env(path):
    values = {}
    for raw in path.read_text().splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        values[key.strip()] = value.strip()
    return values


def network_request(credentials=None):
    action = "create" if credentials is not None else "status"
    command = ["docker", "compose", "exec", "-T", "api", "node", "/app/setup-network-owner.js", action]
    try:
        result = subprocess.run(command, cwd=ROOT, input=json.dumps(credentials) if credentials else "",
                                capture_output=True, text=True, check=True, timeout=20)
        reply = json.loads(result.stdout)
        return reply["status"], reply
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError) as error:
        raise SystemExit("Cannot contact the local LabOps API. Check that the Compose api service is running with the current image.") from error


def legacy_request(address, port, token, credentials=None):
    connection = HTTPConnection(address, port, timeout=10)
    try:
        if credentials is None:
            connection.request("GET", "/api/auth/setup/status")
        else:
            connection.request("POST", "/api/auth/setup/recovery", body=json.dumps(credentials),
                               headers={"Content-Type": "application/json", "X-Setup-Token": token})
        response = connection.getresponse()
        return response.status, json.loads(response.read())
    except (OSError, HTTPException, ValueError) as error:
        raise SystemExit("Cannot reach loopback LabOps. Start the isolated stack, then retry.") from error
    finally:
        connection.close()


def select_request(values):
    mode = values.get("LABOPS_INSTALL_MODE")
    if mode in NETWORK_MODES:
        return network_request
    if mode:
        raise SystemExit("Unrecognized LABOPS_INSTALL_MODE.")
    try:
        address = ipaddress.ip_address(values.get("LAB_BIND_ADDRESS", "127.0.0.1"))
    except ValueError as error:
        raise SystemExit("LAB_BIND_ADDRESS must be a loopback IP address for first-admin setup.") from error
    if not address.is_loopback:
        raise SystemExit("Refusing first-admin setup because LAB_BIND_ADDRESS is not loopback.")
    port = values.get("NGINX_PORT", "18080")
    if not port.isdigit() or not 1 <= int(port) <= 65535:
        raise SystemExit("NGINX_PORT is invalid.")
    token = values.get("LABOPS_SETUP_TOKEN", "")
    if len(token) < 32:
        raise SystemExit("LABOPS_SETUP_TOKEN is missing. Repair private configuration locally.")
    return partial(legacy_request, str(address), int(port), token)


def setup_required(request):
    code, result = request()
    if code != 200 or not isinstance(result, dict) or not isinstance(result.get("setupRequired"), bool):
        raise SystemExit("Could not determine whether LabOps needs a first owner.")
    return result["setupRequired"]


def prompt_owner():
    try:
        username = input("Administrator username: ").strip()
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{2,62}", username):
            raise SystemExit("Use 3–63 letters, numbers, dots, dashes, or underscores. Start the username with a letter or number.")
        with warnings.catch_warnings():
            warnings.simplefilter("error", GetPassWarning)
            password = getpass("Administrator password (12–128 characters): ")
            # The API measures JavaScript string length in UTF-16 code units.
            if not 12 <= len(password.encode("utf-16-le")) // 2 <= 128:
                raise SystemExit("Password must be 12–128 characters.")
            if password != getpass("Confirm administrator password: "):
                raise SystemExit("Passwords did not match.")
    except (EOFError, GetPassWarning) as error:
        raise SystemExit("Run owner setup in a terminal that supports hidden password input.") from error
    return {"username": username, "password": password}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--status", action="store_true", help="Print required or configured and exit.")
    args = parser.parse_args()
    if not ENV_FILE.is_file():
        raise SystemExit("Missing .env. Initialize the local LabOps installation first.")
    request = select_request(load_env(ENV_FILE))
    required = setup_required(request)
    if args.status:
        print("required" if required else "configured")
        return
    if required:
        code, result = request(prompt_owner())
        if code == 201 and isinstance(result, dict) and result.get("ok") is True:
            print("First administrator created. Sign in through the LabOps browser page.")
            return
        # Another local installer may have created the owner while the prompts were open.
        if code != 404 or setup_required(request):
            raise SystemExit(f"Administrator setup failed (HTTP {code}).")
    print("LabOps already has an administrator. Sign in through the LabOps browser page.")


if __name__ == "__main__":
    main()
