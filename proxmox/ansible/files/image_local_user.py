"""Create one standard local account on a Linux image. Input arrives on stdin."""
import base64
import grp
import json
import os
import pwd
import subprocess
import sys


def create_local_user(name, password):
    try:
        pwd.getpwnam(name)
    except KeyError:
        pass
    else:
        return "exists"

    # useradd creates the name exclusively. A collision fails before any password change.
    subprocess.run(["useradd", "--create-home", "--user-group", "--groups", "", "--", name], check=True)
    user = pwd.getpwnam(name)
    if (user.pw_uid == 0 or grp.getgrgid(user.pw_gid).gr_name != name
            or set(os.getgrouplist(name, user.pw_gid)) != {user.pw_gid}):
        raise RuntimeError("Check group membership in the image")
    subprocess.run(["chpasswd"], input=(name + ":" + password + "\n").encode(), check=True)
    status = subprocess.check_output(["passwd", "-S", name], text=True).split()
    if status[:1] != [name] or status[1:2] not in (["P"], ["PS"]) or pwd.getpwnam(name).pw_uid != user.pw_uid:
        raise RuntimeError("Check account status in the image")
    return "created"


if __name__ == "__main__":
    account = json.loads(base64.b64decode(sys.stdin.buffer.read(), validate=True))
    print(create_local_user(account["username"], account["password"]))
