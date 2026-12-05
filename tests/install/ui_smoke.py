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
        page = browser.new_page(viewport={"width": 1440, "height": 900}, ignore_https_errors=args.ignore_https_errors, bypass_csp=True)
        page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
        page.goto(args.url, wait_until="load")
        # The sign-in page offers "Remember this device" and a passkey button (enabled only on a stable HTTPS name).
        page.wait_for_selector("#rememberMe", state="attached", timeout=15000)
        if page.locator("#passkeyButton").count() != 1:
            errors.append("login: the passkey button is missing")
        elif page.locator("#passkeyButton").is_disabled() and not page.locator("#passkeyLoginHelp").count():
            errors.append("login: the passkey button is disabled without an explanation")
        else:
            print("ok  login offers Remember this device and a passkey button")
        page.fill("#username", args.user)
        page.fill("#password", password)
        page.click("#loginButton")
        # First sign-in to an unconnected install opens the setup steps; every one can be skipped.
        # Wait until the app has decided whether to show the setup steps.
        page.wait_for_function("document.body.classList.contains('setup-connect') || "
                               "(typeof state !== 'undefined' && (state.onboardingPrefs !== undefined || state.config?.mode === 'demo'))", timeout=30000)
        if page.evaluate("document.body.classList.contains('setup-connect')"):
            skip = page.locator("#skipConnectBtn")
            if skip.inner_text().strip() != "Skip and add later":
                errors.append("setup: the Proxmox step has no 'Skip and add later'")
            if shots:
                page.screenshot(path=str(shots / "setup-proxmox.png"), full_page=True)
            skip.click()
            page.wait_for_function("document.body.classList.contains('setup-sophos')", timeout=10000)
            if shots:
                page.screenshot(path=str(shots / "setup-sophos.png"), full_page=True)
            page.click("#skipSophosBtn")
            print("ok  setup steps skipped (Proxmox, Sophos Fusion)")
        page.wait_for_selector('.nav-link[data-view="lab"]', state="visible", timeout=20000)
        page.wait_for_timeout(1500)
        if page.locator("#gettingStarted").is_visible():
            print("ok  getting-started checklist is shown")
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
                # Nothing is connected, yet Demo data (the landing page) must still render and the product view
                # must still be browsable under Customize.
                try:
                    page.wait_for_selector("#simHomeHero", timeout=15000)
                    page.wait_for_selector("#simHomeCov .hm-cov", timeout=15000)
                    print("ok  simulations opens on Demo data with nothing connected")
                except Exception:
                    errors.append("simulations: Demo data did not render with nothing connected")
                else:
                    try:
                        page.locator('#simDpRail a[href="#/simulations/live"]').click()
                        page.wait_for_selector(".hm-banner", timeout=8000)
                        print("ok  Live attacks renders with nothing connected")
                        page.locator('#simDpRail a[href="#/simulations/customize"]').click()
                        page.wait_for_selector('#simDpRail a[href="#/simulations/endpoint"]', timeout=8000)
                        print("ok  simulations product view is browsable under Customize")
                        # Endpoint is the first product under Customize.
                        page.locator('#simDpRail a[href="#/simulations/endpoint"]').click()
                        page.wait_for_function(
                            "location.hash.indexOf('/simulations/endpoint') !== -1 && "
                            "!!document.querySelector('#simDpMain h2') && "
                            "/Endpoint/.test(document.querySelector('#simDpMain h2').textContent)",
                            timeout=8000,
                        )
                        title = page.locator("#simDpMain h2").first.inner_text()
                        if "Endpoint" not in title:
                            raise RuntimeError("product page title was: " + title)
                        print("ok  a product page opens from the rail")
                    except Exception as error:
                        errors.append(f"simulations: Live attacks or the Customize product view did not open ({error})")
        browser.close()
    if errors:
        print("FAIL:\n  " + "\n  ".join(errors))
        sys.exit(1)
    print("UI SMOKE PASS")


if __name__ == "__main__":
    main()
