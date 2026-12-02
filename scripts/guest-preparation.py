#!/usr/bin/env python3
"""Run reviewed guest workflows without retaining Ansible output."""

import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import uuid

ROOT = Path(__file__).resolve().parents[1]
WORKFLOWS = {
    "windows-prepare": {
        "playbook": ROOT / "proxmox/ansible/prepare-windows.yml",
        "ack": "PREPARE WINDOWS GUEST {target}",
        "destructive": False,
    },
    "windows-generalize": {
        "playbook": ROOT / "proxmox/ansible/generalize-windows.yml",
        "ack": "GENERALIZE WINDOWS GUEST {target}",
        "destructive": True,
    },
    "linux-prepare": {
        "playbook": ROOT / "proxmox/ansible/prepare-linux.yml",
        "ack": "PREPARE LINUX GUEST {target}",
        "destructive": False,
    },
}


def timestamp():
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def append_record(path, record):
    path = Path(path)
    parent_existed = path.parent.exists()
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if parent_existed:
        if path.parent.stat().st_mode & 0o077:
            raise PermissionError("progress directory must not be accessible by group or other users")
    else:
        os.chmod(path.parent, 0o700)
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
    try:
        os.fchmod(descriptor, 0o600)
        with os.fdopen(descriptor, "a", encoding="utf-8") as stream:
            stream.write(json.dumps(record, sort_keys=True, separators=(",", ":")) + "\n")
            stream.flush()
            os.fsync(stream.fileno())
    except Exception:
        raise


def build_command(workflow, inventory, target):
    return [
        "ansible-playbook",
        "--inventory", str(Path(inventory).resolve()),
        "--limit", target,
        str(WORKFLOWS[workflow]["playbook"]),
    ]


def run_workflow(workflow, inventory, target, acknowledgement, execute, record_path, runner=subprocess.run):
    spec = WORKFLOWS[workflow]
    expected = spec["ack"].format(target=target)
    if acknowledgement != expected:
        raise ValueError(f"exact acknowledgement required: {expected}")
    inventory_path = Path(inventory).expanduser().resolve()
    if not inventory_path.is_file():
        raise ValueError("inventory file does not exist")
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}", target):
        raise ValueError("target must be one literal inventory hostname, not a group or pattern expression")
    if target.casefold() in {"all", "ungrouped", "windows", "linux"}:
        raise ValueError("target must be a host alias, not a reserved inventory group")

    run_id = str(uuid.uuid4())
    base = {
        "schemaVersion": 1,
        "runId": run_id,
        "workflow": workflow,
        "target": target,
        "destructive": spec["destructive"],
    }
    if not execute:
        append_record(record_path, {**base, "at": timestamp(), "phase": "reviewed", "status": "not-executed"})
        return 0, run_id

    append_record(record_path, {**base, "at": timestamp(), "phase": "dispatch", "status": "started"})
    environment = {**os.environ, "LABOPS_GUEST_ACK": acknowledgement}
    environment.update({
        "ANSIBLE_DISPLAY_ARGS_TO_STDOUT": "false",
        "ANSIBLE_LOAD_CALLBACK_PLUGINS": "false",
        "ANSIBLE_LOG_PATH": os.devnull,
        "ANSIBLE_NO_LOG": "true",
    })
    try:
        result = runner(
            build_command(workflow, inventory_path, target),
            env=environment,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )
        return_code = int(result.returncode)
        status = "completed" if return_code == 0 else "failed"
    except OSError:
        return_code = 127
        status = "runner-unavailable"
    append_record(record_path, {
        **base,
        "at": timestamp(),
        "phase": "result",
        "status": status,
        "exitCode": return_code,
        "outputRetained": False,
    })
    return return_code, run_id


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workflow", choices=sorted(WORKFLOWS))
    parser.add_argument("--inventory", required=True, help="private Ansible inventory path")
    parser.add_argument("--target", required=True, help="one inventory hostname")
    parser.add_argument("--ack", required=True, help="exact non-secret acknowledgement phrase")
    parser.add_argument("--execute", action="store_true", help="dispatch Ansible; omission records review only")
    parser.add_argument(
        "--record-file",
        default=str(ROOT / ".labops/guest-preparation.jsonl"),
        help="local JSONL progress file (default: .labops/guest-preparation.jsonl)",
    )
    return parser.parse_args(argv)


def main(argv=None):
    args = parse_args(argv)
    try:
        return_code, run_id = run_workflow(
            args.workflow, args.inventory, args.target, args.ack,
            args.execute, args.record_file,
        )
    except (ValueError, PermissionError) as error:
        print(f"Refusing: {error}", file=sys.stderr)
        return 2
    if args.execute:
        print(f"Run {run_id}: {'completed' if return_code == 0 else 'failed'}; sensitive Ansible output was suppressed.")
    else:
        print(f"Run {run_id}: review recorded only; no guest connection or mutation occurred.")
    return return_code


if __name__ == "__main__":
    raise SystemExit(main())
