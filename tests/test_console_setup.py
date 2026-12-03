import json
import tempfile
import time
import unittest
from pathlib import Path

from test_distribution import FakeGuacamole, FakeProxmox, RealApiProcess

SIGN_IN = {'username': 'lab-admin', 'domain': '', 'password': 'Synthetic-Guest-Password-73'}
VNC_PASSWORD = 'synthetic-vnc-secret-91'  # gitleaks:allow (synthetic test fixture)


class ConsoleSetupFromBrowserTests(unittest.TestCase):
    """Remote console and Windows sign-in set up by an administrator, with no server files.

    The API has a console broker (as the Compose install always does) but LABOPS_CONSOLE_ENABLED
    is false, no console credentials file is used, and no encryption key is configured.
    """

    @classmethod
    def setUpClass(cls):
        cls.pve, cls.guac = FakeProxmox(), FakeGuacamole()
        cls.temp = tempfile.TemporaryDirectory(prefix='labops-console-setup-')
        cls.root = Path(cls.temp.name)
        cls.api = cls.start()
        cls.api.create_browser_admin()

    @classmethod
    def start(cls):
        return RealApiProcess(cls.pve, {
            'LABOPS_CONSOLE_ENABLED': 'false', 'LABOPS_CONSOLE_TTL_MS': '150',
            'LABOPS_CONSOLE_CREDENTIALS_FILE': '', 'LABOPS_GUEST_CREDENTIAL_KEY_FILE': '',
            'GUACAMOLE_INTERNAL_URL': cls.guac.url, 'GUACAMOLE_CA_FILE': str(cls.guac.ca),
            'GUAC_ADMIN_USER': cls.guac.server.state['admin_user'],
            'GUAC_ADMIN_PASSWORD': cls.guac.server.state['admin_password'],
        }, state_file=cls.root / 'state.json')

    @classmethod
    def tearDownClass(cls):
        cls.api.close()
        output = cls.api.captured_output
        for secret in (SIGN_IN['password'], VNC_PASSWORD, cls.guac.server.state['admin_password']):
            assert secret not in output
        cls.guac.close()
        cls.pve.close()
        cls.temp.cleanup()

    def target(self, method='GET', body=None, vmid=201):
        return self.api.browser_request(f'/vms/{vmid}/console-target', method=method, body=body)

    def open(self):
        return self.api.request('/vms/201/console-sessions', 'POST', {'confirmation': 'OPEN CONSOLE 201'})

    def test_01_nothing_is_set_up_and_opening_says_so(self):
        status, config = self.api.request('/config')
        self.assertTrue(config['capabilities']['console'])
        status, denied = self.api.request('/vms/201/console-target')
        self.assertEqual((status, denied['error']), (403, 'Administrator session required'))
        status, state = self.target()
        self.assertEqual((status, state['state'], state['broker']), (200, 'not-configured', True))
        before = len(self.guac.server.state['requests'])
        status, result = self.open()
        self.assertEqual(status, 404)
        self.assertEqual(len(self.guac.server.state['requests']), before)
        self.assertFalse((self.root / 'guest-credential.key').exists())

    def test_02_addresses_and_sign_ins_are_validated(self):
        cases = (
            ({'protocol': 'ssh', 'hostname': '192.0.2.44'}, 400),
            ({'protocol': 'rdp', 'hostname': '192.0.2.44'}, 400),
            ({'protocol': 'rdp', 'hostname': '127.0.0.1', 'username': 'a', 'password': 'b'}, 400),
            ({'protocol': 'rdp', 'hostname': 'guacamole', 'username': 'a', 'password': 'b'}, 400),
            ({'protocol': 'rdp', 'hostname': '169.254.169.254', 'username': 'a', 'password': 'b'}, 400),
            ({'protocol': 'rdp', 'hostname': '192.0.2.44', 'port': 70000, 'username': 'a', 'password': 'b'}, 400),
            ({'protocol': 'rdp', 'hostname': '192.0.2.44', 'username': 'a', 'password': 'b', 'ignoreCert': True}, 400),
            ({'protocol': 'vnc', 'hostname': '192.0.2.44', 'useSavedSignIn': True}, 400),
            ({'protocol': 'vnc', 'hostname': '192.0.2.44', 'password': VNC_PASSWORD, 'acceptSelfSignedCertificate': True}, 400),
            ({'protocol': 'rdp', 'hostname': '192.0.2.44', 'username': 'a', 'password': 'b', 'acceptSelfSignedCertificate': 'yes'}, 400),
            ({'protocol': 'rdp', 'hostname': '192.0.2.44', 'useSavedSignIn': True}, 409),
        )
        for body, expected in cases:
            with self.subTest(body=body):
                status, result = self.target('PUT', body)
                self.assertEqual(status, expected, result)
        status, _ = self.target('PUT', {'protocol': 'vnc', 'hostname': '192.0.2.44', 'password': VNC_PASSWORD}, vmid=999)
        self.assertIn(status, (400, 403, 404))

    def test_03_saving_a_sign_in_creates_an_owner_only_key(self):
        status, saved = self.api.browser_request('/guest-credentials/vms/201', method='PUT', body=SIGN_IN)
        self.assertEqual((status, saved['state']), (200, 'saved'))
        key = self.root / 'guest-credential.key'
        self.assertEqual(key.stat().st_size, 32)
        self.assertEqual(key.stat().st_mode & 0o777, 0o600)
        store = (self.root / 'guest-credentials.enc.json').read_text()
        self.assertNotIn(SIGN_IN['password'], store)
        self.assertNotIn(SIGN_IN['username'], store)
        self.assertNotIn(SIGN_IN['password'], json.dumps(saved))

    def test_04_rdp_console_uses_the_saved_sign_in_and_cleans_up(self):
        status, saved = self.target('PUT', {'protocol': 'rdp', 'hostname': '192.0.2.44', 'useSavedSignIn': True})
        self.assertEqual(status, 200, saved)
        self.assertEqual((saved['state'], saved['source'], saved['protocol'], saved['hostname'], saved['port'], saved['signIn']),
                         ('saved', 'browser', 'rdp', '192.0.2.44', 3389, 'saved-windows-sign-in'))
        self.assertNotIn(SIGN_IN['password'], json.dumps(saved))
        status, result = self.open()
        self.assertEqual(status, 201, result)
        self.assertNotIn(SIGN_IN['password'], json.dumps(result))
        connection = list(self.guac.server.state['connections'].values())[-1]
        self.assertEqual(connection['protocol'], 'rdp')
        parameters = connection['parameters']
        self.assertEqual((parameters['hostname'], parameters['port'], parameters['username'], parameters['password'], parameters['ignore-cert']),
                         ('192.0.2.44', '3389', SIGN_IN['username'], SIGN_IN['password'], 'false'))
        self.assertFalse(saved['acceptSelfSignedCertificate'])
        username = self.guac.server.state['scoped_logins'][-1]
        deadline = time.time() + 3
        while time.time() < deadline and username not in self.guac.server.state['deleted_users']:
            time.sleep(0.03)
        self.assertIn(username, self.guac.server.state['deleted_users'])

    def test_04b_the_certificate_check_is_skipped_only_where_an_administrator_asked(self):
        status, saved = self.target('PUT', {'protocol': 'rdp', 'hostname': '192.0.2.44', 'useSavedSignIn': True, 'acceptSelfSignedCertificate': True})
        self.assertEqual((status, saved['acceptSelfSignedCertificate']), (200, True))
        status, result = self.open()
        self.assertEqual(status, 201, result)
        self.assertEqual(list(self.guac.server.state['connections'].values())[-1]['parameters']['ignore-cert'], 'true')
        # Saving again without the choice puts the check back.
        status, saved = self.target('PUT', {'protocol': 'rdp', 'hostname': '192.0.2.44', 'useSavedSignIn': True})
        self.assertFalse(saved['acceptSelfSignedCertificate'])
        time.sleep(0.4)
        status, result = self.open()
        self.assertEqual(status, 201, result)
        self.assertEqual(list(self.guac.server.state['connections'].values())[-1]['parameters']['ignore-cert'], 'false')

    def test_05_settings_survive_a_restart_and_can_be_replaced_or_removed(self):
        self.api.close()
        self.__class__.api = self.start()
        origin = f'http://127.0.0.1:{self.api.port}'
        status, login, headers = self.api._browser_exchange('/auth/login', 'POST', {
            'username': 'wizard-admin', 'password': 'Synthetic-Wizard-Password-42'}, {'Origin': origin, 'X-Forwarded-Proto': 'http'})
        self.assertEqual(status, 200)
        self.api.browser_cookie, self.api.browser_csrf, self.api.browser_origin = headers['Set-Cookie'].split(';', 1)[0], login['csrfToken'], origin
        status, state = self.target()
        self.assertEqual((state['state'], state['signIn']), ('saved', 'saved-windows-sign-in'))
        status, replaced = self.target('PUT', {'protocol': 'vnc', 'hostname': 'lab-vm.example', 'port': 5901, 'password': VNC_PASSWORD})
        self.assertEqual((status, replaced['protocol'], replaced['port'], replaced['signIn']), (200, 'vnc', 5901, 'password'))
        self.assertNotIn(VNC_PASSWORD, (self.root / 'guest-credentials.enc.json').read_text())
        status, result = self.open()
        self.assertEqual(status, 201, result)
        self.assertEqual(list(self.guac.server.state['connections'].values())[-1]['parameters']['password'], VNC_PASSWORD)
        status, removed = self.target('DELETE')
        self.assertEqual((status, removed['state']), (200, 'not-configured'))
        status, _ = self.open()
        self.assertEqual(status, 404)
        # The Windows sign-in is a separate record and is still there.
        status, sign_in = self.api.browser_request('/guest-credentials/vms/201')
        self.assertEqual(sign_in['state'], 'saved')


if __name__ == '__main__':
    unittest.main()
