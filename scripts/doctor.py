#!/usr/bin/env python3
"""Check LabOps prerequisites and print the command that fixes anything missing. Changes nothing."""
import re
import shutil
import subprocess
import sys

LINUX = sys.platform.startswith("linux")
APT = shutil.which("apt-get") is not None


def pkg(name, brew=None):
    if LINUX:
        return f"sudo apt-get install -y {name}" if APT else f"install {name} with your package manager"
    return f"brew install {brew or name}"


def run(*command):
    try:
        result = subprocess.run(command, capture_output=True, text=True, timeout=20)
        return result.returncode, (result.stdout + result.stderr).strip()
    except (OSError, subprocess.SubprocessError) as error:
        return 1, str(error)


def checks():
    yield "Python 3.9+", sys.version_info >= (3, 9), "install Python 3.9 or later (" + pkg("python3", "python") + ")", True
    docker = shutil.which("docker")
    yield "Docker", bool(docker), ("curl -fsSL https://get.docker.com | sh" if LINUX else
                                   "install Docker Desktop: https://www.docker.com/products/docker-desktop/"), True
    if docker:
        code, _ = run("docker", "compose", "version")
        yield "Docker Compose v2", code == 0, pkg("docker-compose-plugin") if LINUX else "update Docker Desktop", True
        code, out = run("docker", "info", "--format", "{{.ServerVersion}}")
        fix = ("sudo usermod -aG docker $USER  (then log out and back in)" if "permission denied" in out.lower() else
               "sudo systemctl enable --now docker" if LINUX else "start Docker Desktop")
        yield "Docker daemon reachable", code == 0, fix, True
    yield "git", bool(shutil.which("git")), pkg("git"), True
    yield "openssl (HTTPS certificates)", bool(shutil.which("openssl")), pkg("openssl") + "  (or install with --mode http)", False
    yield "make (shortcuts)", bool(shutil.which("make")), pkg("make") + ("" if LINUX else "  (or: xcode-select --install)"), False
    node = shutil.which("node")
    major = 0
    if node:
        code, out = run("node", "--version")
        found = re.match(r"v(\d+)", out)
        major = int(found[1]) if found else 0
    yield "Node.js 20+ (only for make preview)", major >= 20, pkg("nodejs", "node") + "  (or use https://nodejs.org)", False


def main():
    required_missing = 0
    for name, ok, fix, required in checks():
        print(f"  {'ok ' if ok else ('MISSING' if required else 'optional')}  {name}" + ("" if ok else f"\n           fix: {fix}"))
        required_missing += (not ok) and required
    if required_missing:
        print(f"\n{required_missing} required prerequisite(s) missing. Run the fix commands above, then: python3 scripts/install.py")
        sys.exit(1)
    print("\nReady. Install with: python3 scripts/install.py")


if __name__ == "__main__":
    main()
