import http.client
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import time
import unittest

from playwright.sync_api import sync_playwright
from shots import shots

ROOT = Path(__file__).resolve().parents[1]


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class GuestCredentialBrowserTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="labops-browser-credential-")
        root = Path(self.temp.name)
        self.frontend_port, self.api_port = free_port(), free_port()
        key = root / "credential.key"
        key.write_bytes(os.urandom(32)); os.chmod(key, 0o600)
        self.username, self.password = "browser-owner", "browser-owner-password-long"
        self.guest_password = "Disposable-Browser-Guest-1!"
        env = {
            **os.environ,
            "NODE_ENV": "test",
            "NGINX_PORT": str(self.frontend_port),
            "DEMO_API_PORT": str(self.api_port),
            "PLATFORM_API_KEY": "browser-service-" + "k" * 32,
            "LABOPS_SETUP_TOKEN": "browser-setup-" + "s" * 32,
            "LABOPS_BROWSER_SETUP_ENABLED": "true",
            "LABOPS_SETUP_ALLOWED_ORIGINS": f"http://127.0.0.1:{self.frontend_port}",
            "LABOPS_STATE_FILE": str(root / "state.json"),
            "LABOPS_AUTH_FILE": str(root / "auth.json"),
            "LABOPS_GUEST_CREDENTIAL_KEY_FILE": str(key),
            "LABOPS_MUTATIONS_ENABLED": "true",
        }
        self.process = subprocess.Popen(["node", str(ROOT / "scripts/demo-server.js")], env=env,
                                        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        deadline = time.time() + 6
        while time.time() < deadline:
            try:
                status, _, _ = self.request("GET", "/api/health")
                if status == 200:
                    break
            except OSError:
                time.sleep(0.04)
        else:
            self.fail("demo server did not start")
        status, setup, headers = self.request("GET", "/api/auth/setup/status", headers={"X-LabOps-Local-Setup": "1"})
        self.assertEqual(status, 200)
        cookie = headers["set-cookie"].split(";", 1)[0]
        status, _, _ = self.request("POST", "/api/auth/setup", {
            "username": self.username, "password": self.password, "confirmPassword": self.password,
        }, {"Cookie": cookie, "Origin": self.origin, "X-CSRF-Token": setup["csrfToken"], "X-LabOps-Local-Setup": "1"})
        self.assertEqual(status, 201)

    @property
    def origin(self):
        return f"http://127.0.0.1:{self.frontend_port}"

    def request(self, method, path, body=None, headers=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.frontend_port, timeout=5)
        payload = json.dumps(body).encode() if body is not None else None
        request_headers = dict(headers or {})
        if payload is not None:
            request_headers["Content-Type"] = "application/json"
        connection.request(method, path, body=payload, headers=request_headers)
        response = connection.getresponse(); raw = response.read()
        result = json.loads(raw) if raw else {}
        result_headers = {k.lower(): v for k, v in response.getheaders()}
        connection.close()
        return response.status, result, result_headers

    def tearDown(self):
        self.process.terminate()
        try:
            stdout, stderr = self.process.communicate(timeout=3)
        except subprocess.TimeoutExpired:
            self.process.kill(); stdout, stderr = self.process.communicate(timeout=3)
        self.assertNotIn(self.guest_password, stdout + stderr)
        self.temp.cleanup()

    def test_browser_save_reload_update_keeps_password_write_only(self):
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            page = browser.new_page(viewport={"width": 1440, "height": 1000})
            page.goto(self.origin)
            page.locator("#username").fill(self.username)
            page.locator("#password").fill(self.password)
            page.locator("#loginButton").click()
            page.locator('.nav-link[data-view="library"]').click()
            page.locator('[data-credential-kind="templates"][data-credential-id="9001"]').wait_for()
            page.locator('[data-credential-kind="templates"][data-credential-id="9001"]').click()
            page.wait_for_function("document.querySelector('#credentialState').textContent !== 'Checking status…'")
            self.assertEqual(page.locator("#credentialState").inner_text().lower(), "not configured")
            page.locator("#credentialUsername").fill("fixture-admin")
            page.locator("#credentialDomain").fill("LAB")
            page.locator("#credentialPassword").fill(self.guest_password)
            page.keyboard.press("Escape")
            page.locator("#credentialDialog").wait_for(state="hidden")
            self.assertEqual(page.locator("#credentialUsername").input_value(), "")
            self.assertEqual(page.locator("#credentialDomain").input_value(), "")
            self.assertEqual(page.locator("#credentialPassword").input_value(), "")
            page.locator('[data-credential-kind="templates"][data-credential-id="9001"]').click()
            page.wait_for_function("document.querySelector('#credentialState').textContent !== 'Checking status…'")
            page.locator("#credentialUsername").fill("fixture-admin")
            page.locator("#credentialDomain").fill("LAB")
            page.locator("#credentialPassword").fill(self.guest_password)
            page.locator("#saveCredentialBtn").click()
            page.locator("#credentialDialog").wait_for(state="hidden")
            self.assertEqual(page.locator("#credentialPassword").input_value(), "")
            self.assertEqual(page.evaluate("Object.keys(localStorage).length + Object.keys(sessionStorage).length"), 0)

            page.reload()
            page.locator('.nav-link[data-view="library"]').click()
            page.locator('[data-credential-kind="templates"][data-credential-id="9001"]').wait_for()
            page.locator('[data-credential-kind="templates"][data-credential-id="9001"]').click()
            page.wait_for_function("document.querySelector('#credentialState').textContent !== 'Checking status…'")
            self.assertIn("saved", page.locator("#credentialState").inner_text().lower())
            self.assertEqual(page.locator("#credentialPassword").input_value(), "")
            self.assertEqual(page.locator("#credentialUsername").input_value(), "")
            page.screenshot(path=str(shots() / "windows-credential-workflow.png"), full_page=True)

            replacement = "Disposable-Browser-Guest-2!"
            page.locator("#credentialUsername").fill("fixture-admin-2")
            page.locator("#credentialDomain").fill("")
            page.locator("#credentialPassword").fill(replacement)
            page.locator("#saveCredentialBtn").click()
            page.locator("#credentialDialog").wait_for(state="hidden")
            page.reload()
            page.locator('.nav-link[data-view="library"]').click()
            page.locator('[data-credential-kind="templates"][data-credential-id="9001"]').click()
            page.wait_for_function("document.querySelector('#credentialState').textContent !== 'Checking status…'")
            self.assertIn("saved", page.locator("#credentialState").inner_text().lower())
            self.assertEqual(page.locator("#credentialPassword").input_value(), "")
            self.assertNotIn(self.guest_password, page.content())
            self.assertNotIn(replacement, page.content())
            browser.close()


if __name__ == "__main__":
    unittest.main()
