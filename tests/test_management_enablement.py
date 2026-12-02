import json
import tempfile
import unittest
from pathlib import Path

from test_distribution import FakeProxmox, RealApiProcess

PASSWORD = 'Synthetic-Wizard-Password-42'
PHRASE = 'ENABLE MANAGEMENT'


class ManagementEnablementTests(unittest.TestCase):
    """From a connected, read-only installation to one that can make changes.

    The connection is made through the browser routes, as a new install does it. The fake
    Proxmox records every request, so these tests can show that connecting and switching
    management on send Proxmox nothing but reads.
    """

    @classmethod
    def setUpClass(cls):
        cls.fake = FakeProxmox()
        cls.temp = tempfile.TemporaryDirectory(prefix='labops-management-')
        cls.settings = Path(cls.temp.name) / 'settings.env'
        cls.state_file = Path(cls.temp.name) / 'state.json'
        cls.api = cls.start()
        cls.api.create_browser_admin()
        cls.secret = cls.fake.server.state['token_secret']
        status, _ = cls.api.browser_request('/settings/proxmox', method='PUT', body={
            'endpoint': cls.fake.url, 'tokenId': 'tester@pve!labops', 'tokenSecret': cls.secret})
        assert status == 200
        status, _ = cls.api.browser_request('/settings/proxmox/scope', method='PUT', body={
            'nodes': ['lab-a'], 'vmIds': [201], 'templateIds': [9000], 'storages': ['fast-lvm']})
        assert status == 200
        status, activated = cls.api.browser_request('/settings/proxmox/activate', method='POST')
        assert status == 200 and activated['activation'] == 'active'

    @classmethod
    def start(cls):
        # The environment asks for mutations and a wide delete allowlist. Neither may take effect
        # for a browser-managed connection; only the browser switch does.
        return RealApiProcess(cls.fake, extra_env={
            'PROXMOX_URL': '', 'PROXMOX_TOKEN_ID': '', 'PROXMOX_TOKEN_SECRET': '',
            'LABOPS_MUTATIONS_ENABLED': 'true', 'LABOPS_ALLOWED_DELETE_VM_IDS': '100-999',
            'LABOPS_SETTINGS_FILE': str(cls.settings),
            'LABOPS_TEST_ALLOW_LOOPBACK_PVE': 'true',
        }, state_file=cls.state_file)

    @classmethod
    def tearDownClass(cls):
        cls.api.close()
        assert cls.secret not in cls.api.captured_output
        cls.fake.close()
        cls.temp.cleanup()

    def writes(self):
        return [item for item in self.fake.server.state['requests'] if item['method'] != 'GET']

    def manage(self, **body):
        return self.api.browser_request('/settings/management', method='PUT', body=body)

    def enable(self, **extra):
        return self.manage(enabled=True, password=PASSWORD, confirmation=PHRASE, **extra)

    def test_01_connected_installation_is_read_only_and_says_what_is_needed(self):
        status, config = self.api.request('/config')
        self.assertFalse(config['mutationsEnabled'])
        self.assertFalse(config['capabilities']['delete'])
        status, denied = self.api.request('/settings/management')
        self.assertEqual((status, denied['error']), (403, 'Administrator session required'))
        status, management = self.api.browser_request('/settings/management')
        self.assertEqual(status, 200)
        self.assertTrue(management['controllable'])
        self.assertFalse(management['enabled'])
        self.assertEqual(management['confirmation'], PHRASE)
        # 201 (a VM) and 202 (a container) occupy 200-299, so the first free block is offered.
        self.assertEqual(management['suggestedRange'], {'first': 300, 'last': 399})
        self.assertEqual(management['privileges']['state'], 'known')
        missing = {action['id']: action['missing'] for action in management['privileges']['actions']}
        self.assertEqual(missing['power'], ['VM.PowerMgmt'])
        self.assertIn('VM.Clone', missing['deploy'])
        status, refused = self.api.request('/vms/201/actions', 'POST', {'action': 'start', 'confirmation': 'START 201'})
        self.assertEqual(status, 403)
        self.assertEqual(self.writes(), [])

    def test_02_switching_on_needs_a_session_the_phrase_the_password_and_a_safe_range(self):
        status, _ = self.api.request('/settings/management', 'PUT', {'enabled': True, 'password': PASSWORD, 'confirmation': PHRASE})
        self.assertEqual(status, 403)
        cases = (
            ({'enabled': True, 'password': PASSWORD, 'confirmation': 'enable management'}, 400),
            ({'enabled': True, 'password': 'not-the-password-at-all', 'confirmation': PHRASE}, 403),
            ({'enabled': True, 'password': PASSWORD, 'confirmation': PHRASE, 'mutations': 'all'}, 400),
            ({'enabled': True, 'password': PASSWORD, 'confirmation': PHRASE, 'newInstanceIds': {'first': 200, 'last': 299}}, 409),
            ({'enabled': True, 'password': PASSWORD, 'confirmation': PHRASE, 'newInstanceIds': {'first': 8990, 'last': 9010}}, 409),
            ({'enabled': True, 'password': PASSWORD, 'confirmation': PHRASE, 'newInstanceIds': {'first': 50, 'last': 60}}, 400),
            ({'enabled': True, 'password': PASSWORD, 'confirmation': PHRASE, 'deleteNewInstances': True}, 400),
        )
        for body, expected in cases:
            with self.subTest(body={key: value for key, value in body.items() if key != 'password'}):
                status, result = self.manage(**body)
                self.assertEqual(status, expected, result)
                self.assertNotIn(PASSWORD, json.dumps(result))
        self.assertIn('LABOPS_MUTATIONS_ENABLED=false', self.settings.read_text())
        self.assertFalse(self.api.request('/config')[1]['mutationsEnabled'])

    def test_03_switching_on_changes_nothing_in_proxmox_and_scopes_what_follows(self):
        status, management = self.enable(newInstanceIds={'first': 250, 'last': 259}, deleteNewInstances=True)
        self.assertEqual(status, 200, management)
        self.assertTrue(management['enabled'])
        self.assertEqual(management['newInstanceIds'], '250-259')
        self.assertTrue(management['deleteNewInstances'])
        self.assertEqual(self.writes(), [])
        text = self.settings.read_text()
        self.assertIn('LABOPS_MUTATIONS_ENABLED=true', text)
        self.assertIn('LABOPS_NEW_VM_IDS=250-259', text)
        self.assertNotIn(PASSWORD, text)
        status, config = self.api.request('/config')
        self.assertTrue(config['mutationsEnabled'])
        self.assertTrue(config['capabilities']['delete'])

        # An existing VM in scope can be started; it cannot be deleted, because deleting is limited
        # to the range for new instances, whatever the environment's allowlist says.
        status, started = self.api.request('/vms/201/actions', 'POST', {'action': 'start', 'confirmation': 'START 201'})
        self.assertEqual(status, 202, started)
        status, refused = self.api.request('/vms/201', 'DELETE', {'confirmation': 'DELETE VM 201'})
        self.assertEqual(status, 403)
        self.assertIn('outside the deletion allowlist', refused['error'])
        # A new instance may be made inside the range and nowhere else.
        clone = {'name': 'made-by-labops', 'node': 'lab-a', 'storage': 'fast-lvm', 'cores': 2, 'memory': 2048, 'full': False}
        status, outside = self.api.request('/templates/9000/clone', 'POST', {**clone, 'targetVmid': 400, 'confirmation': 'CLONE 9000 TO 400'})
        self.assertIn(status, (400, 403), outside)
        status, made = self.api.request('/templates/9000/clone', 'POST', {**clone, 'targetVmid': 250, 'confirmation': 'CLONE 9000 TO 250'})
        self.assertEqual(status, 202, made)
        self.assertEqual({(item['method'], item['path']) for item in self.writes()} - {('PUT', '/nodes/lab-a/qemu/250/config')},
                         {('POST', '/nodes/lab-a/qemu/201/status/start'), ('POST', '/nodes/lab-a/qemu/9000/clone')})

    def test_04_the_switch_survives_a_restart(self):
        self.api.close()
        self.__class__.api = self.start()
        status, config = self.api.request('/config')
        self.assertTrue(config['mutationsEnabled'])

    def test_05_changing_what_labops_can_see_returns_it_to_read_only(self):
        self.login()
        status, _ = self.api.browser_request('/settings/proxmox/scope', method='PUT', body={
            'nodes': ['lab-a'], 'vmIds': [201], 'templateIds': [9000], 'storages': ['fast-lvm', 'iso-library']})
        self.assertEqual(status, 200)
        status, activated = self.api.browser_request('/settings/proxmox/activate', method='POST')
        self.assertEqual(status, 200)
        status, config = self.api.request('/config')
        self.assertFalse(config['mutationsEnabled'])
        self.assertFalse(config['capabilities']['delete'])
        text = self.settings.read_text()
        self.assertIn('LABOPS_MUTATIONS_ENABLED=false', text)
        # The range is kept so instances made in it stay visible, and re-enabling does not need it to be empty again.
        self.assertIn('LABOPS_NEW_VM_IDS=250-259', text)
        status, management = self.enable(newInstanceIds={'first': 250, 'last': 259})
        self.assertEqual(status, 200, management)
        self.assertFalse(management['deleteNewInstances'])

    def test_06_switching_off_is_one_request_and_needs_no_password(self):
        self.login()
        status, management = self.manage(enabled=False)
        self.assertEqual(status, 200)
        self.assertFalse(management['enabled'])
        self.assertEqual(management['newInstanceIds'], '250-259')
        status, refused = self.api.request('/vms/201/actions', 'POST', {'action': 'start', 'confirmation': 'START 201'})
        self.assertEqual(status, 403)

    def test_07_the_switch_does_not_depend_on_looking_the_host_name_up_again(self):
        # Reported from a live install: the host name could not be resolved at the moment
        # management was switched on, although the connection itself was working. The switch
        # must reuse the address the active connection was applied with.
        source = (Path(__file__).resolve().parents[1] / 'api/server.js').read_text()
        start = source.index('async function setManagement(')
        body = source[start:source.index('\nfunction ', start + 1)]
        self.assertNotIn('validatedProxmoxOrigin', body)
        self.assertNotIn('dns.', body)
        self.assertIn('activeConnection.address', body)

    def login(self):
        if getattr(self.api, 'browser_cookie', None):
            return
        origin = f'http://127.0.0.1:{self.api.port}'
        status, result, headers = self.api._browser_exchange('/auth/login', 'POST', {
            'username': 'wizard-admin', 'password': PASSWORD}, {'Origin': origin, 'X-Forwarded-Proto': 'http'})
        self.assertEqual(status, 200, result)
        self.api.browser_cookie = headers['Set-Cookie'].split(';', 1)[0]
        self.api.browser_csrf = result['csrfToken']
        self.api.browser_origin = origin


if __name__ == '__main__':
    unittest.main()
