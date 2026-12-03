import base64
import json
import tempfile
import unittest
from pathlib import Path

from test_distribution import FakeProxmox, RealApiProcess
from test_guest_setup_journey import GUEST_PASSWORD, GUEST_USER, GuestFixture, GuestHandler

PASSWORD = 'Synthetic-Wizard-Password-42'
PHRASE = 'TURN ON WINRM IN 201'


class WinrmBootstrapTests(unittest.TestCase):
    """Turning WinRM on from LabOps, through the QEMU guest agent, with no step inside the guest.

    Proxmox runs one fixed script. The guest reports the certificate it created, and LabOps
    trusts the listener only when the certificate on the network is that one.
    """

    @classmethod
    def setUpClass(cls):
        cls.fake = FakeProxmox()
        cls.temp = tempfile.TemporaryDirectory(prefix='labops-winrm-')
        cls.root = Path(cls.temp.name)
        GuestHandler.requests = []
        cls.guest = GuestFixture(cls.root)
        cls.api = RealApiProcess(cls.fake, extra_env={
            'PROXMOX_URL': '', 'PROXMOX_TOKEN_ID': '', 'PROXMOX_TOKEN_SECRET': '', 'LABOPS_WINRM_CA_FILE': '',
            'LABOPS_SETTINGS_FILE': str(cls.root / 'settings.env'), 'LABOPS_TEST_ALLOW_LOOPBACK_PVE': 'true',
            'LABOPS_TEST_GUEST_FIXTURE_URL': f'https://127.0.0.1:{cls.guest.port}/wsman',
        }, state_file=cls.root / 'state.json')
        cls.api.create_browser_admin()
        secret = cls.fake.server.state['token_secret']
        for path, method, body in (
            ('/settings/proxmox', 'PUT', {'endpoint': cls.fake.url, 'tokenId': 'tester@pve!labops', 'tokenSecret': secret}),
            ('/settings/proxmox/scope', 'PUT', {'nodes': ['lab-a'], 'vmIds': [201], 'templateIds': [9000], 'storages': ['fast-lvm']}),
            ('/settings/proxmox/activate', 'POST', None),
        ):
            status, result = cls.api.browser_request(path, method=method, body=body)
            assert status == 200, result

    @classmethod
    def tearDownClass(cls):
        cls.api.close()
        cls.guest.close()
        cls.fake.close()
        cls.temp.cleanup()

    def call(self, path, method='GET', body=None):
        return self.api.browser_request(path, method=method, body=body)

    def turn_on(self, confirmation=PHRASE, **extra):
        return self.call('/vms/201/guest-setup/winrm', 'POST', {'confirmation': confirmation, **extra})

    def execs(self):
        return [item for item in self.fake.server.state['requests'] if item['path'].endswith('/agent/exec')]

    def test_01_it_needs_management_and_the_phrase(self):
        self.assertFalse(self.call('/vms/201/guest-setup')[1]['canEnableWinrm'])
        self.assertEqual(self.turn_on()[0], 403)
        status, _ = self.call('/settings/management', 'PUT', {'enabled': True, 'password': PASSWORD, 'confirmation': 'ENABLE MANAGEMENT'})
        self.assertEqual(status, 200)
        self.assertTrue(self.call('/vms/201/guest-setup')[1]['canEnableWinrm'])
        self.assertEqual(self.turn_on('yes')[0], 409)
        self.assertEqual(self.turn_on(command='whoami')[0], 400)
        self.assertEqual(self.api.request('/vms/201/guest-setup/winrm', method='POST', body={'confirmation': PHRASE})[0], 403)
        self.assertEqual(self.execs(), [])

    def test_02_a_token_without_the_permission_is_explained(self):
        self.fake.server.state['agent_exec_denied'] = True
        status, refused = self.turn_on()
        self.assertEqual(status, 409)
        self.assertIn('Fix permissions', refused['error'])
        self.fake.server.state['agent_exec_denied'] = False
        self.assertFalse(self.call('/vms/201/guest-setup')[1]['winrmSetupRunning'])

    def test_03_a_certificate_the_network_does_not_show_is_not_trusted(self):
        self.fake.server.state['agent_exec_status'] = {'exited': 1, 'exitcode': 0, 'out-data': 'LABOPS-WINRM ' + 'ab' * 32 + '\r\n'}
        status, result = self.turn_on()
        self.assertEqual(status, 200, result)
        self.assertEqual((result['winrmSetup'], result['trust']['mode'], result['ready']), ('different-certificate', 'none', False))

    def test_04_a_failed_script_is_reported_and_trusts_nothing(self):
        self.fake.server.state['agent_exec_status'] = {'exited': 1, 'exitcode': 1, 'err-data': 'Access is denied'}
        status, result = self.turn_on()
        self.assertEqual((result['winrmSetup'], result['trust']['mode']), ('script-failed', 'none'))

    def test_05_one_request_turns_it_on_and_confirms_the_certificate(self):
        before = len(self.execs())
        self.fake.server.state['agent_exec_status'] = {'exited': 1, 'exitcode': 0, 'out-data': f'LABOPS-WINRM {self.guest.fingerprint}\r\n'}
        status, result = self.turn_on()
        self.assertEqual(status, 200, result)
        self.assertEqual((result['winrmSetup'], result['trust']['mode'], result['trust']['fingerprint']), ('trusted', 'confirmed-certificate', self.guest.fingerprint))
        self.assertEqual(result['lastCheck']['connection']['state'], 'trusted')
        sent = self.execs()[before:]
        self.assertEqual(len(sent), 1)
        command = sent[0]['fields']['command']
        self.assertEqual(command[:4], ['powershell.exe', '-NoProfile', '-NonInteractive', '-EncodedCommand'])
        script = base64.b64decode(command[4]).decode('utf-16-le')
        for expected in ('Enable-PSRemoting', '-Transport HTTPS', '-LocalPort 5986', "'LABOPS-WINRM '"):
            self.assertIn(expected, script)
        # The script is fixed: nothing from the request reaches it, and it sets nothing insecure.
        for forbidden in ('AllowUnencrypted', 'Basic', '5985', 'whoami'):
            self.assertNotIn(forbidden, script)
        self.assertEqual(GuestHandler.requests, [])

    def test_06_the_sign_in_then_works_over_the_confirmed_connection(self):
        status, _ = self.call('/guest-credentials/vms/201', 'PUT', {'username': GUEST_USER, 'domain': '', 'password': GUEST_PASSWORD})
        self.assertEqual(status, 200)
        ready = self.call('/vms/201/guest-setup/check', 'POST')[1]
        self.assertEqual((ready['ready'], ready['lastCheck']['signIn']['state']), (True, 'accepted'))

    def test_07_a_setup_still_running_is_settled_by_the_next_check(self):
        self.call('/vms/201/guest-setup/certificate', 'DELETE')
        self.fake.server.state['agent_exec_status'] = {'exited': 0}
        status, result = self.turn_on()
        self.assertEqual((result['winrmSetup'], result['winrmSetupRunning'], result['trust']['mode']), ('still-running', True, 'none'))
        self.assertEqual(self.turn_on()[0], 409)
        self.fake.server.state['agent_exec_status'] = {'exited': 1, 'exitcode': 0, 'out-data': f'LABOPS-WINRM {self.guest.fingerprint}'}
        ready = self.call('/vms/201/guest-setup/check', 'POST')[1]
        self.assertEqual((ready['winrmSetupRunning'], ready['trust']['mode'], ready['lastCheck']['connection']['state']), (False, 'confirmed-certificate', 'trusted'))

    def test_08_linux_guests_are_refused(self):
        self.call('/vms/201/guest-setup/os', 'PUT', {'os': 'linux'})
        status, refused = self.turn_on()
        self.assertEqual(status, 409)
        self.assertIn('WinRM is for Windows', refused['error'])


if __name__ == '__main__':
    unittest.main()
