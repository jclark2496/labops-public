#!/usr/bin/env python3
"""Run the Python test suite with the quarantine list in tests/QUARANTINE.txt applied.

Quarantined tests are skipped with a visible reason and counted in the summary. A quarantined test that
no longer exists fails the run, so the list stays honest. Pass --include-quarantined to run everything.
"""
import os
import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
REASON = "quarantined: stale against current behaviour (tests/QUARANTINE.txt)"


def quarantined():
    rows = []
    for line in (HERE / "QUARANTINE.txt").read_text().splitlines():
        line = line.split("#", 1)[0].strip()
        if line:
            rows.append(line)
    return rows


def tests_in(suite):
    for item in suite:
        if isinstance(item, unittest.TestSuite):
            yield from tests_in(item)
        else:
            yield item


def main():
    include = "--include-quarantined" in sys.argv
    sys.path.insert(0, str(HERE.parent))
    os.chdir(HERE.parent)
    suite = unittest.defaultTestLoader.discover(str(HERE), top_level_dir=str(HERE))
    found = {t.id(): t for t in tests_in(suite)}
    classes = {tid.rsplit(".", 1)[0]: type(t) for tid, t in found.items()}
    unknown, skipped = [], 0
    if not include:
        for entry in quarantined():
            if entry in classes:
                cls = classes[entry]
                cls.__unittest_skip__ = True
                cls.__unittest_skip_why__ = REASON
                skipped += sum(1 for tid in found if tid.rsplit(".", 1)[0] == entry)
            elif entry in found:
                test = found[entry]
                method = entry.rsplit(".", 1)[1]
                setattr(type(test), method, unittest.skip(REASON)(getattr(type(test), method)))
                skipped += 1
            else:
                unknown.append(entry)
    verbosity = 2 if "-v" in sys.argv else 1
    result = unittest.TextTestRunner(verbosity=verbosity).run(suite)
    print(f"\nQuarantined (skipped): {skipped} tests from {len(quarantined())} entries in tests/QUARANTINE.txt")
    if unknown:
        print("Quarantine entries that match no test (remove them):\n  " + "\n  ".join(unknown))
    sys.exit(0 if result.wasSuccessful() and not unknown else 1)


if __name__ == "__main__":
    main()
