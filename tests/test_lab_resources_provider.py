import http.client
import json
import os
from pathlib import Path
import secrets
import socket
import ssl
import subprocess
import tempfile
import time
import unittest
import uuid

ROOT = Path(__file__).resolve().parents[1]
IMAGE = "alpine:latest"


def free_port():
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return listener.getsockname()[1]


class ActualLabResourceProviderTests(unittest.TestCase):
    def setUp(self):
        try:
            subprocess.run(["docker", "info"], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15)
            subprocess.run(["docker", "image", "inspect", IMAGE], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15)
        except (FileNotFoundError, subprocess.CalledProcessError, subprocess.TimeoutExpired):
            self.skipTest(f"Docker Engine and the already-present benign {IMAGE} image are required")

        self.temp = tempfile.TemporaryDirectory(prefix="labops-actual-provider-")
        self.root = Path(self.temp.name)
        self.provider_id = f"fixture-{uuid.uuid4().hex}"
        self.token = "provider-fixture-" + secrets.token_urlsafe(32)
        self.container_ids = []
        self.processes = []
        self.provider_port = free_port()
        self.frontend_port, self.api_port = free_port(), free_port()
        self._make_certificate()
        try:
            good = self._create_container("dvwa", self.provider_id)
            denied = self._create_container("juice-shop", "different-owner")
            registry = {
                "schemaVersion": 1,
                "providerId": self.provider_id,
                "resources": {
                    "dvwa": {"containerId": good},
                    "juice-shop": {"containerId": denied},
                },
            }
            self.registry = self.root / "registry.json"
            self.registry.write_text(json.dumps(registry))
            os.chmod(self.registry, 0o600)
            self._start_provider()
        except Exception:
            self._cleanup()
            raise

    def _make_certificate(self):
        self.key, self.cert = self.root / "provider.key", self.root / "provider.crt"
        subprocess.run([
            "openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
            "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost",
            "-keyout", str(self.key), "-out", str(self.cert),
        ], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        os.chmod(self.key, 0o600)

    def _create_container(self, resource, owner):
        name = f"labops-provider-test-{resource}-{uuid.uuid4().hex}"
        result = subprocess.run([
            "docker", "create", "--name", name,
            "--label", f"com.labops.resource-provider.owner={owner}",
            "--label", f"com.labops.resource-provider.resource={resource}",
            IMAGE, "sh", "-c", "trap 'exit 0' TERM; while :; do sleep 1; done",
        ], check=True, capture_output=True, text=True, timeout=30)
        container_id = result.stdout.strip()
        self.assertRegex(container_id, r"^[0-9a-f]{64}$")
        self.container_ids.append(container_id)
        return container_id

    def _start_provider(self):
        env = {
            **os.environ,
            "LABOPS_RESOURCE_PROVIDER_TOKEN": self.token,
            "LABOPS_RESOURCE_PROVIDER_REGISTRY_FILE": str(self.registry),
            "LABOPS_RESOURCE_PROVIDER_TLS_KEY_FILE": str(self.key),
            "LABOPS_RESOURCE_PROVIDER_TLS_CERT_FILE": str(self.cert),
            "LABOPS_RESOURCE_PROVIDER_BIND_ADDRESS": "127.0.0.1",
            "LABOPS_RESOURCE_PROVIDER_PORT": str(self.provider_port),
        }
        provider = subprocess.Popen(
            ["node", str(ROOT / "scripts/lab-resources-provider.js")],
            env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
        )
        self.processes.append(provider)
        deadline = time.time() + 8
        while time.time() < deadline:
            if provider.poll() is not None:
                stdout, stderr = provider.communicate()
                self.fail(f"provider exited early: {stdout} {stderr}")
            try:
                status, payload = self.provider_request("GET", "/v1/resources/dvwa")
                if status == 200 and payload["state"] == "stopped":
                    return
            except OSError:
                time.sleep(0.05)
        self.fail("provider did not start")

    def provider_request(self, method, path, token=None):
        context = ssl.create_default_context(cafile=str(self.cert))
        connection = http.client.HTTPSConnection("localhost", self.provider_port, timeout=10, context=context)
        connection.request(method, path, headers={"Authorization": f"Bearer {token or self.token}"})
        response = connection.getresponse()
        payload = json.loads(response.read())
        connection.close()
        return response.status, payload

    @property
    def origin(self):
        return f"http://127.0.0.1:{self.frontend_port}"

    def api_request(self, method, path, body=None, headers=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.frontend_port, timeout=10)
        encoded = json.dumps(body).encode() if body is not None else None
        request_headers = dict(headers or {})
        if encoded is not None:
            request_headers["Content-Type"] = "application/json"
        connection.request(method, path, body=encoded, headers=request_headers)
        response = connection.getresponse()
        raw = response.read()
        payload = json.loads(raw) if raw else {}
        result_headers = {key.lower(): value for key, value in response.getheaders()}
        connection.close()
        return response.status, payload, result_headers

    def _start_labops(self):
        env = {
            **os.environ,
            "NODE_ENV": "test",
            "NGINX_PORT": str(self.frontend_port),
            "DEMO_API_PORT": str(self.api_port),
            "PLATFORM_API_KEY": "actual-provider-service-" + "k" * 32,
            "LABOPS_SETUP_TOKEN": "actual-provider-setup-" + "s" * 32,
            "LABOPS_BROWSER_SETUP_ENABLED": "true",
            "LABOPS_SETUP_ALLOWED_ORIGINS": self.origin,
            "LABOPS_STATE_FILE": str(self.root / "state.json"),
            "LABOPS_AUTH_FILE": str(self.root / "auth.json"),
            "LABOPS_LAB_RESOURCES": "dvwa=https://dvwa.lab.invalid/",
            "LABOPS_LAB_RESOURCE_PROVIDER_URL": f"https://localhost:{self.provider_port}",
            "LABOPS_LAB_RESOURCE_PROVIDER_TOKEN": self.token,
            "LABOPS_LAB_RESOURCE_CA_FILE": str(self.cert),
            "LABOPS_LAB_RESOURCE_ACTIONS_ENABLED": "true",
        }
        process = subprocess.Popen(
            ["node", str(ROOT / "scripts/demo-server.js")], env=env,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
        )
        self.processes.append(process)
        deadline = time.time() + 8
        while time.time() < deadline:
            if process.poll() is not None:
                stdout, stderr = process.communicate()
                self.fail(f"LabOps exited early: {stdout} {stderr}")
            try:
                if self.api_request("GET", "/api/health")[0] == 200:
                    break
            except OSError:
                time.sleep(0.05)
        else:
            self.fail("LabOps did not start")

        status, setup, headers = self.api_request("GET", "/api/auth/setup/status", headers={"X-LabOps-Local-Setup": "1"})
        self.assertEqual(status, 200)
        setup_cookie = headers["set-cookie"].split(";", 1)[0]
        password = "actual-provider-owner-password-long"
        status, _, _ = self.api_request("POST", "/api/auth/setup", {
            "username": "actual-provider-owner", "password": password, "confirmPassword": password,
        }, {"Cookie": setup_cookie, "Origin": self.origin, "X-CSRF-Token": setup["csrfToken"], "X-LabOps-Local-Setup": "1"})
        self.assertEqual(status, 201)
        status, login, headers = self.api_request("POST", "/api/auth/login", {
            "username": "actual-provider-owner", "password": password,
        }, {"Origin": self.origin})
        self.assertEqual(status, 200)
        self.cookie = headers["set-cookie"].split(";", 1)[0]
        self.csrf = login["csrfToken"]

    def _cleanup(self):
        for process in reversed(getattr(self, "processes", [])):
            if process.poll() is None:
                process.terminate()
                try:
                    process.communicate(timeout=4)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.communicate(timeout=4)
        for container_id in reversed(getattr(self, "container_ids", [])):
            subprocess.run(["docker", "rm", "--force", container_id], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=20)
        if hasattr(self, "temp"):
            self.temp.cleanup()

    def tearDown(self):
        outputs = []
        for process in self.processes:
            if process.poll() is not None:
                stdout, stderr = process.communicate()
                outputs.append(stdout + stderr)
        self._cleanup()
        self.assertNotIn(self.token, "".join(outputs))

    def test_verified_https_ownership_and_full_labops_start_stop(self):
        status, payload = self.provider_request("GET", "/v1/resources/dvwa")
        self.assertEqual((status, payload), (200, {"id": "dvwa", "state": "stopped"}))
        status, payload = self.provider_request("GET", "/v1/resources/juice-shop")
        self.assertEqual((status, payload["error"]), (403, "registered container ownership validation failed"))
        status, _ = self.provider_request("GET", "/v1/resources/dvwa", token="wrong-token-value-that-is-long-enough")
        self.assertEqual(status, 401)

        status, payload = self.provider_request("POST", "/v1/resources/dvwa/actions/start")
        self.assertEqual((status, payload), (200, {"id": "dvwa", "state": "running"}))
        status, payload = self.provider_request("POST", "/v1/resources/dvwa/actions/stop")
        self.assertEqual((status, payload), (200, {"id": "dvwa", "state": "stopped"}))

        self._start_labops()
        owner_headers = {"Cookie": self.cookie, "Origin": self.origin, "X-CSRF-Token": self.csrf}
        status, inventory, _ = self.api_request("GET", "/api/lab-resources", headers=owner_headers)
        resources = {item["id"]: item for item in inventory["resources"]}
        self.assertEqual((status, resources["dvwa"]["state"]), (200, "stopped"))

        status, payload, _ = self.api_request("POST", "/api/lab-resources/dvwa/start", {
            "confirmation": "START LAB RESOURCE DVWA",
        }, owner_headers)
        self.assertEqual((status, payload["id"], payload["state"]), (200, "dvwa", "running"))
        status, payload, _ = self.api_request("POST", "/api/lab-resources/dvwa/stop", {
            "confirmation": "STOP LAB RESOURCE DVWA",
        }, owner_headers)
        self.assertEqual((status, payload["id"], payload["state"]), (200, "dvwa", "stopped"))


if __name__ == "__main__":
    unittest.main()
