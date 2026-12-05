import hashlib
import http.client
import mimetypes
import ssl
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright

from test_distribution import FakeGuacamole, FakeProxmox, RealApiProcess, free_port
from shots import shots

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / 'nginx/html'
SHOTS = shots('redesign')
PASSWORD = 'Synthetic-Setup-Password-42'


class Frontend:
    """Serves the static UI and forwards /api the way nginx does, for a real-mode API."""

    def __init__(self, port, api_port):
        class Handler(BaseHTTPRequestHandler):
            protocol_version = 'HTTP/1.1'

            def log_message(self, _format, *_args):
                pass

            def forward(self):
                length = int(self.headers.get('Content-Length') or 0)
                body = self.rfile.read(length) if length else None
                headers = {key: value for key, value in self.headers.items()
                           if key.lower() in ('cookie', 'content-type', 'x-csrf-token', 'origin', 'accept')}
                headers.update({'Host': f'127.0.0.1:{port}', 'X-Forwarded-Proto': 'http', 'X-LabOps-Local-Setup': '1'})
                upstream = http.client.HTTPConnection('127.0.0.1', api_port, timeout=30)
                try:
                    upstream.request(self.command, self.path[4:], body, headers)
                    response = upstream.getresponse()
                    raw = response.read()
                    self.send_response(response.status)
                    for key, value in response.getheaders():
                        if key.lower() in ('set-cookie', 'content-type'):
                            self.send_header(key, value)
                    self.send_header('Content-Length', str(len(raw)))
                    self.end_headers()
                    self.wfile.write(raw)
                finally:
                    upstream.close()

            def do_GET(self):
                if self.path.startswith('/api/'):
                    return self.forward()
                relative = self.path.split('?', 1)[0].lstrip('/') or 'index.html'
                target = (WEB / relative).resolve()
                if WEB.resolve() not in target.parents or not target.is_file():
                    target = WEB / 'index.html'
                raw = target.read_bytes()
                self.send_response(200)
                self.send_header('Content-Type', mimetypes.guess_type(target.name)[0] or 'application/octet-stream')
                self.send_header('Cache-Control', 'no-store')
                self.send_header('Content-Length', str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            do_POST = do_PUT = do_DELETE = forward

        self.server = ThreadingHTTPServer(('127.0.0.1', port), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=3)


class SetupConnectBrowserTests(unittest.TestCase):
    """First-run setup in real mode: create the administrator, then connect Proxmox or skip.

    The API starts with no Proxmox configuration and no certificate authority, and the fake
    Proxmox presents a certificate no authority vouches for, as a new Proxmox install does.
    """

    def setUp(self):
        self.fake, self.guac = FakeProxmox(), FakeGuacamole()
        self.temp = tempfile.TemporaryDirectory(prefix='labops-setup-connect-')
        port = free_port()
        self.origin = f'http://127.0.0.1:{port}'
        self.api = RealApiProcess(self.fake, extra_env={
            'PROXMOX_URL': '', 'PROXMOX_TOKEN_ID': '', 'PROXMOX_TOKEN_SECRET': '', 'PROXMOX_CA_FILE': '',
            'LABOPS_MUTATIONS_ENABLED': 'false',
            'LABOPS_SETTINGS_FILE': str(Path(self.temp.name) / 'settings.env'),
            'LABOPS_SETUP_ALLOWED_ORIGINS': self.origin,
            'LABOPS_TEST_ALLOW_LOOPBACK_PVE': 'true',
            # A console broker is present, as in the Compose install, but nothing else is configured:
            # consoles are off in the server file and there is no credentials file or encryption key.
            'LABOPS_CONSOLE_ENABLED': 'false', 'LABOPS_CONSOLE_CREDENTIALS_FILE': '', 'LABOPS_GUEST_CREDENTIAL_KEY_FILE': '',
            'GUACAMOLE_INTERNAL_URL': self.guac.url, 'GUACAMOLE_CA_FILE': str(self.guac.ca),
            'GUAC_ADMIN_USER': self.guac.server.state['admin_user'], 'GUAC_ADMIN_PASSWORD': self.guac.server.state['admin_password'],
        }, state_file=Path(self.temp.name) / 'state.json')
        self.frontend = Frontend(port, self.api.port)
        self.secret = self.fake.server.state['token_secret']
        pem = (Path(self.fake.temp.name) / 'server.pem').read_text()
        digest = hashlib.sha256(ssl.PEM_cert_to_DER_cert(pem)).hexdigest().upper()
        self.fingerprint = ':'.join(digest[i:i + 2] for i in range(0, 64, 2))

    def tearDown(self):
        self.frontend.close()
        self.api.close()
        self.assertNotIn(self.secret, self.api.captured_output)
        self.guac.close()
        self.fake.close()
        self.temp.cleanup()

    def create_administrator(self, page):
        page.goto(self.origin)
        page.locator('#setupUsername').fill('setup-owner')
        page.locator('#setupPassword').fill(PASSWORD)
        page.locator('#setupConfirmPassword').fill(PASSWORD)
        page.locator('#setupButton').click()
        # Creating the administrator signs you in and goes straight to the Proxmox step.
        page.wait_for_function("document.body.classList.contains('setup-connect')")

    def fill_connection(self, page, address):
        page.locator('#proxmoxEndpoint').fill(address)
        page.locator('#proxmoxTokenId').fill('tester@pve!labops')
        page.locator('#proxmoxTokenSecret').fill(self.secret)
        page.locator('#saveConnectionBtn').click()

    def test_connect_step_confirms_the_certificate_and_lands_on_the_lab(self):
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            page = browser.new_page(viewport={'width': 1440, 'height': 900})
            self.create_administrator(page)
            self.assertEqual(page.locator('#settingsTitle').inner_text(), 'Connect your Proxmox server')
            self.assertTrue(page.locator('#skipConnectBtn').is_visible())
            self.assertFalse(page.locator('.rail').is_visible())
            self.assertFalse(page.locator('#systemTitle').is_visible())
            # Signing in once is the offered path; the commands stay available, folded away.
            self.assertTrue(page.locator('#proxmoxAdminBtn').is_visible())
            self.assertIn('pveum user token add labops@pve labops', page.locator('#tokenScript').text_content())
            page.screenshot(path=str(SHOTS / '16-setup-connect.png'))

            before = len(self.fake.server.state['requests'])
            self.fill_connection(page, f'127.0.0.1:{self.fake.server.server_port}')
            page.locator('[data-result="certificate"]').wait_for()
            self.assertEqual(page.locator('#proxmoxEndpoint').input_value(), self.fake.url)
            self.assertEqual(page.locator('#certFingerprint').inner_text(), self.fingerprint)
            self.assertEqual(page.locator('#proxmoxTokenSecret').input_value(), '')
            self.assertFalse(page.locator('#scopeCard').is_visible())
            # Nothing but TLS handshakes has reached Proxmox: the token has not been sent.
            self.assertEqual(len(self.fake.server.state['requests']), before)
            page.locator('[data-result="certificate"]').scroll_into_view_if_needed()
            page.screenshot(path=str(SHOTS / '17-setup-confirm-certificate.png'))

            page.locator('[data-confirm-certificate]').click()
            page.locator('[data-result="ready"]').wait_for()
            self.assertIn('the certificate you confirmed', page.locator('[data-result="ready"]').inner_text())
            boxes = page.locator('#scopeChoices input[type="checkbox"]')
            self.assertGreater(boxes.count(), 0)
            self.assertEqual(page.locator('#scopeChoices input:checked').count(), boxes.count())
            page.set_viewport_size({'width': 390, 'height': 844})
            self.assertLessEqual(page.evaluate('document.documentElement.scrollWidth'), 390)
            page.locator('#scopeCard').scroll_into_view_if_needed()
            page.screenshot(path=str(SHOTS / '18-mobile-setup-scope.png'))
            page.set_viewport_size({'width': 1440, 'height': 900})

            page.locator('#scopeSubmit').click()

            page.locator('#skipSophosBtn').click()
            page.locator('#instance-201').wait_for()
            self.assertFalse(page.evaluate("document.body.classList.contains('setup-connect')"))
            self.assertTrue(page.locator('.rail').is_visible())
            self.assertIn('Live Proxmox', page.locator('#modeBadge').inner_text())
            self.assertEqual(page.evaluate('localStorage.length + sessionStorage.length'), 0)
            self.assertNotIn(self.secret, page.content())
            browser.close()

    def connect(self, page):
        self.create_administrator(page)
        self.fill_connection(page, f'127.0.0.1:{self.fake.server.server_port}')
        page.locator('[data-confirm-certificate]').click()
        page.locator('#scopeSubmit').click()
        page.locator('#skipSophosBtn').click()
        page.locator('#instance-201').wait_for()

    def writes(self):
        return [(item['method'], item['path']) for item in self.fake.server.state['requests'] if item['method'] != 'GET']

    def test_connected_to_ready_to_manage(self):
        # The token can do power actions but nothing else beyond reading.
        self.fake.server.state['permissions'] = {'/': {'Sys.Audit': 1, 'VM.Audit': 1, 'Datastore.Audit': 1, 'VM.PowerMgmt': 1}}
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            page = browser.new_page(viewport={'width': 1440, 'height': 900})
            self.connect(page)

            # The list shows the IPv4 address and counts the rest; every row shares one set of columns.
            row = page.locator('#instance-201')
            self.assertEqual(row.locator('.inst-addr .mono').all_inner_texts(), ['192.0.2.44'])
            self.assertEqual(row.locator('.inst-addr small').inner_text(), '+1 more')
            self.assertIn('2001:db8::20', row.locator('.inst-addr').get_attribute('title'))
            self.assertNotIn('Not deployed from the library', row.inner_text())
            lefts = page.evaluate("[...document.querySelectorAll('#vms .inst .inst-spec')].map((e) => Math.round(e.getBoundingClientRect().left))")
            self.assertEqual(len(set(lefts)), 1, lefts)
            # On a wide screen the machines sit in the left column, and a machine opens as the page, not a panel over it.
            self.assertEqual(page.locator('#railList #vms #instance-201').count(), 1)
            row.locator('[data-open-instance]').first.click()
            page.locator('#sheet.open').wait_for()
            self.assertTrue(page.evaluate("document.body.classList.contains('docked')"))
            self.assertFalse(page.locator('#sheetScrim').is_visible())
            self.assertIn('current', row.get_attribute('class'))
            self.assertTrue(page.locator('.rail [data-view="system"]').is_visible())
            page.keyboard.press('Escape')
            self.assertFalse(page.evaluate("document.body.classList.contains('docked')"))
            # On a narrow one the list goes back into the Lab view.
            page.set_viewport_size({'width': 900, 'height': 900})
            page.wait_for_function("document.querySelector('#labListHome #vms #instance-201')")
            page.set_viewport_size({'width': 1440, 'height': 900})
            page.wait_for_function("document.querySelector('#railList #vms #instance-201')")
            # Connected but read-only: one prompt on Lab, and the instance panel explains itself
            # without a row of dead buttons.
            prompt = page.locator('#managementPrompt')
            self.assertIn('can’t change it yet', prompt.inner_text())
            self.assertEqual(page.locator('#modeBadge + #mutationLabel').inner_text(), 'Read-only')
            page.screenshot(path=str(SHOTS / '20-connected-read-only.png'))
            page.locator('#vms [data-open-instance="201"]').first.click()
            page.locator('#sheet [data-locked]').wait_for()
            self.assertEqual(page.locator('#sheet button[disabled]').count(), 0)
            self.assertEqual(page.locator('#sheet [data-power-action]').count(), 0)
            self.assertEqual(page.locator('#sheet .danger-zone').count(), 0)
            panel = page.locator('#sheet').inner_text()
            self.assertIn('Remote console', panel)
            self.assertIn('Not set up', panel)
            self.assertEqual(page.locator('#sheet [data-console]').count(), 0)
            page.wait_for_timeout(450)
            page.screenshot(path=str(SHOTS / '21-instance-read-only.png'))

            page.locator('#sheet [data-open-management]').first.click()
            page.locator('#managementForm').wait_for()
            self.assertEqual(page.locator('[data-privilege="power"]').get_attribute('data-allowed'), 'true')
            self.assertEqual(page.locator('[data-privilege="deploy"]').get_attribute('data-allowed'), 'false')
            self.assertIn('pveum role add LabOpsManage', page.locator('#sheet .script').text_content())
            self.assertIn("--tokens 'tester@pve!labops'", page.locator('#sheet .script').text_content())
            # 201 and a container at 202 are in 200-299, so the next empty block is suggested.
            self.assertEqual((page.locator('#managementFirst').input_value(), page.locator('#managementLast').input_value()), ('300', '399'))
            page.screenshot(path=str(SHOTS / '22-turn-on-management.png'))
            page.locator('#managementFirst').fill('250')
            page.locator('#managementLast').fill('259')
            page.locator('#managementSubmit').click()
            self.assertIn('IDs 250 to 259', page.locator('#managementSummary').inner_text())
            page.locator('#managementPassword').fill('not-the-right-password')
            page.locator('#managementPhrase').fill('ENABLE MANAGEMENT')
            page.locator('#managementConfirmBtn').click()
            page.wait_for_function("document.querySelector('#managementConfirmError').textContent.includes('not correct')")
            self.assertEqual(page.locator('#managementPassword').input_value(), '')
            page.screenshot(path=str(SHOTS / '23-confirm-management.png'))
            page.locator('#managementPassword').fill(PASSWORD)
            page.locator('#managementConfirmBtn').click()
            page.locator('#managementDialog').wait_for(state='hidden')
            page.locator('[data-management="on"]').wait_for()
            # Connecting and switching management on sent Proxmox nothing but reads.
            self.assertEqual(self.writes(), [])
            self.assertIn('IDs 250 to 259', page.locator('#sheet').inner_text())
            page.locator('#notice').evaluate("element => element.classList.add('hidden')")
            page.set_viewport_size({'width': 390, 'height': 844})
            self.assertLessEqual(page.evaluate('document.documentElement.scrollWidth'), 390)
            page.screenshot(path=str(SHOTS / '24-mobile-management-on.png'))
            page.set_viewport_size({'width': 1440, 'height': 900})
            page.locator('#sheet [data-close-sheet]').click()
            self.assertEqual(page.locator('#managementPrompt').count(), 0)
            self.assertEqual(page.locator('#mutationLabel').inner_text(), 'Management is on')

            # Now an action is a real action: it reaches Proxmox only when asked for.
            page.locator('#vms [data-open-instance="201"]').first.click()
            page.locator('#sheet [data-power-action]').first.wait_for()
            self.assertIn('Deleting isn’t offered for this instance', page.locator('#sheet .danger-zone').inner_text())
            page.locator('#sheet [data-power-action="start"], #sheet [data-power-action="shutdown"]').first.wait_for()
            if page.locator('#sheet [data-power-action="start"]').count():
                page.locator('#sheet [data-power-action="start"]').click()
                page.wait_for_function("document.querySelector('#notice')?.textContent.includes('Starting')")
                self.assertEqual(self.writes(), [('POST', '/nodes/lab-a/qemu/201/status/start')])
            page.locator('#sheet [data-close-sheet]').click()

            # Turning it off is one click and leaves the lab alone.
            page.locator('.nav-link[data-view="system"]').click()
            page.locator('#settingsMutations [data-open-management]').click()
            before = self.writes()
            page.locator('#managementOff').click()
            page.locator('#managementForm').wait_for()
            self.assertEqual(self.writes(), before)
            self.assertEqual(page.locator('#managementFirst').input_value(), '250')
            self.assertEqual(page.evaluate('localStorage.length + sessionStorage.length'), 0)
            self.assertNotIn(PASSWORD, page.content())
            browser.close()

    def test_sign_in_and_console_are_set_up_from_the_instance_panel(self):
        guest_password = 'Synthetic-Guest-Password-73'
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            context = browser.new_context(viewport={'width': 1440, 'height': 900})
            page = context.new_page()
            self.connect(page)
            # A running instance with no console settings has no Connect button on Lab or in its panel.
            self.assertEqual(page.locator('#instance-201 [data-console]').count(), 0)
            page.locator('#vms [data-open-instance="201"]').first.click()
            sign_in = page.locator('[data-credential-cell="vms:201"]')
            page.wait_for_function("document.querySelector('[data-credential-cell=\"vms:201\"]').textContent.includes('Not set')")

            # Without a saved Windows sign-in, the console form asks for one of its own.
            page.locator('#sheet [data-console-setup="201"]').click()
            self.assertEqual(page.locator('#consoleHost').input_value(), '')
            self.assertTrue(page.locator('#consoleUseSaved').is_disabled())
            self.assertTrue(page.locator('#consoleUsername').is_visible())
            page.locator('#consoleForm .modal-close').click()

            page.locator('[data-credential-kind="vms"][data-credential-id="201"]').first.click()
            page.wait_for_function("!document.querySelector('#credentialState').textContent.includes('Checking')")
            page.locator('#credentialUsername').fill('lab-admin')
            page.locator('#credentialPassword').fill(guest_password)
            page.locator('#saveCredentialBtn').click()
            page.locator('#credentialDialog').wait_for(state='hidden')
            page.wait_for_function("document.querySelector('[data-credential-cell=\"vms:201\"]').textContent.includes('Saved on the server')")
            self.assertIn('Saved on the server', sign_in.inner_text())

            page.locator('#sheet [data-console-setup="201"]').click()
            # The address is never filled in for you; the guest's reported addresses are offered to pick.
            self.assertEqual(page.locator('#consoleHost').input_value(), '')
            self.assertTrue(page.locator('#consoleUseSaved').is_checked())
            self.assertFalse(page.locator('#consoleUsername').is_visible())
            self.assertFalse(page.locator('#consolePassword').is_visible())
            self.assertFalse(page.locator('#consoleAcceptCert').is_checked())
            page.locator('#consoleProtocol').select_option('vnc')
            self.assertFalse(page.locator('#consoleAcceptCert').is_visible())
            page.locator('#consoleProtocol').select_option('rdp')
            page.screenshot(path=str(SHOTS / '25-console-setup.png'))
            page.locator('[data-console-address="192.0.2.44"]').click()
            self.assertEqual(page.locator('#consoleHost').input_value(), '192.0.2.44')
            page.locator('#saveConsoleBtn').click()
            page.locator('#consoleDialog').wait_for(state='hidden')
            page.locator('#sheet [data-console="201"]').wait_for()
            self.assertIn('RDP · 192.0.2.44:3389', page.locator('#sheet').inner_text())
            self.assertNotIn('with the saved Windows sign-in', page.locator('#sheet').inner_text())
            page.locator('#notice').evaluate("element => element.classList.add('hidden')")
            page.wait_for_timeout(300)
            page.screenshot(path=str(SHOTS / '26-instance-console-ready.png'))

            # Connect opens a short-lived broker session with the saved sign-in; the browser never sees it.
            with context.expect_page() as popup:
                page.locator('#sheet [data-console="201"]').click()
            popup.value.wait_for_url('**/guacamole/**')
            connection = list(self.guac.server.state['connections'].values())[-1]
            self.assertEqual((connection['protocol'], connection['parameters']['hostname'], connection['parameters']['username'], connection['parameters']['password'], connection['parameters']['ignore-cert']),
                             ('rdp', '192.0.2.44', 'lab-admin', guest_password, 'false'))
            self.assertNotIn(guest_password, page.content())
            self.assertNotIn(guest_password, popup.value.url)
            self.assertEqual(self.writes(), [])

            # Accepting a self-signed certificate is a per-instance choice that is shown once made.
            page.locator('#sheet [data-console-setup="201"]').click()
            self.assertEqual(page.locator('#consoleHost').input_value(), '192.0.2.44')
            page.locator('#consoleAcceptCert').check()
            page.locator('#saveConsoleBtn').click()
            page.locator('#consoleDialog').wait_for(state='hidden')
            page.wait_for_function("document.querySelector('#sheet [data-tip-id=\'console-access-201\']')?.getAttribute('data-tip')?.includes('Certificate is not checked')")

            page.locator('#sheet [data-console-remove="201"]').click()
            page.locator('#sheet [data-console-remove="201"]').wait_for(state='detached')
            self.assertIn('Not set up', page.locator('#sheet').inner_text())
            self.assertEqual(page.locator('#sheet [data-console="201"]').count(), 0)
            self.assertEqual(page.evaluate('localStorage.length + sessionStorage.length'), 0)
            browser.close()
        self.assertNotIn(guest_password, self.api.captured_output if hasattr(self.api, 'captured_output') else '')

    def test_skip_leaves_setup_and_lab_offers_the_connection_again(self):
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            page = browser.new_page(viewport={'width': 1440, 'height': 900})
            self.create_administrator(page)
            page.locator('#skipConnectBtn').click()
            # Step 3 (Sophos Fusion) is optional too.
            page.wait_for_function("document.body.classList.contains('setup-sophos')")
            self.assertIn('Step 3 of 3', page.locator('#sophosSetupHead').inner_text())
            page.locator('#skipSophosBtn').click()
            page.wait_for_function("document.querySelector('#lab').classList.contains('active')")
            self.assertTrue(page.locator('#gettingStarted').is_visible())
            self.assertIn('Connect Proxmox', page.locator('#gettingStarted').inner_text())
            self.assertFalse(page.evaluate("document.body.classList.contains('setup-connect')"))
            self.assertIn('Connect a Proxmox server', page.locator('#vms').inner_text())
            self.assertFalse(page.locator('#lab .toolbar').is_visible())
            page.screenshot(path=str(SHOTS / '19-lab-not-connected.png'))
            page.locator('#vms [data-goto="settings"]').click()
            page.wait_for_function("document.querySelector('#system').classList.contains('active')")
            self.assertEqual(page.evaluate('document.activeElement.id'), 'proxmoxEndpoint')
            self.assertTrue(page.locator('#systemTitle').is_visible())
            self.assertFalse(page.locator('#skipConnectBtn').is_visible())
            # Signing in again later does not bring the setup step back; Lab keeps offering it instead.
            page.reload()
            page.locator('.nav-link[data-view="lab"]').click()
            page.locator('#vms [data-goto="settings"]').wait_for()
            self.assertFalse(page.evaluate("document.body.classList.contains('setup-connect')"))
            self.assertEqual(len(self.fake.server.state['requests']), 0)
            browser.close()

    def test_checklist_simulation_step_is_saved_for_the_installation_not_the_browser(self):
        item = '#gettingStarted li:has-text("Check simulation setup")'
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            page = browser.new_page(viewport={'width': 1440, 'height': 900})
            self.create_administrator(page)
            page.locator('#skipConnectBtn').click()
            page.wait_for_function("document.body.classList.contains('setup-sophos')")
            page.locator('#skipSophosBtn').click()
            page.locator(item).wait_for()
            self.assertNotIn('done', page.locator(item).get_attribute('class'))
            # A browser that saw Simulations > Setup under 1.2.0 or earlier has the old per-browser flag:
            # it is moved to the server once and removed from the browser.
            page.evaluate("localStorage.setItem('labops.simSetupSeen', '1')")
            page.reload()
            page.wait_for_function("document.querySelector('#gettingStarted li.done:last-child')?.textContent.includes('Check simulation setup')")
            page.wait_for_function("localStorage.getItem('labops.simSetupSeen') === null")
            # Another browser (or address, or device) with nothing stored sees the same checklist.
            other = browser.new_context(viewport={'width': 1440, 'height': 900}).new_page()
            other.goto(self.origin)
            other.locator('#username').fill('setup-owner')
            other.locator('#password').fill(PASSWORD)
            other.locator('#loginButton').click()
            other.wait_for_function("document.querySelector('#gettingStarted li.done:last-child')?.textContent.includes('Check simulation setup')")
            self.assertEqual(other.evaluate('localStorage.length'), 0)
            browser.close()

    def test_opening_simulation_setup_ticks_the_checklist_on_the_server(self):
        item = '#gettingStarted li:has-text("Check simulation setup")'
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            page = browser.new_page(viewport={'width': 1440, 'height': 900})
            self.create_administrator(page)
            page.locator('#skipConnectBtn').click()
            page.wait_for_function("document.body.classList.contains('setup-sophos')")
            page.locator('#skipSophosBtn').click()
            page.locator(item).wait_for()
            page.goto(self.origin + '/#/simulations/setup')
            page.wait_for_timeout(1500)
            page.goto(self.origin + '/#/lab')
            page.wait_for_function("document.querySelector('#gettingStarted li.done:last-child')?.textContent.includes('Check simulation setup')")
            self.assertIsNone(page.evaluate("localStorage.getItem('labops.simSetupSeen')"))
            # Dismiss is saved on the server too: a reload does not bring the card back.
            page.locator('[data-dismiss-checklist]').click()
            page.wait_for_function("document.querySelector('#gettingStarted').hidden")
            page.reload()
            page.locator('.nav-link[data-view="lab"]').wait_for()
            page.wait_for_timeout(1500)
            self.assertFalse(page.locator('#gettingStarted').is_visible())
            browser.close()

    def test_an_unanswered_address_is_explained(self):
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            page = browser.new_page(viewport={'width': 1440, 'height': 900})
            self.create_administrator(page)
            self.fill_connection(page, f'https://127.0.0.1:{free_port()}')
            page.locator('[data-result="problem"]').wait_for()
            self.assertIn('Nothing answered at that address', page.locator('[data-result="problem"]').inner_text())
            self.assertNotIn('Upstream operation failed', page.locator('#settings').inner_text())
            self.assertFalse(page.locator('#scopeCard').is_visible())
            browser.close()


if __name__ == '__main__':
    unittest.main()
