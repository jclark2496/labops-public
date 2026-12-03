import tempfile
import unittest
from pathlib import Path

from playwright.sync_api import sync_playwright

from test_distribution import FakeGuacamole, FakeProxmox, RealApiProcess, free_port
from test_guest_setup_journey import GUEST_PASSWORD, GUEST_USER, GuestFixture, GuestHandler
from test_setup_connect_browser import PASSWORD, SHOTS, Frontend


class GuestSetupBrowserTests(unittest.TestCase):
    """The whole path in a browser, on an install with nothing configured on the server for guests:
    connect, authorize management once, resolve what the guest needs, review, apply, see the result."""

    def setUp(self):
        self.fake, self.guac = FakeProxmox(), FakeGuacamole()
        self.temp = tempfile.TemporaryDirectory(prefix='labops-guest-browser-')
        root = Path(self.temp.name)
        GuestHandler.requests = []
        self.guest = GuestFixture(root)
        port = free_port()
        self.origin = f'http://127.0.0.1:{port}'
        self.api = RealApiProcess(self.fake, extra_env={
            'PROXMOX_URL': '', 'PROXMOX_TOKEN_ID': '', 'PROXMOX_TOKEN_SECRET': '', 'PROXMOX_CA_FILE': '',
            'LABOPS_MUTATIONS_ENABLED': 'false', 'LABOPS_GUEST_JOBS_ENABLED': 'false', 'LABOPS_GUEST_JOB_VM_IDS': '',
            'LABOPS_WINRM_CA_FILE': '', 'LABOPS_GUEST_CREDENTIAL_KEY_FILE': '',
            'LABOPS_SETTINGS_FILE': str(root / 'settings.env'), 'LABOPS_SETUP_ALLOWED_ORIGINS': self.origin,
            'LABOPS_TEST_ALLOW_LOOPBACK_PVE': 'true',
            'LABOPS_TEST_GUEST_FIXTURE_URL': f'https://127.0.0.1:{self.guest.port}/wsman',
            'LABOPS_CONSOLE_ENABLED': 'false', 'LABOPS_CONSOLE_CREDENTIALS_FILE': '',
            'GUACAMOLE_INTERNAL_URL': self.guac.url, 'GUACAMOLE_CA_FILE': str(self.guac.ca),
            'GUAC_ADMIN_USER': self.guac.server.state['admin_user'], 'GUAC_ADMIN_PASSWORD': self.guac.server.state['admin_password'],
        }, state_file=root / 'state.json')
        self.frontend = Frontend(port, self.api.port)
        self.secret = self.fake.server.state['token_secret']

    def tearDown(self):
        self.frontend.close()
        self.api.close()
        self.assertNotIn(GUEST_PASSWORD, self.api.captured_output)
        self.guest.close()
        self.guac.close()
        self.fake.close()
        self.temp.cleanup()

    def connect(self, page):
        page.goto(self.origin)
        page.locator('#setupUsername').fill('setup-owner')
        page.locator('#setupPassword').fill(PASSWORD)
        page.locator('#setupConfirmPassword').fill(PASSWORD)
        page.locator('#setupButton').click()
        # Creating the administrator signs you in and goes straight to the Proxmox step.
        page.wait_for_function("document.body.classList.contains('setup-connect')")
        page.locator('#proxmoxEndpoint').fill(f'127.0.0.1:{self.fake.server.server_port}')
        page.locator('#proxmoxTokenId').fill('tester@pve!labops')
        page.locator('#proxmoxTokenSecret').fill(self.secret)
        page.locator('#saveConnectionBtn').click()
        page.locator('[data-confirm-certificate]').click()
        page.locator('#scopeSubmit').click()
        page.locator('#skipSophosBtn').click()
        page.locator('#instance-201').wait_for()

    def open_guest_tab(self, page):
        page.locator('#vms [data-open-instance="201"]').first.click()
        page.locator('#sheet [data-sheet-tab="guest"]').click()
        page.locator('#guestSetupSteps').wait_for()

    def step(self, page, name):
        return page.locator(f'#guestSetupSteps [data-step="{name}"]')

    def quiet(self, page):
        page.locator('#notice').evaluate("element => element.classList.add('hidden')")
        page.wait_for_timeout(350)

    def test_from_connected_to_a_guest_change_with_a_meaningful_result(self):
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            page = browser.new_page(viewport={'width': 1440, 'height': 900})
            self.connect(page)

            # Connected and read-only: Guest setup says what is left, each with its way forward,
            # and shows no switches that cannot be used.
            self.open_guest_tab(page)
            self.assertEqual(page.locator('#guestSetupSteps').get_attribute('data-ready'), 'false')
            self.assertIn('3 of 5 things left', page.locator('#guestSetupSteps h3').inner_text())
            self.assertEqual(self.step(page, 'authorization').get_attribute('data-done'), 'false')
            self.assertIn('Management is off', self.step(page, 'authorization').inner_text())
            self.assertEqual(self.step(page, 'running').get_attribute('data-done'), 'true')
            self.assertEqual(self.step(page, 'address').get_attribute('data-done'), 'true')
            self.assertEqual(page.locator('#sheet [data-bench-outcome]').count(), 0)
            self.assertEqual(page.locator('#sheet button[disabled], #sheet input[disabled]').count(), 0)
            text = page.locator('#sheet').inner_text()
            for leaked in ('LABOPS_GUEST_JOBS_ENABLED', 'allowlist', 'Not available for this instance'):
                self.assertNotIn(leaked, text)
            page.wait_for_timeout(450)
            page.screenshot(path=str(SHOTS / '27-guest-setup-steps.png'))

            # One authorization. It names guest setup, and nothing reaches the guest or Proxmox.
            self.step(page, 'authorization').locator('[data-open-management]').click()
            page.locator('#managementForm').wait_for()
            self.assertEqual(page.locator('[data-privilege="guest"]').get_attribute('data-allowed'), 'true')
            page.locator('#managementCreate').uncheck()
            page.locator('#managementSubmit').click()
            self.assertIn('change settings inside their guests', page.locator('#managementSummary').inner_text())
            page.locator('#managementPassword').fill(PASSWORD)
            page.locator('#managementPhrase').fill('ENABLE MANAGEMENT')
            page.locator('#managementConfirmBtn').click()
            page.locator('[data-management="on"]').wait_for()
            self.assertEqual(page.locator('[data-guest-setup-state]').get_attribute('data-guest-setup-state'), 'authorized')
            self.assertEqual(page.locator('#guestSetupReview').count(), 0)
            self.assertEqual(GuestHandler.requests, [])
            self.assertEqual([item for item in self.fake.server.state['requests'] if item['method'] != 'GET'], [])
            page.locator('#sheet [data-close-sheet]').click()

            # Technical readiness, one item at a time.
            self.open_guest_tab(page)
            self.assertEqual(self.step(page, 'authorization').get_attribute('data-done'), 'true')
            self.assertIn('2 of 5 things left', page.locator('#guestSetupSteps h3').inner_text())
            # With the guest agent reachable, LabOps offers to turn WinRM on itself, with a review first.
            page.locator('[data-guest-winrm="201"]').click()
            self.assertIn('through the QEMU guest agent', page.locator('#actionBody').inner_text())
            self.assertFalse(page.locator('#confirmBox').is_visible())
            self.assertFalse(page.locator('#actionProgress').is_visible())
            page.locator('#actionForm .modal-close').click()
            self.assertEqual([item for item in self.fake.server.state['requests'] if item['path'].endswith('/agent/exec')], [])
            self.step(page, 'sign-in').locator('[data-credential-kind]').click()
            page.wait_for_function("!document.querySelector('#credentialState').textContent.includes('Checking')")
            page.locator('#credentialUsername').fill(GUEST_USER)
            page.locator('#credentialPassword').fill('not-the-guest-password')
            page.locator('#saveCredentialBtn').click()
            page.locator('#credentialDialog').wait_for(state='hidden')
            page.wait_for_function("document.querySelector('#guestSetupSteps [data-step=\"sign-in\"]')?.dataset.done === 'true'")
            self.assertIn('Saving doesn’t prove Windows accepts it', self.step(page, 'sign-in').inner_text())

            self.step(page, 'connection').locator('[data-guest-check]').click()
            page.locator('[data-guest-certificate]').wait_for()
            shown = page.locator('[data-guest-certificate] .fingerprint').inner_text().replace(':', '').lower()
            self.assertEqual(shown, self.guest.fingerprint)
            self.assertIn('WIN-LAB-01', page.locator('[data-guest-certificate]').inner_text())
            self.assertEqual(GuestHandler.requests, [])
            self.quiet(page)
            page.locator('[data-guest-certificate]').scroll_into_view_if_needed()
            page.screenshot(path=str(SHOTS / '28-guest-confirm-certificate.png'))
            page.locator('[data-guest-trust]').click()
            page.wait_for_function("document.querySelector('#guestSetupSteps')?.dataset.ready === 'true'")

            # Ready is not the same as proven: the check tries the sign-in and says what Windows answered.
            self.step(page, 'connection').locator('[data-guest-check]').click()
            page.wait_for_function("document.querySelector('#guestSetupSteps [data-step=\"sign-in\"]')?.textContent.includes('rejected')")
            self.assertEqual(self.step(page, 'sign-in').get_attribute('data-done'), 'false')
            self.step(page, 'sign-in').locator('[data-credential-kind]').click()
            page.wait_for_function("!document.querySelector('#credentialState').textContent.includes('Checking')")
            page.locator('#credentialUsername').fill(GUEST_USER)
            page.locator('#credentialPassword').fill(GUEST_PASSWORD)
            page.locator('#saveCredentialBtn').click()
            page.locator('#credentialDialog').wait_for(state='hidden')
            page.wait_for_function("document.querySelector('#guestSetupSteps [data-step=\"sign-in\"]')?.textContent.includes('not tried yet')")
            self.step(page, 'connection').locator('[data-guest-check]').click()
            page.wait_for_function("document.querySelector('#guestSetupSteps [data-step=\"sign-in\"]')?.textContent.includes('Windows accepted')")
            self.assertEqual(page.locator('#guestSetupSteps h3').inner_text(), 'Ready')

            # The option groups are one line each until opened, so the panel fits on a screen.
            groups = page.locator('#sheet details[data-bench-group]')
            self.assertEqual(groups.count(), 3)
            self.assertFalse(page.locator('[data-bench-outcome="rdp"]').is_visible())
            self.assertIn('easier to attack', page.locator('.sheet-section.lowers-defences > summary').inner_text())
            self.assertTrue(page.locator('#labBenchDeploy').is_visible())
            for summary in page.locator('#sheet details[data-bench-group] > summary').all():
                summary.click()

            # An installer LabOps doesn't have is offered as something to add, not a dead switch.
            self.assertEqual(page.locator('[data-needs-installer]').count(), 3)
            page.locator('[data-needs-installer="browser"] [data-installer]').click()
            page.locator('#installerUrl').fill('https://files.invalid/browser.msi')
            page.locator('#installerSha').fill('d' * 64)
            self.assertFalse(page.locator('#installerServer').is_visible())
            page.locator('#installerPassword').fill(PASSWORD)
            page.locator('#saveInstallerBtn').click()
            page.locator('#installerDialog').wait_for(state='hidden')
            page.locator('[data-bench-outcome="browser"]').wait_for()
            self.assertEqual(page.locator('[data-needs-installer]').count(), 2)

            # Review, confirm, apply.
            self.assertTrue(page.locator('#labBenchDeploy').is_disabled())
            # Changes that weaken the guest sit together under one warning, not a tag on every row.
            risky = page.locator('.sheet-section.lowers-defences')
            self.assertIn('easier to attack', risky.inner_text())
            self.assertEqual(risky.locator('[data-bench-outcome="defender"]').count(), 1)
            self.assertEqual(risky.locator('[data-bench-outcome="rdp"]').count(), 0)
            self.assertEqual(page.locator('#sheet .tag-risk').count(), 0)
            self.assertIn('selects nothing', page.locator('#sheet .label-row').inner_text())
            page.locator('[data-bench-outcome="rdp"]').check()
            page.locator('[data-bench-outcome="defender"]').check()
            self.assertEqual(page.locator('[data-bench-group="defences"] .fold-count').inner_text(), '1 on')
            self.quiet(page)
            page.locator('#labBenchDeploy').scroll_into_view_if_needed()
            page.screenshot(path=str(SHOTS / '29-guest-setup-ready.png'))
            sent = len(GuestHandler.requests)
            page.locator('#labBenchDeploy').click()
            review = page.locator('#actionDialog').inner_text()
            self.assertIn('Enable RDP', review)
            self.assertIn('Disable Windows Defender', review)
            self.assertIn('does not inspect the guest afterwards', review)
            self.assertEqual(len(GuestHandler.requests), sent)
            page.locator('#confirmation').fill('DEPLOY LAB BENCH 201')
            # While the request runs the dialog shows that it is working, and for how long.
            page.evaluate("new MutationObserver(() => { const p = document.querySelector('#actionProgress'); if (!p.classList.contains('hidden')) window.sawProgress = p.textContent; }).observe(document.querySelector('#actionProgress'), { attributes: true })")
            page.locator('#confirmAction').click()
            page.locator('#actionDialog').wait_for(state='hidden')
            self.assertRegex(page.evaluate('window.sawProgress'), r'Working… \d+ s')
            self.assertFalse(page.locator('#actionProgress').is_visible())
            page.locator('#sheet [data-close-sheet]').click()
            page.locator('.nav-link[data-view="activity"]').click()
            page.wait_for_function("document.querySelector('#taskList')?.textContent.includes('Ran without errors')")
            self.assertEqual(GuestHandler.requests[-1], {'accepted': True, 'body': {
                'outcome': 'lab-bench-configure', 'options': ['rdp', 'defender'], 'profile': 'unmanaged', 'vmid': 201}})
            self.assertEqual([item for item in self.fake.server.state['requests'] if item['method'] != 'GET'], [])

            # The installer added above is a row under Library > Software, used as the browser.
            page.evaluate("location.hash = '#/library/software'")
            page.locator('#installerList [data-installer-item]').first.wait_for()
            self.assertEqual(page.locator('#installerList [data-installer-item][data-use-as="browser"]').count(), 1)
            self.assertEqual(page.locator('#installerList [data-installer-item][data-use-as="agent"]').count(), 0)

            page.set_viewport_size({'width': 390, 'height': 844})
            page.locator('.nav-link[data-view="lab"]').click()
            self.open_guest_tab(page)
            self.assertLessEqual(page.evaluate('document.documentElement.scrollWidth'), 390)
            page.wait_for_timeout(450)
            page.screenshot(path=str(SHOTS / '30-mobile-guest-setup.png'))
            self.assertEqual(page.evaluate('localStorage.length + sessionStorage.length'), 0)
            self.assertNotIn(GUEST_PASSWORD, page.content())
            browser.close()


if __name__ == '__main__':
    unittest.main()
