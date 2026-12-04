import json
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from test_distribution import FakeProxmox, RealApiProcess
from test_guest_setup_journey import GUEST_PASSWORD, GUEST_USER, GuestFixture, GuestHandler

PASSWORD = 'Synthetic-Wizard-Password-42'
CLIENT_ID = '11111111-2222-3333-4444-555555555555'
CLIENT_SECRET = 'synthetic-sophos-client-secret-never-persist-0123456789'
ACCESS_TOKEN = 'synthetic-sophos-access-token-never-log'
TAMPER_PASSWORD = 'synthetic-tamper-password-never-leak'
VM_MAC = 'BC:24:11:AA:BB:01'


class FakeSophos:
    """A loopback stand-in for the Sophos sign-in, global and regional API hosts.

    It records every request, so tests can show which calls LabOps made and that none of them
    was a write.
    """

    def __init__(self):
        fake = self
        self.requests, self.id_type, self.endpoints, self.read_only = [], 'tenant', [], False
        self.licenses_forbidden = False
        self.reject_tokens, self.busy = False, 0
        self.policies, self.tamper, self.write_bodies = [], {}, []

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_):
                pass

            def reply(self, status, payload):
                raw = json.dumps(payload).encode()
                self.send_response(status)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def handle_any(self):
                parsed = urlparse(self.path)
                length = int(self.headers.get('content-length', '0'))
                body = self.rfile.read(length).decode() if length else ''
                fake.requests.append({'method': self.command, 'path': parsed.path, 'query': parsed.query,
                                      'tenant': self.headers.get('X-Tenant-ID'), 'authorization': self.headers.get('Authorization')})
                if parsed.path == '/api/v2/oauth2/token':
                    form = parse_qs(body)
                    ok = form.get('client_id') == [CLIENT_ID] and form.get('client_secret') == [CLIENT_SECRET] and form.get('scope') == ['token']
                    return self.reply(200, {'access_token': ACCESS_TOKEN, 'token_type': 'bearer', 'expires_in': 3600}) if ok else self.reply(401, {'errorCode': 'oauth.invalid_client_secret'})
                if self.headers.get('Authorization') != f'Bearer {ACCESS_TOKEN}' or fake.reject_tokens:
                    return self.reply(401, {'error': 'Unauthorized'})
                if fake.busy and self.command == 'GET':
                    fake.busy -= 1
                    return self.reply(429, {'error': 'TooManyRequests'})
                if parsed.path == '/whoami/v1':
                    hosts = {'global': fake.url, **({'dataRegion': fake.url} if fake.id_type == 'tenant' else {})}
                    return self.reply(200, {'id': 'tenant-lab' if fake.id_type == 'tenant' else 'org-1', 'idType': fake.id_type, 'apiHosts': hosts})
                if parsed.path == '/organization/v1/tenants':
                    return self.reply(200, {'items': [{'id': 'tenant-lab', 'name': 'Lab Tenant', 'apiHost': fake.url}, {'id': 'tenant-other', 'name': 'Other', 'apiHost': fake.url}], 'pages': {'total': 1}})
                if self.headers.get('X-Tenant-ID') != 'tenant-lab':
                    return self.reply(403, {'error': 'Forbidden'})
                if parsed.path == '/endpoint/v1/endpoints' and self.command == 'GET':
                    return self.reply(200, {'items': fake.endpoints, 'pages': {}})
                if parsed.path == '/licenses/v1/licenses' and self.command == 'GET':
                    if fake.licenses_forbidden:
                        return self.reply(403, {'error': 'Forbidden'})
                    lic = lambda code, name, end='2099-01-01': {'id': code, 'licenseIdentifier': 'LN1', 'product': {'code': code, 'name': name}, 'startDate': '2025-01-01', 'endDate': end, 'perpetual': False, 'type': 'term', 'unlimited': True}
                    return self.reply(200, {'tenant': {'id': 'tenant-lab'}, 'organization': {'id': 'org-1'}, 'licenses': [
                        lic('CIXA', 'Central Intercept X Advanced with XDR'), lic('ITDR', 'Identity Threat Detection and Response'),
                        lic('AIDEF', 'AI Defense'), lic('AIDEF', 'AI Defense', '2098-01-01'), lic('OLD', 'Expired Product', '2020-01-01')]})
                if parsed.path == '/endpoint/v1/downloads' and self.command == 'GET':
                    if fake.read_only:
                        return self.reply(403, {'error': 'Forbidden'})
                    return self.reply(200, {'licensedProducts': ['endpointProtection', 'interceptX'], 'installers': [
                        {'platform': 'windows', 'type': 'computer', 'productName': 'Sophos Endpoint', 'downloadUrl': f'{fake.url}/installers/token-computer/SophosSetup.exe'},
                        {'platform': 'windows', 'type': 'server', 'productName': 'Sophos Server', 'downloadUrl': f'{fake.url}/installers/token-server/SophosSetup.exe'},
                        {'platform': 'linux', 'type': 'server', 'productName': 'Sophos Linux', 'downloadUrl': f'{fake.url}/installers/token-linux/SophosSetup.sh'}]})
                if parsed.path.startswith('/common/v1/alerts') and self.command == 'GET':
                    return self.reply(200, {'items': [], 'pages': {}})
                if parsed.path == '/endpoint/v1/policies' and self.command == 'GET':
                    wanted = parse_qs(parsed.query).get('policyType', [None])[0]
                    items = [row for row in fake.policies if not wanted or row.get('type') == wanted]
                    return self.reply(200, {'items': items, 'pages': {'current': 1, 'total': 1, 'items': len(items)}})
                if parsed.path.startswith('/endpoint/v1/endpoints/'):
                    parts = parsed.path.split('/')
                    if len(parts) >= 5:
                        endpoint_id = parts[4]
                        ep = next((row for row in fake.endpoints if row['id'] == endpoint_id), None)
                        if ep is None:
                            return self.reply(404, {'error': 'NotFound'})
                        if len(parts) == 5 and self.command == 'GET':
                            return self.reply(200, ep)
                        if len(parts) == 6 and parts[5] == 'isolation' and self.command == 'GET':
                            enabled = ep.get('isolation', {}).get('adminIsolated') is True
                            return self.reply(200, {'enabled': bool(enabled)})
                        if len(parts) == 6 and parts[5] == 'tamper-protection':
                            state = fake.tamper.setdefault(endpoint_id, {
                                'enabled': ep.get('tamperProtectionEnabled') is True,
                            })
                            if self.command == 'GET':
                                return self.reply(200, {'enabled': state['enabled'], 'password': TAMPER_PASSWORD,
                                                        'previousPasswords': [{'password': TAMPER_PASSWORD, 'invalidatedAt': '2026-01-01T00:00:00Z'}]})
                            if self.command == 'POST':
                                payload = json.loads(body or '{}')
                                fake.write_bodies.append({'path': parsed.path, 'body': {'enabled': payload.get('enabled')}})
                                if 'enabled' in payload:
                                    state['enabled'] = bool(payload['enabled'])
                                    ep['tamperProtectionEnabled'] = state['enabled']
                                return self.reply(201, {'enabled': state['enabled'], 'password': TAMPER_PASSWORD, 'previousPasswords': []})
                return self.reply(404, {'error': 'NotFound'})

            do_GET = do_POST = do_PATCH = do_DELETE = do_PUT = handle_any

        self.server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.url = f'http://127.0.0.1:{self.server.server_port}'
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def endpoint(self, endpoint_id, mac, seen, health='good', group='LabOps', hostname='WIN-LAB-01', **extra):
        row = {'id': endpoint_id, 'type': 'computer', 'tenant': {'id': 'tenant-lab'}, 'hostname': hostname,
                'macAddresses': [mac], 'lastSeenAt': seen, 'online': True,
                'health': {'overall': health, 'threats': {'status': 'good'}, 'services': {'status': 'good'}},
                'os': {'name': 'Windows 11 Pro', 'platform': 'windows'},
                'group': {'id': extra.pop('groupId', 'g1'), 'name': group}, 'isolation': {'status': 'notIsolated'},
                'tamperProtectionEnabled': extra.pop('tamperProtectionEnabled', True),
                'tamperProtectionSupported': extra.pop('tamperProtectionSupported', True),
                'assignedProducts': [{'code': 'endpointProtection', 'status': 'installed', 'version': '2025.1'}]}
        row.update(extra)
        return row

    def writes(self):
        return [item for item in self.requests if item['method'] != 'GET' and item['path'] != '/api/v2/oauth2/token']

    def close(self):
        self.server.shutdown()
        self.server.server_close()


def now(offset=0):
    return time.strftime('%Y-%m-%dT%H:%M:%S.000Z', time.gmtime(time.time() + offset))


class SophosIntegrationTests(unittest.TestCase):
    """Connect Sophos, see each instance's protection state, and install with enrollment verified."""

    @classmethod
    def setUpClass(cls):
        cls.fake, cls.sophos = FakeProxmox(), FakeSophos()
        cls.temp = tempfile.TemporaryDirectory(prefix='labops-sophos-')
        cls.root = Path(cls.temp.name)
        GuestHandler.requests = []
        cls.guest = GuestFixture(cls.root)
        cls.api = cls.start()
        cls.api.create_browser_admin()
        cls.secret = cls.fake.server.state['token_secret']
        for path, method, body in (
            ('/settings/proxmox', 'PUT', {'endpoint': cls.fake.url, 'tokenId': 'tester@pve!labops', 'tokenSecret': cls.secret}),
            ('/settings/proxmox/scope', 'PUT', {'nodes': ['lab-a'], 'vmIds': [201], 'templateIds': [9000], 'storages': ['fast-lvm']}),
            ('/settings/proxmox/activate', 'POST', None),
        ):
            status, result = cls.api.browser_request(path, method=method, body=body)
            assert status == 200, result

    @classmethod
    def start(cls):
        return RealApiProcess(cls.fake, extra_env={
            'PROXMOX_URL': '', 'PROXMOX_TOKEN_ID': '', 'PROXMOX_TOKEN_SECRET': '', 'LABOPS_WINRM_CA_FILE': '',
            'LABOPS_SETTINGS_FILE': str(cls.root / 'settings.env'), 'LABOPS_TEST_ALLOW_LOOPBACK_PVE': 'true',
            'LABOPS_TEST_GUEST_FIXTURE_URL': f'https://127.0.0.1:{cls.guest.port}/wsman',
            'LABOPS_TEST_SOPHOS_URL': cls.sophos.url, 'LABOPS_TEST_SOPHOS_POLL_MS': '80', 'LABOPS_TEST_SOPHOS_WAIT_MS': '1500',
        }, state_file=cls.root / 'state.json')

    @classmethod
    def tearDownClass(cls):
        cls.api.close()
        output = cls.api.captured_output
        for item in (cls.guest, cls.sophos, cls.fake):
            item.close()
        files = ''.join(path.read_text(errors='ignore') for path in cls.root.rglob('*') if path.is_file() and path.suffix in ('.json', '.env'))
        cls.temp.cleanup()
        for secret in (CLIENT_SECRET, ACCESS_TOKEN, 'token-computer', 'token-server'):
            assert secret not in output, secret
            assert secret not in files, secret

    def call(self, path, method='GET', body=None):
        return self.api.browser_request(path, method=method, body=body)

    def connect(self, **extra):
        return self.call('/sophos/connection', 'PUT', {'clientId': CLIENT_ID, 'clientSecret': CLIENT_SECRET, 'password': PASSWORD, **extra})

    def wait(self, task_id, timeout=8):
        deadline = time.time() + timeout
        while time.time() < deadline:
            task = self.call(f'/tasks/{task_id}')[1]['task']
            if task['state'] in ('complete', 'manual-reconciliation'):
                return task
            time.sleep(0.05)
        self.fail('task did not settle')

    def test_01_not_connected_and_session_only(self):
        self.assertEqual(self.call('/sophos'), (200, {'connected': False}))
        self.assertEqual(self.call('/sophos/protection')[1], {'connected': False, 'instances': {}})
        for path in ('/sophos', '/sophos/protection'):
            self.assertEqual(self.api.request(path)[0], 403)
        self.assertEqual(self.sophos.requests, [])

    def test_02_connecting_needs_the_password_a_real_credential_and_only_reads(self):
        status, wrong = self.call('/sophos/connection', 'PUT', {'clientId': CLIENT_ID, 'clientSecret': CLIENT_SECRET, 'password': 'nope'})
        self.assertEqual(status, 403)
        self.assertEqual(self.sophos.requests, [])
        status, rejected = self.call('/sophos/connection', 'PUT', {'clientId': CLIENT_ID, 'clientSecret': 'a-wrong-secret-of-enough-length', 'password': PASSWORD})
        self.assertEqual((status, rejected['error']), (409, 'Sophos didn’t accept that client ID and secret'))
        self.assertEqual(self.connect(groupName='Lab Ops; rm')[0], 400)
        # An organization credential lists its tenants and saves nothing until one is chosen.
        self.sophos.id_type = 'organization'
        status, choice = self.connect()
        self.assertEqual(status, 200)
        self.assertEqual([tenant['id'] for tenant in choice['tenants']], ['tenant-lab', 'tenant-other'])
        self.assertFalse(self.call('/sophos')[1]['connected'])
        self.assertEqual(self.connect(tenantId='tenant-elsewhere')[0], 400)
        status, connected = self.connect(tenantId='tenant-lab')
        self.assertEqual(status, 200, connected)
        self.assertEqual((connected['tenant']['id'], connected['tenant']['name'], connected['groupName']), ('tenant-lab', 'Lab Tenant', 'LabOps'))
        self.assertEqual(connected['capabilities'], {'read': True, 'install': True, 'licensedProducts': ['endpointProtection', 'interceptX'], 'isolation': False})
        self.assertNotIn(CLIENT_SECRET, json.dumps(connected))
        self.assertEqual(self.sophos.writes(), [])
        record = self.root / 'sophos.json'
        self.assertEqual(record.stat().st_mode & 0o777, 0o600)
        self.assertNotIn(CLIENT_SECRET, record.read_text())

    def test_02b_licences_come_from_the_licensing_api_and_a_refusal_is_said_plainly(self):
        status, catalog = self.call('/sophos/installers?fresh=1')
        self.assertEqual(status, 200, catalog)
        self.assertEqual(catalog['licenses']['status'], 'ready')
        self.assertEqual([p['name'] for p in catalog['licenses']['products']],
                         ['AI Defense', 'Central Intercept X Advanced with XDR', 'Identity Threat Detection and Response'])
        call = next(r for r in self.sophos.requests if r['path'] == '/licenses/v1/licenses')
        self.assertEqual(call['tenant'], 'tenant-lab')
        self.sophos.licenses_forbidden = True
        try:
            catalog = self.call('/sophos/installers?fresh=1')[1]
            self.assertEqual((catalog['status'], catalog['licenses']['status']), ('ready', 'not-permitted'))
            self.assertEqual(catalog['licensedProducts'], ['endpointProtection', 'interceptX'])
            self.assertIsNone(self.call('/sophos')[1]['problem'])
        finally:
            self.sophos.licenses_forbidden = False
        self.assertEqual(self.sophos.writes(), [])

    def test_03_instances_are_matched_by_network_card_never_by_name(self):
        status, protection = self.call('/sophos/protection?fresh=1')
        self.assertEqual(protection['instances']['201'], {'state': 'not-enrolled', 'endpoint': None, 'superseded': 0, 'previouslyLinked': False})
        # Same hostname, different network card: not this instance. Different name, same card: it is.
        self.sophos.endpoints = [
            self.sophos.endpoint('ep-name-only', 'AA:AA:AA:AA:AA:AA', now(), hostname='allowed-vm'),
            self.sophos.endpoint('ep-old', 'bc-24-11-aa-bb-01', now(-86400), health='bad'),
            self.sophos.endpoint('ep-current', VM_MAC, now(-30), hostname='RENAMED-PC', group='Finance'),
        ]
        protection = self.call('/sophos/protection?fresh=1')[1]
        item = protection['instances']['201']
        self.assertEqual((item['state'], item['endpoint']['id'], item['superseded'], item['linkedBy']), ('enrolled', 'ep-current', 1, VM_MAC))
        self.assertEqual((item['endpoint']['health'], item['endpoint']['inLabGroup'], item['endpoint']['hostname']), ('good', False, 'RENAMED-PC'))
        self.assertEqual(json.loads((self.root / 'sophos.json').read_text())['links']['201']['endpointId'], 'ep-current')
        self.assertEqual(self.sophos.writes(), [])
        self.assertTrue(all(item['tenant'] == 'tenant-lab' for item in self.sophos.requests if item['path'].startswith('/endpoint/')))

    def test_04_busy_and_expired_are_reported_as_what_they_are(self):
        self.sophos.busy = 2
        self.assertEqual(self.call('/sophos/protection?fresh=1')[1]['instances']['201']['state'], 'enrolled')
        self.sophos.reject_tokens = True
        protection = self.call('/sophos/protection?fresh=1')[1]
        self.assertEqual((protection['problem'], protection['instances']), ('credential-rejected', {}))
        self.assertEqual(self.call('/sophos')[1]['problem'], 'credential-rejected')
        self.sophos.reject_tokens = False
        self.assertIsNone(self.call('/sophos/protection?fresh=1')[1]['problem'])

    def test_05_install_needs_management_a_reachable_guest_and_the_phrase(self):
        self.sophos.endpoints = []
        install = lambda body: self.call('/vms/201/sophos/install', 'POST', body)
        self.assertEqual(install({'confirmation': 'INSTALL SOPHOS ON 201'})[0], 403)
        status, _ = self.call('/settings/management', 'PUT', {'enabled': True, 'password': PASSWORD, 'confirmation': 'ENABLE MANAGEMENT'})
        self.assertEqual(status, 200)
        self.assertEqual(install({'confirmation': 'yes'})[0], 409)
        self.assertEqual(install({'confirmation': 'INSTALL SOPHOS ON 201', 'url': 'https://example.invalid/x.exe'})[0], 400)
        status, refused = install({'confirmation': 'INSTALL SOPHOS ON 201'})
        self.assertEqual((status, refused['error']), (409, 'Check the connection to this guest and confirm its certificate first'))
        self.assertEqual(GuestHandler.requests, [])

    def test_06_installer_finished_is_not_enrolled_until_sophos_shows_the_device(self):
        status, _ = self.call('/guest-credentials/vms/201', 'PUT', {'username': GUEST_USER, 'domain': '', 'password': GUEST_PASSWORD})
        self.assertEqual(status, 200)
        status, _ = self.call('/vms/201/guest-setup/certificate', 'PUT', {'fingerprint': self.guest.fingerprint})
        self.assertEqual(status, 200)
        status, started = self.call('/vms/201/sophos/install', 'POST', {'confirmation': 'INSTALL SOPHOS ON 201'})
        self.assertEqual(status, 202, started)
        task = self.wait(started['task']['id'])
        self.assertEqual((task['outcome'], task['progress']['status']), ('not-enrolled', 'installer-finished-not-enrolled'))
        self.assertIn('no device with this instance’s network address', task['recoveryNote'])
        self.assertEqual(GuestHandler.requests[-1], {'accepted': True, 'body': {
            'outcome': 'sophos-install', 'options': [], 'vmid': 201, 'group': 'LabOps', 'goldImage': False, 'installers': 2}})
        self.assertNotIn('token-computer', json.dumps(task))

    def test_07_enrollment_is_confirmed_from_sophos_and_gold_image_mode_is_passed_on(self):
        status, started = self.call('/vms/201/sophos/install', 'POST', {'confirmation': 'INSTALL SOPHOS ON 201', 'goldImage': True})
        self.assertEqual(status, 202, started)
        time.sleep(0.3)
        self.sophos.endpoints = [self.sophos.endpoint('ep-new', VM_MAC, now(5))]
        task = self.wait(started['task']['id'])
        self.assertEqual((task['outcome'], task['progress']['status'], task['progress']['phase']), ('ok', 'enrolled-healthy', 'enrolled'))
        self.assertTrue(GuestHandler.requests[-1]['body']['goldImage'])
        self.assertEqual(self.call('/sophos/protection')[1]['instances']['201']['endpoint']['id'], 'ep-new')
        self.assertEqual(self.sophos.writes(), [])
        self.assertEqual([item for item in self.fake.server.state['requests'] if item['method'] != 'GET'], [])

    def test_08_a_read_only_credential_shows_state_and_refuses_install(self):
        self.sophos.id_type, self.sophos.read_only = 'tenant', True
        status, connected = self.connect()
        self.assertEqual(status, 200, connected)
        self.assertFalse(connected['capabilities']['install'])
        self.assertEqual(self.call('/sophos/protection?fresh=1')[1]['instances']['201']['state'], 'enrolled')
        status, refused = self.call('/vms/201/sophos/install', 'POST', {'confirmation': 'INSTALL SOPHOS ON 201'})
        self.assertEqual(status, 409)
        self.assertIn('read/write role', refused['error'])

    def test_09_disconnect_forgets_the_credential_keeps_links_and_touches_nothing(self):
        self.api.close()
        self.__class__.api = self.start()
        origin = f'http://127.0.0.1:{self.api.port}'
        status, result, headers = self.api._browser_exchange('/auth/login', 'POST', {'username': 'wizard-admin', 'password': PASSWORD}, {'Origin': origin, 'X-Forwarded-Proto': 'http'})
        self.api.browser_cookie, self.api.browser_csrf, self.api.browser_origin = headers['Set-Cookie'].split(';', 1)[0], result['csrfToken'], origin
        self.assertTrue(self.call('/sophos')[1]['connected'])
        status, off = self.call('/sophos/connection', 'DELETE')
        self.assertEqual(off, {'connected': False})
        saved = json.loads((self.root / 'sophos.json').read_text())
        self.assertEqual((saved['connection'], saved['secret'], saved['links']['201']['endpointId']), (None, None, 'ep-new'))
        self.assertEqual(self.sophos.writes(), [])

    def test_10_only_sophos_hosts_can_be_called(self):
        source = (Path(__file__).resolve().parents[1] / 'api' / 'sophos.js').read_text()
        self.assertIn('const ID_BASE = "https://id.sophos.com", GLOBAL_BASE = "https://api.central.sophos.com";', source)
        self.assertIn(r'/^api(-[a-z0-9]{2,12})?\.central\.sophos\.com$/', source)
        self.assertIn('rejectUnauthorized: true', source)
        self.assertNotIn('rejectUnauthorized: false', source)
        # A container without an IPv6 route must not stall on Sophos's IPv6 addresses.
        self.assertIn('timeout: 15000, family: 4,', source)
        self.assertIn('url.hostname.endsWith(".sophos.com")', source)
        # Nothing but named reads exists yet: no route passes a path through to Sophos.
        self.assertEqual(sorted(set(__import__('re').findall(r'tenant\("([A-Z]+)"', source))), ['GET'])


if __name__ == '__main__':
    unittest.main()
