import http.client
import json
import os
from pathlib import Path
import socket
import ssl
import subprocess
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import time
import unittest

from playwright.sync_api import sync_playwright  # type: ignore[import-not-found]
from shots import shots

ROOT = Path(__file__).resolve().parents[1]


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class FixtureHandler(BaseHTTPRequestHandler):
    requests = []

    def do_POST(self):
        raw = self.rfile.read(int(self.headers.get("content-length", "0")))
        self.__class__.requests.append(json.loads(raw))
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b'{"ok":true}')

    def log_message(self, format, *args):
        pass


class TemplatePreparationBrowserTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="labops-template-browser-")
        root = Path(self.temp.name)
        fixture_key, fixture_cert = root / "fixture.key", root / "fixture.crt"
        subprocess.run([
            "openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
            "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1",
            "-keyout", str(fixture_key), "-out", str(fixture_cert),
        ], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        FixtureHandler.requests = []
        self.fixture = ThreadingHTTPServer(("127.0.0.1", 0), FixtureHandler)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(fixture_cert, fixture_key)
        self.fixture.socket = context.wrap_socket(self.fixture.socket, server_side=True)
        self.fixture_thread = threading.Thread(target=self.fixture.serve_forever, daemon=True)
        self.fixture_thread.start()

        credential_key = root / "credential.key"
        credential_key.write_bytes(os.urandom(32))
        os.chmod(credential_key, 0o600)
        self.frontend_port, self.api_port = free_port(), free_port()
        self.username, self.password = "template-owner", "template-owner-password-long"
        self.guest_password = "Browser-Template-Guest-1!"
        env = {
            **os.environ,
            "NODE_ENV": "test",
            "NGINX_PORT": str(self.frontend_port),
            "DEMO_API_PORT": str(self.api_port),
            "PLATFORM_API_KEY": "template-service-" + "k" * 32,
            "LABOPS_SETUP_TOKEN": "template-setup-" + "s" * 32,
            "LABOPS_BROWSER_SETUP_ENABLED": "true",
            "LABOPS_SETUP_ALLOWED_ORIGINS": f"http://127.0.0.1:{self.frontend_port}",
            "LABOPS_STATE_FILE": str(root / "state.json"),
            "LABOPS_AUTH_FILE": str(root / "auth.json"),
            "LABOPS_GUEST_CREDENTIAL_KEY_FILE": str(credential_key),
            "LABOPS_WINRM_CA_FILE": str(fixture_cert),
            "LABOPS_GUEST_JOBS_ENABLED": "true",
            "LABOPS_TEMPLATE_PREPARATION_VM_IDS": "9002",
            "LABOPS_MUTATIONS_ENABLED": "true",
            "LABOPS_TEST_GUEST_FIXTURE_URL": f"https://127.0.0.1:{self.fixture.server_port}/prepare",
        }
        self.process = subprocess.Popen(
            ["node", str(ROOT / "scripts/demo-server.js")], env=env,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
        )
        deadline = time.time() + 6
        while time.time() < deadline:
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
        status, login, headers = self.request("POST", "/api/auth/login", {"username": self.username, "password": self.password})
        self.assertEqual(status, 200)
        self.cookie, self.csrf = headers["set-cookie"].split(";", 1)[0], login["csrfToken"]
        status, created, _ = self.request("POST", "/api/image-builds", {
            "vmid": 9002, "name": "browser-template-source", "node": "lab-a", "storage": "fast-lvm",
            "iso": "iso-library:iso/ubuntu-24.04.1-live-server-amd64.iso", "preset": "linux-standard",
            "bridge": "vmbr0", "cores": 2, "memory": 2048, "diskGb": 32,
            "confirmation": "CREATE IMAGE VM 9002 USING linux-standard",
        }, self.owner_headers)
        self.assertEqual(status, 202)
        self.wait_task(created["task"]["id"])
        status, _, _ = self.request("PUT", "/api/guest-credentials/image-builds/9002", {
            "username": "fixture-user", "domain": "", "password": self.guest_password,
        }, self.owner_headers)
        self.assertEqual(status, 200)

    @property
    def origin(self):
        return f"http://127.0.0.1:{self.frontend_port}"

    @property
    def owner_headers(self):
        return {"Cookie": self.cookie, "Origin": self.origin, "X-CSRF-Token": self.csrf}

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
        status = response.status
        connection.close()
        return status, result, result_headers

    def wait_task(self, task_id):
        deadline = time.time() + 5
        while time.time() < deadline:
            status, result, _ = self.request("GET", f"/api/tasks/{task_id}", headers={"Cookie": self.cookie})
            self.assertEqual(status, 200)
            if result["task"]["state"] == "complete":
                return result["task"]
            time.sleep(0.03)
        self.fail(f"task {task_id} did not complete")

    def tearDown(self):
        self.process.terminate()
        try:
            stdout, stderr = self.process.communicate(timeout=3)
        except subprocess.TimeoutExpired:
            self.process.kill()
            stdout, stderr = self.process.communicate(timeout=3)
        self.fixture.shutdown()
        self.fixture.server_close()
        self.assertNotIn(self.guest_password, stdout + stderr)
        self.temp.cleanup()

    def test_browser_prepare_review_confirm_progress_and_finalize(self):
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            page = browser.new_page(viewport={"width": 1440, "height": 1100})
            page.goto(self.origin)
            page.locator("#username").fill(self.username)
            page.locator("#password").fill(self.password)
            page.locator("#loginButton").click()
            page.locator('.nav-link[data-view="library"]').click()
            page.locator('[data-lib-tab="templates"]').click()
            page.locator('[data-open-build="9002"]').click()
            page.locator("#sheet details.more").evaluate("el => el.open = true")
            page.locator('[data-template-option="unmanaged:rdp"]').check()
            self.assertEqual(FixtureHandler.requests, [])
            page.locator('[data-prepare-profile="unmanaged"]').click()
            review = page.locator("#actionBody").inner_text()
            self.assertIn("Sysprep generalization", review)
            self.assertIn("shut down the guest", review)
            self.assertIn("irreversible identity effects", review)
            self.assertIn("no automatic rollback", review)
            self.assertEqual(FixtureHandler.requests, [])
            page.locator("#confirmation").fill("SYSPREP GENERALIZE AND SHUT DOWN TEMPLATE 9002 AS UNMANAGED; IDENTITY CHANGES ARE IRREVERSIBLE; NO AUTOMATIC ROLLBACK")
            page.locator("#confirmAction").click()
            page.locator("#actionDialog").wait_for(state="hidden")
            page.wait_for_function("document.querySelector('[data-finalize=\"9002\"]') && !document.querySelector('[data-finalize=\"9002\"]').disabled", timeout=8000)
            self.assertEqual(FixtureHandler.requests[-1]["outcome"], "template-preparation")
            page.locator('#sheet [data-finalize="9002"]').click()
            self.assertIn("Preparation task", page.locator("#actionBody").inner_text())
            page.locator("#confirmation").fill("FINALIZE TEMPLATE 9002")
            page.locator("#confirmAction").click()
            page.locator("#actionDialog").wait_for(state="hidden")
            page.keyboard.press("Escape")
            page.locator('.nav-link[data-view="activity"]').click()
            page.wait_for_function("document.querySelector('#taskList .task[data-op=\"template-finalize\"][data-status=\"ok\"]')", timeout=8000)
            credential = page.evaluate("async () => { const response = await fetch('/api/guest-credentials/templates/9002'); return { status: response.status, body: await response.json() }; }")
            self.assertEqual((credential["status"], credential["body"]["state"]), (200, "saved"))
            page.screenshot(path=str(shots() / "template-preparation-workflow.png"), full_page=True)
            self.assertNotIn(self.guest_password, page.content())
            browser.close()


if __name__ == "__main__":
    unittest.main()
