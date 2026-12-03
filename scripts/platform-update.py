#!/usr/bin/env python3
"""Stage reviewed LabOps revisions without changing the live checkout."""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import os
from pathlib import Path
import re
import subprocess
import sys

FULL_REVISION = re.compile(r"^[0-9a-f]{40}$")
SAFE_REF = re.compile(r"^refs/labops/rollback/[A-Za-z0-9._/-]+$")
SENSITIVE_NAMES = {".env", "console-credentials.json", "02-bootstrap.sql"}


def git(root: Path, *args: str, runner=subprocess.run) -> str:
    result = runner(["git", *args], cwd=root, check=True, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    return result.stdout.strip()


def resolve(root: Path, revision: str, runner=subprocess.run) -> str:
    if not FULL_REVISION.fullmatch(revision):
        raise ValueError("revision must be an explicit lowercase 40-character commit SHA")
    resolved = git(root, "rev-parse", "--verify", f"{revision}^{{commit}}", runner=runner)
    if resolved != revision:
        raise ValueError("revision did not resolve to the exact reviewed commit")
    return resolved


def current(root: Path, runner=subprocess.run) -> str:
    return git(root, "rev-parse", "HEAD", runner=runner)


def changed_files(root: Path, base: str, target: str, runner=subprocess.run) -> list[str]:
    output = git(root, "diff", "--name-only", base, target, runner=runner)
    return [line for line in output.splitlines() if line]


def tracked_files(root: Path, target: str, runner=subprocess.run) -> list[str]:
    output = git(root, "ls-tree", "-r", "--name-only", target, runner=runner)
    return [line for line in output.splitlines() if line]


def preflight_revision(root: Path, revision: str, runner=subprocess.run) -> dict:
    target = resolve(root, revision, runner)
    base = current(root, runner)
    files = changed_files(root, base, target, runner)
    target_files = tracked_files(root, target, runner)
    sensitive = [name for name in target_files if Path(name).name in SENSITIVE_NAMES or name.startswith(".labops/")]
    if sensitive:
        raise ValueError("reviewed revision changes private/generated paths; remove them before staging")
    return {"current": base, "target": target, "changed": files}


def stage(root: Path, revision: str, acknowledgement: str, runner=subprocess.run, now=None) -> Path:
    review = preflight_revision(root, revision, runner)
    short = revision[:12]
    expected = f"STAGE LABOPS UPDATE {short}"
    if acknowledgement != expected:
        raise ValueError(f'exact acknowledgement required: "{expected}"')
    dirty = git(root, "status", "--porcelain", runner=runner)
    if dirty:
        raise RuntimeError("live checkout is not clean; commit or remove local changes before staging")
    stage_root = root / ".labops" / "updates"
    stage_root.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(root / ".labops", 0o700)
    os.chmod(stage_root, 0o700)
    destination = stage_root / short
    if destination.exists():
        raise FileExistsError(f"staging checkout already exists: {destination}")
    git(root, "worktree", "add", "--detach", str(destination), revision, runner=runner)
    try:
        runner(["make", "validate"], cwd=destination, check=True)
        runner(["docker", "compose", "config", "--quiet"], cwd=destination, check=True)
        runner(["docker", "compose", "build", "--pull=false"], cwd=destination, check=True)
    except Exception:
        # Preserve the failed checkout and logs/evidence for inspection; never auto-delete it.
        raise RuntimeError(f"staging preflight/build failed; retained checkout for inspection: {destination}")
    marker = destination / ".labops-staged"
    marker.write_text(f"revision={revision}\nbase={review['current']}\nstagedAt={(now or datetime.now(timezone.utc)).isoformat()}\n")
    os.chmod(marker, 0o600)
    return destination


def retain_rollback(root: Path, revision: str, acknowledgement: str, runner=subprocess.run, now=None) -> str:
    review = preflight_revision(root, revision, runner)
    short = revision[:12]
    expected = f"APPROVE LABOPS REVISION {short}"
    if acknowledgement != expected:
        raise ValueError(f'exact acknowledgement required: "{expected}"')
    destination = root / ".labops" / "updates" / short
    marker = destination / ".labops-staged"
    if not marker.is_file() or f"revision={revision}\n" not in marker.read_text():
        raise RuntimeError("matching staged checkout and successful preflight marker are required")
    stamp = (now or datetime.now(timezone.utc)).strftime("%Y%m%dT%H%M%SZ")
    rollback = f"refs/labops/rollback/{stamp}-{review['current'][:12]}"
    git(root, "update-ref", rollback, review["current"], runner=runner)
    git(root, "update-ref", f"refs/labops/approved/{short}", revision, runner=runner)
    return rollback


def stage_rollback(root: Path, rollback_ref: str, acknowledgement: str, runner=subprocess.run) -> Path:
    if not SAFE_REF.fullmatch(rollback_ref) or ".." in rollback_ref:
        raise ValueError("rollback ref must be a retained refs/labops/rollback/... ref")
    revision = git(root, "rev-parse", "--verify", f"{rollback_ref}^{{commit}}", runner=runner)
    expected = f"STAGE LABOPS ROLLBACK {revision[:12]}"
    if acknowledgement != expected:
        raise ValueError(f'exact acknowledgement required: "{expected}"')
    return stage(root, revision, f"STAGE LABOPS UPDATE {revision[:12]}", runner)


def main(argv=None) -> int:
    root_default = Path(__file__).resolve().parents[1]
    parser = argparse.ArgumentParser(description="Review and stage explicit local Git revisions. Never fetches, pulls, resets, switches the live checkout, starts services, or deploys.")
    parser.add_argument("--root", type=Path, default=root_default)
    sub = parser.add_subparsers(dest="command", required=True)
    review = sub.add_parser("review")
    review.add_argument("--revision", required=True)
    stage_parser = sub.add_parser("stage")
    stage_parser.add_argument("--revision", required=True)
    stage_parser.add_argument("--execute", action="store_true")
    stage_parser.add_argument("--ack", default="")
    approve = sub.add_parser("approve")
    approve.add_argument("--revision", required=True)
    approve.add_argument("--execute", action="store_true")
    approve.add_argument("--ack", default="")
    rollback = sub.add_parser("rollback")
    rollback.add_argument("--ref", required=True)
    rollback.add_argument("--execute", action="store_true")
    rollback.add_argument("--ack", default="")
    args = parser.parse_args(argv)
    root = args.root.resolve()
    if args.command == "review":
        report = preflight_revision(root, args.revision)
        print(f"Current: {report['current']}\nReviewed target: {report['target']}")
        print(f"Changed tracked files ({len(report['changed'])}):")
        for name in report["changed"]:
            print(f"- {name}")
        print(f'Dry run only. To stage: stage --revision {args.revision} --execute --ack "STAGE LABOPS UPDATE {args.revision[:12]}"')
        return 0
    if not args.execute:
        print("Dry run only; no checkout, ref, build, reset, service, or deployment change was made.")
        return 0
    if args.command == "stage":
        destination = stage(root, args.revision, args.ack)
        print(f"Validated staged checkout retained at {destination}. Live checkout and services were not changed.")
    elif args.command == "approve":
        rollback_ref = retain_rollback(root, args.revision, args.ack)
        print(f"Approval ref recorded; retained rollback ref: {rollback_ref}. Activation remains a separate operator-run deployment procedure.")
    else:
        destination = stage_rollback(root, args.ref, args.ack)
        print(f"Rollback candidate validated in {destination}. No live reset, checkout switch, or deployment was performed.")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as error:
        print(f"Refused: {error}", file=sys.stderr)
        raise SystemExit(2)
