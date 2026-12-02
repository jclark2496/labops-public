import json
import tempfile
import unittest
from pathlib import Path

from playwright.sync_api import sync_playwright

from test_distribution import FakeGuacamole, FakeProxmox, RealApiProcess, free_port
from test_guest_setup_journey import GUEST_PASSWORD, GUEST_USER, GuestFixture, GuestHandler
from test_setup_connect_browser import PASSWORD, SHOTS, Frontend
from test_sophos_integration import CLIENT_ID, CLIENT_SECRET, VM_MAC, FakeSophos, now


class SophosBrowserTests(unittest.TestCase):
    """Connect Sophos under System, see protection on Lab, and install from an instance."""

    def setUp(self):
        self.fake, self.guac, self.sophos = FakeProxmox(), FakeGuacamole(), FakeSophos()
        self.temp = tempfile.TemporaryDirectory(prefix='labops-sophos-browser-')
        root = Path(self.temp.name)
        GuestHandler.requests = []
        self.guest = GuestFixture(root)
        port = free_port()
        self.origin = f'http://127.0.0.1:{port}'
        self.api = RealApiProcess(self.fake, extra_env={
            'PROXMOX_URL': '', 'PROXMOX_TOKEN_ID': '', 'PROXMOX_TOKEN_SECRET': '', 'PROXMOX_CA_FILE': '',
            'LABOPS_MUTATIONS_ENABLED': 'false', 'LABOPS_WINRM_CA_FILE': '', 'LABOPS_GUEST_CREDENTIAL_KEY_FILE': '',
            'LABOPS_SETTINGS_FILE': str(root / 'settings.env'), 'LABOPS_SETUP_ALLOWED_ORIGINS': self.origin,
            'LABOPS_TEST_ALLOW_LOOPBACK_PVE': 'true',
            'LABOPS_TEST_GUEST_FIXTURE_URL': f'https://127.0.0.1:{self.guest.port}/wsman',
            'LABOPS_TEST_SOPHOS_URL': self.sophos.url, 'LABOPS_TEST_SOPHOS_POLL_MS': '150', 'LABOPS_TEST_SOPHOS_WAIT_MS': '20000',
            'LABOPS_CONSOLE_ENABLED': 'false', 'LABOPS_CONSOLE_CREDENTIALS_FILE': '',
            'GUACAMOLE_INTERNAL_URL': self.guac.url, 'GUACAMOLE_CA_FILE': str(self.guac.ca),
            'GUAC_ADMIN_USER': self.guac.server.state['admin_user'], 'GUAC_ADMIN_PASSWORD': self.guac.server.state['admin_password'],
        }, state_file=root / 'state.json')
        self.frontend = Frontend(port, self.api.port)
        self.secret = self.fake.server.state['token_secret']

    def tearDown(self):
        self.frontend.close()
        self.api.close()
        for secret in (CLIENT_SECRET, GUEST_PASSWORD, 'token-computer'):
            self.assertNotIn(secret, self.api.captured_output)
        for item in (self.guest, self.guac, self.sophos, self.fake):
            item.close()
        self.temp.cleanup()

    def connect_proxmox(self, page):
        page.goto(self.origin)
        page.locator('#setupUsername').fill('setup-owner')
        page.locator('#setupPassword').fill(PASSWORD)
        page.locator('#setupConfirmPassword').fill(PASSWORD)
        page.locator('#setupButton').click()
        page.locator('#continueToLogin').click()
        page.locator('#password').fill(PASSWORD)
        page.locator('#loginButton').click()
        page.wait_for_function("document.body.classList.contains('setup-connect')")
        page.locator('#proxmoxEndpoint').fill(f'127.0.0.1:{self.fake.server.server_port}')
        page.locator('#proxmoxTokenId').fill('tester@pve!labops')
        page.locator('#proxmoxTokenSecret').fill(self.secret)
        page.locator('#saveConnectionBtn').click()
        page.locator('[data-confirm-certificate]').click()
        page.locator('#scopeSubmit').click()
        page.locator('#instance-201').wait_for()

    def put(self, page, path, body):
        return page.evaluate("([path, body]) => api(path, { method: 'PUT', body: JSON.stringify(body) }).then(() => true)", [path, body])

    def test_connect_see_state_and_install_with_enrollment_checked(self):
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            page = browser.new_page(viewport={'width': 1440, 'height': 900})
            self.connect_proxmox(page)
            # Without Sophos connected there is no protection indicator and no Protection tab.
            self.assertEqual(page.locator('[data-protection]').count(), 0)

            page.locator('.nav-link[data-view="system"]').click()
            page.locator('#sophosCard [data-sophos-connect]').click()
            page.locator('#sophosClientId').fill(CLIENT_ID)
            page.locator('#sophosClientSecret').fill('not-the-right-secret-but-long-enough')
            page.locator('#sophosPassword').fill(PASSWORD)
            page.locator('#saveSophosBtn').click()
            page.wait_for_function("document.querySelector('#sophosError').textContent.includes('didn’t accept')")
            self.assertEqual(page.locator('#sophosPassword').input_value(), '')
            page.locator('#sophosClientSecret').fill(CLIENT_SECRET)
            page.locator('#sophosPassword').fill(PASSWORD)
            page.screenshot(path=str(SHOTS / '31-connect-sophos.png'))
            page.locator('#saveSophosBtn').click()
            page.locator('#sophosDialog').wait_for(state='hidden')
            page.locator('[data-sophos-tenant]').wait_for()
            self.assertIn('tenant-lab', page.locator('[data-sophos-tenant]').inner_text())
            self.assertIn('LabOps', page.locator('#sophosCard').inner_text())
            self.assertEqual(page.locator('#sophosClientSecret').input_value(), '')
            self.assertEqual(self.sophos.writes(), [])
            page.locator('#notice').evaluate("element => element.classList.add('hidden')")
            page.locator('#sophosCard').scroll_into_view_if_needed()
            page.screenshot(path=str(SHOTS / '32-sophos-connected.png'))

            page.locator('.nav-link[data-view="lab"]').click()
            page.wait_for_function("document.querySelector('#instance-201 [data-protection]')?.dataset.protection === 'off'")
            self.assertEqual(page.locator('#instance-201 [data-protection]').inner_text(), 'Not in Sophos')

            # The guest is not reachable yet, so Protection points at Guest setup instead of offering a dead button.
            page.locator('#vms [data-open-instance="201"]').first.click()
            page.locator('#sheet [data-sheet-tab="protection"]').first.click()
            page.locator('#sheet [data-protection-state="off"]').wait_for()
            page.locator('#sheet .locked [data-sheet-tab="guest"]').wait_for()
            self.assertEqual(page.locator('[data-sophos-install]').count(), 0)

            self.put(page, '/settings/management', {'enabled': True, 'password': PASSWORD, 'confirmation': 'ENABLE MANAGEMENT'})
            self.put(page, '/guest-credentials/vms/201', {'username': GUEST_USER, 'domain': '', 'password': GUEST_PASSWORD})
            self.put(page, '/vms/201/guest-setup/certificate', {'fingerprint': self.guest.fingerprint})
            page.evaluate('loadAll()')
            page.locator('[data-sophos-install="201"]').wait_for()
            page.locator('#sophosGoldImage').check()
            page.locator('[data-sophos-install="201"]').click()
            self.assertIn('gold image mode', page.locator('#actionBody').inner_text())
            self.assertIn('not the same as the device being enrolled', page.locator('#actionBody').inner_text())
            page.locator('#confirmAction').click()
            page.locator('#actionDialog').wait_for(state='hidden')
            page.wait_for_function("document.querySelector('#sheet [data-step=\"installer\"]')?.dataset.done === 'true'")
            self.assertEqual(page.locator('#sheet [data-step="enrolled"]').get_attribute('data-done'), 'false')
            page.locator('#notice').evaluate("element => element.classList.add('hidden')")
            page.wait_for_timeout(350)
            page.screenshot(path=str(SHOTS / '33-sophos-installing.png'))
            self.assertEqual(GuestHandler.requests[-1]['body'], {'outcome': 'sophos-install', 'options': [], 'vmid': 201, 'group': 'LabOps', 'goldImage': True, 'installers': 2})

            # Only when Sophos itself lists the device does the instance become protected.
            self.sophos.endpoints = [self.sophos.endpoint('ep-new', VM_MAC, now(5))]
            page.locator('#sheet [data-protection-state="ok"]').wait_for()
            text = page.locator('#sheet').inner_text()
            self.assertIn('Healthy', text)
            self.assertIn(f'Network card {VM_MAC}', text)
            page.wait_for_timeout(350)
            page.screenshot(path=str(SHOTS / '34-sophos-protected.png'))
            page.locator('#sheet [data-close-sheet]').click()
            self.assertEqual(page.locator('#instance-201 [data-protection]').inner_text(), 'Protected')
            page.locator('.nav-link[data-view="activity"]').click()
            page.wait_for_function("document.querySelector('#taskList')?.textContent.includes('Enrolled and healthy')")
            self.assertEqual(self.sophos.writes(), [])
            content = page.content()
            for secret in (CLIENT_SECRET, 'token-computer', GUEST_PASSWORD):
                self.assertNotIn(secret, content)
            self.assertEqual(page.evaluate('localStorage.length + sessionStorage.length'), 0)
            page.set_viewport_size({'width': 390, 'height': 844})
            self.assertLessEqual(page.evaluate('document.documentElement.scrollWidth'), 390)
            browser.close()


if __name__ == '__main__':
    unittest.main()
