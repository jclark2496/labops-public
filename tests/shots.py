"""Where browser tests save screenshots. Outside the repository unless LABOPS_SCREENSHOT_DIR says otherwise,
so a test run never changes tracked files (set LABOPS_SCREENSHOT_DIR=docs/screenshots to refresh them)."""
import os
import tempfile
from pathlib import Path


def shots(sub=""):
    base = os.environ.get("LABOPS_SCREENSHOT_DIR")
    path = (Path(base) if base else Path(tempfile.gettempdir()) / "labops-test-screenshots") / sub
    path.mkdir(parents=True, exist_ok=True)
    return path
