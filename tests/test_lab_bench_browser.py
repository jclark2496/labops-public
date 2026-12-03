import json
import os
from pathlib import Path
import ssl
import subprocess
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import time
import unittest

from playwright.sync_api import sync_playwright

from tests.test_guest_credentials_browser import free_port, GuestCredentialBrowserTests

ROOT = Path(__file__).resolve().parents[1]


class LabBenchFixture(BaseHTTPRequestHandler):
    requests = []

    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("content-length", "0")))
        self.__class__.requests.append(json.loads(body))
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b'{"ok":true}')

    def log_message(self, *_):
        pass


class LabBenchBrowserJourneyTests(GuestCredentialBrowserTests):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="labops-browser-bench-")
        root = Path(self.temp.name)
        self.frontend_port, self.api_port = free_port(), free_port()
        key = root / "credential.key"
        key.write_bytes(os.urandom(32)); os.chmod(key, 0o600)
        cert_key, cert = root / "fixture.key", root / "fixture.crt"
        subprocess.run([
            "openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
            "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1",
            "-keyout", str(cert_key), "-out", str(cert),
        ], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        LabBenchFixture.requests = []
        self.fixture = ThreadingHTTPServer(("127.0.0.1", 0), LabBenchFixture)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); context.load_cert_chain(cert, cert_key)
        self.fixture.socket = context.wrap_socket(self.fixture.socket, server_side=True)
        self.fixture_thread = threading.Thread(target=self.fixture.serve_forever, daemon=True); self.fixture_thread.start()
        self.username, self.password = "browser-owner", "browser-owner-password-long"
        self.guest_password = "Disposable-Browser-Guest-1!"
        env = {
            **os.environ, "NODE_ENV": "test", "NGINX_PORT": str(self.frontend_port), "DEMO_API_PORT": str(self.api_port),
            "PLATFORM_API_KEY": "browser-service-" + "k" * 32, "LABOPS_SETUP_TOKEN": "browser-setup-" + "s" * 32,
            "LABOPS_BROWSER_SETUP_ENABLED": "true", "LABOPS_SETUP_ALLOWED_ORIGINS": f"http://127.0.0.1:{self.frontend_port}",
            "LABOPS_STATE_FILE": str(root / "state.json"), "LABOPS_AUTH_FILE": str(root / "auth.json"),
            "LABOPS_GUEST_CREDENTIAL_KEY_FILE": str(key), "LABOPS_WINRM_CA_FILE": str(cert),
            "LABOPS_GUEST_JOBS_ENABLED": "true", "LABOPS_GUEST_JOB_VM_IDS": "201", "LABOPS_MUTATIONS_ENABLED": "true",
            "LABOPS_TEST_GUEST_FIXTURE_URL": f"https://127.0.0.1:{self.fixture.server_port}/guest-job",
        }
        self.process = subprocess.Popen(["node", str(ROOT / "scripts/demo-server.js")], env=env,
                                        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        deadline = time.time() + 6
        while time.time() < deadline:
            try:
                status, _, _ = self.request("GET", "/api/health")
                if status == 200: break
            except OSError: pass
            time.sleep(0.04)
        else: self.fail("demo server did not start")
        status, setup, headers = self.request("GET", "/api/auth/setup/status", headers={"X-LabOps-Local-Setup": "1"})
        cookie = headers["set-cookie"].split(";", 1)[0]
        status, _, _ = self.request("POST", "/api/auth/setup", {
            "username": self.username, "password": self.password, "confirmPassword": self.password,
        }, {"Cookie": cookie, "Origin": self.origin, "X-CSRF-Token": setup["csrfToken"], "X-LabOps-Local-Setup": "1"})
        self.assertEqual(status, 201)

    def tearDown(self):
        self.process.terminate()
        try: stdout, stderr = self.process.communicate(timeout=3)
        except subprocess.TimeoutExpired:
            self.process.kill(); stdout, stderr = self.process.communicate(timeout=3)
        self.fixture.shutdown(); self.fixture.server_close()
        self.assertNotIn(self.guest_password, stdout + stderr)
        self.temp.cleanup()

    def test_target_options_review_dispatch_and_job_progress(self):
        screenshots = ROOT / "docs" / "screenshots"; screenshots.mkdir(parents=True, exist_ok=True)
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            page = browser.new_page(viewport={"width": 1440, "height": 1100})
            page.goto(self.origin)
            page.locator("#username").fill(self.username); page.locator("#password").fill(self.password); page.locator("#loginButton").click()
            page.locator('#vms [data-open-instance="201"]').first.click()
            page.locator('[data-credential-kind="vms"][data-credential-id="201"]').first.click()
            page.wait_for_function("!document.querySelector('#credentialState').textContent.includes('Checking')")
            page.locator("#credentialUsername").fill("fixture-admin")
            page.locator("#credentialPassword").fill(self.guest_password)
            page.locator("#saveCredentialBtn").click(); page.locator("#credentialDialog").wait_for(state="hidden")
            page.locator("#notice").evaluate("element => element.classList.add('hidden')")
            page.locator('#sheet [data-sheet-tab="guest"]').click()
            page.wait_for_function("document.querySelector('#labBenchDeploy')?.textContent.includes('Review')")
            controls = page.locator("[data-bench-outcome]")
            # Twelve changes can be switched on; the three that need an installer offer to add one.
            self.assertEqual(controls.count(), 12)
            self.assertEqual(page.locator("[data-needs-installer] [data-installer]").count(), 3)
            self.assertEqual(page.locator("[data-bench-outcome]:checked").count(), 0)
            for summary in page.locator('#sheet details[data-bench-group] > summary').all():
                summary.click()
            page.locator('[data-bench-outcome="defender"]').check()
            page.locator('[data-bench-outcome="sleep"]').check()
            self.assertIn("2 explicit changes", page.locator("#labBenchReviewDetail").inner_text())
            page.screenshot(path=str(screenshots / "lab-bench-restored-desktop.png"), full_page=True)
            page.set_viewport_size({"width": 390, "height": 844})
            page.screenshot(path=str(screenshots / "lab-bench-restored-mobile.png"), full_page=True)
            page.set_viewport_size({"width": 1440, "height": 1100})
            page.locator("#labBenchDeploy").click()
            self.assertIn("Disable Windows Defender", page.locator("#actionBody").inner_text())
            page.locator("#confirmation").fill("DEPLOY LAB BENCH 201")
            page.locator("#confirmAction").click(); page.locator("#actionDialog").wait_for(state="hidden")
            page.locator("#sheet [data-close-sheet]").click()
            page.locator('.nav-link[data-view="activity"]').click()
            page.wait_for_function("document.querySelector('#taskList').textContent.includes('lab-bench-configure')")
            page.wait_for_function("document.querySelector('#taskList .task[data-op=\"lab-bench-configure\"][data-status$=\"ok\"]')")
            self.assertEqual(LabBenchFixture.requests, [{
                "outcome": "lab-bench-configure", "options": ["defender", "sleep"], "profile": "unmanaged", "vmid": 201,
            }])
            browser.close()


if __name__ == "__main__":
    unittest.main()
