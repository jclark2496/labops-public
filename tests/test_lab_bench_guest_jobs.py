import re
import base64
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

from tests.test_authentication import AuthServer, SERVICE_KEY


class FixtureHandler(BaseHTTPRequestHandler):
    requests = []
    delay = 0
    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("content-length", "0")))
        self.__class__.requests.append({"authorization": self.headers.get("authorization"), "body": json.loads(body)})
        if self.__class__.delay:
            time.sleep(self.__class__.delay)
        self.send_response(200); self.end_headers(); self.wfile.write(b'{"ok":true}')
    def log_message(self, *_):
        pass


class LabBenchGuestJobTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="labops-guest-job-")
        root = Path(self.temp.name)
        key, cert = root / "fixture.key", root / "fixture.crt"
        subprocess.run([
            "openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
            "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1",
            "-keyout", str(key), "-out", str(cert),
        ], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        FixtureHandler.requests = []
        FixtureHandler.delay = 0
        self.fixture = ThreadingHTTPServer(("127.0.0.1", 0), FixtureHandler)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); context.load_cert_chain(cert, key)
        self.fixture.socket = context.wrap_socket(self.fixture.socket, server_side=True)
        self.thread = threading.Thread(target=self.fixture.serve_forever, daemon=True); self.thread.start()
        self.secret = "fixture-password-never-persist"
        key = root / "credential.key"
        key.write_bytes(os.urandom(32)); os.chmod(key, 0o600)
        self.key, self.cert = key, cert
        self.server = AuthServer(idle_ms=10000, absolute_ms=30000, extra_env={
            "LABOPS_MUTATIONS_ENABLED": "true",
            "LABOPS_GUEST_JOBS_ENABLED": "true",
            "LABOPS_GUEST_JOB_VM_IDS": "201",
            "LABOPS_TEMPLATE_PREPARATION_VM_IDS": "9002-9003",
            "LABOPS_GUEST_CREDENTIAL_KEY_FILE": str(key),
            "LABOPS_WINRM_CA_FILE": str(cert),
            "LABOPS_TEST_GUEST_FIXTURE_URL": f"https://127.0.0.1:{self.fixture.server_port}/guest-job",
        })
        self.username, self.password = "guest-owner", "long-owner-password-for-tests"

    def tearDown(self):
        self.server.close(); self.fixture.shutdown(); self.fixture.server_close(); self.temp.cleanup()
        self.assertNotIn(self.secret, self.server.output)

    def authenticate(self, server=None):
        server = server or self.server
        status, setup, headers = server.request("GET", "/auth/setup/status", headers={"X-LabOps-Local-Setup": "1"})
        cookie = headers["set-cookie"].split(";", 1)[0]
        status, _, _ = server.request("POST", "/auth/setup", {
            "username": self.username, "password": self.password, "confirmPassword": self.password,
        }, {"Cookie": cookie, "Origin": f"http://127.0.0.1:{server.port}", "X-CSRF-Token": setup["csrfToken"], "X-LabOps-Local-Setup": "1"})
        self.assertEqual(status, 201)
        status, login, headers = server.request("POST", "/auth/login", {"username": self.username, "password": self.password})
        self.assertEqual(status, 200)
        return headers["set-cookie"].split(";", 1)[0], login["csrfToken"]

    def wait_task(self, task_id, cookie, states=("complete", "manual-reconciliation")):
        deadline = time.time() + 5
        while time.time() < deadline:
            status, result, _ = self.server.request("GET", f"/tasks/{task_id}", headers={"Cookie": cookie})
            self.assertEqual(status, 200)
            if result["task"]["state"] in states:
                return result["task"]
            time.sleep(0.03)
        self.fail(f"task {task_id} did not settle")

    def create_image_build(self, cookie, csrf, vmid=9002):
        status, created, _ = self.server.request("POST", "/image-builds", {
            "vmid": vmid, "name": f"template-source-{vmid}", "node": "lab-a", "storage": "fast-lvm",
            "iso": "iso-library:iso/ubuntu-24.04.1-live-server-amd64.iso", "preset": "linux-standard",
            "bridge": "vmbr0", "cores": 2, "memory": 2048, "diskGb": 32,
            "confirmation": f"CREATE IMAGE VM {vmid} USING linux-standard",
        }, {"Cookie": cookie, "X-CSRF-Token": csrf})
        self.assertEqual(status, 202)
        self.assertEqual(self.wait_task(created["task"]["id"], cookie)["outcome"], "ok")

    def test_guest_jobs_are_disabled_when_set_false(self):
        server = AuthServer(idle_ms=10000, absolute_ms=30000, extra_env={
            "LABOPS_GUEST_JOBS_ENABLED": "false",
        })
        try:
            cookie, csrf = self.authenticate(server)
            status, options, _ = server.request("GET", "/lab-bench/options", headers={"Cookie": cookie})
            self.assertEqual(status, 200)
            self.assertEqual(options["deployment"]["state"], "disabled")
            self.assertIn("Guest jobs are disabled", options["deployment"]["reason"])
            status, result, _ = server.request("POST", "/lab-bench/vms/201/configure", {
                "profile": "unmanaged", "options": ["sleep"], "confirmation": "DEPLOY LAB BENCH 201",
            }, {"Cookie": cookie, "X-CSRF-Token": csrf})
            self.assertEqual(status, 409)
            self.assertEqual(result["error"], "Lab Bench guest jobs are disabled")
        finally:
            server.close()

    def test_guest_jobs_are_on_when_the_flag_is_unset(self):
        server = AuthServer(idle_ms=10000, absolute_ms=30000, extra_env={
            "LABOPS_GUEST_JOBS_ENABLED": None,
        })
        try:
            cookie, _ = self.authenticate(server)
            status, options, _ = server.request("GET", "/lab-bench/options", headers={"Cookie": cookie})
            self.assertEqual(status, 200)
            self.assertNotEqual(options["deployment"]["state"], "disabled")
            self.assertNotIn("Guest jobs are disabled", options["deployment"].get("reason", ""))
        finally:
            server.close()

    def test_provider_bindings_report_only_readiness_and_reject_injection(self):
        digest = "a" * 64
        server = AuthServer(idle_ms=10000, absolute_ms=30000, extra_env={
            "LABOPS_AGENT_ARTIFACT_URL": "https://artifacts.invalid/agent.msi",
            "LABOPS_AGENT_ARTIFACT_SHA256": digest,
            "LABOPS_AGENT_SERVER_URL": "https://agent.invalid/connect",
            "LABOPS_ENDPOINT_ARTIFACT_URL": "https://artifacts.invalid/endpoint.msi",
            "LABOPS_ENDPOINT_ARTIFACT_SHA256": digest,
            "LABOPS_BROWSER_ARTIFACT_URL": "https://artifacts.invalid/browser.msi",
            "LABOPS_BROWSER_ARTIFACT_SHA256": digest,
        })
        rejected = AuthServer(idle_ms=10000, absolute_ms=30000, extra_env={
            "LABOPS_AGENT_ARTIFACT_URL": "https://artifacts.invalid/agent.msi'\nWrite-Host injected",
            "LABOPS_AGENT_ARTIFACT_SHA256": digest,
            "LABOPS_AGENT_SERVER_URL": "https://agent.invalid/connect",
        })
        try:
            cookie, _ = self.authenticate(server)
            status, options, _ = server.request("GET", "/lab-bench/options", headers={"Cookie": cookie})
            self.assertEqual(status, 200)
            self.assertEqual(options["providers"], {
                "agent": {"configured": True}, "endpoint": {"configured": True}, "browser": {"configured": True},
            })
            serialized = json.dumps(options)
            self.assertNotIn("artifacts.invalid", serialized)
            self.assertNotIn(digest, serialized)
            rejected_cookie, _ = self.authenticate(rejected)
            status, rejected_options, _ = rejected.request("GET", "/lab-bench/options", headers={"Cookie": rejected_cookie})
            self.assertEqual(status, 200)
            self.assertFalse(rejected_options["providers"]["agent"]["configured"])
        finally:
            server.close()
            rejected.close()

    def test_missing_credential_reference_is_unavailable_without_secret_output(self):
        server = AuthServer(idle_ms=10000, absolute_ms=30000, extra_env={
            "LABOPS_GUEST_JOBS_ENABLED": "true",
            "LABOPS_GUEST_JOB_VM_IDS": "201",
            "LABOPS_GUEST_CREDENTIAL_KEY_FILE": str(self.key),
        })
        try:
            cookie, _ = self.authenticate(server)
            status, options, _ = server.request("GET", "/lab-bench/options?vmid=201", headers={"Cookie": cookie})
            self.assertEqual(status, 200)
            self.assertEqual(options["deployment"]["state"], "credential-required")
            self.assertIn("trusted WinRM CA", options["deployment"]["reason"])
            self.assertNotIn(self.secret, json.dumps(options))
            self.assertNotIn(self.secret, server.output)
        finally:
            server.close()

    def test_image_and_compose_package_only_the_fixed_read_only_runner_boundary(self):
        root = Path(__file__).resolve().parents[1]
        dockerfile = (root / "api" / "Dockerfile").read_text()
        compose = (root / "docker-compose.yml").read_text()
        runner = (root / "scripts" / "lab-bench-guest-runner.js").read_text()
        self.assertIn('"ansible-core==${ANSIBLE_CORE_VERSION}"', dockerfile)
        self.assertIn('"pywinrm==${PYWINRM_VERSION}"', dockerfile)
        self.assertIn('"requests-ntlm==${REQUESTS_NTLM_VERSION}"', dockerfile)
        self.assertIn('"pyspnego==${PYSPNEGO_VERSION}"', dockerfile)
        self.assertIn('"ansible.windows:${ANSIBLE_WINDOWS_VERSION}"', dockerfile)
        self.assertIn("lab-bench-guest-runner.js /scripts/lab-bench-guest-runner.js", dockerfile)
        self.assertIn("lab-bench-configure.yml /proxmox/ansible/lab-bench-configure.yml", dockerfile)
        self.assertIn("generalize-windows.yml /proxmox/ansible/generalize-windows.yml", dockerfile)
        self.assertIn("LABOPS_GUEST_JOBS_ENABLED: ${LABOPS_GUEST_JOBS_ENABLED:-true}", compose)
        self.assertIn("LABOPS_GUEST_JOB_VM_IDS: ${LABOPS_GUEST_JOB_VM_IDS:-}", compose)
        self.assertIn("LABOPS_TEMPLATE_PREPARATION_VM_IDS: ${LABOPS_TEMPLATE_PREPARATION_VM_IDS:-}", compose)
        self.assertIn("LABOPS_GUEST_CREDENTIAL_STORE: /var/lib/labops/guest-credentials.enc.json", compose)
        self.assertIn("./config:/run/labops-config:ro", compose)
        # The guest runner lives in the api image; only the separate updater service touches Docker.
        api_block = re.split(r"\n  [a-z0-9-]+:\n", compose.split("\n  api:\n", 1)[1], maxsplit=1)[0]
        self.assertNotIn("docker.sock", api_block)
        self.assertNotIn("input.ansibleCommand", runner)

    def test_guest_job_capability_allows_101_and_denies_200(self):
        server = AuthServer(idle_ms=10000, absolute_ms=30000, extra_env={
            "LABOPS_ALLOWED_VM_IDS": "101,200",
            "LABOPS_GUEST_JOBS_ENABLED": "true",
            "LABOPS_GUEST_JOB_VM_IDS": "101",
            "LABOPS_GUEST_CREDENTIAL_KEY_FILE": str(self.key),
            "LABOPS_WINRM_CA_FILE": str(self.cert),
        })
        try:
            cookie, _ = self.authenticate(server)
            status, allowed_options, _ = server.request("GET", "/lab-bench/options?vmid=101", headers={"Cookie": cookie})
            self.assertEqual(status, 200)
            self.assertEqual(allowed_options["deployment"]["state"], "credential-required")
            status, denied_options, _ = server.request("GET", "/lab-bench/options?vmid=200", headers={"Cookie": cookie})
            self.assertEqual(status, 200)
            self.assertFalse(denied_options["deployment"]["available"])
            self.assertEqual(denied_options["deployment"]["state"], "target-denied")
        finally:
            server.close()

    def test_guest_job_dispatch_allowlist_is_fail_closed_before_credentials(self):
        server = AuthServer(idle_ms=10000, absolute_ms=30000, extra_env={
            "LABOPS_GUEST_JOBS_ENABLED": "true",
            "LABOPS_GUEST_CREDENTIAL_KEY_FILE": str(self.key),
            "LABOPS_WINRM_CA_FILE": str(self.cert),
        })
        try:
            cookie, csrf = self.authenticate(server)
            status, result, _ = server.request("POST", "/lab-bench/vms/201/configure", {
                "profile": "managed", "options": ["rdp"], "confirmation": "DEPLOY LAB BENCH 201",
            }, {"Cookie": cookie, "X-CSRF-Token": csrf})
            self.assertEqual(status, 403)
            self.assertEqual(result["error"], "VM is outside the separate guest-job allowlist")
        finally:
            server.close()

    def test_denied_vm_stays_denied_even_with_saved_credential(self):
        cookie, csrf = self.authenticate()
        status, _, _ = self.server.request("PUT", "/guest-credentials/vms/202", {
            "username": "fixture-user", "domain": "", "password": self.secret,
        }, {"Cookie": cookie, "X-CSRF-Token": csrf})
        self.assertEqual(status, 200)
        status, result, _ = self.server.request("POST", "/lab-bench/vms/202/configure", {
            "profile": "unmanaged", "options": ["sleep"], "confirmation": "DEPLOY LAB BENCH 202",
        }, {"Cookie": cookie, "X-CSRF-Token": csrf})
        self.assertEqual(status, 403)
        self.assertEqual(result["error"], "VM is outside the separate guest-job allowlist")

    def test_owner_csrf_exact_target_https_job_and_redacted_durable_progress(self):
        cookie, csrf = self.authenticate()
        status, saved, _ = self.server.request("PUT", "/guest-credentials/vms/201", {
            "username": "fixture-user", "domain": "FIXTURE", "password": self.secret,
        }, {"Cookie": cookie, "X-CSRF-Token": csrf})
        self.assertEqual((status, saved["state"]), (200, "saved"))
        status, options, _ = self.server.request("GET", "/lab-bench/options?vmid=201", headers={"Cookie": cookie})
        sleep = next(o for g in options["groups"] for o in g["options"] if o["id"] == "sleep")
        self.assertTrue(sleep["selectable"])
        self.assertTrue(all(not o["defaultSelected"] for g in options["groups"] for o in g["options"]))
        path = "/lab-bench/vms/201/configure"
        status, _, _ = self.server.request("POST", path, {"profile": "unmanaged", "options": ["sleep"], "confirmation": "DEPLOY LAB BENCH 201"}, {"Cookie": cookie})
        self.assertEqual(status, 403)
        status, result, _ = self.server.request("POST", path, {"profile": "unmanaged", "options": ["sleep", "defender"], "confirmation": "wrong"}, {"Cookie": cookie, "X-CSRF-Token": csrf})
        self.assertEqual(status, 409)
        status, result, _ = self.server.request("POST", path, {"profile": "unmanaged", "options": ["sleep", "defender"], "confirmation": "DEPLOY LAB BENCH 201"}, {"Cookie": cookie, "X-CSRF-Token": csrf})
        self.assertEqual(status, 202)
        task_id = result["task"]["id"]
        deadline = time.time() + 5
        current = {}
        while time.time() < deadline:
            status, current, _ = self.server.request("GET", f"/tasks/{task_id}", headers={"Cookie": cookie})
            if current["task"]["state"] == "complete": break
            time.sleep(0.03)
        self.assertEqual(current["task"]["outcome"], "ok")
        self.assertEqual(current["task"]["progress"]["source"], "fixture-https")
        self.assertEqual(current["task"]["progress"]["status"], "fixture-accepted")
        self.assertEqual(current["task"]["progress"]["phase"], "runner-complete")
        self.assertEqual(FixtureHandler.requests[0]["body"], {"outcome": "lab-bench-configure", "options": ["sleep", "defender"], "profile": "unmanaged", "vmid": 201})
        expected = "Basic " + base64.b64encode(f"fixture-user:{self.secret}".encode()).decode()
        self.assertEqual(FixtureHandler.requests[0]["authorization"], expected)
        status, restored, _ = self.server.request("POST", path, {
            "profile": "managed", "options": ["rdp"], "confirmation": "DEPLOY LAB BENCH 201",
        }, {"Cookie": cookie, "X-CSRF-Token": csrf})
        self.assertEqual(status, 202)
        restore_task_id = restored["task"]["id"]
        deadline = time.time() + 5
        restore_status, restore_current = 0, {}
        while time.time() < deadline:
            restore_status, restore_current, _ = self.server.request("GET", f"/tasks/{restore_task_id}", headers={"Cookie": cookie})
            if restore_status == 200 and restore_current["task"]["state"] == "complete": break
            time.sleep(0.1)
        self.assertEqual(restore_status, 200)
        self.assertEqual(restore_current["task"]["outcome"], "ok")
        self.assertEqual(FixtureHandler.requests[1]["body"], {"outcome": "lab-bench-configure", "options": ["rdp"], "profile": "managed", "vmid": 201})
        stored = self.server.state_file.read_text()
        self.assertNotIn(self.secret, stored)
        self.assertNotIn("fixture-user", stored)
        self.assertIn("vm:201", stored)

    def test_restart_marks_in_flight_guest_job_ambiguous_without_repeating_it(self):
        FixtureHandler.delay = 1
        cookie, csrf = self.authenticate()
        status, _, _ = self.server.request("PUT", "/guest-credentials/vms/201", {
            "username": "fixture-user", "domain": "", "password": self.secret,
        }, {"Cookie": cookie, "X-CSRF-Token": csrf})
        self.assertEqual(status, 200)
        status, result, _ = self.server.request("POST", "/lab-bench/vms/201/configure", {
            "profile": "unmanaged", "options": ["sleep"], "confirmation": "DEPLOY LAB BENCH 201",
        }, {"Cookie": cookie, "X-CSRF-Token": csrf})
        self.assertEqual(status, 202)
        task_id = result["task"]["id"]
        self.server.restart(idle_ms=10000, absolute_ms=30000)
        status, current, _ = self.server.request("GET", f"/tasks/{task_id}", headers={"Cookie": cookie})
        self.assertEqual(status, 200)
        self.assertEqual(current["task"]["state"], "manual-reconciliation")
        self.assertEqual(current["task"]["outcome"], "ambiguous")
        self.assertIn("not repeated", current["task"]["recoveryNote"])

    def test_template_preparation_scope_is_default_empty_even_with_broad_template_inventory(self):
        server = AuthServer(idle_ms=10000, absolute_ms=30000, extra_env={
            "LABOPS_MUTATIONS_ENABLED": "true",
            "LABOPS_GUEST_JOBS_ENABLED": "true",
            "LABOPS_ALLOWED_TEMPLATE_IDS": "100-102,9000-9099",
            "LABOPS_GUEST_CREDENTIAL_KEY_FILE": str(self.key),
            "LABOPS_WINRM_CA_FILE": str(self.cert),
        })
        try:
            cookie, csrf = self.authenticate(server)
            status, created, _ = server.request("POST", "/image-builds", {
                "vmid": 9002, "name": "scope-test", "node": "lab-a", "storage": "fast-lvm",
                "iso": "iso-library:iso/ubuntu-24.04.1-live-server-amd64.iso", "preset": "linux-standard",
                "bridge": "vmbr0", "cores": 2, "memory": 2048, "diskGb": 32,
                "confirmation": "CREATE IMAGE VM 9002 USING linux-standard",
            }, {"Cookie": cookie, "X-CSRF-Token": csrf})
            self.assertEqual(status, 202)
            deadline = time.time() + 5
            task = {"task": {"outcome": None}}
            while time.time() < deadline:
                status, task, _ = server.request("GET", f"/tasks/{created['task']['id']}", headers={"Cookie": cookie})
                if status == 200 and task["task"]["state"] == "complete":
                    break
                time.sleep(0.03)
            self.assertEqual(task["task"]["outcome"], "ok")
            status, builds, _ = server.request("GET", "/image-builds", headers={"Cookie": cookie})
            self.assertEqual(status, 200)
            self.assertTrue(builds["builds"])
            self.assertTrue(all(not build["templatePreparationAvailable"] for build in builds["builds"]))
            status, denied, _ = server.request("POST", "/image-builds/9002/prepare", {
                "profile": "unmanaged", "options": [],
                "confirmation": "SYSPREP GENERALIZE AND SHUT DOWN TEMPLATE 9002 AS UNMANAGED; IDENTITY CHANGES ARE IRREVERSIBLE; NO AUTOMATIC ROLLBACK",
            }, {"Cookie": cookie, "X-CSRF-Token": csrf})
            self.assertEqual(status, 403)
            self.assertIn("template-preparation execution allowlist", denied["error"])
            status, denied_101, _ = server.request("POST", "/image-builds/101/prepare", {
                "profile": "unmanaged", "options": [],
                "confirmation": "SYSPREP GENERALIZE AND SHUT DOWN TEMPLATE 101 AS UNMANAGED; IDENTITY CHANGES ARE IRREVERSIBLE; NO AUTOMATIC ROLLBACK",
            }, {"Cookie": cookie, "X-CSRF-Token": csrf})
            self.assertEqual(status, 403)
            self.assertIn("template-preparation execution allowlist", denied_101["error"])
            self.assertEqual(FixtureHandler.requests, [])
        finally:
            server.close()

    def test_template_preparation_requires_owner_session_and_csrf(self):
        cookie, csrf = self.authenticate()
        self.create_image_build(cookie, csrf)
        body = {
            "profile": "unmanaged", "options": [],
            "confirmation": "SYSPREP GENERALIZE AND SHUT DOWN TEMPLATE 9002 AS UNMANAGED; IDENTITY CHANGES ARE IRREVERSIBLE; NO AUTOMATIC ROLLBACK",
        }
        status, direct, _ = self.server.request("POST", "/image-builds/9002/prepare", body, {"X-Api-Key": SERVICE_KEY})
        self.assertEqual((status, direct["error"]), (403, "Administrator session required"))
        status, csrf_denied, _ = self.server.request("POST", "/image-builds/9002/prepare", body, {"Cookie": cookie})
        self.assertEqual(status, 403)
        self.assertIn("CSRF", csrf_denied["error"])
        self.assertEqual(FixtureHandler.requests, [])

    def test_integrated_template_preparation_then_finalization_rebinds_credential(self):
        cookie, csrf = self.authenticate()
        self.create_image_build(cookie, csrf)
        status, _, _ = self.server.request("PUT", "/guest-credentials/image-builds/9002", {
            "username": "fixture-user", "domain": "FIXTURE", "password": self.secret,
        }, {"Cookie": cookie, "X-CSRF-Token": csrf})
        self.assertEqual(status, 200)

        status, blocked, _ = self.server.request("POST", "/image-builds/9002/prepare", {
            "profile": "managed", "options": ["endpoint-provider"],
            "confirmation": "SYSPREP GENERALIZE AND SHUT DOWN TEMPLATE 9002 AS MANAGED; IDENTITY CHANGES ARE IRREVERSIBLE; NO AUTOMATIC ROLLBACK",
        }, {"Cookie": cookie, "X-CSRF-Token": csrf})
        self.assertEqual(status, 409)
        self.assertIn("provider binding", blocked["error"])

        status, prepared, _ = self.server.request("POST", "/image-builds/9002/prepare", {
            "profile": "unmanaged", "options": ["rdp"],
            "confirmation": "SYSPREP GENERALIZE AND SHUT DOWN TEMPLATE 9002 AS UNMANAGED; IDENTITY CHANGES ARE IRREVERSIBLE; NO AUTOMATIC ROLLBACK",
        }, {"Cookie": cookie, "X-CSRF-Token": csrf})
        self.assertEqual(status, 202)
        prep = self.wait_task(prepared["task"]["id"], cookie)
        self.assertEqual((prep["outcome"], prep["progress"]["status"]), ("runner-ok", "fixture-accepted"))
        self.assertEqual(FixtureHandler.requests[-1]["body"], {
            "outcome": "template-preparation", "options": ["rdp"], "profile": "unmanaged", "vmid": 9002,
        })

        status, blocked, _ = self.server.request("POST", "/image-builds/9002/finalize", {
            "confirmation": "FINALIZE TEMPLATE 9002",
        }, {"Cookie": cookie, "X-CSRF-Token": csrf})
        self.assertEqual(status, 409)
        self.assertIn("latest successful preparation", blocked["error"])
        status, finalized, _ = self.server.request("POST", "/image-builds/9002/finalize", {
            "confirmation": "FINALIZE TEMPLATE 9002", "preparationTaskId": prep["id"],
        }, {"Cookie": cookie, "X-CSRF-Token": csrf})
        self.assertEqual(status, 202)
        self.assertEqual(self.wait_task(finalized["task"]["id"], cookie)["outcome"], "ok")
        status, credential, _ = self.server.request("GET", "/guest-credentials/templates/9002", headers={"Cookie": cookie})
        self.assertEqual((status, credential["state"]), (200, "saved"))
        encrypted = (Path(self.server.root) / "guest-credentials.enc.json").read_text()
        self.assertIn('"template:9002"', encrypted)
        self.assertNotIn('"image:9002"', encrypted)
        self.assertNotIn(self.secret, encrypted)

    def test_restart_makes_preparation_ambiguous_and_blocks_finalization(self):
        cookie, csrf = self.authenticate()
        self.create_image_build(cookie, csrf, 9003)
        status, _, _ = self.server.request("PUT", "/guest-credentials/image-builds/9003", {
            "username": "fixture-user", "domain": "", "password": self.secret,
        }, {"Cookie": cookie, "X-CSRF-Token": csrf})
        self.assertEqual(status, 200)
        FixtureHandler.delay = 1
        status, prepared, _ = self.server.request("POST", "/image-builds/9003/prepare", {
            "profile": "unmanaged", "options": [], "confirmation": "SYSPREP GENERALIZE AND SHUT DOWN TEMPLATE 9003 AS UNMANAGED; IDENTITY CHANGES ARE IRREVERSIBLE; NO AUTOMATIC ROLLBACK",
        }, {"Cookie": cookie, "X-CSRF-Token": csrf})
        self.assertEqual(status, 202)
        self.server.restart(idle_ms=10000, absolute_ms=30000)
        task = self.wait_task(prepared["task"]["id"], cookie)
        self.assertEqual((task["state"], task["outcome"]), ("manual-reconciliation", "ambiguous"))
        status, blocked, _ = self.server.request("POST", "/image-builds/9003/finalize", {
            "confirmation": "FINALIZE TEMPLATE 9003", "preparationTaskId": task["id"],
        }, {"Cookie": cookie, "X-CSRF-Token": csrf})
        self.assertEqual(status, 409)
        self.assertIn("ambiguous", blocked["error"])


if __name__ == "__main__":
    unittest.main()
