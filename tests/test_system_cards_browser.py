"""System page: the Software updates card is compact and honest, and the Proxmox connection
card says plainly which permissions are missing, with the fix right there."""
import json
import os
from pathlib import Path
import tempfile

from playwright.sync_api import sync_playwright

import test_setup_connect_browser as base
from shots import shots

ROOT_PASSWORD = 'Synthetic-Proxmox-Root-77'  # gitleaks:allow (synthetic test fixture)
VERSION = (Path(__file__).resolve().parents[1] / 'VERSION').read_text().strip()


class SystemCardsBrowserTests(base.SetupConnectBrowserTests):
    locals().update({name: None for name in dir(base.SetupConnectBrowserTests) if name.startswith('test_')})

    def setUp(self):
        self.updates = tempfile.TemporaryDirectory(prefix='labops-updates-')
        # A check saved while an older version ran; that release is the one running now.
        Path(self.updates.name, 'update-settings.json').write_text(json.dumps({
            'channel': 'stable', 'autoCheck': True, 'lastCheckedAt': '2026-12-03T12:00:00.000Z',
            'lastResult': {'checkedAt': '2026-12-03T12:00:00.000Z', 'reachable': True, 'channel': 'stable', 'current': '0.0.1',
                           'updateAvailable': True, 'latest': {'version': VERSION, 'tag': f'v{VERSION}', 'prerelease': False,
                           'url': f'https://github.com/jclark2496/labops-public/releases/tag/v{VERSION}',
                           'notes': '## What\'s Changed\n* Library media by @someone in #12\n\n**Full Changelog**: v0.7.1...v0.8.0'}}}))
        self.previous_update_dir = os.environ.get('LABOPS_UPDATE_DIR')
        os.environ['LABOPS_UPDATE_DIR'] = self.updates.name
        super().setUp()

    def tearDown(self):
        super().tearDown()
        if self.previous_update_dir is None:
            os.environ.pop('LABOPS_UPDATE_DIR', None)
        else:
            os.environ['LABOPS_UPDATE_DIR'] = self.previous_update_dir
        self.updates.cleanup()

    def test_updates_card_and_permission_status(self):
        folder = shots()
        access = self.fake.server.state['access']
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            page = browser.new_page(viewport={'width': 1440, 'height': 900})
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))
            self.create_administrator(page)
            page.locator('#proxmoxAdminBtn').click()
            page.locator('#proxmoxAdminDialog').wait_for()
            page.locator('#proxmoxAdminAddress').fill(f'127.0.0.1:{self.fake.server.server_port}')
            page.locator('#proxmoxAdminPassword').fill(ROOT_PASSWORD)
            page.locator('#proxmoxAdminSubmit').click()
            page.locator('[data-admin-certificate]').click()
            page.locator('#proxmoxAdminDialog').wait_for(state='hidden')
            page.locator('[data-result="ready"]').wait_for()
            page.locator('#scopeSubmit').click()
            # Setup moves on to the optional Sophos step; skip it.
            page.locator('#skipSophosBtn').click()
            page.wait_for_function("!document.body.classList.contains('setup-connect')")

            # Software updates: the installed release is not offered as an update.
            page.locator('.rail [data-view="system"]').click()
            card = page.locator('#updatesCard')
            card.locator('#updatesPill:not([hidden])').wait_for()
            self.assertEqual(card.locator('#updatesPill').inner_text(), 'Up to date')
            self.assertNotIn('available', card.inner_text())
            self.assertNotIn('Full Changelog', card.inner_text())
            self.assertEqual(card.locator('[data-update="upgrade"], [data-update="rollback"]').count(), 0)
            # No command line anywhere: without a heartbeat the card just says the updater is starting.
            self.assertNotIn('install.py', page.locator('#system').inner_text())
            self.assertIn('updater is starting', card.inner_text())
            # Panels and cards never draw a focus outline, even after a click inside them.
            card.locator('#updateChannel').click()
            page.keyboard.press('Escape')
            self.assertEqual(page.locator('#system-overview').evaluate('e => getComputedStyle(e).outlineStyle'), 'none')
            self.assertIsNone(page.locator('#system-overview').get_attribute('tabindex'))
            # What's new: the running version's curated highlights, rendered as headings and bullets.
            card.locator('[data-whats-new]').click()
            dialog = page.locator('#whatsNewDialog')
            dialog.locator('#whatsNewBody li').first.wait_for()
            self.assertIn(VERSION, dialog.locator('#whatsNewTitle').inner_text())
            self.assertGreater(dialog.locator('#whatsNewBody h3, #whatsNewBody h4').count(), 0)
            self.assertNotIn('@', dialog.locator('#whatsNewBody').inner_text())
            dialog.screenshot(path=str(folder / 'system-whats-new.png'))
            dialog.locator('button', has_text='Done').click()
            dialog.wait_for(state='hidden')
            # The drop-down draws its own chevron with room to the right of the text.
            channel = card.locator('#updateChannel')
            self.assertEqual(channel.evaluate('e => getComputedStyle(e).appearance'), 'none')
            self.assertGreaterEqual(float(channel.evaluate('e => getComputedStyle(e).paddingRight').rstrip('px')), 32)
            card.screenshot(path=str(folder / 'system-updates-after.png'))

            # Proxmox: the role lacks the two media privileges, so the card says so and offers the fix.
            for name in ('Datastore.AllocateTemplate', 'Sys.AccessNetwork'):
                access['roles']['LabOps'].remove(name)
            page.reload()
            page.locator('.rail [data-view="system"]').click()
            page.locator('[data-system-tab="proxmox"]').click()
            facts = page.locator('#connectionFacts')
            page.wait_for_function("document.querySelector('#connectionFacts')?.textContent.includes('Missing 2 permissions')")
            self.assertIn('Datastore.AllocateTemplate', facts.inner_text())
            self.assertIn('Sys.AccessNetwork', facts.inner_text())
            self.assertFalse(page.locator('#permissionsSection').evaluate('e => e.open'))
            page.locator('#adminSetupCard').screenshot(path=str(folder / 'system-proxmox-permissions-after.png'))
            facts.locator('[data-fix-permissions]').click()
            page.locator('#proxmoxAdminDialog').wait_for()
            if page.locator('#proxmoxAdminPassword').is_visible():
                page.locator('#proxmoxAdminPassword').fill(ROOT_PASSWORD)
            page.locator('#proxmoxAdminSubmit').click()
            page.locator('#proxmoxAdminDialog').wait_for(state='hidden')
            page.wait_for_function("document.querySelector('#connectionFacts')?.textContent.includes('All permissions OK')", timeout=15000)
            self.assertIn('Datastore.AllocateTemplate', access['roles']['LabOps'])
            self.assertEqual(facts.locator('[data-fix-permissions]').count(), 0)
            page.locator('#adminSetupCard').screenshot(path=str(folder / 'system-proxmox-permissions-fixed.png'))
            self.assertEqual(errors, [])
            browser.close()


if __name__ == '__main__':
    import unittest
    unittest.main()
