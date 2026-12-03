"""Regression: the guest runner must accept and complete a vm-accounts list job.

Before 0.9.3 the runner rejected jobType vm-accounts as an unknown type, emitted
{"phase":"failed","status":"failed"} with exit 1, and the API mapped that to result-invalid.
Read accounts on a live Windows VM then showed "The account report was incomplete or invalid."
"""
import json
import os
import ssl
import subprocess
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RUNNER = ROOT / "scripts" / "lab-bench-guest-runner.js"
LISTED = {
    "status": "listed",
    "truncated": False,
    "accounts": [
        {"name": "labuser", "identity": "S-1-5-21-1-2-3-1001", "enabled": True, "manageable": True},
    ],
}


def _cert_and_key(directory):
    cert, key = Path(directory, "cert.pem"), Path(directory, "key.pem")
    cfg = Path(directory, "openssl.cnf")
    cfg.write_text("[req]\ndistinguished_name=req\n[req]\n[san]\nsubjectAltName=IP:127.0.0.1\n")
    subprocess.run(
        ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-keyout", str(key), "-out", str(cert),
         "-days", "1", "-nodes", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"],
        check=True, capture_output=True,
    )
    return cert, key


class _Fixture(BaseHTTPRequestHandler):
    body = LISTED
    requests = []

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length)
        type(self).requests.append(json.loads(raw.decode()) if raw else {})
        payload = json.dumps(self.body).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, format, *args):
        return


class VmAccountsRunnerTests(unittest.TestCase):
    def test_runner_source_includes_the_account_job(self):
        source = RUNNER.read_text()
        self.assertIn('"vm-accounts"', source)
        self.assertIn("vm-accounts-windows.yml", source)
        self.assertIn("vm-accounts-linux.yml", source)
        self.assertIn("vm_account_data", source)

    def test_list_through_the_test_fixture_returns_listed_evidence(self):
        _Fixture.requests = []
        with tempfile.TemporaryDirectory() as tmp:
            cert, key = _cert_and_key(tmp)
            context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            context.load_cert_chain(str(cert), str(key))
            server = HTTPServer(("127.0.0.1", 0), _Fixture)
            server.socket = context.wrap_socket(server.socket, server_side=True)
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                port = server.server_address[1]
                payload = {
                    "jobType": "vm-accounts",
                    "vmid": 200,
                    "address": "127.0.0.1",
                    "port": 5986,
                    "os": "windows",
                    "options": [],
                    "providers": {},
                    "account": {"action": "list"},
                    "trust": {"mode": "ca", "ca": cert.read_text(), "caFile": str(cert)},
                    "credential": {"username": "u", "password": "p", "domain": "", "transport": "ntlm"},
                    "fixtureUrl": f"https://127.0.0.1:{port}/accounts",
                }
                result = subprocess.run(
                    ["node", str(RUNNER)],
                    input=json.dumps(payload),
                    capture_output=True,
                    text=True,
                    timeout=20,
                    env={**os.environ, "NODE_ENV": "test"},
                )
            finally:
                server.shutdown()
                server.server_close()
        lines = [json.loads(line) for line in result.stdout.splitlines() if line.strip().startswith("{")]
        self.assertNotEqual(lines[-1] if lines else {}, {"phase": "failed", "status": "failed"}, result.stdout)
        self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
        receipt = next(row for row in reversed(lines) if row.get("phase") == "vm-accounts")
        self.assertEqual(receipt["status"], "listed")
        self.assertEqual(receipt["accounts"], LISTED["accounts"])
        self.assertEqual(receipt["truncated"], False)
        self.assertEqual(_Fixture.requests[-1]["outcome"], "vm-accounts")
        self.assertEqual(_Fixture.requests[-1]["account"], {"action": "list"})

    def test_privilege_denied_is_a_bounded_account_diagnostic(self):
        _Fixture.body = {"status": "privilege-denied"}
        _Fixture.requests = []
        try:
            with tempfile.TemporaryDirectory() as tmp:
                cert, key = _cert_and_key(tmp)
                context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
                context.load_cert_chain(str(cert), str(key))
                server = HTTPServer(("127.0.0.1", 0), _Fixture)
                server.socket = context.wrap_socket(server.socket, server_side=True)
                thread = threading.Thread(target=server.serve_forever, daemon=True)
                thread.start()
                try:
                    port = server.server_address[1]
                    payload = {
                        "jobType": "vm-accounts",
                        "vmid": 200,
                        "address": "127.0.0.1",
                        "port": 5986,
                        "os": "windows",
                        "options": [],
                        "providers": {},
                        "account": {"action": "list"},
                        "trust": {"mode": "ca", "ca": cert.read_text(), "caFile": str(cert)},
                        "credential": {"username": "u", "password": "p", "domain": "", "transport": "ntlm"},
                        "fixtureUrl": f"https://127.0.0.1:{port}/accounts",
                    }
                    result = subprocess.run(
                        ["node", str(RUNNER)],
                        input=json.dumps(payload),
                        capture_output=True,
                        text=True,
                        timeout=20,
                        env={**os.environ, "NODE_ENV": "test"},
                    )
                finally:
                    server.shutdown()
                    server.server_close()
        finally:
            _Fixture.body = LISTED
        lines = [json.loads(line) for line in result.stdout.splitlines() if line.strip().startswith("{")]
        receipt = next(row for row in reversed(lines) if row.get("phase") == "vm-accounts")
        self.assertEqual(receipt, {"phase": "vm-accounts", "status": "unverified", "diagnostic": "account-read-denied"})
        self.assertEqual(result.returncode, 34)


if __name__ == "__main__":
    unittest.main()
