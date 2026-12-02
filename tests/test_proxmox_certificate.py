import hashlib
import json
import ssl
import tempfile
import unittest
from pathlib import Path

from test_distribution import FakeProxmox, RealApiProcess, free_port

EMPTY = {'nodes': [], 'vms': [], 'templates': [], 'storages': []}


class ProxmoxCertificateConfirmationTests(unittest.TestCase):
    """Connecting to a Proxmox whose certificate no configured CA vouches for.

    The API process here has no PROXMOX_CA_FILE, so the fake server's certificate is
    untrusted, as a stock Proxmox certificate is. The fake records every HTTP request it
    receives, which is how these tests show the API token is never sent to a server whose
    certificate has not been confirmed.
    """

    @classmethod
    def setUpClass(cls):
        cls.fake = FakeProxmox()
        cls.temp = tempfile.TemporaryDirectory(prefix='labops-certificate-')
        cls.settings = Path(cls.temp.name) / 'settings.env'
        cls.api = RealApiProcess(cls.fake, extra_env={
            'PROXMOX_URL': '', 'PROXMOX_TOKEN_ID': '', 'PROXMOX_TOKEN_SECRET': '', 'PROXMOX_CA_FILE': '',
            'LABOPS_MUTATIONS_ENABLED': 'false',
            'LABOPS_SETTINGS_FILE': str(cls.settings),
            'LABOPS_TEST_ALLOW_LOOPBACK_PVE': 'true',
        }, state_file=Path(cls.temp.name) / 'state.json')
        cls.api.create_browser_admin()
        pem = (Path(cls.fake.temp.name) / 'server.pem').read_text()
        cls.fingerprint = hashlib.sha256(ssl.PEM_cert_to_DER_cert(pem)).hexdigest()
        cls.secret = cls.fake.server.state['token_secret']

    @classmethod
    def tearDownClass(cls):
        cls.api.close()
        assert cls.secret not in cls.api.captured_output
        cls.fake.close()
        cls.temp.cleanup()

    def seen(self):
        return len(self.fake.server.state['requests'])

    def save(self, endpoint):
        status, saved = self.api.browser_request('/settings/proxmox', method='PUT', body={
            'endpoint': endpoint, 'tokenId': 'tester@pve!labops', 'tokenSecret': self.secret,
        })
        self.assertEqual(status, 200)
        return saved

    def test_01_untrusted_certificate_is_named_and_shown_without_sending_the_token(self):
        saved = self.save(self.fake.url)
        self.assertEqual(saved['certificate'], {'confirmed': False, 'fingerprint': None})
        before = self.seen()
        status, result = self.api.browser_request('/settings/proxmox/test', method='POST')
        self.assertEqual(status, 200)
        self.assertEqual(result['tls']['state'], 'failed')
        self.assertEqual(result['tls']['reason'], 'certificate-untrusted')
        self.assertEqual(result['tls']['certificate']['fingerprint'], self.fingerprint)
        self.assertEqual(result['tls']['certificate']['subject'], '127.0.0.1')
        self.assertEqual(result['tls']['certificate']['issuer'], 'LabOps Test CA')
        self.assertEqual(result['authentication'], {'state': 'unknown'})
        self.assertEqual(result['resources'], EMPTY)
        self.assertEqual(self.seen(), before)
        self.assertNotIn(self.secret, json.dumps(result))
        status, refused = self.api.browser_request('/settings/proxmox/activate', method='POST')
        self.assertEqual(status, 409)

    def test_02_confirmation_requires_a_session_and_the_certificate_presented_now(self):
        status, denied = self.api.request('/settings/proxmox/certificate', method='PUT', body={'fingerprint': self.fingerprint})
        self.assertEqual((status, denied['error']), (403, 'Administrator session required'))
        for body, expected in (
            ({'fingerprint': 'not-a-fingerprint'}, 400),
            ({'fingerprint': self.fingerprint, 'insecure': True}, 400),
            ({'fingerprint': 'ab' * 32}, 409),
        ):
            with self.subTest(body=body):
                status, _ = self.api.browser_request('/settings/proxmox/certificate', method='PUT', body=body)
                self.assertEqual(status, expected)
        self.assertNotIn('PROXMOX_CERT_SHA256', self.settings.read_text())

    def test_03_confirmed_certificate_connects_scopes_and_activates(self):
        spaced = ':'.join(self.fingerprint[i:i + 2] for i in range(0, 64, 2)).upper()
        status, confirmed = self.api.browser_request('/settings/proxmox/certificate', method='PUT', body={'fingerprint': spaced})
        self.assertEqual(status, 200)
        self.assertEqual(confirmed['certificate'], {'confirmed': True, 'fingerprint': self.fingerprint})
        self.assertIn(f'PROXMOX_CERT_SHA256={self.fingerprint}', self.settings.read_text())
        self.assertEqual(self.settings.stat().st_mode & 0o777, 0o600)

        status, result = self.api.browser_request('/settings/proxmox/test', method='POST')
        self.assertEqual(status, 200)
        self.assertEqual(result['tls'], {'state': 'verified', 'trust': 'confirmed-certificate'})
        self.assertEqual(result['authentication']['state'], 'accepted')
        self.assertEqual(result['resources']['nodes'], ['lab-a'])

        status, _ = self.api.browser_request('/settings/proxmox/scope', method='PUT', body={
            'nodes': ['lab-a'], 'vmIds': [201], 'templateIds': [9000], 'storages': ['fast-lvm'],
        })
        self.assertEqual(status, 200)
        status, activated = self.api.browser_request('/settings/proxmox/activate', method='POST')
        self.assertEqual(status, 200)
        self.assertEqual(activated['activation'], 'active')
        self.assertFalse(activated['mutationsEnabled'])
        status, inventory = self.api.request('/inventory')
        self.assertEqual(status, 200)
        self.assertEqual([item['vmid'] for item in inventory['vms']], [201])

    def test_04_a_different_certificate_is_refused_before_any_request(self):
        original = self.settings.read_text()
        self.settings.write_text(original.replace(self.fingerprint, 'cd' * 32))
        try:
            before = self.seen()
            status, result = self.api.browser_request('/settings/proxmox/test', method='POST')
            self.assertEqual(status, 200)
            self.assertEqual(result['tls']['state'], 'failed')
            self.assertEqual(result['tls']['reason'], 'certificate-changed')
            self.assertEqual(result['tls']['certificate']['fingerprint'], self.fingerprint)
            self.assertEqual(self.seen(), before)
        finally:
            self.settings.write_text(original)

    def test_05_saving_another_address_clears_the_confirmation_and_names_a_refused_connection(self):
        saved = self.save(f'https://127.0.0.1:{free_port()}')
        self.assertEqual(saved['certificate'], {'confirmed': False, 'fingerprint': None})
        status, result = self.api.browser_request('/settings/proxmox/test', method='POST')
        self.assertEqual(status, 200)
        self.assertEqual(result['tls'], {'state': 'failed', 'reason': 'refused', 'certificate': None})


if __name__ == '__main__':
    unittest.main()
