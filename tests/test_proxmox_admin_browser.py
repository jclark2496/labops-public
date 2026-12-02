import unittest

from playwright.sync_api import sync_playwright

import test_setup_connect_browser as base

SHOTS = base.SHOTS

ROOT_PASSWORD = 'Synthetic-Proxmox-Root-77'  # gitleaks:allow (synthetic test fixture)


class ProxmoxAdminBrowserTests(base.SetupConnectBrowserTests):
    """First run without a terminal: sign in to Proxmox once and LabOps makes its own token.

    Later, when Proxmox refuses something, the same sign-in adds what the token is missing.
    """

    # The parent's own journeys run in its module; only its fixtures are reused here.
    locals().update({name: None for name in dir(base.SetupConnectBrowserTests) if name.startswith('test_')})

    def test_sign_in_once_then_fix_permissions_from_management(self):
        access = self.fake.server.state['access']
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            page = browser.new_page(viewport={'width': 1440, 'height': 900})
            self.create_administrator(page)
            self.assertFalse(page.locator('#tokenScript').is_visible())
            page.locator('#proxmoxAdminBtn').click()
            dialog = page.locator('#proxmoxAdminDialog')
            dialog.wait_for()
            self.assertIn('create the user labops@pve', dialog.inner_text())
            self.assertEqual(page.locator('#proxmoxAdminUser').input_value(), 'root@pam')
            page.locator('#proxmoxAdminAddress').fill(f'127.0.0.1:{self.fake.server.server_port}')
            page.locator('#proxmoxAdminPassword').fill(ROOT_PASSWORD)
            page.screenshot(path=str(SHOTS / '35-set-up-proxmox-for-me.png'))
            page.locator('#proxmoxAdminSubmit').click()

            # A new Proxmox signs its own certificate. The sign-in waits until it is confirmed.
            confirm = page.locator('[data-admin-certificate]')
            confirm.wait_for()
            self.assertIn(self.fingerprint, dialog.inner_text())
            self.assertIn('has not been sent yet', dialog.inner_text())
            self.assertEqual([r for r in self.fake.server.state['requests'] if r['path'] == '/access/ticket'], [])
            confirm.click()
            dialog.wait_for(state='hidden')
            self.assertEqual(page.locator('#proxmoxAdminPassword').input_value(), '')
            self.assertIn('labops', access['tokens']['labops@pve'])

            # The ordinary flow continues with the token LabOps made.
            page.locator('[data-result="ready"]').wait_for()
            self.assertEqual(page.locator('#proxmoxTokenId').input_value(), 'labops@pve!labops')
            page.locator('#scopeSubmit').click()
            page.locator('#managementPrompt').wait_for()
            self.assertEqual(page.locator('#modeBadge + #mutationLabel').inner_text(), 'Read-only')

            # The role LabOps made covers everything, so management shows nothing missing.
            page.locator('#managementPrompt [data-open-management]').click()
            page.locator('#managementForm').wait_for()
            self.assertEqual(page.locator('[data-privilege="guestAgent"]').get_attribute('data-allowed'), 'true')
            self.assertEqual(page.locator('[data-fix-permissions]').count(), 0)

            # The sign-in was kept (the box is ticked unless you clear it), so when a privilege goes
            # missing later, fixing it is one click with nothing to type.
            access['roles']['LabOps'].remove('VM.Monitor')
            page.reload()
            page.locator('#managementPrompt [data-open-management]').click()
            page.locator('#managementForm').wait_for()
            self.assertEqual(page.locator('[data-privilege="guestAgent"]').get_attribute('data-allowed'), 'false')
            self.assertIn('VM.Monitor', page.locator('#sheet .script').text_content())
            page.locator('#fixPermissions [data-fix-permissions]').click()
            page.wait_for_function("document.querySelector('[data-privilege=guestAgent]')?.dataset.allowed === 'true'")
            self.assertFalse(dialog.is_visible())
            self.assertIn('VM.Monitor', access['roles']['LabOps'])
            page.locator('#sheet [data-close-sheet]').first.click()

            # System says the sign-in is kept and lets you make LabOps forget it.
            page.locator('.rail [data-view="system"]').click()
            self.assertIn('keeps the Proxmox sign-in for root@pam', page.locator('#adminSetupText').inner_text())
            # A finished connection is a summary; the form to change it is folded away until asked for.
            self.assertIn('Connected to 127.0.0.1', page.locator('#adminSetupTitle').inner_text())
            self.assertIn('labops@pve!labops', page.locator('#connectionFacts').inner_text())
            self.assertFalse(page.locator('#proxmoxConnectionForm').is_visible())
            self.assertNotIn('btn-primary', page.locator('#proxmoxAdminBtn').get_attribute('class'))
            page.locator('#changeConnectionBtn').click()
            self.assertTrue(page.locator('#saveConnectionBtn').is_visible())
            page.locator('#changeConnectionBtn').click()
            self.assertFalse(page.locator('#saveConnectionBtn').is_visible())
            # Features that are on are one line; nothing shows a raw internal name.
            self.assertRegex(page.locator('#capabilities [data-capabilities-on]').inner_text(), r'features? (are|this server offers is) on')
            self.assertNotIn('guestSetup', page.locator('#capabilities').text_content())
            page.locator('#adminSetupCard').scroll_into_view_if_needed()
            page.screenshot(path=str(SHOTS / '37-proxmox-sign-in-kept.png'))
            page.locator('#proxmoxAdminForget').click()
            page.wait_for_function("!document.querySelector('#adminSetupText').textContent.includes('keeps the Proxmox sign-in')")
            self.assertFalse(page.locator('#proxmoxAdminForget').is_visible())

            # Without a kept sign-in, the same button asks for it.
            access['roles']['LabOps'].remove('VM.Monitor')
            page.locator('#proxmoxAdminBtn').click()
            dialog.wait_for()
            self.assertFalse(page.locator('#proxmoxAdminAddress').is_visible())
            self.assertIn('labops@pve!labops', dialog.inner_text())
            self.assertIn('management stays as it is', dialog.inner_text())
            page.locator('#proxmoxAdminPassword').fill('wrong-password')
            page.locator('#proxmoxAdminSubmit').click()
            page.wait_for_function("document.querySelector('#proxmoxAdminError').textContent.includes('didn’t accept')")
            # A refusal is shown as a boxed alert, the button is usable again, and the password is selected for retyping.
            self.assertNotEqual(page.locator('#proxmoxAdminError').evaluate('e => getComputedStyle(e).borderTopWidth'), '0px')
            page.wait_for_function("!document.querySelector('#proxmoxAdminSubmit').disabled && !document.querySelector('#proxmoxAdminSubmit').textContent.includes('Signing in')")
            self.assertEqual(page.evaluate("(() => { const i = document.querySelector('#proxmoxAdminPassword'); return document.activeElement === i && i.selectionEnd - i.selectionStart === i.value.length; })()"), True)
            page.locator('#proxmoxAdminPassword').fill(ROOT_PASSWORD)
            page.locator('#proxmoxAdminKeep').uncheck()
            page.screenshot(path=str(SHOTS / '36-fix-proxmox-permissions.png'))
            page.locator('#proxmoxAdminSubmit').click()
            dialog.wait_for(state='hidden')
            page.wait_for_function("document.querySelector('#notice')?.textContent.includes('permissions updated')")
            self.assertIn('VM.Monitor', access['roles']['LabOps'])
            self.assertFalse(page.locator('#proxmoxAdminForget').is_visible())
            self.assertEqual(page.locator('#modeBadge + #mutationLabel').inner_text(), 'Read-only')

            storage = page.evaluate('JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)])')
            self.assertNotIn(ROOT_PASSWORD, storage)
            self.assertNotIn(ROOT_PASSWORD, page.content())
            browser.close()

    def tearDown(self):
        super().tearDown()
        self.assertNotIn(ROOT_PASSWORD, self.api.captured_output)


if __name__ == '__main__':
    unittest.main()
