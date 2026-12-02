import base64
import hashlib
import json
import ssl
import subprocess
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from test_distribution import FakeProxmox, RealApiProcess

PASSWORD = 'Synthetic-Wizard-Password-42'
PHRASE = 'ENABLE MANAGEMENT'
GUEST_USER, GUEST_PASSWORD = 'lab-admin', 'fixture-guest-password-never-persist'


class GuestHandler(BaseHTTPRequestHandler):
    """Stands in for a Windows guest's WinRM HTTPS listener. It accepts one sign-in only."""
    requests = []

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get('content-length', '0'))))
        expected = 'Basic ' + base64.b64encode(f'{GUEST_USER}:{GUEST_PASSWORD}'.encode()).decode()
        accepted = self.headers.get('authorization') == expected
        self.__class__.requests.append({'accepted': accepted, 'body': body})
        self.send_response(200 if accepted else 401)
        self.end_headers()
        self.wfile.write(b'{}')

    def log_message(self, *_):
        pass


class GuestFixture:
    def __init__(self, root, port=0, name='first'):
        key, self.cert = root / f'{name}.key', root / f'{name}.crt'
        subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=WIN-LAB-01',
                        '-keyout', str(key), '-out', str(self.cert)], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.fingerprint = hashlib.sha256(ssl.PEM_cert_to_DER_cert(self.cert.read_text())).hexdigest()
        self.server = ThreadingHTTPServer(('127.0.0.1', port), GuestHandler)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(self.cert, key)
        self.server.socket = context.wrap_socket(self.server.socket, server_side=True)
        self.port = self.server.server_port
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()


class GuestSetupJourneyTests(unittest.TestCase):
    """connect -> authorize management -> resolve prerequisites -> review -> execute -> result.

    The connection is made through the browser routes. No guest-job switch, guest-job ID list or
    WinRM certificate authority is configured anywhere: management is the only authorization, and
    the guest's certificate is confirmed by fingerprint. The guest is a loopback HTTPS fixture.
    """

    @classmethod
    def setUpClass(cls):
        cls.fake = FakeProxmox()
        cls.temp = tempfile.TemporaryDirectory(prefix='labops-guest-setup-')
        cls.root = Path(cls.temp.name)
        cls.settings, cls.state_file = cls.root / 'settings.env', cls.root / 'state.json'
        GuestHandler.requests = []
        cls.guest = GuestFixture(cls.root)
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
        return RealApiProcess(cls.fake, extra_env={
            'PROXMOX_URL': '', 'PROXMOX_TOKEN_ID': '', 'PROXMOX_TOKEN_SECRET': '',
            'LABOPS_GUEST_JOBS_ENABLED': 'false', 'LABOPS_GUEST_JOB_VM_IDS': '', 'LABOPS_WINRM_CA_FILE': '',
            'LABOPS_SETTINGS_FILE': str(cls.settings), 'LABOPS_TEST_ALLOW_LOOPBACK_PVE': 'true',
            'LABOPS_TEST_GUEST_FIXTURE_URL': f'https://127.0.0.1:{cls.guest.port}/wsman',
        }, state_file=cls.state_file)

    @classmethod
    def tearDownClass(cls):
        cls.api.close()
        output = cls.api.captured_output
        cls.guest.close()
        cls.fake.close()
        cls.temp.cleanup()
        assert cls.secret not in output and GUEST_PASSWORD not in output

    def restart(self):
        self.api.close()
        self.__class__.api = self.start()
        origin = f'http://127.0.0.1:{self.api.port}'
        status, result, headers = self.api._browser_exchange('/auth/login', 'POST', {
            'username': 'wizard-admin', 'password': PASSWORD}, {'Origin': origin, 'X-Forwarded-Proto': 'http'})
        self.assertEqual(status, 200, result)
        self.api.browser_cookie = headers['Set-Cookie'].split(';', 1)[0]
        self.api.browser_csrf = result['csrfToken']
        self.api.browser_origin = origin

    def get(self, path):
        status, result = self.api.browser_request(path)
        self.assertEqual(status, 200, result)
        return result

    def setup(self, part='', method='GET', body=None):
        return self.api.browser_request(f'/vms/201/guest-setup{part}', method=method, body=body)

    def configure(self, options=('sleep',), confirmation='DEPLOY LAB BENCH 201', vmid=201):
        return self.api.browser_request(f'/lab-bench/vms/{vmid}/configure', method='POST', body={
            'profile': 'unmanaged', 'options': list(options), 'confirmation': confirmation})

    def enable(self):
        return self.api.browser_request('/settings/management', method='PUT', body={
            'enabled': True, 'password': PASSWORD, 'confirmation': PHRASE})

    def save_sign_in(self, password):
        status, saved = self.api.browser_request('/guest-credentials/vms/201', method='PUT', body={
            'username': GUEST_USER, 'domain': '', 'password': password})
        self.assertEqual((status, saved['state']), (200, 'saved'))

    def wait(self, task_id):
        deadline = time.time() + 8
        while time.time() < deadline:
            task = self.get(f'/tasks/{task_id}')['task']
            if task['state'] in ('complete', 'manual-reconciliation'):
                return task
            time.sleep(0.05)
        self.fail('guest job did not settle')

    def proxmox_writes(self):
        return [item for item in self.fake.server.state['requests'] if item['method'] != 'GET']

    def test_01_connected_and_read_only_names_management_as_the_one_thing_missing(self):
        status, ready = self.setup()
        self.assertEqual(status, 200)
        self.assertEqual(ready['authorization'], {'source': 'management', 'state': 'management-off'})
        self.assertEqual((ready['running'], ready['signIn']['state'], ready['trust']['mode'], ready['ready']), (True, 'missing', 'none', False))
        self.assertIsNone(ready['lastCheck'])
        status, refused = self.configure()
        self.assertEqual((status, refused['error']), (403, 'Management is off, so LabOps cannot change this guest'))
        # Reading the certificate is allowed while read-only. It is a handshake, not a request.
        status, checked = self.setup('/check', 'POST')
        self.assertEqual(status, 200)
        self.assertEqual(checked['lastCheck']['connection']['state'], 'certificate-unconfirmed')
        self.assertEqual(checked['lastCheck']['connection']['certificate']['fingerprint'], self.guest.fingerprint)
        self.assertEqual(checked['lastCheck']['signIn'], {'state': 'not-checked', 'reason': 'no-sign-in'})
        self.assertEqual(GuestHandler.requests, [])
        status, denied = self.api.request('/vms/201/guest-setup')
        self.assertEqual((status, denied['error']), (403, 'Administrator session required'))

    def test_02_an_authorization_given_before_guest_setup_existed_does_not_include_it(self):
        status, _ = self.enable()
        self.assertEqual(status, 200)
        self.save_sign_in(GUEST_PASSWORD)
        # What an installation upgraded from the previous version looks like: management on,
        # with no record that guest setup was part of what the administrator agreed to.
        lines = self.settings.read_text().splitlines()
        self.assertIn('LABOPS_GUEST_SETUP=true', lines)
        self.settings.write_text('\n'.join(line for line in lines if not line.startswith('LABOPS_GUEST_SETUP=')) + '\n')
        self.restart()
        self.assertTrue(self.get('/config')['mutationsEnabled'])
        management = self.get('/settings/management')
        self.assertTrue(management['enabled'])
        self.assertEqual(management['guestSetup'], {'source': 'management', 'state': 'review-needed'})
        self.assertFalse(self.get('/config')['capabilities']['guestSetup'])
        status, ready = self.setup()
        self.assertEqual(ready['authorization']['state'], 'review-needed')
        self.assertEqual(ready['signIn']['state'], 'saved')
        status, refused = self.configure()
        self.assertEqual(status, 403)
        self.assertIn('not part of the management authorization', refused['error'])
        self.assertEqual(GuestHandler.requests, [])

    def test_03_one_authorization_covers_guest_setup_and_touches_nothing(self):
        before = len(self.fake.server.state['requests'])
        status, wrong = self.api.browser_request('/settings/management', method='PUT', body={
            'enabled': True, 'password': 'not-the-password', 'confirmation': PHRASE})
        self.assertEqual(status, 403)
        status, management = self.enable()
        self.assertEqual(status, 200)
        self.assertEqual(management['guestSetup'], {'source': 'management', 'state': 'authorized'})
        guest = next(action for action in management['privileges']['actions'] if action['id'] == 'guest')
        self.assertEqual(guest['missing'], [])
        self.assertIn('LABOPS_GUEST_SETUP=true', self.settings.read_text().splitlines())
        self.assertEqual(self.proxmox_writes(), [])
        self.assertGreaterEqual(len(self.fake.server.state['requests']), before)
        self.assertEqual(GuestHandler.requests, [])
        status, ready = self.setup()
        self.assertEqual(ready['authorization']['state'], 'authorized')
        self.assertFalse(ready['ready'])

    def test_04_saving_a_sign_in_proves_nothing_and_an_unconfirmed_certificate_blocks_the_job(self):
        self.save_sign_in('a-wrong-password')
        status, ready = self.setup()
        self.assertEqual((ready['signIn']['state'], ready['lastCheck'], ready['ready']), ('saved', None, False))
        status, refused = self.configure()
        self.assertEqual((status, refused['error']), (409, 'Check the connection to this guest and confirm its certificate first'))
        for body, expected in (({'fingerprint': 'nope'}, 400), ({'fingerprint': 'ab' * 32}, 409), ({'fingerprint': self.guest.fingerprint, 'insecure': True}, 400)):
            status, _ = self.setup('/certificate', 'PUT', body)
            self.assertEqual(status, expected, body)
        status, ready = self.setup('/certificate', 'PUT', {'fingerprint': self.guest.fingerprint.upper()})
        self.assertEqual(status, 200)
        self.assertEqual((ready['trust']['mode'], ready['trust']['fingerprint'], ready['ready']), ('confirmed-certificate', self.guest.fingerprint, True))
        self.assertEqual(ready['lastCheck']['signIn']['state'], 'not-checked')
        record = self.root / 'guest-setup.json'
        self.assertEqual(record.stat().st_mode & 0o777, 0o600)
        self.assertEqual(json.loads(record.read_text())['targets']['vm:201']['certSha256'], self.guest.fingerprint)
        self.assertNotIn('a-wrong-password', record.read_text())
        self.assertEqual(GuestHandler.requests, [])

    def test_05_checking_tries_the_sign_in_and_reports_what_windows_said(self):
        status, ready = self.setup('/check', 'POST')
        self.assertEqual(status, 200)
        self.assertEqual(ready['lastCheck']['connection']['state'], 'trusted')
        self.assertEqual(ready['lastCheck']['signIn']['state'], 'rejected')
        self.assertEqual(GuestHandler.requests[-1], {'accepted': False, 'body': {'outcome': 'sign-in-check', 'options': [], 'vmid': 201}})
        self.save_sign_in(GUEST_PASSWORD)
        self.assertIsNone(self.setup()[1]['lastCheck'])
        status, ready = self.setup('/check', 'POST')
        self.assertEqual(ready['lastCheck']['signIn']['state'], 'accepted')
        self.assertTrue(GuestHandler.requests[-1]['accepted'])
        self.assertNotIn(GUEST_PASSWORD, json.dumps(ready))

    def test_06_reviewed_changes_run_on_the_selected_instance_only(self):
        options = self.get('/lab-bench/options?vmid=201')
        self.assertTrue(options['deployment']['available'])
        self.assertTrue(next(o for g in options['groups'] for o in g['options'] if o['id'] == 'defender')['highImpact'])
        status, _ = self.configure(('sleep', 'defender'), confirmation='yes')
        self.assertEqual(status, 409)
        status, outside = self.configure(vmid=203)
        self.assertEqual(status, 400)
        status, extra = self.api.browser_request('/lab-bench/vms/201/configure', method='POST', body={
            'profile': 'unmanaged', 'options': ['sleep'], 'confirmation': 'DEPLOY LAB BENCH 201', 'address': '10.0.0.9'})
        self.assertEqual(status, 400)
        sent = len(GuestHandler.requests)
        status, started = self.configure(('sleep', 'defender'))
        self.assertEqual(status, 202, started)
        task = self.wait(started['task']['id'])
        self.assertEqual((task['state'], task['outcome']), ('complete', 'ok'))
        self.assertEqual(task['progress']['trust'], 'confirmed-certificate')
        self.assertEqual(len(GuestHandler.requests), sent + 1)
        self.assertEqual(GuestHandler.requests[-1], {'accepted': True, 'body': {
            'outcome': 'lab-bench-configure', 'options': ['sleep', 'defender'], 'profile': 'unmanaged', 'vmid': 201}})
        self.assertEqual(self.proxmox_writes(), [])
        self.assertNotIn(GUEST_PASSWORD, self.state_file.read_text())

    def test_07_installers_are_added_in_the_browser_and_never_echoed_into_options(self):
        digest = 'c' * 64
        agent = next(o for g in self.get('/lab-bench/options?vmid=201')['groups'] for o in g['options'] if o['id'] == 'browser')
        self.assertEqual((agent['state'], agent['selectable']), ('provider-unconfigured', False))
        status, refused = self.configure(('browser',))
        self.assertEqual(status, 409)
        put = lambda body: self.api.browser_request('/settings/installers/browser', method='PUT', body=body)
        self.assertEqual(put({'artifactUrl': 'https://files.invalid/browser.msi', 'sha256': digest, 'password': 'wrong'})[0], 403)
        self.assertEqual(put({'artifactUrl': 'http://files.invalid/browser.msi', 'sha256': digest, 'password': PASSWORD})[0], 400)
        self.assertEqual(put({'artifactUrl': "https://files.invalid/b.msi'; Write-Host x", 'sha256': digest, 'password': PASSWORD})[0], 400)
        self.assertEqual(put({'artifactUrl': 'https://files.invalid/browser.msi', 'sha256': 'short', 'password': PASSWORD})[0], 400)
        status, saved = put({'artifactUrl': 'https://files.invalid/browser.msi', 'sha256': digest.upper(), 'password': PASSWORD})
        self.assertEqual(status, 200, saved)
        browser = next(item for item in saved['installers'] if item['kind'] == 'browser')
        self.assertEqual((browser['configured'], browser['source'], browser['sha256']), (True, 'browser', digest))
        options = self.get('/lab-bench/options?vmid=201')
        self.assertTrue(next(o for g in options['groups'] for o in g['options'] if o['id'] == 'browser')['selectable'])
        self.assertNotIn('files.invalid', json.dumps(options))
        self.assertEqual(self.api.request('/settings/installers')[0], 403)
        self.restart()
        self.assertTrue(next(item for item in self.get('/settings/installers')['installers'] if item['kind'] == 'browser')['configured'])
        status, removed = self.api.browser_request('/settings/installers/browser', method='DELETE')
        self.assertFalse(next(item for item in removed['installers'] if item['kind'] == 'browser')['configured'])

    def test_08_a_different_certificate_stops_the_job_before_anything_is_sent(self):
        self.assertEqual(self.setup()[1]['trust']['fingerprint'], self.guest.fingerprint)
        port = self.guest.port
        self.guest.close()
        self.__class__.guest = GuestFixture(self.root, port, 'second')
        sent = len(GuestHandler.requests)
        status, ready = self.setup('/check', 'POST')
        self.assertEqual(ready['lastCheck']['connection']['state'], 'certificate-changed')
        self.assertEqual(ready['lastCheck']['signIn']['state'], 'not-checked')
        status, started = self.configure(('sleep',))
        self.assertEqual(status, 202)
        task = self.wait(started['task']['id'])
        self.assertEqual((task['state'], task['outcome']), ('complete', 'failed'))
        self.assertEqual(len(GuestHandler.requests), sent)

    def test_09_turning_management_off_stops_guest_setup_and_keeps_what_was_saved(self):
        status, _ = self.api.browser_request('/settings/management', method='PUT', body={'enabled': False})
        self.assertEqual(status, 200)
        self.assertNotIn('LABOPS_GUEST_SETUP', self.settings.read_text())
        status, ready = self.setup()
        self.assertEqual(ready['authorization']['state'], 'management-off')
        self.assertEqual((ready['signIn']['state'], ready['trust']['mode']), ('saved', 'confirmed-certificate'))
        self.assertEqual(self.configure()[0], 403)
        status, forgotten = self.setup('/certificate', 'DELETE')
        self.assertEqual(forgotten['trust']['mode'], 'none')

    def test_10_the_runner_refuses_a_job_without_a_way_to_trust_the_guest(self):
        root = Path(__file__).resolve().parents[1]
        runner = (root / 'scripts' / 'lab-bench-guest-runner.js').read_text()
        # Chain checks are skipped in two handshakes only: the tunnel, which then compares the exact
        # certificate before forwarding anything, and a test-mode stand-in that reads a certificate
        # and sends nothing.
        self.assertEqual(''.join(runner.split()).count('rejectUnauthorized:false'), 2)
        stand_in = runner[runner.index('function fixtureHostKey('):runner.index('async function hostKey(')]
        self.assertIn('process.env.NODE_ENV !== "test"', stand_in)
        for forbidden in ('.write(', 'password', 'https.request'):
            self.assertNotIn(forbidden, stand_in)
        self.assertIn('StrictHostKeyChecking=yes', runner)
        self.assertNotIn('StrictHostKeyChecking=no', runner)
        tunnel = runner[runner.index('function pinnedTunnel('):runner.index('function fixture(')]
        self.assertIn('crypto.timingSafeEqual(presented, expected)', tunnel)
        self.assertLess(tunnel.index('timingSafeEqual'), tunnel.index('local.pipe(remote)'))
        self.assertNotIn('ansible_winrm_server_cert_validation: "ignore"', runner)
        payload = {'vmid': 201, 'address': '127.0.0.1', 'options': ['sleep'], 'profile': 'unmanaged', 'providers': {},
                   'credential': {'username': 'u', 'password': 'p', 'domain': '', 'transport': 'ntlm'}}
        for trust in (None, {'mode': 'none'}, {'mode': 'pin', 'sha256': 'zz'}, {'mode': 'ignore'}):
            result = subprocess.run(['node', str(root / 'scripts' / 'lab-bench-guest-runner.js')], input=json.dumps({**payload, 'trust': trust}),
                                    capture_output=True, text=True, timeout=10)
            self.assertEqual(result.returncode, 1, trust)
            self.assertIn('"failed"', result.stdout)


if __name__ == '__main__':
    unittest.main()
