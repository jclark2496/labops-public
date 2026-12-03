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


class LibraryActualAdapterContractTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='labops-library-adapter-')
        self.state_file = Path(self.temp.name) / 'state.json'
        self.fake = FakeProxmox()
        self.api = RealApiProcess(self.fake, state_file=self.state_file)
        self.api.create_browser_admin()

    def tearDown(self):
        self.api.close()
        self.fake.close()
        self.temp.cleanup()

    def register(self):
        status, result = self.api.browser_request('/library/templates', 'POST', {
            'templateVmid': 9000,
            'name': 'Windows Lab Base',
            'version': '2026.11',
            'defaults': {'node': 'lab-a', 'storage': 'fast-lvm', 'cores': 3, 'memory': 6144, 'full': True},
            'confirmation': 'REGISTER TEMPLATE 9000',
        })
        self.assertEqual(status, 201)
        return result['entry']

    def test_registration_fresh_validation_and_existing_clone_adapter_dispatch(self):
        status, denied = self.api.request('/library/templates', 'POST', {})
        self.assertEqual((status, denied['error']), (403, 'Administrator session required'))
        entry = self.register()
        self.assertEqual(entry['validation']['state'], 'available')
        self.assertEqual(entry['storage']['state'], 'catalog-metadata-only')
        self.assertEqual(entry['source']['lifecycle'], 'external-source-retained')

        before = len(self.fake.server.state['requests'])
        status, deployed = self.api.browser_request(f"/library/{entry['id']}/deploy", 'POST', {
            'targetVmid': 250,
            'name': 'library-instance',
            'confirmation': 'DEPLOY Windows Lab Base@2026.11 TO 250',
        })
        self.assertEqual(status, 202)
        task = self.api.wait_task(deployed['task']['id'])
        self.assertEqual(task['outcome'], 'ok')
        self.assertEqual(task['libraryEntryId'], entry['id'])
        self.assertEqual(task['instanceId'], deployed['instance']['id'])

        requests = self.fake.server.state['requests'][before:]
        clone = next(item for item in requests if item['method'] == 'POST' and item['path'] == '/nodes/lab-a/qemu/9000/clone')
        self.assertEqual(clone['fields'], {'newid': ['250'], 'name': ['library-instance'], 'target': ['lab-a'], 'full': ['1'], 'storage': ['fast-lvm']})
        configure = next(item for item in requests if item['method'] == 'PUT' and item['path'] == '/nodes/lab-a/qemu/250/config')
        self.assertEqual(configure['fields'], {'cores': ['3'], 'memory': ['6144']})

        status, library = self.api.browser_request('/library')
        self.assertEqual(status, 200)
        instance = next(item for item in library['instances'] if item['id'] == deployed['instance']['id'])
        self.assertEqual((instance['state'], instance['taskId']), ('ready', task['id']))
        self.assertEqual(len(library['entries']), 1)

        self.api.close()
        self.api = RealApiProcess(self.fake, state_file=self.state_file)
        status, restarted = self.api.request('/library')
        self.assertEqual(status, 200)
        self.assertEqual(restarted['entries'][0]['id'], entry['id'])
        persisted = next(item for item in restarted['instances'] if item['id'] == deployed['instance']['id'])
        self.assertEqual((persisted['state'], persisted['taskId']), ('ready', task['id']))

    def test_ambiguous_clone_is_not_replayed_and_catalog_source_are_retained(self):
        entry = self.register()
        self.fake.server.state['reject_clone_before_side_effect'] = True
        status, result = self.api.browser_request(f"/library/{entry['id']}/deploy", 'POST', {
            'targetVmid': 250, 'name': 'ambiguous-instance',
            'confirmation': 'DEPLOY Windows Lab Base@2026.11 TO 250',
        })
        self.assertEqual((status, result['error']), (502, 'Upstream operation failed'))
        clone_count = sum(item['method'] == 'POST' and item['path'].endswith('/9000/clone') for item in self.fake.server.state['requests'])

        status, retry = self.api.browser_request(f"/library/{entry['id']}/deploy", 'POST', {
            'targetVmid': 250, 'name': 'ambiguous-instance',
            'confirmation': 'DEPLOY Windows Lab Base@2026.11 TO 250',
        })
        self.assertEqual(status, 409)
        self.assertIn('unresolved clone task', retry['error'])
        self.assertEqual(sum(item['method'] == 'POST' and item['path'].endswith('/9000/clone') for item in self.fake.server.state['requests']), clone_count)
        _, library = self.api.browser_request('/library')
        self.assertEqual(library['entries'][0]['validation']['state'], 'available')
        self.assertIn('manual-reconciliation', [item['state'] for item in library['instances']])


class LibraryBrowserFixtureTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='labops-library-browser-')
        root = Path(self.temp.name)
        self.frontend_port, self.api_port = free_port(), free_port()
        self.origin = f'http://127.0.0.1:{self.frontend_port}'
        self.username, self.password = 'library-owner', 'library-owner-password-long'
        env = {
            **os.environ,
            'NODE_ENV': 'test', 'NGINX_PORT': str(self.frontend_port), 'DEMO_API_PORT': str(self.api_port),
            'PLATFORM_API_KEY': 'library-service-' + 'k' * 32,
            'LABOPS_SETUP_TOKEN': 'library-setup-' + 's' * 32,
            'LABOPS_BROWSER_SETUP_ENABLED': 'true', 'LABOPS_SETUP_ALLOWED_ORIGINS': self.origin,
            'LABOPS_STATE_FILE': str(root / 'state.json'), 'LABOPS_AUTH_FILE': str(root / 'auth.json'),
            'LABOPS_DEMO_MODE': 'true', 'LABOPS_MUTATIONS_ENABLED': 'true',
        }
        self.process = subprocess.Popen(['node', str(ROOT / 'scripts/demo-server.js')], env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        deadline = time.time() + 6
        while time.time() < deadline:
            if self.process.poll() is not None:
                self.fail('demo server exited early: ' + ''.join(self.process.communicate()))
            try:
                if self.request('GET', '/api/health')[0] == 200:
                    break
            except OSError:
                time.sleep(.04)
        status, setup, headers = self.request('GET', '/api/auth/setup/status', headers={'X-LabOps-Local-Setup': '1'})
        self.assertEqual(status, 200)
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
        output = json.loads(raw) if raw else {}
        response_headers = {key.lower(): value for key, value in response.getheaders()}
        connection.close()
        return response.status, output, response_headers

    def tearDown(self):
        self.process.terminate()
        try:
            self.process.communicate(timeout=3)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.communicate(timeout=3)
        self.temp.cleanup()

    def test_library_add_deploy_progress_and_result_browser_flow(self):
        screenshot = shots() / 'library-deploy-workflow.png'
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            page = browser.new_page(viewport={'width': 1440, 'height': 1200})
            page.goto(self.origin)
            page.locator('#username').fill(self.username)
            page.locator('#password').fill(self.password)
            page.locator('#loginButton').click()
            page.locator('.nav-link[data-view="library"]').click()
            # Proxmox templates are sources straight away: no empty state, one list, Deploy on each row.
            page.locator('#templateList [data-clone]').first.wait_for()
            self.assertNotIn('empty', page.locator('[data-lib-pane="templates"]').inner_text().lower())
            # One primary action per section (New template); rows stay quiet.
            self.assertEqual(page.locator('[data-lib-pane="templates"] .btn-primary').count(), 1)
            self.assertEqual(page.locator('#templateList .btn-primary').count(), 0)
            page.locator('#addLibraryBtn').click()
            page.locator('#addLibraryTemplateBtn').click()
            page.locator('#libraryName').fill('Ubuntu Lab Base')
            page.locator('#libraryVersion').fill('24.04-v1')
            page.locator('#registerSubmit').click()
            page.locator('#libraryEntries').get_by_text('Ubuntu Lab Base').wait_for()
            page.locator('[data-library-deploy]').click()
            page.locator('#libraryTargetVmid').fill('250')
            page.locator('#libraryInstanceName').fill('ubuntu-library-instance')
            page.locator('#deploySubmit').click()
            # Deploying lands on the Lab, where the new instance shows which source it came from.
            page.wait_for_function("document.querySelector('#instance-250 [data-open-instance]')?.textContent.includes('Ubuntu Lab Base')")
            page.locator('.nav-link[data-view="library"]').click()
            self.assertIn('never deletes', page.locator('#librarySourcePolicy').inner_text().lower())
            page.locator('#libraryEntries [data-open-entry]').first.click()
            page.wait_for_function("document.querySelector('#libraryInstances')?.textContent.includes('ubuntu-library-instance')")
            page.wait_for_function("document.querySelector('#libraryInstances')?.textContent.includes('ready')")
            page.screenshot(path=str(screenshot), full_page=True)
            self.assertIn('ready', page.locator('#libraryInstances').inner_text().lower())
            browser.close()


if __name__ == '__main__':
    unittest.main()
