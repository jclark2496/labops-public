import http.client
import hashlib
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
SERVICE_KEY = "service-test-" + ("k" * 32)
SETUP_TOKEN = "setup-test-" + ("s" * 32)


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class AuthServer:
    def __init__(self, root=None, idle_ms=500, absolute_ms=5000, extra_env=None):
        self.temp = tempfile.TemporaryDirectory(prefix="labops-auth-") if root is None else None
        self.root = Path(self.temp.name) if self.temp else Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self.state_file = self.root / "state.json"
        self.auth_file = self.root / "auth.json"
        self.extra_env = extra_env or {}
        self.port = free_port()
        self.process = None
        self.output = ""
        self.start(idle_ms, absolute_ms)

    def start(self, idle_ms=500, absolute_ms=5000):
        env = {
            **os.environ,
            "NODE_ENV": "test",
            "PORT": str(self.port),
            "API_BIND_ADDRESS": "127.0.0.1",
            "PLATFORM_API_KEY": SERVICE_KEY,
            "LABOPS_SETUP_TOKEN": SETUP_TOKEN,
            "LABOPS_BROWSER_SETUP_ENABLED": "true",
            "LABOPS_SETUP_ALLOWED_ORIGINS": f"http://127.0.0.1:{self.port}",
            "LABOPS_DEMO_MODE": "true",
            "LABOPS_MUTATIONS_ENABLED": "false",
            "LABOPS_STATE_FILE": str(self.state_file),
            "LABOPS_AUTH_FILE": str(self.auth_file),
            "LABOPS_SESSION_IDLE_MS": str(idle_ms),
            "LABOPS_SESSION_ABSOLUTE_MS": str(absolute_ms),
            **{k: v for k, v in self.extra_env.items() if v is not None},
        }
        for name in ("PROXMOX_URL", "PROXMOX_TOKEN_ID", "PROXMOX_TOKEN_SECRET", "PROXMOX_CA_FILE"):
            env.pop(name, None)
        for name, value in self.extra_env.items():
            if value is None:
                env.pop(name, None)
        self.process = subprocess.Popen(
            ["node", str(ROOT / "api/server.js")],
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        deadline = time.time() + 5
        while time.time() < deadline:
            if self.process.poll() is not None:
                stdout, stderr = self.process.communicate()
                raise RuntimeError(f"API exited early: {stdout} {stderr}")
            try:
                status, _, _ = self.request("GET", "/health")
                if status == 200:
                    return
            except OSError:
                time.sleep(0.03)
        raise RuntimeError("authentication test API did not start")

    def close_process(self):
        if not self.process:
            return
        self.process.terminate()
        try:
            stdout, stderr = self.process.communicate(timeout=3)
        except subprocess.TimeoutExpired:
            self.process.kill()
            stdout, stderr = self.process.communicate(timeout=3)
        self.output += stdout + stderr
        self.process = None

    def close(self):
        self.close_process()
        if self.temp:
            self.temp.cleanup()

    def restart(self, idle_ms=500, absolute_ms=5000):
        self.close_process()
        self.port = free_port()
        self.start(idle_ms, absolute_ms)

    def request(self, method, path, body=None, headers=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        payload = json.dumps(body).encode() if body is not None else None
        request_headers = dict(headers or {})
        if payload is not None:
            request_headers["Content-Type"] = "application/json"
        connection.request(method, path, body=payload, headers=request_headers)
        response = connection.getresponse()
        raw = response.read()
        result = json.loads(raw) if raw else {}
        response_headers = {name.lower(): value for name, value in response.getheaders()}
        status = response.status
        connection.close()
        return status, result, response_headers


class BrowserAuthenticationTests(unittest.TestCase):
    def setUp(self):
        self.server = AuthServer()
        self.username = "temporary-admin"
        self.password = secrets.token_urlsafe(24)

    def tearDown(self):
        self.server.close()
        if hasattr(self, "pairing_temp"):
            self.pairing_temp.cleanup()
        self.assertNotIn(self.password, self.server.output)
        self.assertNotIn(SETUP_TOKEN, self.server.output)

    def setup_admin(self):
        status, setup, headers = self.server.request(
            "GET", "/auth/setup/status", headers={"X-LabOps-Local-Setup": "1"}
        )
        self.assertEqual(status, 200)
        self.assertTrue(setup["browserSetupAvailable"])
        setup_cookie = headers["set-cookie"].split(";", 1)[0]
        return self.server.request(
            "POST",
            "/auth/setup",
            {"username": self.username, "password": self.password, "confirmPassword": self.password},
            {
                "Cookie": setup_cookie,
                "Origin": f"http://127.0.0.1:{self.server.port}",
                "X-CSRF-Token": setup["csrfToken"],
                "X-LabOps-Local-Setup": "1",
            },
        )

    def login(self):
        status, result, headers = self.server.request(
            "POST", "/auth/login", {"username": self.username, "password": self.password}
        )
        cookie = headers.get("set-cookie", "").split(";", 1)[0]
        return status, result, headers, cookie

    def test_setup_gate_hashing_cookie_csrf_logout_and_no_secret_persistence(self):
        status, result, _ = self.server.request("GET", "/auth/setup/status")
        self.assertEqual((status, result["setupRequired"], result["browserSetupAvailable"]), (200, True, False))
        status, _, _ = self.server.request(
            "POST", "/auth/setup/recovery", {"username": self.username, "password": self.password},
            {"X-Setup-Token": "wrong-setup-token-that-is-long-enough", "X-LabOps-Local-Setup": "1"},
        )
        self.assertEqual(status, 401)
        status, _, _ = self.setup_admin()
        self.assertEqual(status, 201)
        status, _, _ = self.server.request(
            "POST", "/auth/setup/recovery", {"username": "replacement", "password": self.password},
            {"X-Setup-Token": SETUP_TOKEN, "X-LabOps-Local-Setup": "1"},
        )
        self.assertEqual(status, 404)

        stored = self.server.auth_file.read_text()
        self.assertNotIn(self.password, stored)
        self.assertNotIn(SETUP_TOKEN, stored)
        auth = json.loads(stored)
        self.assertEqual(self.server.auth_file.stat().st_mode & 0o777, 0o600)
        self.assertEqual(len(auth["users"]), 1)
        self.assertGreaterEqual(len(auth["users"][0]["passwordHash"]), 64)

        status, _, _ = self.server.request("GET", "/inventory")
        self.assertEqual(status, 401)
        status, _, login_headers, cookie = self.login()
        self.assertEqual(status, 200)
        status, session, headers = self.server.request("GET", "/auth/session", headers={"Cookie": cookie})
        self.assertEqual((status, session["username"]), (200, self.username))
        set_cookie = login_headers["set-cookie"]
        self.assertIn("HttpOnly", set_cookie)
        self.assertIn("SameSite=Strict", set_cookie)
        self.assertNotIn(cookie.split("=", 1)[1], self.server.auth_file.read_text())

        status, _, _ = self.server.request(
            "POST", "/vms/201/actions", {"action": "start", "confirmation": "START 201"},
            {"Cookie": cookie},
        )
        self.assertEqual(status, 403)
        status, result, _ = self.server.request(
            "POST", "/vms/201/actions", {"action": "start", "confirmation": "START 201"},
            {"Cookie": cookie, "X-CSRF-Token": session["csrfToken"]},
        )
        self.assertEqual(status, 403)
        self.assertIn("disabled", result["error"])

        status, _, headers = self.server.request(
            "POST", "/auth/logout", headers={"Cookie": cookie, "X-CSRF-Token": session["csrfToken"]}
        )
        self.assertEqual(status, 200)
        self.assertIn("Max-Age=0", headers["set-cookie"])
        status, signed_out, _ = self.server.request("GET", "/auth/session", headers={"Cookie": cookie})
        self.assertEqual((status, signed_out.get("signedIn")), (200, False))

    def test_browser_setup_requires_proxy_guard_exact_host_origin_and_csrf(self):
        origin = f"http://127.0.0.1:{self.server.port}"
        status, untrusted, _ = self.server.request(
            "GET", "/auth/setup/status", headers={"X-Real-IP": "127.0.0.1"}
        )
        self.assertEqual((status, untrusted["setupRequired"], untrusted["browserSetupAvailable"]), (200, True, False))

        status, wrong_host, _ = self.server.request(
            "GET", "/auth/setup/status",
            headers={"Host": "labops.invalid", "X-LabOps-Local-Setup": "1", "X-Real-IP": "127.0.0.1"},
        )
        self.assertEqual((status, wrong_host["browserSetupAvailable"]), (200, False))

        status, setup, headers = self.server.request(
            "GET", "/auth/setup/status",
            headers={"X-LabOps-Local-Setup": "1", "X-Forwarded-Proto": "http", "X-Real-IP": "203.0.113.9"},
        )
        self.assertEqual((status, setup["browserSetupAvailable"]), (200, True))
        cookie = headers["set-cookie"].split(";", 1)[0]
        payload = {"username": self.username, "password": self.password, "confirmPassword": self.password}

        status, _, _ = self.server.request(
            "POST", "/auth/setup", payload,
            {"Cookie": cookie, "Origin": "http://labops.invalid", "X-CSRF-Token": setup["csrfToken"], "X-LabOps-Local-Setup": "1"},
        )
        self.assertEqual(status, 403)
        status, _, _ = self.server.request(
            "POST", "/auth/setup", payload,
            {"Cookie": cookie, "Origin": origin, "X-CSRF-Token": "wrong", "X-LabOps-Local-Setup": "1"},
        )
        self.assertEqual(status, 403)

        status, setup, headers = self.server.request(
            "GET", "/auth/setup/status", headers={"X-LabOps-Local-Setup": "1"}
        )
        cookie = headers["set-cookie"].split(";", 1)[0]
        status, _, _ = self.server.request(
            "POST", "/auth/setup", payload,
            {"Cookie": cookie, "Origin": origin, "X-CSRF-Token": setup["csrfToken"], "X-LabOps-Local-Setup": "1"},
        )
        self.assertEqual(status, 201)
        status, state, _ = self.server.request("GET", "/auth/setup/status")
        self.assertEqual((status, state["setupRequired"], state["browserSetupAvailable"]), (200, False, False))
        status, _, _ = self.server.request(
            "POST", "/auth/setup/recovery", {"username": "replacement", "password": self.password},
            {"X-Setup-Token": SETUP_TOKEN, "X-LabOps-Local-Setup": "1"},
        )
        self.assertEqual(status, 404)

    def test_session_survives_restart_then_expires_idle(self):
        self.assertEqual(self.setup_admin()[0], 201)
        status, _, _, cookie = self.login()
        self.assertEqual(status, 200)
        self.server.restart(idle_ms=500, absolute_ms=5000)
        status, _, _ = self.server.request("GET", "/auth/session", headers={"Cookie": cookie})
        self.assertEqual(status, 200)
        time.sleep(0.65)
        status, signed_out, _ = self.server.request("GET", "/auth/session", headers={"Cookie": cookie})
        self.assertEqual((status, signed_out.get("signedIn")), (200, False))

    def test_wrong_password_lockout_and_service_key_are_separate(self):
        self.assertEqual(self.setup_admin()[0], 201)
        for _ in range(5):
            status, result, _ = self.server.request(
                "POST", "/auth/login", {"username": self.username, "password": "incorrect-password-value"}
            )
            self.assertEqual(status, 401)
            self.assertEqual(result["error"], "Invalid username or password")
        status, _, _ = self.server.request(
            "POST", "/auth/login", {"username": self.username, "password": self.password}
        )
        self.assertEqual(status, 401)
        status, _, _ = self.server.request("GET", "/inventory", headers={"X-Api-Key": SERVICE_KEY})
        self.assertEqual(status, 200)
        status, _, _ = self.server.request("POST", "/auth", {"key": SERVICE_KEY})
        self.assertEqual(status, 401)
    def test_lan_pairing_code_gates_first_admin_at_named_https_origin(self):
        self.server.close()
        root = tempfile.TemporaryDirectory(prefix="labops-pairing-")
        self.pairing_temp = root
        pairing = Path(root.name) / "pairing.json"
        code, salt = "ABCDE-FGHIJ-KLMNO-PQRST", secrets.token_hex(16)
        pairing.write_text(json.dumps({
            "schemaVersion": 1, "salt": salt,
            "codeHash": hashlib.sha256(f"{salt}\0{code}".encode()).hexdigest(),
            "expiresAt": int(time.time() * 1000) + 60000,
        }))
        os.chmod(pairing, 0o600)
        self.server = AuthServer(root=root.name, extra_env={
            "LABOPS_SETUP_MODE": "pairing",
            "LABOPS_PUBLIC_ORIGIN": "https://labops.test",
            "LABOPS_SETUP_ALLOWED_ORIGINS": "https://labops.test",
            "LABOPS_SECURE_COOKIES": "true",
            "LABOPS_SETUP_PAIRING_FILE": str(pairing),
        })
        headers = {"Host": "labops.test", "Origin": "https://labops.test"}
        status, setup, _ = self.server.request("GET", "/auth/setup/status", headers={"Host": "labops.test"})
        self.assertEqual(status, 200)
        self.assertTrue(setup["pairingRequired"])
        self.assertFalse(setup["browserSetupAvailable"])
        status, _, _ = self.server.request("POST", "/auth/setup/pair", {"code": "WRONG-CODE"}, headers)
        self.assertEqual(status, 401)
        status, paired, response_headers = self.server.request("POST", "/auth/setup/pair", {"code": code}, headers)
        self.assertEqual(status, 200)
        self.assertTrue(pairing.exists())
        self.assertIn("Secure", response_headers["set-cookie"])
        cookie = response_headers["set-cookie"].split(";", 1)[0]
        status, _, _ = self.server.request("POST", "/auth/setup", {
            "username": self.username, "password": self.password, "confirmPassword": self.password,
        }, {**headers, "Cookie": cookie, "X-CSRF-Token": paired["csrfToken"]})
        self.assertEqual(status, 201)
        self.assertFalse(pairing.exists())



class FirstRunSetupTests(unittest.TestCase):
    """Creating the first administrator signs you in, and the wizard state is kept per installation."""

    def setUp(self):
        # LABOPS_WEB_PORT stands in for a non-default NGINX_PORT; the allowed setup origins still name
        # only the old default port, which used to make first-admin setup refuse its own address.
        self.server = AuthServer(extra_env={"LABOPS_SETUP_ALLOWED_ORIGINS": "http://127.0.0.1:18080"})
        self.server.extra_env["LABOPS_WEB_PORT"] = str(self.server.port)
        self.server.close_process()
        self.server.start()  # same port, now with LABOPS_WEB_PORT set
        self.username, self.password = "first-owner", secrets.token_urlsafe(24)

    def tearDown(self):
        self.server.close()

    def raw(self, method, path, body=None, headers=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.server.port, timeout=5)
        payload = json.dumps(body).encode() if body is not None else None
        h = dict(headers or {})
        if payload is not None:
            h["Content-Type"] = "application/json"
        connection.request(method, path, body=payload, headers=h)
        response = connection.getresponse()
        data = response.read()
        cookies = [v for k, v in response.getheaders() if k.lower() == "set-cookie"]
        connection.close()
        return response.status, (json.loads(data) if data else {}), cookies

    def test_setup_signs_in_and_onboarding_is_owner_state(self):
        origin = f"http://127.0.0.1:{self.server.port}"
        status, setup, cookies = self.raw("GET", "/auth/setup/status", headers={"X-LabOps-Local-Setup": "1"})
        self.assertEqual(status, 200)
        self.assertTrue(setup["browserSetupAvailable"], "the web port's loopback origin must be allowed")
        setup_cookie = cookies[0].split(";", 1)[0]
        status, result, cookies = self.raw("POST", "/auth/setup",
            {"username": self.username, "password": self.password, "confirmPassword": self.password},
            {"Cookie": setup_cookie, "Origin": origin, "X-CSRF-Token": setup["csrfToken"], "X-LabOps-Local-Setup": "1"})
        self.assertEqual(status, 201, result)
        self.assertTrue(result["signedIn"])
        self.assertEqual(result["username"], self.username)
        self.assertNotIn(self.password, json.dumps(result))
        session = [c.split(";", 1)[0] for c in cookies if not c.split("=", 1)[1].startswith(";")]
        session = [c for c in session if c.split("=", 1)[1]]
        self.assertEqual(len(session), 1, cookies)
        headers = {"Cookie": session[0], "Origin": origin}
        status, me, _ = self.raw("GET", "/auth/session", headers=headers)
        self.assertEqual((status, me["username"]), (200, self.username))
        status, prefs, _ = self.raw("GET", "/onboarding", headers=headers)
        self.assertEqual((status, prefs), (200, {"wizardDone": False, "checklistDismissed": False, "simSetupSeen": False}))
        status, prefs, _ = self.raw("POST", "/onboarding", {"wizardDone": True, "checklistDismissed": "yes", "simSetupSeen": "yes"},
                                    {**headers, "X-CSRF-Token": result["csrfToken"]})
        self.assertEqual((status, prefs["wizardDone"], prefs["checklistDismissed"], prefs["simSetupSeen"]), (200, True, False, False))
        # Opening Simulations > Setup and dismissing the checklist are saved for the installation, not the browser:
        # a fresh read (another address, browser or device) sees them, and they survive a restart.
        status, prefs, _ = self.raw("POST", "/onboarding", {"simSetupSeen": True, "checklistDismissed": True},
                                    {**headers, "X-CSRF-Token": result["csrfToken"]})
        self.assertEqual((status, prefs["simSetupSeen"], prefs["checklistDismissed"], prefs["wizardDone"]), (200, True, True, True))
        status, prefs, _ = self.raw("GET", "/onboarding", headers=headers)
        self.assertEqual(prefs, {"wizardDone": True, "checklistDismissed": True, "simSetupSeen": True})
        saved = json.loads((self.server.auth_file.parent / "onboarding.json").read_text())
        self.assertTrue(saved["simSetupSeen"] and saved["checklistDismissed"])
        status, _, _ = self.raw("POST", "/onboarding", {"wizardDone": True}, headers)
        self.assertEqual(status, 403, "onboarding changes need the CSRF token")
        status, _, _ = self.raw("GET", "/onboarding")
        self.assertEqual(status, 401)


if __name__ == "__main__":
    unittest.main()
