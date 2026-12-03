#!/usr/bin/env python3
"""Review or explicitly install the small WSL prerequisite set for LabOps."""
from __future__ import annotations

import argparse
import os
from pathlib import Path
import shutil
import subprocess
import sys

COMMAND_PACKAGES = {"make": "make", "git": "git", "python3": "python3"}
ACK = "INSTALL LABOPS WSL PREREQUISITES"


def inspect(version_text: str, cwd: Path, which=shutil.which) -> dict:
    wsl = "microsoft" in version_text.casefold() or "wsl" in version_text.casefold()
    try:
        on_windows_mount = cwd.resolve().as_posix().startswith("/mnt/")
    except OSError:
        on_windows_mount = cwd.as_posix().startswith("/mnt/")
    missing = [package for command, package in COMMAND_PACKAGES.items() if which(command) is None]
    return {
        "wsl": wsl,
        "windowsMount": on_windows_mount,
        "missingPackages": missing,
        "dockerClient": which("docker") is not None,
    }


def render(report: dict) -> str:
    lines = ["LabOps WSL prerequisite review (no changes performed)"]
    lines.append(f"- WSL environment: {'yes' if report['wsl'] else 'no'}")
    lines.append(f"- Repository on WSL filesystem: {'no' if report['windowsMount'] else 'yes'}")
    missing = ", ".join(report["missingPackages"]) or "none"
    lines.append(f"- Missing prerequisite packages: {missing}")
    lines.append(f"- Docker client visible: {'yes' if report['dockerClient'] else 'no'}")
    if not report["dockerClient"]:
        lines.append("- Action: install Docker Desktop separately, enable this distribution under WSL Integration, then verify `docker info`.")
    if report["windowsMount"]:
        lines.append("- Action: clone into the WSL home filesystem (for example ~/labops-clean), not /mnt/<drive>.")
    return "\n".join(lines)


def install(report: dict, acknowledgement: str, runner=subprocess.run) -> None:
    if not report["wsl"]:
        raise RuntimeError("refusing prerequisite installation outside WSL")
    if report["windowsMount"]:
        raise RuntimeError("refusing installation while the repository is on a Windows-mounted path")
    if acknowledgement != ACK:
        raise ValueError(f'exact acknowledgement required: "{ACK}"')
    missing = report["missingPackages"]
    if not missing:
        return
    env = {**os.environ, "DEBIAN_FRONTEND": "noninteractive"}
    runner(["sudo", "apt-get", "update"], check=True, env=env)
    runner(["sudo", "apt-get", "install", "-y", "--no-install-recommends", *missing], check=True, env=env)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Review WSL prerequisites by default; never installs Docker, enables WSL, clones, builds, or starts LabOps.")
    parser.add_argument("--execute", action="store_true", help="install only missing apt prerequisites")
    parser.add_argument("--ack", default="", help=f'exact execution gate: {ACK}')
    parser.add_argument("--cwd", type=Path, default=Path.cwd(), help=argparse.SUPPRESS)
    args = parser.parse_args(argv)
    try:
        version = Path("/proc/version").read_text(errors="replace")
    except OSError:
        version = ""
    report = inspect(version, args.cwd)
    print(render(report))
    if not args.execute:
        print(f'- To install only the missing apt packages: --execute --ack "{ACK}"')
        return 0
    install(report, args.ack)
    print("Prerequisite package installation completed. No clone, build, Docker start, or deployment was performed.")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (RuntimeError, ValueError, subprocess.CalledProcessError) as error:
        print(f"Refused: {error}", file=sys.stderr)
        raise SystemExit(2)
