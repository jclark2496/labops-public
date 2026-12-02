"""Fixed operations on Linux's local passwd/shadow database. Request via stdin only."""
import base64
from collections import Counter
import ctypes
import ctypes.util
import grp
import hmac
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import subprocess
import sys
import time

LIMIT = 100
SAFE_PATH = "/usr/sbin:/usr/bin:/sbin:/bin"
RESERVED = re.compile(r"root|administrator|administrators|guest|system|defaultaccount|wdagutilityaccount|krbtgt|con|prn|aux|nul|com[1-9]|lpt[1-9]")
PRIVILEGED_GROUPS = {
    "root", "sudo", "wheel", "admin", "adm", "disk", "shadow", "docker", "lxd",
    "incus", "incus-admin", "libvirt", "libvirtd", "kvm", "systemd-journal",
}
ACTIONS = {"list", "create", "reset", "disable"}


def eligible_name(name):
    return isinstance(name, str) and re.fullmatch(r"[a-z_][a-z0-9._-]{0,31}", name) and not RESERVED.fullmatch(name)


def valid_password(value):
    return isinstance(value, str) and 0 < len(value) <= 512 and not any(c in value for c in "\r\n\0")


def passwd_entries(path, count):
    result = {}
    for line in Path(path).read_text(encoding="utf-8").splitlines():
        if not line or line.startswith(("+", "-", "#")):
            continue
        fields = line.split(":")
        if len(fields) != count or fields[0] in result:
            raise ValueError("Unrecognized local account database")
        result[fields[0]] = fields
    return result


def run_guest(argv, data=None):
    return subprocess.run(argv, input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          env={"PATH": SAFE_PATH, "LC_ALL": "C"}, timeout=20, check=False)


def no_elevation(name):
    # Never infer the absence of a grant from an empty result or a policy error.
    if shutil.which("doas", path=SAFE_PATH) or Path("/etc/doas.conf").exists():
        return False
    sudo = shutil.which("sudo", path=SAFE_PATH)
    if not sudo:
        return not Path("/etc/sudoers").exists()
    result = run_guest([sudo, "-n", "-l", "-U", name])
    denial = rb"User " + re.escape(name.encode()) + rb" is not allowed to run sudo on [^\s]+\."
    return result.returncode == 1 and re.fullmatch(denial, (result.stdout + result.stderr).strip()) is not None


def local_password_stack(service="chpasswd", chain=()):
    """PAM may dispatch a name to a directory. Allow only known local password modules."""
    if service in chain or len(chain) >= 12 or not re.fullmatch(r"[\w-]+", service):
        return False
    lines = Path("/etc/pam.d", service).read_text(encoding="utf-8").splitlines()
    found_unix = False
    for line in lines:
        words = line.partition("#")[0].split()
        if not words:
            continue
        if words[0] == "@include" or (words[0].lstrip("-") == "password" and words[1] in ("include", "substack")):
            if not local_password_stack(words[-1], (*chain, service)):
                return False
            found_unix = True
        elif words[0].lstrip("-") == "password":
            modules = [w for w in words[1:] if w.startswith("pam_") and w.endswith(".so")]
            if len(modules) != 1 or modules[0] not in {
                "pam_unix.so", "pam_pwquality.so", "pam_pwhistory.so", "pam_deny.so",
                "pam_permit.so", "pam_warn.so", "pam_localuser.so", "pam_succeed_if.so",
            } or "nis" in words or "debug" in words:
                return False
            found_unix |= modules[0] == "pam_unix.so"
    return found_unix


def password_matches(password, stored):
    # Python 3.13 removed the crypt module; use the guest's own libcrypt.
    lib = ctypes.CDLL(ctypes.util.find_library("crypt") or "libcrypt.so.1")
    lib.crypt.argtypes = (ctypes.c_char_p, ctypes.c_char_p)
    lib.crypt.restype = ctypes.c_char_p
    expected = stored.lstrip("!").encode("ascii")
    actual = lib.crypt(password.encode("utf-8"), expected)
    return bool(expected and actual and not actual.startswith(b"*") and hmac.compare_digest(actual, expected))


def shadow_state(fields):
    if not fields:
        return None
    today = int(time.time() // 86400)
    expired = fields[7]
    if expired and int(expired) > 0 and int(expired) <= today:
        return False
    if expired == "0" or not fields[1] or fields[1].startswith(("!", "*")):
        return None
    # Expired or forced-change passwords depend on PAM and login method.
    if fields[2] == "0" or (fields[2] and fields[4] and today > int(fields[2]) + int(fields[4])):
        return None
    return True


class LocalAccounts:
    def __init__(self):
        self.users = passwd_entries("/etc/passwd", 7)
        self.shadow = passwd_entries("/etc/shadow", 9)
        self.uid_counts = Counter(int(fields[2]) for fields in self.users.values())
        try:
            limits = Path("/etc/login.defs").read_text(encoding="utf-8")
            self.shells = set(Path("/etc/shells").read_text(encoding="utf-8").splitlines())
        except FileNotFoundError:
            limits, self.shells = "", set()
        defs = dict(re.findall(r"^\s*((?:UID|GID)_(?:MIN|MAX))\s+(\d+)\s*(?:#.*)?$",
                               limits, re.M))
        self.uid_min, self.uid_max = int(defs.get("UID_MIN", 1)), int(defs.get("UID_MAX", 0))
        self.gid_min, self.gid_max = int(defs.get("GID_MIN", 1)), int(defs.get("GID_MAX", 0))
        self.known_policy = all(k in defs for k in ("UID_MIN", "UID_MAX", "GID_MIN", "GID_MAX")) and bool(self.shells)

    def manageable(self, name):
        fields = self.users[name]
        uid, gid = int(fields[2]), int(fields[3])
        if (not self.known_policy or not eligible_name(name) or uid in (0, 65534, 65535) or not self.uid_min <= uid <= self.uid_max
                or gid in (0, 65534, 65535) or self.uid_counts[uid] != 1 or fields[1] != "x" or name not in self.shadow
                or fields[6] not in self.shells or Path(fields[6]).name in {"false", "nologin", "sync", "shutdown", "halt"}
                or name == os.environ.get("SUDO_USER")):
            return False
        try:
            resolved = pwd.getpwnam(name)
            group = grp.getgrgid(gid).gr_name
            return (resolved.pw_uid == uid and resolved.pw_gid == gid and pwd.getpwuid(uid).pw_name == name
                    and group not in PRIVILEGED_GROUPS
                    and (group == "users" or (group == name and self.gid_min <= gid <= self.gid_max))
                    and all(grp.getgrgid(extra).gr_name == "users" for extra in set(os.getgrouplist(name, gid)) - {gid})
                    and no_elevation(name))
        except (KeyError, OSError, subprocess.TimeoutExpired):
            return False

    def list(self):
        # Show ordinary users ahead of service identities when inventory is capped.
        names = sorted(self.users, key=lambda n: (not self.uid_min <= int(self.users[n][2]) <= self.uid_max, n))
        display = [n for n in names if 0 < len(n) <= 256 and not re.search(r"[\x00-\x1f\x7f-\x9f]", n)]
        rows = [{"name": n, "identity": str(int(self.users[n][2])), "enabled": shadow_state(self.shadow.get(n)),
                 "manageable": self.manageable(n)} for n in display[:LIMIT]]
        return {"status": "listed", "accounts": rows, "truncated": len(rows) < len(names)}


def observed(db, name, identity):
    if name not in db.users:
        return "absent"
    if str(int(db.users[name][2])) != identity:
        return "changed"
    if not db.manageable(name):
        return "protected"
    return None


def change(data, db):
    action, name = data["action"], data.get("username")
    password = data.get("password")
    if not eligible_name(name) or (action in {"create", "reset"} and not valid_password(password)):
        return "protected"
    identity = data.get("identity")
    if action == "create":
        if name in db.users:
            return "exists"
        try:
            pwd.getpwnam(name)  # Includes external NSS sources too. Never claim their name.
            return "exists"
        except KeyError:
            pass
        if not db.known_policy or not local_password_stack():
            return "protected"
        # useradd exclusively creates a locked account; a race never becomes an update.
        if run_guest(["useradd", "--create-home", "--user-group", "--groups", "",
                      "--expiredate", "1970-01-02", "--", name]).returncode:
            return "unverified"
        db = LocalAccounts()
        if name not in db.users or not db.manageable(name) or db.shadow[name][7] != "1":
            return "unverified"
        identity = str(int(db.users[name][2]))
    else:
        status = observed(db, name, identity)
        if status:
            return status

    before = db.shadow[name]
    if action == "disable":
        # Password locking alone leaves SSH-key and other sign-in paths available.
        if run_guest(["usermod", "--expiredate", "1970-01-02", "--lock", "--", name]).returncode:
            return "unverified"
    else:
        if action == "reset" and (shadow_state(before) is None or not local_password_stack()):
            return "protected"
        if run_guest(["chpasswd"], (name + ":" + password + "\n").encode()).returncode:
            return "unverified"
        # chpasswd can clear a password lock. Only reset an already locked user
        # when its independent account expiry prevents login throughout the change.
        if action == "reset" and before[1].startswith(("!", "*")):
            db = LocalAccounts()
            if observed(db, name, identity) or shadow_state(db.shadow[name]) is not False:
                return "unverified"
            if run_guest(["usermod", "--lock", "--", name]).returncode:
                return "unverified"

    after = LocalAccounts()
    if observed(after, name, identity):
        return "unverified"
    fields = after.shadow[name]
    if action == "disable":
        return "disabled" if fields[7] == "1" and fields[1].startswith(("!", "*")) else "unverified"
    if action == "create":
        # Keep the new account expired through group and password verification.
        if fields[7] != "1" or fields[1].startswith(("!", "*")) or not password_matches(password, fields[1]):
            return "unverified"
        if run_guest(["usermod", "--expiredate", "", "--", name]).returncode:
            return "unverified"
        after = LocalAccounts()
        if observed(after, name, identity):
            return "unverified"
        fields = after.shadow[name]
    state = shadow_state(fields)
    if action == "reset":
        if fields[7] != before[7] or state != shadow_state(before):
            return "unverified"
        if before[1].startswith(("!", "*")) and not fields[1].startswith(("!", "*")):
            return "unverified"
    if not password_matches(password, fields[1]):
        return "unverified"
    if action == "reset":
        return "password-reset"
    return "created" if state is True else "unverified"


def manage(data):
    if not isinstance(data, dict) or data.get("action") not in ACTIONS:
        return {"status": "unverified"}
    db = LocalAccounts()
    return db.list() if data["action"] == "list" else {"status": change(data, db)}


if __name__ == "__main__":
    try:
        request = json.loads(base64.b64decode(sys.stdin.buffer.read(16385), validate=True))
        result = manage(request)
    except Exception:
        # A command or read-back may have failed after a change. Never echo its input/output.
        result = {"status": "unverified"}
    print(base64.b64encode(json.dumps(result, separators=(",", ":")).encode()).decode("ascii"))
