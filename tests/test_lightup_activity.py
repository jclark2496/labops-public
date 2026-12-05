"""Light up Fusion runs show in Activity: GET /api/tasks lists finished runs (including one saved before the
run history existed), and the Demo data Last run carries the same id that View in Activity links to."""
import http.client
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
import unittest

from tests.test_guest_credentials_browser import free_port

ROOT = Path(__file__).resolve().parents[1]
T0 = 1764946800000  # 2025-12-05 15:00 UTC


class LightUpActivityTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="labops-lightup-activity-")
        root = Path(self.temp.name)
        # A store written by 1.2.1: only lastRun, no run history and no runId.
        (root / "demo-data.json").write_text(json.dumps({
            "schedule": {"mode": "off"}, "nextRunAt": None, "org": {"hash": None, "at": None},
            "lastRun": {"startedAt": T0, "endedAt": T0 + 16000, "durationMs": 16000, "trigger": "manual", "sims": 65,
                        "events": 1284, "accepted": 65, "rejected": 0, "org": {"state": "applied"},
                        "products": {"xdr": 4}, "notes": [], "result": "succeeded", "owner": "lightup-owner"},
        }))
        self.port, api_port = free_port(), free_port()
        self.username, self.password = "lightup-owner", "lightup-owner-password-long"
        env = {**os.environ, "NODE_ENV": "test", "NGINX_PORT": str(self.port), "DEMO_API_PORT": str(api_port),
               "PLATFORM_API_KEY": "lightup-service-" + "k" * 32, "LABOPS_SETUP_TOKEN": "lightup-setup-" + "s" * 32,
               "LABOPS_BROWSER_SETUP_ENABLED": "true", "LABOPS_SETUP_ALLOWED_ORIGINS": self.origin,
               "LABOPS_STATE_FILE": str(root / "state.json"), "LABOPS_AUTH_FILE": str(root / "auth.json")}
        self.process = subprocess.Popen(["node", str(ROOT / "scripts/demo-server.js")], env=env,
                                        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        deadline = time.time() + 6
        while time.time() < deadline:
            if self.process.poll() is not None:
                self.fail("demo server exited early: %s" % (self.process.communicate(),))
            try:
                if self.request("GET", "/api/health")[0] == 200:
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
        status, login, headers = self.request("POST", "/api/auth/login", {"username": self.username, "password": self.password},
                                              {"Origin": self.origin})
        self.assertEqual(status, 200)
        self.cookie = headers["set-cookie"].split(";", 1)[0]
        self.csrf = login["csrfToken"]

    @property
    def origin(self):
        return f"http://127.0.0.1:{self.port}"

    def request(self, method, path, body=None, headers=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        payload = json.dumps(body).encode() if body is not None else None
        request_headers = dict(headers or {})
        if payload is not None:
            request_headers["Content-Type"] = "application/json"
        connection.request(method, path, body=payload, headers=request_headers)
        response = connection.getresponse()
        raw = response.read()
        result_headers = {key.lower(): value for key, value in response.getheaders()}
        connection.close()
        return response.status, (json.loads(raw) if raw else {}), result_headers

    def tearDown(self):
        self.process.terminate()
        try:
            self.process.communicate(timeout=3)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.communicate(timeout=3)
        self.temp.cleanup()

    def test_finished_run_is_listed_in_activity_matches_the_last_run_link_and_can_be_cleared(self):
        status, body, _ = self.request("GET", "/api/tasks", headers={"Cookie": self.cookie})
        self.assertEqual(status, 200)
        runs = [t for t in body["tasks"] if t.get("operation") == "light-up-fusion"]
        self.assertEqual(len(runs), 1, body)
        run = runs[0]
        self.assertEqual(run["id"], f"light-up-{T0}")
        self.assertEqual((run["state"], run["outcome"], run["requestedBy"]), ("complete", "succeeded", self.username))
        self.assertEqual((run["lightUp"]["sims"], run["lightUp"]["accepted"], run["lightUp"]["org"]), (65, 65, "applied"))

        status, view, _ = self.request("GET", "/api/sophos/simulations/demo-data", headers={"Cookie": self.cookie})
        self.assertEqual(status, 200)
        self.assertEqual(view["lastRun"]["runId"], run["id"], "View in Activity links to #/activity/task/<this id>")

        # A finished run can be cleared from Activity like any other finished item, and stays cleared.
        self.assertTrue(run["clearable"])
        status, cleared, _ = self.request("POST", "/api/activity/clear", {"id": run["id"]},
                                          {"Cookie": self.cookie, "Origin": self.origin, "X-CSRF-Token": self.csrf})
        self.assertEqual((status, cleared["cleared"]), (200, 1))
        status, body, _ = self.request("GET", "/api/tasks", headers={"Cookie": self.cookie})
        self.assertEqual([t for t in body["tasks"] if t.get("operation") == "light-up-fusion"], [])


if __name__ == "__main__":
    unittest.main()
