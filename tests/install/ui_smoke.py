#!/usr/bin/env python3
"""Browser smoke test for an installed LabOps with nothing connected (no Proxmox, no Sophos).

  ui_smoke.py --url URL --user owner --password-file pw [--ca root-ca.crt] [--shots DIR]

Signs in, opens every top-level page, and fails on uncaught page errors or a page that does not render.
"""
import argparse
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

PAGES = ["lab", "library", "simulations", "activity", "system"]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", required=True)
    parser.add_argument("--user", required=True)
    parser.add_argument("--password-file", required=True)
    parser.add_argument("--ignore-https-errors", action="store_true")
    parser.add_argument("--shots")
    args = parser.parse_args()
    password = Path(args.password_file).read_text().rstrip("\r\n")
    shots = Path(args.shots) if args.shots else None
    if shots:
        shots.mkdir(parents=True, exist_ok=True)
    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": 1440, "height": 900}, ignore_https_errors=args.ignore_https_errors)
        page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
        page.goto(args.url, wait_until="load")
        page.fill("#username", args.user)
        page.fill("#password", password)
        page.click("#loginButton")
        page.wait_for_selector('.nav-link[data-view="lab"]', state="visible", timeout=20000)
        page.wait_for_timeout(1500)
        for view in PAGES:
            page.click(f'.nav-link[data-view="{view}"]')
            page.wait_for_timeout(1200)
            body = page.inner_text("main") if page.locator("main").count() else page.inner_text("body")
            if len(body.strip()) < 20:
                errors.append(f"{view}: page rendered almost nothing")
            if shots:
                page.screenshot(path=str(shots / f"{view}.png"), full_page=True)
            print(f"ok  {view} page renders ({len(body.strip())} chars)")
            if view == "simulations":
                # Nothing is connected, yet the Detect pack catalog must still be browsable.
                try:
                    page.wait_for_selector("#simDpCard .dp-card-item, #simDpCard [data-cat]", timeout=15000)
                    print("ok  simulations catalog is browsable with nothing connected")
                except Exception:
                    errors.append("simulations: the Detect pack catalog did not render with nothing connected")
        browser.close()
    if errors:
        print("FAIL:\n  " + "\n  ".join(errors))
        sys.exit(1)
    print("UI SMOKE PASS")


if __name__ == "__main__":
    main()
