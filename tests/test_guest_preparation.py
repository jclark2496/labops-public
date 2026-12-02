import importlib.util
import json
import os
from pathlib import Path
import tempfile
import types
import unittest
from unittest.mock import Mock

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("guest_preparation", ROOT / "scripts/guest-preparation.py")
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


class GuestPreparationRunnerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="labops-guest-runner-")
        self.root = Path(self.temp.name)
        self.inventory = self.root / "inventory.yml"
        self.inventory.write_text("windows:\n  hosts:\n    image-01:\n")
        self.records = self.root / "state" / "progress.jsonl"

    def tearDown(self):
        self.temp.cleanup()

    def read_records(self):
        return [json.loads(line) for line in self.records.read_text().splitlines()]

    def test_review_only_never_invokes_runner(self):
        runner = Mock()
        code, _ = MODULE.run_workflow(
            "windows-prepare", self.inventory, "image-01",
            "PREPARE WINDOWS GUEST image-01", False, self.records, runner,
        )
        self.assertEqual(code, 0)
        runner.assert_not_called()
        self.assertEqual(self.read_records()[0]["status"], "not-executed")

    def test_progress_refuses_shared_parent_directory(self):
        shared = self.root / "shared"
        shared.mkdir(mode=0o755)
        os.chmod(shared, 0o755)
        with self.assertRaisesRegex(PermissionError, "must not be accessible"):
            MODULE.run_workflow(
                "windows-prepare", self.inventory, "image-01",
                "PREPARE WINDOWS GUEST image-01", False, shared / "progress.jsonl",
            )

    def test_exact_generalization_ack_is_required_before_dispatch(self):
        runner = Mock()
        with self.assertRaisesRegex(ValueError, "exact acknowledgement required"):
            MODULE.run_workflow(
                "windows-generalize", self.inventory, "image-01", "yes",
                True, self.records, runner,
            )
        runner.assert_not_called()
        self.assertFalse(self.records.exists())

    def test_inventory_group_or_pattern_cannot_be_used_as_target(self):
        runner = Mock()
        for target in ("all", "windows", "image-*", "image-01,image-02"):
            with self.assertRaisesRegex(ValueError, "target must"):
                MODULE.run_workflow(
                    "windows-prepare", self.inventory, target,
                    f"PREPARE WINDOWS GUEST {target}", True, self.records, runner,
                )
        runner.assert_not_called()

    def test_execute_boundary_suppresses_output_and_records_only_safe_metadata(self):
        runner = Mock(return_value=types.SimpleNamespace(returncode=0))
        code, _ = MODULE.run_workflow(
            "windows-generalize", self.inventory, "image-01",
            "GENERALIZE WINDOWS GUEST image-01", True, self.records, runner,
        )
        self.assertEqual(code, 0)
        invocation = runner.call_args
        command = invocation.args[0]
        self.assertEqual(command[0], "ansible-playbook")
        self.assertNotIn("password", " ".join(command).casefold())
        self.assertIs(invocation.kwargs["stdout"], MODULE.subprocess.DEVNULL)
        self.assertIs(invocation.kwargs["stderr"], MODULE.subprocess.DEVNULL)
        self.assertEqual(invocation.kwargs["env"]["ANSIBLE_NO_LOG"], "true")
        self.assertEqual(invocation.kwargs["env"]["ANSIBLE_LOG_PATH"], os.devnull)
        records = self.read_records()
        self.assertEqual([row["status"] for row in records], ["started", "completed"])
        self.assertFalse(records[-1]["outputRetained"])
        rendered = self.records.read_text().casefold()
        self.assertNotIn(str(self.inventory).casefold(), rendered)
        self.assertNotIn("generalize windows guest", rendered)
        self.assertEqual(self.records.stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.records.parent.stat().st_mode & 0o777, 0o700)

    def test_static_workflows_preserve_security_controls(self):
        bootstrap = (ROOT / "proxmox/guest-preparation/Bootstrap-WinRMHttps.ps1").read_text()
        prepare = (ROOT / "proxmox/ansible/prepare-windows.yml").read_text()
        generalize = (ROOT / "proxmox/ansible/generalize-windows.yml").read_text()
        joined = "\n".join((bootstrap, prepare, generalize)).casefold()
        self.assertIn("allowunencrypted -value $false", joined)
        self.assertIn("auth\\basic -value $false", joined)
        self.assertIn("keyexportpolicy nonexportable", joined)
        self.assertIn("generalize /oobe /shutdown /quiet", joined)
        for forbidden in (
            "set-netfirewallprofile -profile domain,public,private -enabled false",
            "disablerealtimemonitoring",
            "enablelua",
            "allowunencrypted=\"true\"",
        ):
            self.assertNotIn(forbidden, joined)

    def test_no_password_cli_documentation_or_arbitrary_guest_exec_route(self):
        files = [
            ROOT / "proxmox/ansible/README.md",
            ROOT / "README.md",
            ROOT / "scripts/guest-preparation.py",
        ]
        text = "\n".join(path.read_text() for path in files).casefold()
        self.assertNotIn("--ask-pass", text)
        self.assertNotIn("ansible_password=", text)
        # LabOps runs exactly one thing through the QEMU guest agent: the fixed script that turns
        # WinRM on. There is no route that passes a command, a path or an argument from a request.
        source = (ROOT / "api/server.js").read_text()
        self.assertEqual(source.count("/agent/exec`"), 1)
        start = source.index("async function enableGuestWinrm(")
        body = source[start:source.index("\n}\n", start)]
        self.assertIn("/agent/exec`", body)
        self.assertIn('command: ["powershell.exe", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(WINRM_SETUP_SCRIPT, "utf16le").toString("base64")]', body)
        self.assertIn("confirm(payload.confirmation,", body)
        self.assertIn('Object.keys(payload).some((name) => name !== "confirmation")', body)
        self.assertEqual(body.count("payload."), 1)
        self.assertIn("const WINRM_SETUP_SCRIPT = [", source)
        self.assertNotIn("${", source[source.index("const WINRM_SETUP_SCRIPT = ["):source.index("const winrmSetups")])


if __name__ == "__main__":
    unittest.main()
