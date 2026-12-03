#!/usr/bin/env python3
"""Print the curated CHANGELOG.md section for a LabOps version, as GitHub release notes.

  python3 scripts/release-notes.py 0.8.2 [--image ghcr.io/owner/labops]

Exits non-zero when CHANGELOG.md has no section for the version, so a release can't go out
with GitHub's auto-generated commit list instead of user-facing notes.
"""
import argparse
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent


def section(text, version):
    out, on = [], False
    for line in text.splitlines():
        m = re.match(r"^##\s+v?(\S+)\s*$", line)
        if m:
            if on:
                break
            on = m.group(1) == version
            continue
        if on:
            out.append(line)
    return "\n".join(out).strip()


def main():
    p = argparse.ArgumentParser()
    p.add_argument("version")
    p.add_argument("--image", default="")
    p.add_argument("--changelog", default=str(ROOT / "CHANGELOG.md"))
    a = p.parse_args()
    body = section(pathlib.Path(a.changelog).read_text(), a.version.lstrip("v"))
    if not body:
        sys.exit(f"CHANGELOG.md has no '## {a.version}' section; add the release highlights first.")
    print(body)
    if a.image:
        print(f"\n---\nContainer image: `{a.image}:{a.version}` · Detect pack bundle: `detect-pack-{a.version}.tgz`")


if __name__ == "__main__":
    main()
