import json
import os
from pathlib import Path
import tempfile
import time
import unittest

from tests.test_authentication import AuthServer, SERVICE_KEY


class GuestCredentialWorkflowTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="labops-credential-ui-")
        self.root = Path(self.temp.name)
        self.key = self.root / "guest-credential.key"
        self.key.write_bytes(os.urandom(32))
        os.chmod(self.key, 0o600)
        self.server = AuthServer(root=self.root, idle_ms=5000, absolute_ms=30000, extra_env={
            "LABOPS_GUEST_CREDENTIAL_KEY_FILE": str(self.key),
            "LABOPS_MUTATIONS_ENABLED": "true",
        })
        self.username = "credential-owner"
        self.password = "owner-password-long-enough"
        self.fixture_password = "Disposable-Guest-Password-1!"
        self.cookie, self.csrf = self.authenticate()

    def tearDown(self):
        self.server.close()
        self.temp.cleanup()
        self.assertNotIn(self.fixture_password, self.server.output)

    def authenticate(self):
        status, setup, headers = self.server.request("GET", "/auth/setup/status", headers={"X-LabOps-Local-Setup": "1"})
        self.assertEqual(status, 200)
        setup_cookie = headers["set-cookie"].split(";", 1)[0]
        status, _, _ = self.server.request("POST", "/auth/setup", {
            "username": self.username, "password": self.password, "confirmPassword": self.password,
        }, {"Cookie": setup_cookie, "Origin": f"http://127.0.0.1:{self.server.port}",
            "X-CSRF-Token": setup["csrfToken"], "X-LabOps-Local-Setup": "1"})
        self.assertEqual(status, 201)
        status, login, headers = self.server.request("POST", "/auth/login", {
            "username": self.username, "password": self.password,
        })
        self.assertEqual(status, 200)
        return headers["set-cookie"].split(";", 1)[0], login["csrfToken"]

    def save(self, path, password=None):
        return self.server.request("PUT", path, {
            "username": "fixture-admin", "domain": "LAB", "password": password or self.fixture_password,
        }, {"Cookie": self.cookie, "X-CSRF-Token": self.csrf})

    def wait_task(self, task_id):
        deadline = time.time() + 3
        while time.time() < deadline:
            status, result, _ = self.server.request("GET", f"/tasks/{task_id}", headers={"Cookie": self.cookie})
            self.assertEqual(status, 200)
            if result["task"]["state"] == "complete":
                return result["task"]
            time.sleep(0.03)
        self.fail(f"task {task_id} did not complete")

    def test_owner_csrf_idor_redaction_encryption_update_and_restart(self):
        path = "/guest-credentials/vms/201"
        status, _, _ = self.server.request("GET", path)
        self.assertEqual(status, 401)
        status, _, _ = self.server.request("GET", path, headers={"X-Api-Key": SERVICE_KEY})
        self.assertEqual(status, 403)
        status, _, _ = self.server.request("PUT", path, {
            "username": "fixture-admin", "domain": "LAB", "password": self.fixture_password,
        }, {"Cookie": self.cookie})
        self.assertEqual(status, 403)
        status, result, _ = self.save("/guest-credentials/vms/299")
        self.assertEqual(status, 404)
        self.assertNotIn(self.fixture_password, json.dumps(result))

        status, saved, _ = self.save(path)
        self.assertEqual((status, saved["state"], saved["targetType"], saved["targetId"]), (200, "saved", "vm", 201))
        self.assertNotIn("username", saved)
        self.assertNotIn("domain", saved)
        self.assertNotIn("password", saved)
        store = self.root / "guest-credentials.enc.json"
        first = store.read_text()
        self.assertEqual(store.stat().st_mode & 0o777, 0o600)
        for value in (self.fixture_password, "fixture-admin", "LAB"):
            self.assertNotIn(value, first)

        replacement = "Disposable-Replacement-Password-2!"
        status, updated, _ = self.save(path, replacement)
        self.assertEqual((status, updated["state"]), (200, "saved"))
        second = store.read_text()
        self.assertNotEqual(first, second)
        self.assertNotIn(replacement, second)
        self.assertNotIn(self.fixture_password, second)

        self.server.restart(idle_ms=5000, absolute_ms=30000)
        status, persisted, _ = self.server.request("GET", path, headers={"Cookie": self.cookie})
        self.assertEqual((status, persisted["state"]), (200, "saved"))
        self.assertNotIn("username", persisted)
        self.assertNotIn(replacement, self.server.output)

    def test_explicit_clone_inheritance_is_exact_and_default_off(self):
        status, _, _ = self.save("/guest-credentials/templates/9001")
        self.assertEqual(status, 200)
        base = {
            "name": "credential-clone", "node": "lab-a", "storage": "fast-lvm",
            "cores": 2, "memory": 2048, "full": True,
        }
        status, result, _ = self.server.request("POST", "/templates/9001/clone", {
            **base, "targetVmid": 203, "inheritCredential": False,
            "confirmation": "CLONE 9001 TO 203",
        }, {"Cookie": self.cookie, "X-CSRF-Token": self.csrf})
        self.assertEqual(status, 202)
        time.sleep(0.15)
        status, absent, _ = self.server.request("GET", "/guest-credentials/vms/203", headers={"Cookie": self.cookie})
        self.assertEqual((status, absent["state"]), (200, "not-configured"))

        status, result, _ = self.server.request("POST", "/templates/9001/clone", {
            **base, "name": "credential-clone-inherited", "targetVmid": 204, "inheritCredential": True,
            "confirmation": "CLONE 9001 TO 204",
        }, {"Cookie": self.cookie, "X-CSRF-Token": self.csrf})
        self.assertEqual(status, 202)
        time.sleep(0.15)
        status, inherited, _ = self.server.request("GET", "/guest-credentials/vms/204", headers={"Cookie": self.cookie})
        self.assertEqual((status, inherited["state"]), (200, "saved"))
        encrypted = (self.root / "guest-credentials.enc.json").read_text()
        self.assertIn('"template:9001"', encrypted)
        self.assertIn('"vm:204"', encrypted)
        self.assertNotIn(self.fixture_password, encrypted)

    def test_key_loss_refuses_restart_without_overwriting_store(self):
        status, _, _ = self.save("/guest-credentials/vms/201")
        self.assertEqual(status, 200)
        store = self.root / "guest-credentials.enc.json"
        before = store.read_bytes()
        self.server.close_process()
        self.key.unlink()
        with self.assertRaisesRegex(RuntimeError, "encryption key is unavailable"):
            self.server.start()
        self.assertEqual(store.read_bytes(), before)

    def test_image_credential_rebinds_only_after_successful_finalization(self):
        status, created, _ = self.server.request("POST", "/image-builds", {
            "vmid": 9002, "name": "credential-image", "node": "lab-a", "storage": "fast-lvm",
            "iso": "iso-library:iso/ubuntu-24.04.1-live-server-amd64.iso", "preset": "linux-standard",
            "bridge": "vmbr0", "cores": 2, "memory": 2048, "diskGb": 32,
            "confirmation": "CREATE IMAGE VM 9002 USING linux-standard",
        }, {"Cookie": self.cookie, "X-CSRF-Token": self.csrf})
        self.assertEqual(status, 202)
        self.assertEqual(self.wait_task(created["task"]["id"])["outcome"], "ok")
        status, _, _ = self.save("/guest-credentials/image-builds/9002")
        self.assertEqual(status, 200)

        status, finalized, _ = self.server.request("POST", "/image-builds/9002/finalize", {
            "confirmation": "FINALIZE TEMPLATE 9002",
        }, {"Cookie": self.cookie, "X-CSRF-Token": self.csrf})
        self.assertEqual(status, 202)
        self.assertEqual(self.wait_task(finalized["task"]["id"])["outcome"], "ok")
        status, template_status, _ = self.server.request("GET", "/guest-credentials/templates/9002", headers={"Cookie": self.cookie})
        self.assertEqual((status, template_status["state"]), (200, "saved"))
        store = (self.root / "guest-credentials.enc.json").read_text()
        self.assertIn('"template:9002"', store)
        self.assertNotIn('"image:9002"', store)
        self.assertNotIn(self.fixture_password, store)


if __name__ == "__main__":
    unittest.main()
