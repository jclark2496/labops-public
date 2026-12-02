"""Install a LabOps HTTPS identity and keep its private CA on the host."""
from __future__ import annotations

import fcntl
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import ssl
import subprocess
import tempfile
import time


class TLSConfigError(ValueError):
    """An HTTPS identity could not be installed."""


CERT = "fullchain.pem"
KEY = "privkey.pem"
DAY = 86400
RENEW_DAYS = 30
LEAF_DAYS = 365


def _openssl(*args):
    try:
        result = subprocess.run(["openssl", *args], stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
    except FileNotFoundError as exc:
        raise TLSConfigError("Install OpenSSL and rerun network setup.") from exc
    if result.returncode:
        raise TLSConfigError(f"OpenSSL {args[0]} failed. Check the certificate files and their permissions.")
    return result.stdout


def _identity(name):
    name = name.strip().removesuffix(".")
    if name.startswith("[") and name.endswith("]"):
        name = name[1:-1]
    if "%" not in name:
        try:
            return str(ipaddress.ip_address(name))
        except ValueError:
            pass
    try:
        dns = name.encode("idna").decode("ascii").lower()
    except UnicodeError:
        dns = ""
    label = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
    if (len(dns) > 253 or not all(re.fullmatch(label, part) for part in dns.split("."))
            or re.fullmatch(r"[0-9.]+", dns)):
        raise TLSConfigError(f"Enter a hostname or IP address without a scheme or port: {name!r}.")
    return dns


def _covers(kind, value, name):
    if kind == "IP Address":
        try:
            return ipaddress.ip_address(value.strip()) == ipaddress.ip_address(name)
        except ValueError:
            return False
    if kind != "DNS":
        return False
    try:
        ipaddress.ip_address(name)
        return False  # IP addresses require an iPAddress SAN.
    except ValueError:
        pass
    value = value.lower()
    first, dot, suffix = name.partition(".")
    return value == name or (bool(first and dot) and value == "*." + suffix)


def _decode(cert):
    # CPython's OpenSSL decoder preserves SAN types, including IP addresses.
    try:
        return ssl._ssl._test_decode_cert(os.fspath(cert))
    except (ssl.SSLError, ValueError) as exc:
        raise TLSConfigError("The certificate must be a PEM-encoded X.509 certificate.") from exc


def _dates(info, label, reserve=0):
    now = time.time()
    if now < ssl.cert_time_to_seconds(info["notBefore"]):
        raise TLSConfigError(f"The {label} is not yet valid. Check the host clock and its validity dates.")
    remaining = ssl.cert_time_to_seconds(info["notAfter"]) - now
    if remaining <= reserve:
        raise TLSConfigError(f"The {label} has expired or is due for renewal.")
    return remaining


def _check_pair(cert, key):
    try:
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(os.fspath(cert), os.fspath(key), password=lambda: "")
    except (ssl.SSLError, ValueError) as exc:
        raise TLSConfigError("Provide a PEM certificate chain (leaf first) and its matching, unencrypted PEM private key.") from exc


def _check_server(cert, key, names, reserve=0):
    _check_pair(cert, key)
    info = _decode(cert)
    _dates(info, "server certificate", reserve)
    sans = info.get("subjectAltName", ())
    missing = [name for name in names if not any(_covers(kind, value, name) for kind, value in sans)]
    if missing:
        raise TLSConfigError("The certificate does not cover " + ", ".join(missing)
                             + ". Select a hostname listed in its Subject Alternative Names or supply a certificate covering this address.")


def _new_key(path):
    _openssl("ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", path)
    path.chmod(0o600)


def _authority(tls, stage, state):
    authority = tls / "authority"
    cert, key = authority / "root-ca.crt", authority / "root-ca.key"
    public = tls / "root-ca.crt"
    restore = "Restore the original LabOps authority directory and root certificate from backup."
    if not authority.exists():
        if os.path.lexists(public) or state.get("ca_fingerprint") or state.get("mode") == "local":
            raise TLSConfigError("The local certificate authority is missing. " + restore)
        new = stage / "authority"
        new.mkdir(mode=0o700)
        config = stage / "root.cnf"
        config.write_text("[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ca\n"
                          "[dn]\nCN=LabOps Local Root CA\n[ca]\nbasicConstraints=critical,CA:TRUE,pathlen:0\n"
                          "keyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\n")
        _new_key(new / key.name)
        _openssl("req", "-new", "-x509", "-sha256", "-days", "3650", "-config", config,
                 "-key", new / key.name, "-out", new / cert.name)
        new.rename(authority)
    if not (cert.is_file() and key.is_file()):
        raise TLSConfigError("The local certificate authority is incomplete. " + restore)
    if os.path.lexists(public) and (not public.is_file() or public.read_bytes() != cert.read_bytes()):
        raise TLSConfigError("The saved local root certificate differs from the authority. " + restore)
    try:
        _check_pair(cert, key)
    except TLSConfigError as exc:
        raise TLSConfigError("The local CA key does not match its certificate. " + restore) from exc
    fingerprint = hashlib.sha256(ssl.PEM_cert_to_DER_cert(cert.read_text())).digest().hex(":").upper()
    if state.get("ca_fingerprint", fingerprint) != fingerprint:
        raise TLSConfigError("The local CA fingerprint differs from the installed identity. " + restore)
    remaining = _dates(_decode(cert), "local root CA", (RENEW_DAYS + 1) * DAY)
    _openssl("verify", "-check_ss_sig", "-CAfile", cert, cert)
    key.chmod(0o600)
    if not public.exists():
        copy = stage / public.name
        shutil.copyfile(cert, copy)
        copy.chmod(0o644)
        copy.replace(public)
    return cert, key, min(LEAF_DAYS, int(remaining // DAY)), fingerprint


def _issue(stage, candidate, names, ca, ca_key, days):
    entries = []
    for index, name in enumerate(names, 1):
        try:
            ipaddress.ip_address(name)
            kind = "IP"
        except ValueError:
            kind = "DNS"
        entries.append(f"{kind}.{index}={name}")
    config = stage / "server.cnf"
    config.write_text("[req]\nprompt=no\ndistinguished_name=dn\n[dn]\nCN=LabOps\n"
                      "[server]\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\n"
                      "extendedKeyUsage=serverAuth\nsubjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid\n"
                      "subjectAltName=@names\n[names]\n" + "\n".join(entries) + "\n")
    _new_key(candidate / KEY)
    request = stage / "server.csr"
    _openssl("req", "-new", "-sha256", "-config", config, "-key", candidate / KEY, "-out", request)
    _openssl("x509", "-req", "-sha256", "-days", str(days), "-in", request,
             "-set_serial", "0x" + secrets.token_hex(16), "-CA", ca, "-CAkey", ca_key,
             "-extfile", config, "-extensions", "server", "-out", candidate / CERT)


def _active(served):
    current = served / "current"
    if not os.path.lexists(current):
        return None, {}
    if not current.is_symlink() or not re.fullmatch(r"generation-[0-9a-f]{24}", os.readlink(current)):
        raise TLSConfigError("The saved TLS generation is invalid. Restore the TLS directory from backup.")
    directory = served / os.readlink(current)
    try:
        state = json.loads((directory / "source.json").read_text())
        if state["mode"] not in ("local", "supplied"):
            raise ValueError
        return directory, state
    except (OSError, KeyError, TypeError, ValueError) as exc:
        raise TLSConfigError("The saved TLS source is unreadable. Restore the TLS directory from backup.") from exc


def _served_links(served):
    for name in (CERT, KEY):
        path = served / name
        if not os.path.lexists(path):
            path.symlink_to("current/" + name)
        elif not path.is_symlink() or os.readlink(path) != "current/" + name:
            raise TLSConfigError(f"Unexpected TLS file at {path}. Move it aside before running setup.")


def _activate(served, stage, candidate, state, previous):
    # The volume mount stays fixed. One relative symlink switches both PEMs.
    _served_links(served)
    (candidate / "source.json").write_text(json.dumps(state))
    (candidate / CERT).chmod(0o644)
    (candidate / KEY).chmod(0o600)
    destination = served / ("generation-" + secrets.token_hex(12))
    candidate.rename(destination)
    pointer = stage / "activate"
    pointer.symlink_to(destination.name)
    pointer.replace(served / "current")
    if previous:
        shutil.rmtree(previous)


def _copy_supplied(candidate, names, cert, key, previous, state):
    if cert is None and key is None and state.get("mode") == "supplied":
        try:
            cert, key = Path(state["cert"]), Path(state["key"])
        except (KeyError, TypeError) as exc:
            raise TLSConfigError("Supply the certificate and private key paths again.") from exc
        if not cert.exists() and not key.exists():
            # Removable provisioning media can be gone. Still check the full chain.
            cert, key = previous / CERT, previous / KEY
    else:
        if not cert or not key:
            raise TLSConfigError("Supply both the certificate chain and private key paths.")
        # Retain renewable symlink paths (for example, a Certbot live directory).
        state = {"mode": "supplied", "cert": str(Path(cert).absolute()), "key": str(Path(key).absolute())}
    shutil.copyfile(cert, candidate / CERT)
    shutil.copyfile(key, candidate / KEY)
    if b"PRIVATE KEY-----" in (candidate / CERT).read_bytes():
        raise TLSConfigError("The certificate chain must contain public certificates only.")
    if b"ENCRYPTED" in (candidate / KEY).read_bytes():
        raise TLSConfigError("Supply an unencrypted PEM private key for unattended HTTPS startup.")
    _check_server(candidate / CERT, candidate / KEY, names)
    purpose = _openssl("x509", "-in", candidate / CERT, "-noout", "-purpose")
    if not re.search(rb"^SSL server\s*:\s*Yes\s*$", purpose, re.MULTILINE | re.IGNORECASE):
        raise TLSConfigError("Supply a server certificate valid for TLS web server authentication.")
    pem = (candidate / CERT).read_bytes()
    certificates = re.findall(rb"-----BEGIN CERTIFICATE-----.*?-----END CERTIFICATE-----", pem, re.DOTALL)
    if not certificates or len(certificates) != pem.count(b"-----BEGIN CERTIFICATE-----"):
        raise TLSConfigError("Provide a PEM certificate chain with a complete leaf certificate first.")
    chain_cert = candidate.parent / "chain.crt"
    for block in certificates[1:]:
        chain_cert.write_bytes(block + b"\n")
        _dates(_decode(chain_cert), "intermediate or root certificate")
    return state


def configure_tls(root: Path, mode: str, names: list[str], cert: Path | None = None,
                  key: Path | None = None) -> str | None:
    """Return the local root's SHA-256 fingerprint, or None for a supplied identity.

    Pass discovered addresses and names in local mode, or the advertised URL names
    in supplied mode. Supplied paths are remembered so reruns import renewals.
    """
    if mode not in ("local", "supplied"):
        raise TLSConfigError("Choose local or supplied TLS.")
    if mode == "local" and (cert is not None or key is not None):
        raise TLSConfigError("Use supplied TLS to install your own certificate and key.")
    local_names = ["localhost", "127.0.0.1", "::1"] if mode == "local" else []
    names = list(dict.fromkeys(_identity(name) for name in [*names, *local_names]))
    if not names:
        raise TLSConfigError("Enter the hostname or IP address for the HTTPS URL.")
    tls = Path(root) / ".labops" / "network" / "tls"
    served = tls / "served"
    try:
        served.mkdir(parents=True, exist_ok=True)
        with (tls / ".lock").open("a") as lock, tempfile.TemporaryDirectory(dir=tls) as work:
            fcntl.flock(lock, fcntl.LOCK_EX)
            stage = Path(work)
            if stage.stat().st_mode & 0o077:
                raise TLSConfigError("TLS keys require private Unix file permissions. On WSL, run setup in your Linux home directory.")
            candidate = stage / "server"
            candidate.mkdir(mode=0o700)
            previous, state = _active(served)
            if previous:
                _served_links(served)
                if (previous / KEY).is_file():
                    (previous / KEY).chmod(0o600)
            fingerprint = None
            if mode == "local":
                ca, ca_key, days, fingerprint = _authority(tls, stage, state)
                if state.get("mode") == "local":
                    try:
                        _check_server(previous / CERT, previous / KEY, names, RENEW_DAYS * DAY)
                        _openssl("verify", "-purpose", "sslserver", "-CAfile", ca, previous / CERT)
                        return fingerprint
                    except (TLSConfigError, FileNotFoundError):
                        pass  # Only the leaf can be replaced automatically.
                _issue(stage, candidate, names, ca, ca_key, days)
                _check_server(candidate / CERT, candidate / KEY, names)
                _openssl("verify", "-purpose", "sslserver", "-CAfile", ca, candidate / CERT)
                new_state = {"mode": "local", "ca_fingerprint": fingerprint}
            else:
                new_state = _copy_supplied(candidate, names, cert, key, previous, state)
                if "ca_fingerprint" in state:
                    new_state["ca_fingerprint"] = state["ca_fingerprint"]
                if state == new_state and all((previous / name).is_file() and
                                              (previous / name).read_bytes() == (candidate / name).read_bytes()
                                              for name in (CERT, KEY)):
                    return None
            _activate(served, stage, candidate, new_state, previous)
            return fingerprint
    except OSError as exc:
        raise TLSConfigError(f"Unable to install HTTPS files: {exc.strerror} ({exc.filename}).") from exc
