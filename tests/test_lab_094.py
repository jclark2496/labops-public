"""HER-31: Lab overview delete, edge accents, attack tools, Simulations search."""
import os
import re
import unittest

from playwright.sync_api import sync_playwright

from tests.test_library_media import MediaBrowserTests, ROOT


class Lab094Tests(MediaBrowserTests):
    def setUp(self):
        os.environ["LABOPS_PREVIEW_SYNTHETIC"] = "true"
        self.addCleanup(os.environ.pop, "LABOPS_PREVIEW_SYNTHETIC", None)
        super().setUp()

    def login(self, playwright, theme="dark"):
        browser = playwright.chromium.launch(headless=True)
        page = browser.new_page(viewport={"width": 1440, "height": 1000}, color_scheme=theme)
        self.errors = []
        page.on("pageerror", lambda error: self.errors.append(str(error)))
        page.goto(self.origin)
        page.locator("#username").fill(self.username)
        page.locator("#password").fill(self.password)
        page.locator("#loginButton").click()
        page.locator("#loginButton").wait_for(state="hidden")
        page.locator('.nav-link[data-view="library"]').wait_for(state="visible")
        page.keyboard.press("Escape")
        return browser, page

    def test_lab_overview_has_no_bulk_delete_and_machine_pages_have_a_danger_zone(self):
        with sync_playwright() as playwright:
            browser, page = self.login(playwright)
            page.goto(self.origin + "/#/lab")
            page.locator("#labToolbar").wait_for()
            page.wait_for_timeout(800)
            self.assertEqual(page.locator("#selectModeBtn").count(), 0)
            self.assertEqual(page.locator("#bulkBar").count(), 0)
            self.assertNotIn("Select for deletion", page.locator("#lab").inner_text())
            for tab in ("overview", "guest"):
                page.goto(self.origin + f"/#/lab/vm/202/{tab}")
                zone = page.locator("#sheet .danger-zone")
                zone.wait_for()
                self.assertEqual(zone.locator("h3").inner_text().strip(), "Danger zone")
                delete = zone.locator('[data-delete="202"]')
                self.assertEqual(delete.count(), 1, tab)
                self.assertTrue(delete.is_enabled(), tab)
                delete.click()
                page.locator("#actionDialog").wait_for(state="visible")
                self.assertEqual(page.locator("#confirmPhrase").inner_text().strip(), "delete")
                self.assertTrue(page.locator("#confirmation").is_visible())
                page.keyboard.press("Escape")
                page.locator("#actionDialog").wait_for(state="hidden")
            self.assertEqual(self.errors, [], self.errors)
            browser.close()

    def test_attack_tools_are_caldera_and_atomic_not_vulnerable_targets(self):
        with sync_playwright() as playwright:
            browser, page = self.login(playwright)
            page.goto(self.origin + "/#/lab")
            page.locator("#attack-tool-caldera").wait_for()
            text = page.locator("#labApps").inner_text()
            self.assertIn("MITRE Caldera", text)
            self.assertIn("Atomic Red Team", text)
            self.assertNotIn("DVWA", text)
            self.assertNotIn("Juice Shop", text)
            hrefs = page.locator("#labApps a[href]").evaluate_all("els => els.map(e => e.getAttribute('href'))")
            self.assertIn("https://github.com/mitre/caldera/releases/latest", hrefs)
            self.assertIn("https://github.com/redcanaryco/atomic-red-team", hrefs)
            self.assertIn("https://www.powershellgallery.com/packages/Invoke-AtomicRedTeam", hrefs)
            # Nothing is registered with the provider in the preview, so no targets section.
            self.assertTrue(page.locator("#labTargets").is_hidden())
            self.assertEqual(page.locator("#target-card-dvwa").count(), 0)
            self.assertEqual(self.errors, [], self.errors)
            browser.close()

    def test_active_nav_and_tabs_use_a_fill_not_an_edge_bar(self):
        css = (ROOT / "nginx/html/shared.css").read_text() + (ROOT / "nginx/html/initech-workday.css").read_text()
        self.assertNotRegex(css, r"box-shadow:\s*inset\s+(\.?\d+(\.\d+)?(px|rem))\s+0")
        self.assertNotRegex(css, r"border-left:\s*(\.?\d+(\.\d+)?(px|rem))\s+solid\s+var\(--(cobalt|cyan|warn)")
        self.assertNotRegex(css, r"border-top:\s*3px\s+solid\s+var\(--cobalt\)")
        with sync_playwright() as playwright:
            for theme in ("dark", "light"):
                browser, page = self.login(playwright, theme)
                for path in ("/#/lab", "/#/library/templates", "/#/simulations"):
                    page.goto(self.origin + path)
                    page.wait_for_timeout(900)
                    shadows = page.evaluate("""() => [...document.querySelectorAll('.nav-link.active, .tab.active, .lib-cat[aria-selected="true"]')]
                        .map(el => getComputedStyle(el).boxShadow)""")
                    for shadow in shadows:
                        self.assertNotIn("inset", shadow, f"{theme} {path}: {shadow}")
                browser.close()

    def test_simulations_search_is_compact_and_inline_with_chips(self):
        with sync_playwright() as playwright:
            browser, page = self.login(playwright)
            page.goto(self.origin + "/#/simulations")
            search = page.locator(".dp-bar > .dp-search")
            search.wait_for()
            box = search.bounding_box()
            chip = page.locator(".dp-bar .dp-chip").first.bounding_box()
            self.assertLessEqual(box["height"], 40, box)
            self.assertGreaterEqual(box["height"], 34, box)
            self.assertLessEqual(box["width"], 280, box)
            # Same row and height as the chips.
            self.assertLess(abs(box["height"] - chip["height"]), 2, (box, chip))
            self.assertLess(abs((box["y"] + box["height"] / 2) - (chip["y"] + chip["height"] / 2)), 6)
            self.assertGreater(chip["x"], box["x"] + box["width"] - 1)
            browser.close()


if __name__ == "__main__":
    unittest.main()
