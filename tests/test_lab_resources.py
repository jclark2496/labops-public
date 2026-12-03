import http.client
import json
import os
from pathlib import Path
import ssl
import subprocess
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from playwright.sync_api import sync_playwright

from tests.test_guest_credentials_browser import free_port

ROOT = Path(__file__).resolve().parents[1]
TOKEN = "fixture-resource-token-" + "x" * 32


class ResourceProviderHandler(BaseHTTPRequestHandler):
    requests = []
    states = {"dvwa": "stopped"}

    def _send(self, status, payload):
        encoded = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)

    def _handle(self):
        self.__class__.requests.append({
            "method": self.command,
            "path": self.path,
            "authorization": self.headers.get("Authorization"),
            "length": int(self.headers.get("Content-Length", "0")),
        })
        if self.headers.get("Authorization") != f"Bearer {TOKEN}":
            return self._send(401, {"error": "unauthorized"})
        if self.path == "/v1/resources/dvwa" and self.command == "GET":
            return self._send(200, {"id": "dvwa", "state": self.__class__.states["dvwa"]})
        if self.path == "/v1/resources/dvwa/actions/start" and self.command == "POST":
            self.__class__.states["dvwa"] = "running"
            return self._send(202, {"id": "dvwa", "state": "starting"})
        if self.path == "/v1/resources/dvwa/actions/stop" and self.command == "POST":
            self.__class__.states["dvwa"] = "stopped"
            return self._send(202, {"id": "dvwa", "state": "stopping"})
        return self._send(404, {"error": "not found"})

    do_GET = _handle
    do_POST = _handle

    def log_message(self, *_):
        pass


class LabResourceWorkflowTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="labops-lab-resources-")
        root = Path(self.temp.name)
        self.frontend_port, self.api_port = free_port(), free_port()
        cert_key, cert = root / "fixture.key", root / "fixture.crt"
        subprocess.run([
            "openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
            "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost",
            "-keyout", str(cert_key), "-out", str(cert),
        ], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        ResourceProviderHandler.requests = []
        ResourceProviderHandler.states = {"dvwa": "stopped"}
        self.provider = ThreadingHTTPServer(("127.0.0.1", 0), ResourceProviderHandler)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(cert, cert_key)
        self.provider.socket = context.wrap_socket(self.provider.socket, server_side=True)
        self.provider_thread = threading.Thread(target=self.provider.serve_forever, daemon=True)
        self.provider_thread.start()
        self.username, self.password = "resource-owner", "resource-owner-password-long"
        self.service_key = "resource-service-" + "k" * 32
        env = {
            **os.environ,
            "NODE_ENV": "test",
            "NGINX_PORT": str(self.frontend_port),
            "DEMO_API_PORT": str(self.api_port),
            "PLATFORM_API_KEY": self.service_key,
            "LABOPS_SETUP_TOKEN": "resource-setup-" + "s" * 32,
            "LABOPS_BROWSER_SETUP_ENABLED": "true",
            "LABOPS_SETUP_ALLOWED_ORIGINS": self.origin,
            "LABOPS_STATE_FILE": str(root / "state.json"),
            "LABOPS_AUTH_FILE": str(root / "auth.json"),
            "LABOPS_LAB_RESOURCES": "dvwa=https://dvwa.lab.invalid/",
            "LABOPS_LAB_RESOURCE_PROVIDER_URL": f"https://localhost:{self.provider.server_port}",
            "LABOPS_LAB_RESOURCE_PROVIDER_TOKEN": TOKEN,
            "LABOPS_LAB_RESOURCE_CA_FILE": str(cert),
            "LABOPS_LAB_RESOURCE_ACTIONS_ENABLED": "true",
        }
        self.process = subprocess.Popen(
            ["node", str(ROOT / "scripts/demo-server.js")], env=env,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
        )
        deadline = time.time() + 6
        while time.time() < deadline:
            if self.process.poll() is not None:
                stdout, stderr = self.process.communicate()
                self.fail(f"demo server exited early: {stdout} {stderr}")
            try:
                if self.request("GET", "/api/health")[0] == 200:
                    break
            except OSError:
                time.sleep(0.04)
        else:
            self.fail("demo server did not start")
        status, setup, headers = self.request("GET", "/api/auth/setup/status", headers={"X-LabOps-Local-Setup": "1"})
        self.assertEqual(status, 200)
        setup_cookie = headers["set-cookie"].split(";", 1)[0]
        status, _, _ = self.request("POST", "/api/auth/setup", {
            "username": self.username, "password": self.password, "confirmPassword": self.password,
        }, {"Cookie": setup_cookie, "Origin": self.origin, "X-CSRF-Token": setup["csrfToken"], "X-LabOps-Local-Setup": "1"})
        self.assertEqual(status, 201)
        status, login, headers = self.request("POST", "/api/auth/login", {
            "username": self.username, "password": self.password,
        }, {"Origin": self.origin})
        self.assertEqual(status, 200)
        self.cookie = headers["set-cookie"].split(";", 1)[0]
        self.csrf = login["csrfToken"]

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
        response = connection.getresponse()
        raw = response.read()
        result = json.loads(raw) if raw else {}
        result_headers = {key.lower(): value for key, value in response.getheaders()}
        connection.close()
        return response.status, result, result_headers

    def owner_headers(self, csrf=True):
        headers = {"Cookie": self.cookie, "Origin": self.origin}
        if csrf:
            headers["X-CSRF-Token"] = self.csrf
        return headers

    def tearDown(self):
        self.process.terminate()
        try:
            stdout, stderr = self.process.communicate(timeout=3)
        except subprocess.TimeoutExpired:
            self.process.kill()
            stdout, stderr = self.process.communicate(timeout=3)
        self.provider.shutdown()
        self.provider.server_close()
        self.assertNotIn(TOKEN, stdout + stderr)
        self.temp.cleanup()

    def test_fixed_https_adapter_status_auth_csrf_confirmation_and_action(self):
        status, inventory, _ = self.request("GET", "/api/lab-resources", headers={"X-Api-Key": self.service_key})
        self.assertEqual(status, 200)
        resources = {row["id"]: row for row in inventory["resources"]}
        self.assertEqual((resources["dvwa"]["registered"], resources["dvwa"]["state"]), (True, "stopped"))
        self.assertEqual((resources["juice-shop"]["registered"], resources["juice-shop"]["state"]), (False, "unconfigured"))
        self.assertNotIn("openUrl", resources["juice-shop"])

        status, _, _ = self.request("POST", "/api/lab-resources/dvwa/start", {
            "confirmation": "START LAB RESOURCE DVWA",
        }, {"X-Api-Key": self.service_key})
        self.assertEqual(status, 403)
        status, result, _ = self.request("POST", "/api/lab-resources/dvwa/start", {
            "confirmation": "START LAB RESOURCE DVWA",
        }, self.owner_headers(csrf=False))
        self.assertEqual((status, "CSRF" in result["error"]), (403, True))
        status, result, _ = self.request("POST", "/api/lab-resources/dvwa/start", {
            "confirmation": "START DVWA", "command": "anything",
        }, self.owner_headers())
        self.assertEqual(status, 400)
        status, result, _ = self.request("POST", "/api/lab-resources/dvwa/start", {
            "confirmation": "START DVWA",
        }, self.owner_headers())
        self.assertEqual(status, 409)
        status, result, _ = self.request("POST", "/api/lab-resources/dvwa/start", {
            "confirmation": "START LAB RESOURCE DVWA",
        }, self.owner_headers())
        self.assertEqual((status, result["id"], result["state"]), (200, "dvwa", "starting"))
        self.assertEqual(ResourceProviderHandler.states["dvwa"], "running")
        self.assertEqual(
            [(row["method"], row["path"], row["length"]) for row in ResourceProviderHandler.requests],
            [("GET", "/v1/resources/dvwa", 0), ("GET", "/v1/resources/dvwa", 0), ("POST", "/v1/resources/dvwa/actions/start", 0)],
        )
        self.assertTrue(all(row["authorization"] == f"Bearer {TOKEN}" for row in ResourceProviderHandler.requests))

    def test_browser_original_cards_status_confirmation_and_start(self):
        screenshots = ROOT / "docs" / "screenshots"
        screenshots.mkdir(parents=True, exist_ok=True)
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            page = browser.new_page(viewport={"width": 1440, "height": 1100})
            page.goto(self.origin)
            page.locator("#username").fill(self.username)
            page.locator("#password").fill(self.password)
            page.locator("#loginButton").click()
            # Lab services moved to the Lab page as Attack tools; the old Library address redirects there.
            page.goto(self.origin + "/#/library/apps")
            page.locator("#target-card-dvwa").wait_for()
            self.assertTrue(page.url.endswith("#/lab"))
            self.assertEqual(page.locator("#attackToolsTitle").inner_text(), "Attack tools")
            self.assertEqual(page.locator('[data-lib-tab="apps"]').count(), 0)
            self.assertIn("stopped", page.locator("#target-card-dvwa .target-state").inner_text().lower())
            # HER-31: DVWA and Juice Shop are vulnerable targets. They sit under "Vulnerable targets",
            # only when registered; the unregistered Juice Shop card is no longer shown.
            self.assertEqual(page.locator("#vulnerableTargetsTitle").inner_text(), "Vulnerable targets")
            self.assertEqual(page.locator("#target-card-juice-shop").count(), 0)
            self.assertEqual(page.locator("#labApps #target-card-dvwa").count(), 0)
            # An app with no provider registration offers no controls at all, rather than disabled ones.
            self.assertEqual(page.locator('#target-card-juice-shop [data-resource-action]').count(), 0)
            page.locator('#target-card-dvwa [data-resource-action="start"]').click()
            self.assertEqual(page.locator("#confirmPhrase").inner_text(), "START LAB RESOURCE DVWA")
            # Starting an app is a one-click review; the UI submits the exact server phrase shown above.
            self.assertFalse(page.locator("#confirmation").is_visible())
            page.locator("#confirmAction").click()
            page.locator("#actionDialog").wait_for(state="hidden")
            page.wait_for_function("document.querySelector('#target-card-dvwa .target-state')?.textContent.trim() === 'running'")
            self.assertFalse(page.locator('#target-card-dvwa [data-resource-action="stop"]').is_disabled())
            page.screenshot(path=str(screenshots / "lab-resources-workflow.png"), full_page=True)
            browser.close()


if __name__ == "__main__":
    unittest.main()
