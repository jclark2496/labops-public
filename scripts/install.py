#!/usr/bin/env python3
"""Install the Compose application and show the host addresses that can serve it."""
import argparse
import contextlib
import http.client
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import ssl
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlsplit

if sys.platform == "win32":
    sys.exit("Run the LabOps installer in a WSL Linux shell with Docker available.")

import fcntl
from network_tls import configure_tls

ROOT = Path(__file__).resolve().parents[1]
TLS_OVERLAY = "compose.network-tls.yml"
UPDATER_OVERLAY = "ops/updater/compose.updater.yml"


def host_names():
    names = []
    def add(value):
        value = value.strip().rstrip(".").lower()
        if value and value not in names and len(value) <= 253 and all(
            re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label) for label in value.split(".")
        ):
            names.append(value)
    add(socket.gethostname())
    if sys.platform == "darwin":
        local = subprocess.run(["scutil", "--get", "LocalHostName"], capture_output=True, text=True)
        if local.returncode == 0:
            add(local.stdout.strip() + ".local")
    return names


def host_addresses():
    """Find local addresses for display and certificates. Binding never depends on discovery."""
    addresses = []
    def add(value):
        try:
            ip = ipaddress.IPv4Address(value)
        except ValueError:
            return
        if not (ip.is_loopback or ip.is_multicast or ip.is_link_local or ip.is_unspecified) and str(ip) not in addresses:
            addresses.append(str(ip))
    # Connecting a UDP socket asks the OS which source it would use. No packet is sent.
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        with contextlib.suppress(OSError):
            sock.connect(("192.0.2.1", 9))
            add(sock.getsockname()[0])
    for interface, address in interface_addresses():
        if not VIRTUAL_INTERFACE.match(interface):
            add(address)
    with contextlib.suppress(OSError):
        for row in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            add(row[4][0])
    return addresses


# Docker, VM and container bridges are never reachable from another device, so never list them.
VIRTUAL_INTERFACE = re.compile(r"^(docker\d*|br-[0-9a-f]+|veth|virbr|vboxnet|vmnet|cni|flannel|cali|vxlan|tunl|kube|podman|lxcbr|lxdbr)")


def interface_addresses():
    """(interface, IPv4) pairs from `ip` or `ifconfig`."""
    if shutil.which("ip"):
        result = subprocess.run(["ip", "-o", "-4", "addr", "show", "up"], capture_output=True, text=True)
        return re.findall(r"^\d+:\s+([^\s:@]+)\S*\s+inet\s+([0-9.]+)", result.stdout, re.MULTILINE)
    if shutil.which("ifconfig"):
        result = subprocess.run(["ifconfig", "-a"], capture_output=True, text=True)
        pairs, current = [], ""
        for line in result.stdout.splitlines():
            head = re.match(r"^([^\s:]+):?\s", line)
            if head:
                current = head[1]
            found = re.search(r"\binet\s+(?:addr:)?([0-9.]+)", line)
            if found:
                pairs.append((current, found[1]))
        return pairs
    return []


# Match whole assignments before editing so a line inside a quoted multiline
# value can never be mistaken for a separate setting.
ENV_ASSIGNMENT = re.compile(
    r"^[ \t]*(?:export[ \t]+)?(?P<key>[a-zA-Z_][a-zA-Z0-9_]*)[ \t]*[=:][ \t]*"
    r"""(?P<value>'(?:\\'|[^'])*'|"(?:\\.|[^"\\])*"|[^'"\r\n][^\r\n]*|)"""
    r"(?P<suffix>[^\r\n]*)", re.MULTILINE,
)


def dotenv_value(match):
    value = match["value"]
    suffix = match["suffix"].strip()
    if suffix and not suffix.startswith("#"):
        raise ValueError(f"Invalid quoted .env value for {match['key']}. Check the quotes and any trailing comment.")
    if value.startswith("'"):
        return value[1:-1].replace("\\'", "'")
    if value.startswith('"'):
        escapes = {"n": "\n", "r": "\r", "t": "\t", '"': '"', "\\": "\\"}
        return re.sub(r"\\(.)", lambda m: escapes.get(m[1], m[0]), value[1:-1])
    return re.split(r"[ \t]+#", value, maxsplit=1)[0].strip()


def read_settings(path):
    if not path.exists():
        return {}
    return {row["key"]: dotenv_value(row) for row in ENV_ASSIGNMENT.finditer(path.read_text())}


def save_settings(path, updates):
    def assignment(key, value):
        if re.search(r"[ \t]+#|[\r\n]|^['\"]", value):
            value = "'" + value.replace("'", "\\'") + "'"
        return key + "=" + value

    remaining = dict(updates)
    def replace(row):
        key = row["key"]
        if key not in updates:
            return row[0]
        remaining.pop(key, None)
        comment = row["suffix"].strip()
        if not row["value"].startswith(("'", '"')):
            inline = re.search(r"[ \t]+(#.*)$", row["value"])
            if inline:
                comment = inline[1]
        # Keep operator comments on a separate line and normalize all duplicates.
        return (comment + "\n" if comment.startswith("#") else "") + assignment(key, updates[key])

    content = ENV_ASSIGNMENT.sub(replace, path.read_text())
    if content and not content.endswith("\n"):
        content += "\n"
    content += "".join(assignment(key, value) + "\n" for key, value in remaining.items())
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as tmp:
        tmp.write(content)
        tmp.flush()
        os.fsync(tmp.fileno())
    os.replace(tmp.name, path)


def choose_mode():
    print("How should people connect to LabOps?\n"
          "  1. HTTPS with a locally generated certificate (recommended). Trust its public root once on each client.\n"
          "  2. HTTPS with your own certificate and private key. Select local PEM files.\n"
          "  3. HTTP on a trusted network or behind your HTTPS proxy. Direct HTTP carries sign-ins in cleartext.")
    while True:
        choice = input("Connection [1]: ").strip() or "1"
        if choice in ("1", "2", "3"):
            return {"1": "local", "2": "supplied", "3": "http"}[choice]
        print("Choose 1, 2 or 3.")


def network_settings(old, mode, hostname, port):
    files = old.get("COMPOSE_FILE", "docker-compose.yml").split(old.get("COMPOSE_PATH_SEPARATOR", os.pathsep))
    files = [name for name in files if name and name not in (TLS_OVERLAY, UPDATER_OVERLAY)]
    updater = UPDATER_OVERLAY in old.get("COMPOSE_FILE", "")
    if mode != "http":
        files.append(TLS_OVERLAY)
    if updater:
        files.append(UPDATER_OVERLAY)
    return {
        "LABOPS_INSTALL_MODE": mode, "LABOPS_INSTALL_HOST": hostname,
        "LAB_BIND_ADDRESS": "0.0.0.0", "NGINX_PORT": str(port),
        "LABOPS_WEB_CONTAINER_PORT": "8080" if mode == "http" else "8443",
        "COMPOSE_FILE": ":".join(files), "COMPOSE_PATH_SEPARATOR": ":",
        "LABOPS_BROWSER_SETUP_ENABLED": "false", "LABOPS_SETUP_MODE": "local",
        "LABOPS_SETUP_ALLOWED_ORIGINS": "http://127.0.0.1:3000",
        "LABOPS_SECURE_COOKIES": "false" if mode == "http" else "true", "LABOPS_PUBLIC_ORIGIN": "",
    }


def proxy_origin(value):
    url = urlsplit(value.strip())
    if (url.scheme != "https" or not url.hostname or url.username is not None or url.password is not None
            or url.path not in ("", "/") or url.query or url.fragment or not url.hostname.isascii()
            or not re.fullmatch(r"[a-zA-Z0-9.:-]+", url.hostname) or url.port == 0):
        raise ValueError("Enter the HTTPS address people use for the proxy, including its port if needed.")
    host = f"[{url.hostname}]" if ":" in url.hostname else url.hostname
    return "https://" + host + (f":{url.port}" if url.port and url.port != 443 else "")


def compose_project(old):
    explicit = os.environ.get("COMPOSE_PROJECT_NAME")
    saved = old.get("COMPOSE_PROJECT_NAME")
    if saved and explicit and explicit != saved:
        raise ValueError(f"This installation uses Compose project {saved}. Unset COMPOSE_PROJECT_NAME to continue.")
    project = saved or explicit
    if not project and old:
        # Legacy deployments may have used docker compose -p without recording the name.
        directory_label = "label=com.docker.compose.project.working_dir=" + str(ROOT.resolve())
        existing = subprocess.check_output(
            ["docker", "ps", "-a", "--filter", directory_label, "--format", '{{.Label "com.docker.compose.project"}}'],
            text=True
        ).splitlines()
        projects = set(existing)
        if len(projects) > 1:
            raise ValueError("This checkout serves several Compose projects. Set COMPOSE_PROJECT_NAME to the installation to update.")
        project = next(iter(projects), "labops")
    if not project:
        project = "labops-" + secrets.token_hex(6)
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]*", project):
        raise ValueError("Choose a lowercase Compose project name with letters, numbers, dashes or underscores.")
    label = "label=com.docker.compose.project=" + project
    owners = subprocess.check_output(
        ["docker", "ps", "-a", "--filter", label, "--format", '{{.Label "com.docker.compose.project.working_dir"}}'],
        text=True
    ).splitlines()
    if any(Path(owner).resolve() != ROOT.resolve() for owner in owners):
        raise ValueError(f"Compose project {project} already belongs to another checkout. Run setup from its deployed directory.")
    if not old and (owners or subprocess.check_output(["docker", "volume", "ls", "-q", "--filter", label], text=True).strip()):
        raise ValueError(f"Compose project {project} already has application data. Use its original checkout or choose a new project name.")
    return project


def initialize_settings(updates):
    # Expose the new .env only after its matching database bootstrap and maps exist.
    private = ROOT / ".labops"
    pending = private / "pending-config"
    outputs = ("guacamole/init/02-bootstrap.sql", "config/console-credentials.json", "config/guest-credentials.json", ".env")
    if not pending.exists():
        if any((ROOT / name).exists() for name in outputs):
            raise ValueError("Private configuration already exists in this checkout. Restore its matching .env before running setup.")
        with tempfile.TemporaryDirectory(dir=private) as temp:
            stage = Path(temp) / "bundle"
            stage.mkdir()
            shutil.copyfile(ROOT / ".env.example", stage / ".env.example")
            subprocess.run([sys.executable, str(ROOT / "scripts/generate-config.py"), "--root", str(stage)], check=True)
            stage.rename(pending)
    save_settings(pending / ".env", updates)
    for name in outputs:
        source, dest = pending / name, ROOT / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        try:
            os.link(source, dest)
        except FileExistsError:
            if not dest.is_file() or not os.path.samefile(source, dest):
                raise ValueError(f"Existing {name} conflicts with the pending installation. Restore the matching configuration.")
    shutil.rmtree(pending)


def wait_for_web(port, mode, name, tls_dir, address):
    context = None
    expected_leaf = None
    if mode != "http":
        chain = re.findall(r"-----BEGIN CERTIFICATE-----.*?-----END CERTIFICATE-----",
                           (tls_dir / "served/fullchain.pem").read_text(), re.DOTALL)
        expected_leaf = ssl.PEM_cert_to_DER_cert(chain[0])
        if mode == "supplied":
            # Verify the served path to the last issuer supplied by the installer.
            context = ssl.create_default_context(cadata=chain[-1])
            context.verify_flags |= ssl.VERIFY_X509_PARTIAL_CHAIN
        else:
            context = ssl.create_default_context(cafile=str(tls_dir / "root-ca.crt"))
    deadline = time.monotonic() + 90
    error = None
    while time.monotonic() < deadline:
        conn = http.client.HTTPConnection(address, port, timeout=3)
        try:
            if context:
                conn.connect()
                conn.sock = context.wrap_socket(conn.sock, server_hostname=name)
                if conn.sock.getpeercert(binary_form=True) != expected_leaf:
                    raise ssl.SSLError("nginx is still serving a different certificate")
            conn.request("GET", "/api/health", headers={"Host": f"{name}:{port}"})
            response = conn.getresponse()
            if response.status == 200 and json.loads(response.read(4096)).get("status") == "ok":
                return
            error = f"HTTP {response.status}"
        except (OSError, http.client.HTTPException, ValueError) as exc:
            error = str(exc)
        finally:
            conn.close()
        time.sleep(1)
    raise ValueError(f"LabOps did not become ready on port {port} ({error}). Inspect docker compose logs nginx api.")


def check_available_port(port):
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        try:
            sock.bind(("", port))
        except OSError as exc:
            # Docker Engine may publish privileged ports for an unprivileged CLI.
            if isinstance(exc, PermissionError) and port < 1024:
                return
            raise ValueError(f"Cannot bind port {port}. Choose another with --port PORT ({exc}).") from exc


def print_access_urls(mode, port, hostname, bind, ips, names, tls_dir, fingerprint, public_origin):
    if public_origin:
        print(f"\nLabOps is ready. Sign in at {public_origin}")
        return
    available = ips if bind == "0.0.0.0" else [bind]
    detected_dns = [name for name in names if name not in ips and name != hostname]
    addresses = [hostname] if mode == "supplied" else list(dict.fromkeys(
        ([hostname] if hostname else []) + available + (detected_dns if bind == "0.0.0.0" else [])))
    print("\nLabOps is ready. Use the address reachable from your device:")
    for address in addresses or ["localhost"]:
        print(f"  {'http' if mode == 'http' else 'https'}://{address}:{port}")
    if mode == "local":
        print(f"Trust this public root on each client: {tls_dir / 'root-ca.crt'}\nSHA-256: {fingerprint}")
        if detected_dns or hostname:
            print("Bookmark a hostname that resolves on your network to keep using it when DHCP changes the IP.")
    if mode == "http":
        print("For browser features that need a secure connection, use HTTPS or localhost.")


def check_prerequisites(need_openssl=True):
    """Stop early with the exact command that fixes a missing prerequisite."""
    linux = sys.platform.startswith("linux")
    if not shutil.which("docker"):
        raise ValueError("Docker is not installed.\n  Fix: " + (
            "curl -fsSL https://get.docker.com | sh   (then log out and back in)" if linux else
            "install Docker Desktop from https://www.docker.com/products/docker-desktop/ and start it"))
    compose = subprocess.run(["docker", "compose", "version"], capture_output=True, text=True)
    if compose.returncode != 0:
        raise ValueError("Docker Compose v2 is missing.\n  Fix: " + (
            "sudo apt-get install -y docker-compose-plugin   (or: sudo dnf install -y docker-compose-plugin)" if linux else
            "update Docker Desktop, which includes Compose v2"))
    info = subprocess.run(["docker", "info", "--format", "{{.ServerVersion}}"], capture_output=True, text=True)
    if info.returncode != 0:
        detail = (info.stderr or info.stdout).strip().splitlines()[-1:] or [""]
        if "permission denied" in detail[0].lower():
            raise ValueError("This user cannot use Docker.\n  Fix: sudo usermod -aG docker $USER   (then log out and back in)")
        raise ValueError("Docker is installed but not running (" + detail[0] + ").\n  Fix: " + (
            "sudo systemctl enable --now docker" if linux else "start Docker Desktop and wait until it says it is running"))
    if need_openssl and not shutil.which("openssl"):
        raise ValueError("openssl is needed to create certificates.\n  Fix: " + (
            "sudo apt-get install -y openssl" if linux else "brew install openssl") +
            "\n  Or choose plain HTTP: python3 scripts/install.py --mode http")


def ask(prompt, validate, default=""):
    """Prompt until the answer validates. Optional answers never end the install."""
    while True:
        value = input(prompt).strip() or default
        problem = validate(value)
        if not problem:
            return value
        print(problem)


def hostname_problem(value):
    if value and not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}", value):
        return "Enter a DNS hostname or IPv4 address, without a scheme, path or port (or press Enter to skip)."
    return None


def port_free(port):
    try:
        check_available_port(port)
        return True
    except ValueError:
        return False


def install(args):
    path = ROOT / ".env"
    pending = ROOT / ".labops/pending-config"
    if path.is_file() and (pending / ".env").is_file() and path.samefile(pending / ".env"):
        # The final publish succeeded; a prior process stopped before removing the staging directory.
        shutil.rmtree(pending)
    old = read_settings(path)
    saved_mode = old.get("LABOPS_INSTALL_MODE")
    if path.exists() and not saved_mode and not args.configure_network:
        raise ValueError("This checkout already has deployment settings. To move its web listener to the network, rerun with --configure-network.")
    overlays = old.get("COMPOSE_FILE", "").split(old.get("COMPOSE_PATH_SEPARATOR", os.pathsep))
    if old and not saved_mode and (old.get("LABOPS_SETUP_MODE") == "pairing" or old.get("LABOPS_PUBLIC_ORIGIN")
                                 or any(Path(f).name in {"compose.lan.yml", "compose.lan-existing.yml"} for f in overlays)):
        raise ValueError("This installation already has a configured HTTPS origin. Manage its existing proxy with its Compose configuration.")
    if os.environ.get("COMPOSE_FILE") or os.environ.get("COMPOSE_PATH_SEPARATOR"):
        raise ValueError("Unset shell COMPOSE_FILE and COMPOSE_PATH_SEPARATOR so the installer can select and persist the right ingress.")
    check_prerequisites(need_openssl=False)
    project = compose_project(old)
    mode = args.mode or saved_mode or choose_mode()
    if mode != "http":
        check_prerequisites(need_openssl=True)
    if mode == "supplied" and not hasattr(ssl, "VERIFY_X509_PARTIAL_CHAIN"):
        raise ValueError("For a supplied TLS chain, run the wizard with Python 3.10 or later built with OpenSSL.")
    if mode != "supplied" and (args.cert or args.key):
        raise ValueError("--cert and --key require --mode supplied.")
    external = args.proxy_origin
    if external is not None and mode != "http":
        raise ValueError("--proxy-origin is available when your HTTPS proxy forwards to LabOps over HTTP.")
    if mode == "http" and not saved_mode and args.mode is None and external is None:
        external = input("HTTPS address of your existing proxy [press Enter for direct HTTP]: ").strip()
    if external:
        external = proxy_origin(external)
    hostname = args.hostname or old.get("LABOPS_INSTALL_HOST", "")
    if mode == "local" and not hostname and not saved_mode and args.mode is None:
        hostname = ask("Optional DNS hostname for the certificate [use detected names and IPs]: ", hostname_problem)
    if mode == "supplied" and not hostname:
        hostname = ask("Hostname or IP on your certificate: ",
                       lambda v: hostname_problem(v) or (None if v else "The certificate's hostname or IP is required for this mode."))
    if hostname and not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}", hostname):
        raise ValueError("Enter a DNS hostname or IPv4 address, without a scheme, path or port.")
    if mode == "supplied" and not hostname:
        raise ValueError("Provide the hostname or IP covered by your certificate.")
    port = args.port if args.port is not None else int(old.get("NGINX_PORT", "18080"))
    if not 1 <= port <= 65535:
        raise ValueError("The web port must be between 1 and 65535.")
    if not old and not port_free(port):
        if args.port is not None or not sys.stdin.isatty():
            check_available_port(port)
        suggestion = next((p for p in range(port + 1, port + 200) if port_free(p)), None)
        if suggestion is None:
            check_available_port(port)
        answer = ask(f"Port {port} is already in use. Web port [{suggestion}]: ",
                     lambda v: None if v.isdigit() and 1 <= int(v) <= 65535 and port_free(int(v)) else "Choose a free port number.",
                     str(suggestion))
        port = int(answer)
    ips = host_addresses()
    names = list(dict.fromkeys(([hostname] if hostname else []) + host_names() + ips))
    tls_dir = ROOT / ".labops/network/tls"
    cert, key = args.cert, args.key
    if mode == "supplied" and not (cert or key) and saved_mode != "supplied":
        cert = Path(input("Full certificate chain (PEM file on this host): ").strip()).expanduser()
        key = Path(input("Matching private key (PEM file on this host): ").strip()).expanduser()
    fingerprint = None
    if mode != "http":
        fingerprint = configure_tls(ROOT, mode, [hostname] if mode == "supplied" else names, cert, key)
    updates = network_settings(old, mode, hostname, port)
    updates["COMPOSE_PROJECT_NAME"] = project
    if args.updater:
        files = updates["COMPOSE_FILE"].split(":")
        if UPDATER_OVERLAY not in files:
            updates["COMPOSE_FILE"] = ":".join(files + [UPDATER_OVERLAY])
    if saved_mode and old.get("LAB_BIND_ADDRESS"):
        updates["LAB_BIND_ADDRESS"] = old["LAB_BIND_ADDRESS"]
    if external is None and saved_mode == mode and old.get("LABOPS_PUBLIC_ORIGIN"):
        updates["LABOPS_PUBLIC_ORIGIN"] = old["LABOPS_PUBLIC_ORIGIN"]
        updates["LABOPS_SECURE_COOKIES"] = old.get("LABOPS_SECURE_COOKIES", "true")
    if external:
        updates["LABOPS_PUBLIC_ORIGIN"] = external
        updates["LABOPS_SECURE_COOKIES"] = "true"
    if args.configure_network and old and not saved_mode:
        backup = ROOT / ".labops" / "before-network.env"
        backup.parent.mkdir(mode=0o700, exist_ok=True)
        if not backup.exists():
            with backup.open("xb") as dest:
                dest.write(path.read_bytes())
        print(f"Previous settings saved in {backup}")
    if path.exists():
        save_settings(path, updates)
    else:
        initialize_settings(updates)
    # Compose normally gives exported variables priority over .env. Use the private
    # installation settings for both startup and owner bootstrap.
    settings = read_settings(path)
    process_env = {k: v for k, v in os.environ.items() if k not in settings}
    def compose(*parts):
        subprocess.run(["docker", "compose", *parts], cwd=ROOT, env=process_env, check=True)
    compose("config", "--quiet")
    published = settings.get("LABOPS_API_IMAGE") or os.environ.get("LABOPS_API_IMAGE")
    if published:
        print(f"Using the published image {published}")
        compose("pull", "api")
    if old:
        compose("up", "-d", *([] if published else ["--build"]), "--no-deps", "api", "nginx")
        if args.updater:
            compose("up", "-d", "--no-deps", "updater")
    else:
        compose("up", "-d", *([] if published else ["--build"]))
    if mode != "http" and saved_mode in ("local", "supplied"):
        # A previous interrupted run or a renewal can leave nginx serving older in-memory PEMs.
        compose("exec", "-T", "nginx", "nginx", "-s", "reload")
    bind = updates["LAB_BIND_ADDRESS"]
    address = "127.0.0.1" if bind == "0.0.0.0" else bind
    wait_for_web(port, mode, hostname if mode == "supplied" else "localhost", tls_dir, address)
    admin = subprocess.run([sys.executable, "scripts/setup-admin.py"], cwd=ROOT, env=process_env)
    if admin.returncode != 0:
        print("\nLabOps is running, but the administrator was not created. Create it any time with: make setup-admin")
    print_access_urls(mode, port, hostname, bind, ips, names, tls_dir, fingerprint, updates["LABOPS_PUBLIC_ORIGIN"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mode", choices=["local", "supplied", "http"])
    parser.add_argument("--port", type=int)
    parser.add_argument("--hostname", help="Stable DNS name or IPv4 address used in the browser")
    parser.add_argument("--proxy-origin", help="Browser HTTPS address when an existing proxy forwards to HTTP")
    parser.add_argument("--cert", type=Path, help="PEM certificate chain on this machine")
    parser.add_argument("--key", type=Path, help="Matching PEM private key on this machine")
    parser.add_argument("--configure-network", action="store_true", help="Apply network setup to an existing basic Compose installation")
    parser.add_argument("--updater", action="store_true", help="Also run the optional updater helper so System -> Updates can upgrade and roll back (it gets Docker access)")
    args = parser.parse_args()
    if sys.version_info < (3, 9):
        parser.exit(1, "LabOps network setup requires Python 3.9 or later.\n")
    os.umask(0o077)
    try:
        private = ROOT / ".labops"
        private.mkdir(mode=0o700, exist_ok=True)
        with (private / "install.lock").open("a") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError as exc:
                raise ValueError("Another LabOps installation is in progress in this checkout.") from exc
            install(args)
    except (OSError, ValueError, EOFError, subprocess.CalledProcessError) as exc:
        sys.exit(f"Installation stopped: {exc}")


if __name__ == "__main__":
    main()
