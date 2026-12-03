"""Library media: the built-in catalog, Proxmox download-url tasks, trust on first use and the Add media UI."""
import hashlib
import http.client
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
import unittest

from playwright.sync_api import sync_playwright

from tests.test_distribution import FakeProxmox, RealApiProcess, free_port
from tests.shots import shots

ROOT = Path(__file__).resolve().parents[1]
PICKED = [
    'kali-installer', 'windows-server-2022', 'windows-server-2019', 'windows-server-2016', 'windows-11-enterprise',
    'windows-11-ltsc-2024', 'windows-10-enterprise', 'virtio-win', 'ubuntu-2404-server', 'ubuntu-2404-desktop',
    'ubuntu-2604-server', 'ubuntu-2604-desktop',
]
KALI_SUM = 'a' * 64
UBUNTU_SUM = 'b' * 64
WINDOWS_URL = 'https://software-static.download.prss.microsoft.com/sg/download/fixture/SERVER_EVAL_x64FRE_en-us.iso'
DISK = {'url': 'https://images.example.org/router.qcow2', 'filename': 'router.qcow2', 'content': 'import', 'checksum': 'f' * 64}
FWLINK_2022 = 'https://go.microsoft.com/fwlink/p/?LinkID=2195280&clcid=0x409&culture=en-us&country=US'


def fixtures(windows_body='synthetic windows evaluation media'):
    return {
        'https://cdimage.kali.org/current/': {'body': '<a href="kali-linux-2026.3-installer-amd64.iso">x</a> <a href="kali-linux-2026.2-installer-amd64.iso">y</a>'},
        'https://cdimage.kali.org/kali-2026.3/kali-linux-2026.3-installer-amd64.iso?sha256': {'body': f'{KALI_SUM}  kali-linux-2026.3-installer-amd64.iso\n'},
        'https://releases.ubuntu.com/24.04/SHA256SUMS': {'body': f'{"c" * 64} *ubuntu-24.04.4-live-server-amd64.iso\n{UBUNTU_SUM} *ubuntu-24.04.5-live-server-amd64.iso\n'},
        FWLINK_2022: {'status': 302, 'headers': {'location': WINDOWS_URL}},
        WINDOWS_URL: {'body': windows_body},
        'https://go.microsoft.com/fwlink/p/?LinkID=2195167&clcid=0x409&culture=en-us&country=US': {'status': 302, 'headers': {'location': 'http://software-static.download.prss.microsoft.com/x/plain.iso'}},
    }


class MediaContractTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='labops-media-')
        self.fixture_file = Path(self.temp.name) / 'media-fixtures.json'
        self.fixture_file.write_text(json.dumps(fixtures()))
        self.fake = FakeProxmox()
        self.state = self.fake.server.state
        access = self.state['access']
        access['roles']['Media'] = ['Sys.Audit', 'VM.Audit', 'Datastore.Audit', 'Datastore.AllocateTemplate', 'Sys.AccessNetwork']
        access['acl'].append({'path': '/', 'roles': 'Media', 'users': 'tester@pve'})
        self.api = RealApiProcess(self.fake, extra_env={'LABOPS_TEST_MEDIA_FIXTURES': str(self.fixture_file)})
        self.api.create_browser_admin()

    def tearDown(self):
        self.api.close()
        self.fake.close()
        self.temp.cleanup()

    def download(self, source, storage='iso-library', label=None, **extra):
        label = label or source.get('catalog') or source.get('filename')
        return self.api.browser_request('/media/downloads', 'POST', {
            'source': source, 'node': 'lab-a', 'storage': storage, **extra, 'confirmation': f'ADD MEDIA {label} TO {storage}'})

    def test_catalog_holds_only_the_picked_images(self):
        status, catalog = self.api.browser_request('/media/catalog')
        self.assertEqual(status, 200)
        self.assertEqual([entry['id'] for entry in catalog['entries']], PICKED)
        windows = [entry for entry in catalog['entries'] if entry['group'] == 'windows']
        self.assertEqual(len(windows), 6)
        self.assertTrue(all(entry['evaluation']['days'] in (90, 180) and entry['checksum'] == 'trust-on-first-use' for entry in windows))
        self.assertEqual({entry['id']: entry['checksum'] for entry in catalog['entries'] if entry['group'] != 'windows'}['kali-installer'], 'published')
        self.assertEqual(catalog['targets'], [{'node': 'lab-a', 'storage': 'iso-library', 'content': ['iso'], 'avail': None}])
        self.assertEqual(catalog['permissions']['state'], 'granted')
        self.assertTrue(catalog['custom']['httpsOnly'])

    def test_a_published_checksum_goes_to_proxmox_download_url_as_a_durable_task(self):
        status, result = self.download({'catalog': 'kali-installer'})
        self.assertEqual(status, 202, result)
        task = self.api.wait_task(result['task']['id'])
        self.assertEqual((task['operation'], task['outcome']), ('media-download', 'ok'))
        self.assertEqual(task['media']['filename'], 'kali-linux-2026.3-installer-amd64.iso')
        self.assertEqual(task['media']['checksumSource'], 'published')
        sent = self.state['downloads'][-1]
        self.assertEqual(sent, {
            'url': ['https://cdimage.kali.org/kali-2026.3/kali-linux-2026.3-installer-amd64.iso'],
            'filename': ['kali-linux-2026.3-installer-amd64.iso'], 'content': ['iso'],
            'checksum': [KALI_SUM], 'checksum-algorithm': ['sha256']})
        # Ubuntu picks the newest point release from its own SHA256SUMS.
        status, result = self.download({'catalog': 'ubuntu-2404-server'})
        self.assertEqual(status, 202, result)
        self.assertEqual(self.state['downloads'][-1]['url'], ['https://releases.ubuntu.com/24.04/ubuntu-24.04.5-live-server-amd64.iso'])
        self.assertEqual(self.state['downloads'][-1]['checksum'], [UBUNTU_SUM])

    def test_windows_needs_the_evaluation_terms_and_is_fingerprinted_once(self):
        status, refused = self.download({'catalog': 'windows-server-2022'})
        self.assertEqual(status, 400)
        self.assertIn('evaluation terms', refused['error'])
        status, result = self.download({'catalog': 'windows-server-2022'}, acceptEvaluationTerms=True)
        self.assertEqual(status, 202, result)
        self.assertEqual(result['task']['state'], 'submitting')
        task = self.api.wait_task(result['task']['id'])
        self.assertEqual(task['outcome'], 'ok', task)
        first = hashlib.sha256(b'synthetic windows evaluation media').hexdigest()
        self.assertEqual(self.state['downloads'][-1]['checksum'], [first])
        self.assertEqual(self.state['downloads'][-1]['url'], [WINDOWS_URL])
        status, catalog = self.api.browser_request('/media/catalog')
        self.assertEqual(next(e for e in catalog['entries'] if e['id'] == 'windows-server-2022')['trusted']['sha256'], first)
        # Later downloads of the same URL reuse the recorded fingerprint, even if the file changed since.
        self.fixture_file.write_text(json.dumps(fixtures('replaced media')))
        status, result = self.download({'catalog': 'windows-server-2022'}, acceptEvaluationTerms=True)
        self.assertEqual(status, 202, result)
        self.assertEqual(self.state['downloads'][-1]['checksum'], [first])
        self.api.wait_task(result['task']['id'])
        status, result = self.download({'catalog': 'windows-server-2022'}, acceptEvaluationTerms=True, fingerprintAgain=True)
        self.assertEqual(status, 202, result)
        self.api.wait_task(result['task']['id'])
        self.assertEqual(self.state['downloads'][-1]['checksum'], [hashlib.sha256(b'replaced media').hexdigest()])
        # A redirect to plain http is refused before anything reaches Proxmox.
        before = len(self.state['downloads'])
        status, result = self.download({'catalog': 'windows-server-2019'}, acceptEvaluationTerms=True)
        self.assertEqual(status, 502)
        self.assertIn('non-https', result['error'])
        self.assertEqual(len(self.state['downloads']), before)

    def test_a_custom_url_needs_https_and_a_pasted_checksum(self):
        base = {'url': 'https://images.example.org/router.iso', 'filename': 'router.iso'}
        for source, message in (
            ({**base}, 'checksum'),
            ({**base, 'checksum': 'abc'}, 'checksum'),
            ({**base, 'url': 'http://images.example.org/router.iso', 'checksum': 'd' * 64}, 'https'),
            ({**base, 'filename': 'router.exe', 'checksum': 'd' * 64}, '.iso'),
            ({**base, 'checksum': 'd' * 64, 'compression': 'xz'}, 'Compressed'),
        ):
            status, result = self.download(source)
            self.assertEqual(status, 400, (source, result))
            self.assertIn(message, result['error'])
        status, result = self.download({**base, 'checksum': 'D' * 64, 'algorithm': 'sha256'})
        self.assertEqual(status, 202, result)
        self.assertEqual(self.state['downloads'][-1]['checksum'], ['d' * 64])
        status, result = self.download({'url': 'https://images.example.org/router.iso.zst', 'filename': 'router2.iso', 'checksum': 'e' * 128, 'algorithm': 'sha512', 'compression': 'zst'})
        self.assertEqual(status, 202, result)
        self.assertEqual((self.state['downloads'][-1]['compression'], self.state['downloads'][-1]['checksum-algorithm']), (['zst'], ['sha512']))
        self.state['iso_library_content'] = 'iso,import'
        status, result = self.download(DISK)
        self.assertEqual(status, 409)
        self.assertIn('8.4', result['error'])

    def test_disk_images_need_storage_with_import_content(self):
        self.state['access']['version'] = '8.4.1'
        status, result = self.download(DISK)
        self.assertEqual(status, 409)
        self.assertIn('Import', result['error'])
        self.state['iso_library_content'] = 'iso,import'
        status, result = self.download(DISK)
        self.assertEqual(status, 202, result)
        self.assertEqual(self.state['downloads'][-1]['content'], ['import'])
        self.assertEqual(self.state['downloads'][-1]['filename'], ['router.qcow2'])

    def test_failures_are_explained_and_missing_permissions_point_to_the_repair(self):
        self.state['download_exitstatus'] = "checksum mismatch: got 'aa' != expect 'bb', aborting"
        status, result = self.download({'catalog': 'kali-installer'})
        self.assertEqual(status, 202, result)
        task = self.api.wait_task(result['task']['id'])
        self.assertEqual(task['outcome'], 'failed')
        self.assertIn("didn't match its checksum", task['media'] and task['error'])
        self.state['extra_volumes'] = [{'volid': 'iso-library:iso/kali-linux-2026.3-installer-amd64.iso', 'content': 'iso', 'size': 9}]
        status, result = self.download({'catalog': 'kali-installer'})
        self.assertEqual(status, 409)
        self.assertIn('already on iso-library', result['error'])

    def test_missing_permissions_keep_the_library_working_and_point_to_the_repair(self):
        self.state['access']['acl'].clear()
        status, result = self.download({'catalog': 'kali-installer'})
        self.assertEqual(status, 403)
        self.assertIn('Repair LabOps token permissions', result['error'])
        self.assertNotIn('downloads', self.state)
        status, library = self.api.browser_request('/library')
        self.assertEqual(status, 200)
        # The Library still answers; it reports what's missing so the page can offer the repair.
        self.assertEqual(library['mediaPermissions']['state'], 'missing')
        self.assertEqual(library['mediaPermissions']['missing'], ['Datastore.AllocateTemplate', 'Sys.AccessNetwork'])


class MediaBrowserTests(unittest.TestCase):
    """The preview (demo) server: the Library's Installer media tab is never a dead end."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='labops-media-browser-')
        root = Path(self.temp.name)
        self.frontend_port, self.api_port = free_port(), free_port()
        self.origin = f'http://127.0.0.1:{self.frontend_port}'
        self.username, self.password = 'media-owner', 'media-owner-password-long'
        env = {
            **os.environ,
            'NODE_ENV': 'test', 'NGINX_PORT': str(self.frontend_port), 'DEMO_API_PORT': str(self.api_port),
            'PLATFORM_API_KEY': 'media-service-' + 'k' * 32, 'LABOPS_SETUP_TOKEN': 'media-setup-' + 's' * 32,
            'LABOPS_BROWSER_SETUP_ENABLED': 'true', 'LABOPS_SETUP_ALLOWED_ORIGINS': self.origin,
            'LABOPS_STATE_FILE': str(root / 'state.json'), 'LABOPS_AUTH_FILE': str(root / 'auth.json'),
            'LABOPS_DEMO_MODE': 'true', 'LABOPS_MUTATIONS_ENABLED': 'true',
        }
        self.process = subprocess.Popen(['node', str(ROOT / 'scripts/demo-server.js')], env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        deadline = time.time() + 6
        while time.time() < deadline:
            try:
                if self.request('GET', '/api/health')[0] == 200:
                    break
            except OSError:
                time.sleep(.04)
        status, setup, headers = self.request('GET', '/api/auth/setup/status', headers={'X-LabOps-Local-Setup': '1'})
        cookie = headers['set-cookie'].split(';', 1)[0]
        status, _, _ = self.request('POST', '/api/auth/setup', {'username': self.username, 'password': self.password, 'confirmPassword': self.password},
                                    {'Cookie': cookie, 'Origin': self.origin, 'X-CSRF-Token': setup['csrfToken'], 'X-LabOps-Local-Setup': '1'})
        self.assertEqual(status, 201)

    def request(self, method, path, body=None, headers=None):
        connection = http.client.HTTPConnection('127.0.0.1', self.frontend_port, timeout=5)
        payload = json.dumps(body).encode() if body is not None else None
        request_headers = dict(headers or {})
        if payload is not None:
            request_headers['Content-Type'] = 'application/json'
        connection.request(method, path, payload, request_headers)
        response = connection.getresponse()
        raw = response.read()
        connection.close()
        return response.status, json.loads(raw) if raw else {}, {key.lower(): value for key, value in response.getheaders()}

    def tearDown(self):
        self.process.terminate()
        try:
            self.process.communicate(timeout=3)
        except subprocess.TimeoutExpired:
            self.process.kill()
        self.temp.cleanup()

    def test_add_media_from_the_catalog_and_a_url_in_preview(self):
        folder = shots()
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            page = browser.new_page(viewport={'width': 1440, 'height': 1000})
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.goto(self.origin)
            page.locator('#username').fill(self.username)
            page.locator('#password').fill(self.password)
            page.locator('#loginButton').click()
            page.locator('.nav-link[data-view="library"]').click()
            page.locator('[data-lib-tab="media"]').click()
            page.locator('#imageList .media-row').first.wait_for()
            self.assertNotIn('upload the file under ISO Images', page.locator('#mediaPanel').inner_text())
            page.screenshot(path=str(folder / 'library-media.png'))
            page.locator('#addMediaBtn').click()
            page.locator('[data-media-entry="kali-installer"]').wait_for()
            page.wait_for_timeout(600)
            names = page.locator('[data-media-entry]').all_inner_texts()
            self.assertEqual(len(names), 12)
            for absent in ('Parrot', 'REMnux', 'Security Onion', '2025', 'Debian', 'Rocky', 'Alma', 'Fedora', 'OPNsense', 'Wazuh'):
                self.assertFalse(any(absent in name for name in names), absent)
            page.screenshot(path=str(folder / 'library-add-media.png'))
            page.locator('[data-media-entry="windows-server-2022"]').click()
            self.assertIn('Expires 180 days after installation', page.locator('#mediaEvaluation').inner_text())
            page.wait_for_timeout(300)
            page.screenshot(path=str(folder / 'library-add-media-windows.png'))
            page.locator('#mediaSubmit').click()
            # The browser asks for the terms checkbox first.
            self.assertTrue(page.locator('#mediaAcceptTerms:invalid').count())
            page.locator('#mediaAcceptTerms').check()
            page.locator('#mediaSubmit').click()
            page.wait_for_function("document.querySelector('#imageList')?.textContent.includes('windows-server-2022.iso')", timeout=8000)
            page.locator('#addMediaBtn').click()
            page.locator('[data-media-url]').click()
            page.locator('#mediaUrl').fill('https://images.example.org/lab-router.qcow2')
            page.locator('#mediaContent').select_option('import')
            self.assertEqual(page.locator('#mediaFilename').input_value(), 'lab-router.qcow2')
            page.locator('#mediaChecksum').fill('123')
            page.locator('#mediaSubmit').click()
            self.assertIn('64 hexadecimal', page.locator('#mediaError').inner_text())
            page.locator('#mediaChecksum').fill('ab' * 32)
            page.screenshot(path=str(folder / 'library-add-media-url.png'))
            page.locator('#mediaSubmit').click()
            page.wait_for_function("document.querySelector('#imageList')?.textContent.includes('lab-router.qcow2')", timeout=8000)
            self.assertIn('Disk images for import', page.locator('#imageList').inner_text())
            page.locator('.nav-link[data-view="activity"]').click()
            page.wait_for_function("document.body.innerText.includes('Add Windows Server 2022 to iso-library') && document.body.innerText.includes('Add lab-router.qcow2 to iso-library')")
            page.screenshot(path=str(folder / 'activity-media-download.png'))
            self.assertEqual(errors, [])
            browser.close()


if __name__ == '__main__':
    unittest.main()
