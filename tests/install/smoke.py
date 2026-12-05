#!/usr/bin/env python3
"""End-to-end smoke checks for an installed LabOps stack (used by CI and the install matrix).

  smoke.py --url http://127.0.0.1:18080 --user owner --password-file pw [--ca root-ca.crt] [--host name]
           [--expect-version X] [--upgrade-to Y] [--rollback]

Checks: health, the web UI is served, sign-in works, /api/version answers, nothing needs Proxmox or Sophos.
With --upgrade-to it asks the updater sidecar to upgrade, waits for the new version, and with --rollback
restores the previous version.
"""
import argparse
import http.cookiejar
import json
import ssl
import sys
import time
import urllib.error
import urllib.request


class Client:
    def __init__(self, url, ca=None, host=None):
        self.url = url.rstrip("/")
        context = None
        if url.startswith("https"):
            context = ssl.create_default_context(cafile=ca) if ca else ssl.create_default_context()
            if host:
                context.check_hostname = False  # the Host header carries the certificate name
        self.headers = {"Host": host} if host else {}
        self.csrf = None
        self.extra_headers = {}
        self.opener = urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()),
            urllib.request.HTTPSHandler(context=context))

    def call(self, path, method="GET", body=None, raw=False):
        headers = dict(self.headers)
        headers.update(self.extra_headers)
        data = None
        if body is not None:
            data = json.dumps(body).encode()
            headers["Content-Type"] = "application/json"
        if self.csrf:
            headers["X-CSRF-Token"] = self.csrf
        request = urllib.request.Request(self.url + path, data=data, method=method, headers=headers)
        try:
            with self.opener.open(request, timeout=15) as response:
                payload = response.read()
                return response.status, payload if raw else json.loads(payload or b"{}")
        except urllib.error.HTTPError as error:
            payload = error.read()
            try:
                return error.code, payload if raw else json.loads(payload or b"{}")
            except ValueError:
                return error.code, {"raw": payload[:200].decode(errors="replace")}


def wait(predicate, what, seconds=180):
    deadline = time.monotonic() + seconds
    last = None
    while time.monotonic() < deadline:
        try:
            ok, last = predicate()
            if ok:
                return last
        except (OSError, ValueError) as error:
            last = str(error)
        time.sleep(2)
    raise SystemExit(f"FAIL: timed out waiting for {what} (last: {last})")


def check(condition, message):
    if not condition:
        raise SystemExit("FAIL: " + message)
    print("ok  " + message)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", required=True)
    parser.add_argument("--user", required=True)
    parser.add_argument("--password-file", required=True)
    parser.add_argument("--ca")
    parser.add_argument("--host")
    parser.add_argument("--expect-version")
    parser.add_argument("--upgrade-to")
    parser.add_argument("--rollback", action="store_true")
    args = parser.parse_args()
    password = open(args.password_file).read().rstrip("\r\n")
    c = Client(args.url, args.ca, args.host)

    wait(lambda: (lambda r: (r[0] == 200 and r[1].get("status") == "ok", r))(c.call("/api/health")), "health")
    print("ok  /api/health is 200")
    code, html = c.call("/", raw=True)
    check(code == 200 and b"LabOps" in html, "web UI index is served")
    code, js = c.call("/shared.js", raw=True)
    check(code == 200 and len(js) > 10000, "web UI script is served")
    code, session = c.call("/api/auth/session")
    check(code == 200 and session.get("signedIn") is False or code == 401, "signed-out session check answers")
    # Passkeys and easy sign-in (api/easy-signin.js and api/vendor ship in the image): the sign-in page learns whether
    # passkeys work on this address, the account endpoints refuse a signed-out caller, and Tailscale auto-login is off.
    code, session = c.call("/api/auth/session")
    check(code == 200 and isinstance(session.get("passkeys"), dict) and "available" in session["passkeys"],
          f"the signed-out session reports whether passkeys are available ({code})")
    for path in ("/api/auth/passkeys", "/api/auth/devices", "/api/auth/tailscale"):
        code, _ = c.call(path)
        check(code == 401, f"{path} refuses a signed-out caller ({code})")
    code, js = c.call("/easy-signin.js", raw=True)
    check(code == 200 and len(js) > 5000, "the passkey and remembered-device UI script is served")
    code, js = c.call("/vendor/simplewebauthn-browser.umd.min.js", raw=True)
    check(code == 200 and len(js) > 5000, "the WebAuthn browser library is served")
    # A client-supplied Tailscale header must never sign anyone in, whatever the setting.
    spoof = Client(args.url, args.ca, args.host)
    spoof.extra_headers = {"Tailscale-User-Login": "owner@example.com"}
    code, spoofed = spoof.call("/api/auth/session")
    check(code == 200 and spoofed.get("signedIn") is False, "a spoofed Tailscale-User-Login header does not sign anyone in")
    code, login = c.call("/api/auth/login", "POST", {"username": args.user, "password": password})
    check(code == 200 and login.get("ok"), f"owner can sign in ({code})")
    c.csrf = login.get("csrfToken")
    code, version = c.call("/api/version")
    check(code == 200 and version.get("version"), f"/api/version is 200 ({version.get('version')})")
    if args.expect_version:
        check(version["version"] == args.expect_version, f"running version is {args.expect_version}")
    # Nothing connected: the app still answers and says what is missing instead of failing.
    code, connection = c.call("/api/settings/proxmox")
    check(code == 200, f"Proxmox connection status answers without Proxmox ({code})")
    code, sophos = c.call("/api/sophos")
    check(code == 200, f"Sophos status answers without Sophos ({code})")
    code, status = c.call("/api/updates/status")
    check(code == 200, "updates status answers")
    code, targets = c.call("/api/sophos/simulations/detect-pack/targets")
    check(code == 200 and targets.get("targets") == [] and targets.get("default") is None,
          f"no simulation target is assumed on a fresh install ({code}, {targets.get('targets')}, {targets.get('default')})")
    code, catalog = c.call("/api/sophos/simulations/detect-pack/catalog")
    check(code == 200 and len(catalog.get("categories") or []) > 0, "the Detect pack catalog answers with nothing connected")
    # Demo data and Live attacks (api/demo-data.js ships in the image) answer with nothing connected.
    code, demo = c.call("/api/sophos/simulations/demo-data")
    check(code == 200 and demo.get("connected") is False and demo.get("ingestReady") is False
          and (demo.get("schedule") or {}).get("mode") == "off" and demo.get("lastRun") is None,
          f"Demo data answers with nothing connected, schedule off and no last run ({code})")
    code, live = c.call("/api/sophos/simulations/live")
    check(code == 200 and live.get("targets") == [], f"Live attacks answers with no VM to target ({code})")
    code, js = c.call("/fusion-sim-home.js", raw=True)
    check(code == 200 and len(js) > 5000, "the Demo data and Live attacks UI script is served")
    original = version["version"]

    # Every install path runs the updater, so Upgrade and Roll back work from the UI.
    wait(lambda: (lambda r: (r[1].get("updater", {}).get("installed") is True, r[1].get("updater")))(c.call("/api/updates/status")),
         "updater heartbeat", 90)
    print("ok  updater sidecar is installed")
    if args.upgrade_to:
        code, result = c.call("/api/updates/upgrade", "POST", {"targetVersion": args.upgrade_to})
        check(code == 202, f"upgrade to {args.upgrade_to} requested ({code} {result.get('error', '')})")

        def upgraded():
            fresh = Client(args.url, args.ca, args.host)
            code, v = fresh.call("/api/version")
            return code == 200 and v.get("version") == args.upgrade_to, v
        wait(upgraded, f"version {args.upgrade_to}", 300)
        print(f"ok  upgraded {original} -> {args.upgrade_to}")
        code, html = c.call("/", raw=True)
        check(code == 200 and b"LabOps" in html, "web UI is served after upgrade")
        if args.rollback:
            c = Client(args.url, args.ca, args.host)
            code, login = c.call("/api/auth/login", "POST", {"username": args.user, "password": password})
            check(code == 200, "owner can sign in after upgrade (settings kept)")
            c.csrf = login.get("csrfToken")
            wait(lambda: (lambda r: (r[1].get("updater", {}).get("rollbackAvailable") is True, r[1].get("updater")))(c.call("/api/updates/status")),
                 "rollback available", 90)
            code, result = c.call("/api/updates/rollback", "POST", {})
            check(code == 202, f"rollback requested ({code} {result.get('error', '')})")

            def rolled_back():
                fresh = Client(args.url, args.ca, args.host)
                code, v = fresh.call("/api/version")
                return code == 200 and v.get("version") == original, v
            wait(rolled_back, f"version {original}", 300)
            print(f"ok  rolled back {args.upgrade_to} -> {original}")
            c = Client(args.url, args.ca, args.host)
            code, login = c.call("/api/auth/login", "POST", {"username": args.user, "password": password})
            check(code == 200, "owner can sign in after rollback (settings kept)")
    print("SMOKE PASS")


if __name__ == "__main__":
    main()
