#!/usr/bin/env python3
"""Enqueue or inspect the fixed Fusion validation job through the LabOps owner API."""

import argparse
import getpass
import http.client
from http.cookies import CookieError, SimpleCookie
import json
import os
import re
import ssl
import sys
from urllib.parse import urlsplit
import warnings


SIMULATIONS = "/api/sophos/simulations"
VALIDATION = SIMULATIONS + "/validation"


class ClientError(Exception):
    pass


def https_origin(value):
    message = "Use the HTTPS origin of your LabOps installation, e.g. https://labops.example.lan."
    if not value.isascii() or re.search(r"[\x00-\x20\x7f\\?#]", value):
        raise argparse.ArgumentTypeError(message)
    try:
        url = urlsplit(value)
        host, port = url.hostname, url.port
    except ValueError:
        raise argparse.ArgumentTypeError(message) from None
    if (url.scheme != "https" or not host or url.username is not None or
            url.path not in ("", "/") or port == 0 or url.netloc.endswith(":")):
        raise argparse.ArgumentTypeError(message)
    authority = f"[{host}]" if ":" in host else host
    if port and port != 443:
        authority += f":{port}"
    return f"https://{authority}"


def credential(name, prompt):
    value = os.environ.get(name)
    if value is None:
        with warnings.catch_warnings():
            # getpass otherwise falls back to echoed input on some terminals.
            warnings.simplefilter("error", getpass.GetPassWarning)
            try:
                value = getpass.getpass(prompt)
            except (getpass.GetPassWarning, EOFError, OSError):
                raise ClientError(f"Hidden input unavailable. Inject {name} through your secret manager.") from None
    if not value:
        raise ClientError(f"{name} is required.")
    return value


class OwnerSession:
    def __init__(self, origin):
        self.headers = {"Origin": origin, "Accept": "application/json"}
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        context.load_default_certs()
        self.connection = http.client.HTTPSConnection(urlsplit(origin).netloc, context=context, timeout=30)

    def request(self, method, path, expected, body=None):
        headers = self.headers.copy()
        payload = None
        if body is not None:
            headers["Content-Type"] = "application/json"
            payload = json.dumps(body).encode("utf-8")
        try:
            # http.client never follows redirects or retries a failed request.
            self.connection.request(method, path, body=payload, headers=headers)
            with self.connection.getresponse() as response:
                if response.status != expected:
                    raise ClientError(f"{method} {path} returned HTTP {response.status}.")
                return json.load(response), response.getheader("Set-Cookie")
        except ssl.SSLCertVerificationError:
            raise ClientError("TLS verification failed. Check the LabOps hostname and trusted CA.") from None
        except (OSError, http.client.HTTPException, ValueError):
            raise ClientError(f"Could not read a valid response to {method} {path}.") from None

    def login(self):
        body = {"username": credential("LABOPS_OWNER_USERNAME", "LabOps owner username (hidden): "),
                "password": credential("LABOPS_OWNER_PASSWORD", "LabOps owner password: ")}
        data, header = self.request("POST", "/api/auth/login", 200, body)
        if not isinstance(data, dict) or data.get("role") != "owner" or data.get("mustChangePassword") is not False:
            raise ClientError("Use an active LabOps owner whose password change is complete.")
        session = SimpleCookie()
        try:
            session.load(header or "")
        except CookieError:
            raise ClientError("The owner login returned an invalid session cookie.") from None
        cookie = session.get("labops_session")
        token = data.get("csrfToken")
        if (not cookie or not re.fullmatch(r"[\w-]{32,256}", cookie.value, re.ASCII) or
                not isinstance(token, str) or not re.fullmatch(r"[\w-]{32,256}", token, re.ASCII)):
            raise ClientError("The owner login did not return a valid session and CSRF token.")
        self.headers.update({"Cookie": "labops_session=" + cookie.value, "X-CSRF-Token": token})

    def run(self, args):
        if args.command == "status":
            state, _ = self.request("GET", VALIDATION, 200)
        else:
            snapshot, _ = self.request("GET", SIMULATIONS, 200)
            selected = snapshot.get("microsoft365") if isinstance(snapshot, dict) else None
            if (not isinstance(selected, dict) or selected.get("ready") is not True or
                    selected.get("tenantId") != args.tenant_id or type(selected.get("integrationId")) is not int or
                    selected["integrationId"] != args.integration_id or
                    not isinstance(selected.get("connectionRef"), str) or not selected["connectionRef"]):
                raise ClientError("The connected destination is not ready or differs from the requested tenant and integration.")
            binding = {key: selected[key] for key in ("tenantId", "integrationId", "connectionRef")}
            try:
                state, _ = self.request("POST", VALIDATION + "/start", 202, binding)
            except (ClientError, KeyboardInterrupt) as exc:
                raise ClientError(f"{str(exc) or 'Interrupted.'} Run status to check whether LabOps recorded the job.") from None
        if isinstance(state, dict) and "job" in state:
            job = state["job"]
            if isinstance(job, dict) or (args.command == "status" and job is None):
                return {"job": job}
        raise ClientError("Unexpected job response. Run status to check the recorded job.")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__,
        epilog="Each login replaces the previous session for that owner, including a browser session.")
    commands = parser.add_subparsers(dest="command", required=True)
    start = commands.add_parser("start", help="approve the fixed two-batch job for one tenant")
    status = commands.add_parser("status", help="read the job for the connected tenant")
    for command in (start, status):
        command.add_argument("--origin", type=https_origin, required=True, help="LabOps HTTPS origin")
    start.add_argument("--tenant-id", required=True, help="expected Sophos tenant ID")
    start.add_argument("--integration-id", type=int, required=True, help="expected HTTP Ingest integration number")
    args = parser.parse_args(argv)
    if args.command == "start" and (not args.tenant_id.strip() or not 0 < args.integration_id <= 2**53 - 1):
        start.error("Provide a tenant ID and a positive, safe integer integration number.")
    try:
        client = OwnerSession(args.origin)
        try:
            client.login()
            print(json.dumps(client.run(args), indent=2))
        finally:
            client.connection.close()
    except (ClientError, KeyboardInterrupt) as exc:
        print(str(exc) or "Interrupted.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
