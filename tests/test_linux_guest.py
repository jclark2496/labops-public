import json
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

from test_distribution import FakeProxmox, RealApiProcess
from test_guest_setup_journey import GUEST_PASSWORD, GUEST_USER, GuestFixture, GuestHandler
from test_sophos_integration import CLIENT_ID, CLIENT_SECRET, VM_MAC, FakeSophos, now

PASSWORD = 'Synthetic-Wizard-Password-42'
ROOT = Path(__file__).resolve().parents[1]


class LinuxGuestTests(unittest.TestCase):
    """A Linux instance: reached over SSH, trusted by its confirmed host key, Sophos installed.

    The loopback fixture has no SSH server, so in test mode its certificate digest stands in for the
    host key. The confirm-then-verify logic, the sign-in check and the install job are the real code.
    The SSH transport itself (ssh-keyscan, Ansible over SSH) is not exercised here.
    """

    @classmethod
    def setUpClass(cls):
        cls.fake, cls.sophos = FakeProxmox(), FakeSophos()
        cls.temp = tempfile.TemporaryDirectory(prefix='labops-linux-')
        cls.root = Path(cls.temp.name)
        GuestHandler.requests = []
        cls.guest = GuestFixture(cls.root)
        cls.api = RealApiProcess(cls.fake, extra_env={
            'PROXMOX_URL': '', 'PROXMOX_TOKEN_ID': '', 'PROXMOX_TOKEN_SECRET': '', 'LABOPS_WINRM_CA_FILE': '',
            'LABOPS_SETTINGS_FILE': str(cls.root / 'settings.env'), 'LABOPS_TEST_ALLOW_LOOPBACK_PVE': 'true',
            'LABOPS_TEST_GUEST_FIXTURE_URL': f'https://127.0.0.1:{cls.guest.port}/ssh',
            'LABOPS_TEST_SOPHOS_URL': cls.sophos.url, 'LABOPS_TEST_SOPHOS_POLL_MS': '80', 'LABOPS_TEST_SOPHOS_WAIT_MS': '4000',
        }, state_file=cls.root / 'state.json')
        cls.api.create_browser_admin()
        secret = cls.fake.server.state['token_secret']
        for path, method, body in (
            ('/settings/proxmox', 'PUT', {'endpoint': cls.fake.url, 'tokenId': 'tester@pve!labops', 'tokenSecret': secret}),
            ('/settings/proxmox/scope', 'PUT', {'nodes': ['lab-a'], 'vmIds': [201], 'templateIds': [9000], 'storages': ['fast-lvm']}),
            ('/settings/proxmox/activate', 'POST', None),
            ('/settings/management', 'PUT', {'enabled': True, 'password': PASSWORD, 'confirmation': 'ENABLE MANAGEMENT'}),
            ('/sophos/connection', 'PUT', {'clientId': CLIENT_ID, 'clientSecret': CLIENT_SECRET, 'password': PASSWORD}),
            ('/guest-credentials/vms/201', 'PUT', {'username': GUEST_USER, 'domain': '', 'password': GUEST_PASSWORD}),
        ):
            status, result = cls.api.browser_request(path, method=method, body=body)
            assert status == 200, result

    @classmethod
    def tearDownClass(cls):
        cls.api.close()
        output = cls.api.captured_output
        for item in (cls.guest, cls.sophos, cls.fake):
            item.close()
        cls.temp.cleanup()
        for secret in (GUEST_PASSWORD, CLIENT_SECRET, 'token-linux'):
            assert secret not in output, secret

    def call(self, path, method='GET', body=None):
        return self.api.browser_request(path, method=method, body=body)

    def wait(self, task_id):
        deadline = time.time() + 8
        while time.time() < deadline:
            task = self.call(f'/tasks/{task_id}')[1]['task']
            if task['state'] in ('complete', 'manual-reconciliation'):
                return task
            time.sleep(0.05)
        self.fail('task did not settle')

    def test_01_choosing_linux_drops_windows_trust_and_asks_for_a_host_key(self):
        ready = self.call('/vms/201/guest-setup')[1]
        self.assertEqual(ready['os'], {'value': 'windows', 'source': 'default'})
        self.assertEqual(self.call('/vms/201/guest-setup/certificate', 'PUT', {'fingerprint': self.guest.fingerprint})[0], 200)
        self.assertEqual(self.call('/vms/201/guest-setup/os', 'PUT', {'os': 'solaris'})[0], 400)
        status, ready = self.call('/vms/201/guest-setup/os', 'PUT', {'os': 'linux'})
        self.assertEqual(status, 200)
        self.assertEqual((ready['os'], ready['trust']['mode'], ready['ready']), ({'value': 'linux', 'source': 'chosen'}, 'none', False))
        status, refused = self.call('/vms/201/sophos/install', 'POST', {'confirmation': 'INSTALL SOPHOS ON 201'})
        self.assertEqual(status, 409)
        self.assertEqual(GuestHandler.requests, [])

    def test_02_the_host_key_is_shown_confirmed_and_then_required(self):
        status, ready = self.call('/vms/201/guest-setup/check', 'POST')
        self.assertEqual(status, 200)
        connection = ready['lastCheck']['connection']
        self.assertEqual(connection['state'], 'certificate-unconfirmed')
        self.assertTrue(connection['certificate']['ssh'].startswith('SHA256:'))
        self.assertEqual(connection['certificate']['keyType'], 'ssh-ed25519')
        self.assertEqual(GuestHandler.requests, [])
        self.assertEqual(self.call('/vms/201/guest-setup/certificate', 'PUT', {'fingerprint': 'ab' * 32})[0], 409)
        status, ready = self.call('/vms/201/guest-setup/certificate', 'PUT', {'fingerprint': connection['certificate']['fingerprint']})
        self.assertEqual(status, 200)
        self.assertEqual((ready['trust']['mode'], ready['trust']['ssh'], ready['ready']), ('ssh-host-key', connection['certificate']['ssh'], True))
        record = json.loads((self.root / 'guest-setup.json').read_text())['targets']['vm:201']
        self.assertEqual(record['os'], 'linux')
        self.assertRegex(record['sshHostKey'], r'^ssh-ed25519 [A-Za-z0-9+/=]+$')
        self.assertNotIn('certSha256', record)

    def test_03_the_check_signs_in_over_the_verified_connection(self):
        status, ready = self.call('/vms/201/guest-setup/check', 'POST')
        self.assertEqual((ready['lastCheck']['connection']['state'], ready['lastCheck']['signIn']['state']), ('trusted', 'accepted'))
        self.assertEqual(GuestHandler.requests[-1], {'accepted': True, 'body': {'outcome': 'sign-in-check', 'options': [], 'vmid': 201, 'os': 'linux'}})

    def test_04_windows_changes_are_refused_for_a_linux_guest(self):
        status, refused = self.call('/lab-bench/vms/201/configure', 'POST', {'profile': 'unmanaged', 'options': ['rdp'], 'confirmation': 'DEPLOY LAB BENCH 201'})
        self.assertEqual((status, refused['error']), (409, 'These guest changes are for Windows. This instance is set up as Linux.'))

    def test_05_sophos_installs_with_the_linux_installer_and_enrollment_is_checked(self):
        status, started = self.call('/vms/201/sophos/install', 'POST', {'confirmation': 'INSTALL SOPHOS ON 201'})
        self.assertEqual(status, 202, started)
        time.sleep(0.3)
        self.assertEqual(GuestHandler.requests[-1]['body'], {'outcome': 'sophos-install', 'options': [], 'vmid': 201, 'os': 'linux', 'group': 'LabOps', 'goldImage': False, 'installers': 1})
        self.sophos.endpoints = [self.sophos.endpoint('ep-linux', VM_MAC, now(5), hostname='ubuntu-lab')]
        task = self.wait(started['task']['id'])
        self.assertEqual((task['outcome'], task['progress']['status'], task['selectedOptions']), ('ok', 'enrolled-healthy', ['linux']))
        self.assertTrue(any(item['query'] == 'platforms=linux' for item in self.sophos.requests if item['path'] == '/endpoint/v1/downloads'))
        self.assertEqual(self.sophos.writes(), [])

    def test_06_a_linux_template_is_deregistered_and_not_waited_for(self):
        self.sophos.endpoints = []
        status, started = self.call('/vms/201/sophos/install', 'POST', {'confirmation': 'INSTALL SOPHOS ON 201', 'goldImage': True})
        self.assertEqual(status, 202, started)
        task = self.wait(started['task']['id'])
        self.assertEqual((task['outcome'], task['progress']['status']), ('ok', 'installed-deregistered'))
        self.assertIn('will not appear in Sophos until a clone', task['recoveryNote'])
        self.assertTrue(GuestHandler.requests[-1]['body']['goldImage'])

    def test_07_a_changed_host_key_stops_the_job(self):
        port = self.guest.port
        self.guest.close()
        self.__class__.guest = GuestFixture(self.root, port, 'replaced')
        sent = len(GuestHandler.requests)
        self.assertEqual(self.call('/vms/201/guest-setup/check', 'POST')[1]['lastCheck']['connection']['state'], 'certificate-changed')
        status, started = self.call('/vms/201/sophos/install', 'POST', {'confirmation': 'INSTALL SOPHOS ON 201'})
        self.assertEqual(status, 202)
        self.assertEqual(self.wait(started['task']['id'])['outcome'], 'failed')
        self.assertEqual(len(GuestHandler.requests), sent)

    def test_08_the_runner_keeps_linux_and_windows_trust_apart(self):
        runner = str(ROOT / 'scripts' / 'lab-bench-guest-runner.js')
        base = {'vmid': 201, 'address': '192.0.2.10', 'options': [], 'providers': {}, 'jobType': 'sign-in-check',
                'credential': {'username': 'u', 'password': 'p', 'domain': '', 'transport': 'ntlm'}}
        key = 'ssh-ed25519 ' + 'A' * 68
        for extra in ({'os': 'linux', 'trust': {'mode': 'pin', 'sha256': 'a' * 64}}, {'os': 'windows', 'trust': {'mode': 'ssh', 'hostKey': key}},
                      {'os': 'linux', 'trust': {'mode': 'ssh', 'hostKey': 'ssh-ed25519 short'}}, {'os': 'linux', 'trust': {'mode': 'ssh', 'hostKey': key}, 'jobType': 'lab-bench-configure', 'options': ['rdp']}):
            result = subprocess.run(['node', runner], input=json.dumps({**base, **extra}), capture_output=True, text=True, timeout=10)
            self.assertEqual(result.returncode, 1, extra)
        source = (ROOT / 'scripts' / 'lab-bench-guest-runner.js').read_text()
        self.assertIn('PubkeyAuthentication=no', source)
        self.assertIn('UserKnownHostsFile=${hosts.file}', source)

    def test_09_the_image_packages_what_ssh_needs(self):
        dockerfile = (ROOT / 'api' / 'Dockerfile').read_text()
        self.assertIn('openssh-client sshpass', dockerfile)
        for name in ('sophos-install-linux.yml', 'guest-sign-in-check-linux.yml', 'sophos-install-windows.yml'):
            self.assertIn(f'proxmox/ansible/{name} /proxmox/ansible/{name}', dockerfile)
        install = (ROOT / 'proxmox' / 'ansible' / 'sophos-install-linux.yml').read_text()
        self.assertIn('no_log: true', install)
        self.assertIn("--proto '=https'", install)
        self.assertIn('registerCentral --deregister', install)


if __name__ == '__main__':
    unittest.main()
