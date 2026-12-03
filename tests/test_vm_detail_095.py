"""0.9.x VM Overview: compact Address and Access rows, with details in a tip or popover."""
import json
import unittest
from datetime import datetime, timezone, timedelta

from playwright.sync_api import sync_playwright

from tests.shots import shots
from tests.test_library_media import MediaBrowserTests

IPS = [
    "192.0.2.44",
    "2001:db8:1::15",
    "2001:db8:1:0:a42b:3ec5:5313:b8a3",
    "2001:db8:1:0:6974:d0ac:cd79:8667",
    "2001:db8:1:0:6de7:ea12:2014:6fb9",
    "2001:db8:1:0:80d7:f130:5b0d:225c",
    "2001:db8:1:0:8d37:9dc2:f296:f06a",
    "2001:db8:1:0:dc3b:3faa:5764:cb2a",
]
ISSUED_AT = "2026-11-30T20:37:13Z"
LAST_SEEN = (datetime.now(timezone.utc) - timedelta(minutes=7)).strftime("%Y-%m-%dT%H:%M:%SZ")


def install_routes(page):
    def inventory(route):
        if route.request.method != "GET":
            return route.continue_()
        response = route.fetch()
        data = json.loads(response.text())
        for vm in data.get("vms") or []:
            if vm.get("vmid") == 201:
                vm["ipAddresses"] = list(IPS)
                vm["ipDiscovery"] = "available"
        route.fulfill(status=200, content_type="application/json", body=json.dumps(data))

    def consoles(route):
        if route.request.method != "GET":
            return route.continue_()
        route.fulfill(status=200, content_type="application/json", body=json.dumps({
            "broker": True,
            "serverFile": False,
            "fileUnavailable": False,
            "targets": {
                "201": {
                    "state": "saved",
                    "source": "browser",
                    "protocol": "rdp",
                    "hostname": "192.0.2.44",
                    "port": 3389,
                    "signIn": "own",
                    "acceptSelfSignedCertificate": True,
                    "lastIssuedAt": ISSUED_AT,
                    "reason": None,
                    "targetRevision": "rev",
                    "reviewRevision": "rev",
                }
            },
        }))

    def sophos(route):
        if route.request.method != "GET":
            return route.continue_()
        route.fulfill(status=200, content_type="application/json", body=json.dumps({
            "connected": True, "configured": True, "tenant": {"id": "tenant-1", "name": "Lab tenant"},
        }))

    def protection(route):
        if route.request.method != "GET":
            return route.continue_()
        route.fulfill(status=200, content_type="application/json", body=json.dumps({
            "connected": True,
            "instances": {
                "201": {
                    "state": "enrolled",
                    "endpoint": {
                        "health": "good",
                        "isolated": False,
                        "online": True,
                        "connectivity": {"state": "online", "lastSeenAt": LAST_SEEN},
                        "lastSeenAt": LAST_SEEN,
                    },
                }
            },
        }))

    def installers(route):
        if route.request.method != "GET":
            return route.continue_()
        route.fulfill(status=200, content_type="application/json", body=json.dumps({
            "connected": True, "tenantId": "tenant-1", "status": "ready", "installers": [],
        }))

    page.route("**/api/inventory", inventory)
    page.route("**/api/console-targets", consoles)
    page.route("**/api/sophos/protection**", protection)
    page.route("**/api/sophos/installers**", installers)
    page.route("**/api/sophos", sophos)


class VmDetailTidyTests(MediaBrowserTests):
    def test_add_media_from_the_catalog_and_a_url_in_preview(self):
        pass

    def open_overview(self, playwright, theme="light"):
        browser = playwright.chromium.launch(headless=True)
        context = browser.new_context(viewport={"width": 1440, "height": 1000}, color_scheme=theme)
        context.grant_permissions(["clipboard-read", "clipboard-write"])
        page = context.new_page()
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        install_routes(page)
        page.goto(self.origin)
        page.locator("#username").fill(self.username)
        page.locator("#password").fill(self.password)
        page.locator("#loginButton").click()
        page.locator(".nav-link[data-view='lab']").wait_for()
        page.goto(self.origin + "/#/lab/vm/201/overview")
        page.locator(".detail-block").first.wait_for()
        page.wait_for_function("document.querySelector('.address-line, .address-note, #extraAddresses, .network-address')")
        return browser, page, errors

    def test_address_and_access_rows_are_compact_and_tips_are_keyboard_accessible(self):
        folder = shots("095")
        with sync_playwright() as playwright:
            browser, page, errors = self.open_overview(playwright)
            address = page.locator("#sheet dt:text-is('Address') + dd")
            access = page.locator("#sheet dt:text-is('Remote console') + dd")
            protection = page.locator("#sheet dt:text-is('Protection') + dd")
            address.wait_for()

            self.assertIn("192.0.2.44", address.inner_text())
            self.assertNotIn("Reported by QEMU guest agent", address.inner_text())
            self.assertNotIn("reachability not tested", address.inner_text())
            for extra in IPS[1:]:
                self.assertNotIn(extra, address.inner_text())
            chip = address.locator("summary")
            self.assertEqual(chip.inner_text().strip(), "+7")

            page.screenshot(path=str(folder / "095-after-addresses.png"))

            chip.focus()
            page.keyboard.press("Enter")
            pop = address.locator(".address-popover")
            pop.wait_for()
            self.assertTrue(page.locator("details.address-more").evaluate("el => el.open"))
            listed = [el.inner_text() for el in pop.locator(".network-address").all()]
            self.assertEqual(listed, IPS[1:])
            page.screenshot(path=str(folder / "095-after-addresses-open.png"))
            pop.locator("[data-copy-text]").first.click()
            page.locator("#notice").wait_for()
            self.assertIn("Copied", page.locator("#notice").inner_text())
            page.keyboard.press("Escape")
            page.wait_for_function("!document.querySelector('details.address-more')?.open")
            self.assertTrue(chip.evaluate("el => el === document.activeElement"))
            self.assertTrue(page.locator("#sheet .detail-block").first.is_visible())

            text = access.inner_text()
            self.assertIn("RDP · 192.0.2.44:3389", text)
            self.assertNotIn("with its own sign-in", text)
            self.assertNotIn("certificate not checked", text)
            self.assertNotIn("Temporary desktop access issued", text)
            self.assertEqual(access.locator("[data-console-setup='201']").inner_text().strip(), "Change")
            self.assertEqual(access.locator("[data-console-remove='201']").inner_text().strip(), "Remove")
            tip = access.locator("[data-tip-id='console-access-201']")
            detail = tip.get_attribute("data-tip")
            self.assertIn("Uses its own sign-in", detail)
            self.assertIn("Certificate is not checked", detail)
            self.assertIn("Temporary desktop access issued", detail)
            self.assertIn("Windows connection unconfirmed", detail)

            tip.focus()
            page.wait_for_function("document.querySelector('#labops-tip') && !document.querySelector('#labops-tip').hidden")
            self.assertIn("Certificate is not checked", page.locator("#labops-tip").inner_text())
            page.screenshot(path=str(folder / "095-after-access-tip.png"))
            page.keyboard.press("Escape")
            page.wait_for_function("document.querySelector('#labops-tip')?.hidden !== false")
            self.assertTrue(page.locator("#sheet .detail-block").first.is_visible())

            prot = protection.inner_text()
            self.assertIn("Online · Healthy", prot)
            self.assertNotIn("Healthy at last check-in", prot)
            self.assertIn("Open", prot)
            ptip = protection.locator("[data-tip-id='protection-access-201']")
            self.assertIn("Last seen", ptip.get_attribute("data-tip"))
            ptip.focus()
            page.wait_for_function("document.querySelector('#labops-tip') && !document.querySelector('#labops-tip').hidden")
            page.screenshot(path=str(folder / "095-after-protection-tip.png"))
            page.keyboard.press("Escape")

            page.mouse.click(20, 20)
            page.wait_for_timeout(200)
            page.screenshot(path=str(folder / "095-after-overview-light.png"))
            browser.close()
            self.assertEqual(errors, [])

            browser, page, errors = self.open_overview(playwright, theme="dark")
            page.wait_for_timeout(300)
            page.screenshot(path=str(folder / "095-after-overview-dark.png"))
            page.locator("#sheet dt:text-is('Remote console') + dd [data-tip-id='console-access-201']").focus()
            page.wait_for_function("document.querySelector('#labops-tip') && !document.querySelector('#labops-tip').hidden")
            page.screenshot(path=str(folder / "095-after-access-tip-dark.png"))
            page.locator("#sheet dt:text-is('Address') + dd summary").click()
            page.locator(".address-popover").wait_for()
            page.screenshot(path=str(folder / "095-after-addresses-open-dark.png"))
            browser.close()
            self.assertEqual(errors, [])
