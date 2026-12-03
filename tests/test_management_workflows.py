import importlib.util
from datetime import datetime, timezone
import os
from pathlib import Path
import stat
import subprocess
import tempfile
import types
import unittest
from unittest.mock import Mock

ROOT = Path(__file__).resolve().parents[1]


def load(name, filename):
    spec = importlib.util.spec_from_file_location(name, ROOT / "scripts" / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


WSL = load("wsl_bootstrap", "wsl-bootstrap.py")
SETTINGS = load("manage_settings", "manage-settings.py")
UPDATE = load("platform_update", "platform-update.py")


class WslBootstrapTests(unittest.TestCase):
    def test_review_reports_without_subprocess(self):
        present = {"make": "/usr/bin/make", "git": "/usr/bin/git", "python3": None, "docker": None}
        report = WSL.inspect("Linux Microsoft WSL2", Path("/home/operator/labops"), present.get)
        self.assertTrue(report["wsl"])
        self.assertEqual(report["missingPackages"], ["python3"])
        text = WSL.render(report)
        self.assertIn("no changes performed", text)
        self.assertIn("Docker Desktop separately", text)

    def test_install_requires_exact_gate_and_rejects_non_wsl(self):
        runner = Mock()
        report = {"wsl": True, "windowsMount": False, "missingPackages": ["git"], "dockerClient": True}
        with self.assertRaisesRegex(ValueError, "exact acknowledgement"):
            WSL.install(report, "yes", runner)
        runner.assert_not_called()
        report["wsl"] = False
        with self.assertRaisesRegex(RuntimeError, "outside WSL"):
            WSL.install(report, WSL.ACK, runner)

    def test_install_uses_bounded_apt_commands_only(self):
        runner = Mock()
        report = {"wsl": True, "windowsMount": False, "missingPackages": ["make", "python3"], "dockerClient": False}
        WSL.install(report, WSL.ACK, runner)
        commands = [call.args[0] for call in runner.call_args_list]
        self.assertEqual(commands, [
            ["sudo", "apt-get", "update"],
            ["sudo", "apt-get", "install", "-y", "--no-install-recommends", "make", "python3"],
        ])
        rendered = " ".join(" ".join(command) for command in commands)
        for forbidden in ("docker", "wsl --install", "git clone", "make up"):
            self.assertNotIn(forbidden, rendered)


class SettingsTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="labops-settings-")
        self.root = Path(self.temp.name)
        self.config = self.root / ".env"
        self.secret = "private-value-that-must-never-be-printed"
        self.config.write_text(f"# private\nPLATFORM_API_KEY={'x' * 40}\nPROXMOX_URL=https://lab.invalid:8006\nPROXMOX_TOKEN_SECRET={self.secret}\nLABOPS_MUTATIONS_ENABLED=false\n")
        os.chmod(self.config, 0o600)

    def tearDown(self):
        self.temp.cleanup()

    def test_status_masks_every_secret(self):
        rows = SETTINGS.status(self.config)
        rendered = "\n".join(f"{row['key']}={row['status']}" for row in rows)
        self.assertNotIn(self.secret, rendered)
        self.assertNotIn("x" * 40, rendered)
        self.assertIn("PROXMOX_TOKEN_SECRET=configured (masked)", rendered)
        self.assertIn("PROXMOX_URL=https://lab.invalid:8006", rendered)

    def test_validation_rejects_unsafe_or_invalid_values(self):
        for key, value in (
            ("PROXMOX_URL", "http://lab.invalid"),
            ("LABOPS_MUTATIONS_ENABLED", "yes"),
            ("NGINX_PORT", "70000"),
            ("PLATFORM_API_KEY", "short"),
            ("PROXMOX_TOKEN_ID", "bad\nINJECTED=value"),
        ):
            with self.subTest(key=key), self.assertRaises(ValueError):
                SETTINGS.validate(key, value)

    def test_atomic_update_retains_private_backup(self):
        backups = self.root / ".labops" / "settings-backups"
        backup = SETTINGS.atomic_update(self.config, "LABOPS_MUTATIONS_ENABLED", "true", backups)
        self.assertEqual(self.config.stat().st_mode & 0o777, 0o600)
        self.assertEqual(backups.stat().st_mode & 0o777, 0o700)
        self.assertEqual(backup.stat().st_mode & 0o777, 0o600)
        self.assertIn("LABOPS_MUTATIONS_ENABLED=true", self.config.read_text())
        self.assertIn("LABOPS_MUTATIONS_ENABLED=false", backup.read_text())
        self.assertEqual(list(self.root.glob(".*.tmp")), [])

    def test_duplicate_keys_fail_closed_without_backup(self):
        self.config.write_text("PROXMOX_URL=https://one.invalid\nPROXMOX_URL=https://two.invalid\n")
        backups = self.root / "backups"
        with self.assertRaisesRegex(ValueError, "duplicate"):
            SETTINGS.atomic_update(self.config, "PROXMOX_URL", "https://three.invalid", backups)
        self.assertFalse(backups.exists())


class UpdateWorkflowTests(unittest.TestCase):
    CURRENT = "1" * 40
    TARGET = "2" * 40

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="labops-update-")
        self.root = Path(self.temp.name)
        (self.root / ".git").mkdir()
        self.commands = []

    def tearDown(self):
        self.temp.cleanup()

    def runner(self, command, cwd=None, **kwargs):
        self.commands.append((command, Path(cwd) if cwd else None))
        stdout = ""
        if command[:3] == ["git", "rev-parse", "--verify"]:
            value = command[3].removesuffix("^{commit}")
            stdout = self.TARGET if value == self.TARGET else self.CURRENT
        elif command == ["git", "rev-parse", "HEAD"]:
            stdout = self.CURRENT
        elif command[:3] == ["git", "diff", "--name-only"]:
            stdout = "README.md\nscripts/platform-update.py\n"
        elif command == ["git", "status", "--porcelain"]:
            stdout = ""
        elif command[:4] == ["git", "worktree", "add", "--detach"]:
            Path(command[4]).mkdir(parents=True)
        return types.SimpleNamespace(stdout=stdout, returncode=0)

    def test_review_requires_full_exact_commit(self):
        with self.assertRaisesRegex(ValueError, "40-character"):
            UPDATE.preflight_revision(self.root, self.TARGET[:12], self.runner)
        report = UPDATE.preflight_revision(self.root, self.TARGET, self.runner)
        self.assertEqual(report["current"], self.CURRENT)
        self.assertEqual(report["target"], self.TARGET)

    def test_stage_is_separate_and_never_changes_live_checkout(self):
        with self.assertRaisesRegex(ValueError, "exact acknowledgement"):
            UPDATE.stage(self.root, self.TARGET, "yes", self.runner)
        self.commands.clear()
        destination = UPDATE.stage(
            self.root, self.TARGET, f"STAGE LABOPS UPDATE {self.TARGET[:12]}", self.runner,
            datetime(2026, 1, 1, tzinfo=timezone.utc),
        )
        self.assertTrue((destination / ".labops-staged").is_file())
        commands = [item[0] for item in self.commands]
        self.assertIn(["make", "validate"], commands)
        self.assertIn(["docker", "compose", "config", "--quiet"], commands)
        self.assertIn(["docker", "compose", "build", "--pull=false"], commands)
        rendered = "\n".join(" ".join(command) for command in commands)
        for forbidden in (" pull ", " fetch ", " reset ", " checkout ", " compose up", " deploy"):
            self.assertNotIn(forbidden, f" {rendered} ")

    def test_approval_retains_rollback_and_approved_refs(self):
        destination = self.root / ".labops" / "updates" / self.TARGET[:12]
        destination.mkdir(parents=True)
        (destination / ".labops-staged").write_text(f"revision={self.TARGET}\nbase={self.CURRENT}\n")
        rollback = UPDATE.retain_rollback(
            self.root, self.TARGET, f"APPROVE LABOPS REVISION {self.TARGET[:12]}", self.runner,
            datetime(2026, 1, 2, 3, 4, 5, tzinfo=timezone.utc),
        )
        self.assertEqual(rollback, f"refs/labops/rollback/20260102T030405Z-{self.CURRENT[:12]}")
        commands = [item[0] for item in self.commands]
        self.assertIn(["git", "update-ref", rollback, self.CURRENT], commands)
        self.assertIn(["git", "update-ref", f"refs/labops/approved/{self.TARGET[:12]}", self.TARGET], commands)

    def test_private_paths_block_staging(self):
        def runner(command, cwd=None, **kwargs):
            result = self.runner(command, cwd, **kwargs)
            if command[:4] == ["git", "ls-tree", "-r", "--name-only"]:
                result.stdout = ".env\n"
            return result
        with self.assertRaisesRegex(ValueError, "private/generated"):
            UPDATE.preflight_revision(self.root, self.TARGET, runner)


class ManagementUiBoundaryTests(unittest.TestCase):
    def test_settings_ui_is_authenticated_secret_safe_read_only_wizard(self):
        html = (ROOT / "nginx/html/index.html").read_text()
        script = (ROOT / "nginx/html/shared.js").read_text()
        server = (ROOT / "api/server.js").read_text()
        settings = html.split('<section id="settings"', 1)[1].split('<section id="support"', 1)[0]
        self.assertIn("Dedicated API token ID", settings)
        self.assertIn("sent once; never returned", settings)
        self.assertIn("Mutations remain disabled", settings)
        self.assertNotIn("root password", settings.lower().replace("do not enter a root password", ""))
        self.assertNotIn("localStorage", script)
        self.assertIn('path === "/settings/proxmox/test"', server)
        self.assertNotIn('path === "/update-', server)

    def test_lab_bench_has_compact_toggles_and_one_bounded_guest_job(self):
        html = (ROOT / "nginx/html/index.html").read_text()
        script = (ROOT / "nginx/html/shared.js").read_text()
        server = (ROOT / "api/server.js").read_text()
        # Guest setup now lives in the instance panel, which shared.js renders; the page shell holds no bench markup.
        bench = script.split('function guestTab(', 1)[1].split('SHEETS.instance.bind', 1)[0]
        self.assertNotIn('id="labBenchDeploy"', html)
        self.assertIn('Nothing is selected by default', bench)
        self.assertEqual(bench.count('id="labBenchDeploy"'), 1)
        self.assertNotIn('type="password"', bench)
        self.assertNotIn('type="password"', script)
        self.assertIn('data-bench-outcome', script)
        self.assertIn('openLabBenchReview', script)
        self.assertIn('DEPLOY LAB BENCH', script)
        self.assertIn('$("#labBenchDeploy").onclick', script)
        self.assertIn('/configure', script)
        self.assertIn('path === "/lab-bench/options"', server)
        self.assertIn('submitLabBench', server)
        self.assertNotIn('guest-exec', server)


if __name__ == "__main__":
    unittest.main()
