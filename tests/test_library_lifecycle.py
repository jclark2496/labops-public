"""Library lifecycle: edit and remove entries, and save a VM as a new template version."""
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


class LibraryLifecycleContractTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='labops-library-lifecycle-')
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
            'templateVmid': 9000, 'name': 'Workstation', 'version': '1.0',
            'defaults': {'node': 'lab-a', 'storage': 'fast-lvm', 'cores': 2, 'memory': 4096, 'full': True},
            'confirmation': 'REGISTER TEMPLATE 9000',
        })
        self.assertEqual(status, 201)
        return result['entry']

    def proxmox_writes(self, since):
        return [r for r in self.fake.server.state['requests'][since:] if r['method'] in ('POST', 'PUT', 'DELETE')]

    def test_edit_changes_only_the_record_and_survives_a_restart(self):
        entry = self.register()
        path = f"/library/{entry['id']}"
        change = {'name': 'Analyst workstation', 'version': '1.1', 'changelog': 'Renamed for the course',
                  'defaults': {'node': 'lab-a', 'storage': 'fast-lvm', 'cores': 4, 'memory': 8192, 'full': False}}
        status, wrong = self.api.browser_request(path, 'PUT', {**change, 'confirmation': 'UPDATE Other@1.0'})
        self.assertEqual(status, 409, wrong)
        status, bad = self.api.browser_request(path, 'PUT', {**change, 'defaults': {**change['defaults'], 'storage': 'not-allowed'}, 'confirmation': 'UPDATE Workstation@1.0'})
        self.assertEqual(status, 400, bad)
        status, denied = self.api.request(path, 'PUT', {**change, 'confirmation': 'UPDATE Workstation@1.0'})
        self.assertEqual(status, 403, denied)
        before = len(self.fake.server.state['requests'])
        status, saved = self.api.browser_request(path, 'PUT', {**change, 'confirmation': 'UPDATE Workstation@1.0'})
        self.assertEqual(status, 200, saved)
        self.assertEqual((saved['entry']['name'], saved['entry']['version'], saved['entry']['changelog']), ('Analyst workstation', '1.1', 'Renamed for the course'))
        self.assertEqual(saved['entry']['defaults']['cores'], 4)
        self.assertEqual(self.proxmox_writes(before), [])
        self.api.close()
        self.api = RealApiProcess(self.fake, state_file=self.state_file)
        _, library = self.api.request('/library')
        self.assertEqual(library['entries'][0]['name'], 'Analyst workstation')
        self.assertEqual(library['entries'][0]['defaults']['memory'], 8192)

    def test_remove_forgets_the_entry_and_keeps_the_template(self):
        entry = self.register()
        path = f"/library/{entry['id']}"
        status, wrong = self.api.browser_request(path, 'DELETE', {'confirmation': 'REMOVE Workstation'})
        self.assertEqual(status, 409, wrong)
        before = len(self.fake.server.state['requests'])
        status, removed = self.api.browser_request(path, 'DELETE', {'confirmation': 'REMOVE Workstation@1.0'})
        self.assertEqual(status, 200, removed)
        self.assertEqual(removed['templateRetained']['vmid'], 9000)
        self.assertEqual(self.proxmox_writes(before), [])
        _, library = self.api.browser_request('/library')
        self.assertEqual(library['entries'], [])
        status, gone = self.api.browser_request(path, 'DELETE', {'confirmation': 'REMOVE Workstation@1.0'})
        self.assertEqual(status, 404, gone)

    def test_saving_a_vm_as_a_new_version_clones_converts_and_records_history(self):
        entry = self.register()
        versions = f"/library/{entry['id']}/versions"
        base = {'sourceVmid': 203, 'templateVmid': 9020, 'version': '1.1', 'changelog': 'Patched; added Sysmon'}
        status, running = self.api.browser_request(versions, 'POST', {**base, 'sourceVmid': 201, 'confirmation': 'SAVE 201 AS Workstation@1.1'})
        self.assertEqual(status, 409, running)
        self.assertIn('Shut the VM down', running['error'])
        status, nolog = self.api.browser_request(versions, 'POST', {**base, 'changelog': '  ', 'confirmation': 'SAVE 203 AS Workstation@1.1'})
        self.assertEqual(status, 400, nolog)
        status, taken = self.api.browser_request(versions, 'POST', {**base, 'version': '1.0', 'confirmation': 'SAVE 203 AS Workstation@1.0'})
        self.assertEqual(status, 409, taken)
        status, outside = self.api.browser_request(versions, 'POST', {**base, 'templateVmid': 250, 'confirmation': 'SAVE 203 AS Workstation@1.1'})
        self.assertEqual(status, 400, outside)

        status, started = self.api.browser_request(versions, 'POST', {**base, 'confirmation': 'SAVE 203 AS Workstation@1.1'})
        self.assertEqual(status, 202, started)
        task = self.api.wait_task(started['task']['id'])
        self.assertEqual(task['outcome'], 'ok', task)
        self.assertEqual(task['operation'], 'template-version')
        requests = self.fake.server.state['requests']
        clone = next(r for r in requests if r['method'] == 'POST' and r['path'] == '/nodes/lab-a/qemu/203/clone')
        self.assertEqual(clone['fields'], {'newid': ['9020'], 'name': ['Workstation-1.1'], 'target': ['lab-a'], 'full': ['1'], 'storage': ['fast-lvm']})
        self.assertTrue(any(r['method'] == 'POST' and r['path'] == '/nodes/lab-a/qemu/9020/template' for r in requests))
        self.assertFalse(any(r['method'] in ('PUT', 'DELETE') and '/qemu/203' in r['path'] for r in requests))

        _, library = self.api.browser_request('/library')
        self.assertEqual(len(library['entries']), 2)
        new = next(e for e in library['entries'] if e['version'] == '1.1')
        self.assertEqual((new['source']['vmid'], new['changelog'], new['previousEntryId'], new['madeFromVmid']), (9020, 'Patched; added Sysmon', entry['id'], 203))
        self.assertEqual(new['defaults'], entry['defaults'])
        self.assertEqual([h['version'] for h in new['history']], ['1.1', '1.0'])
        old = next(e for e in library['entries'] if e['id'] == entry['id'])
        self.assertEqual(old['family'], new['family'])
        self.assertEqual(len(old['history']), 2)

        self.api.close()
        self.api = RealApiProcess(self.fake, state_file=self.state_file)
        _, restarted = self.api.request('/library')
        self.assertEqual(sorted(e['version'] for e in restarted['entries']), ['1.0', '1.1'])

    def test_a_refused_conversion_reports_clearly_and_adds_no_version(self):
        entry = self.register()
        self.fake.server.state['refuse_template'] = True
        status, started = self.api.browser_request(f"/library/{entry['id']}/versions", 'POST', {
            'sourceVmid': 204, 'templateVmid': 9021, 'version': '2.0', 'changelog': 'New tools',
            'confirmation': 'SAVE 204 AS Workstation@2.0'})
        self.assertEqual(status, 202, started)
        task = self.api.wait_task(started['task']['id'])
        self.assertEqual(task['outcome'], 'failed', task)
        self.assertIn("didn't make it a template", task['error'])
        _, library = self.api.browser_request('/library')
        self.assertEqual([e['version'] for e in library['entries']], ['1.0'])


class LibraryLifecycleBrowserTests(unittest.TestCase):
    """Preview (demo) server: edit, save a new version, and remove from the entry sheet."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='labops-lifecycle-browser-')
        root = Path(self.temp.name)
        self.frontend_port, self.api_port = free_port(), free_port()
        self.origin = f'http://127.0.0.1:{self.frontend_port}'
        self.username, self.password = 'lifecycle-owner', 'lifecycle-owner-password-long'
        env = {
            **os.environ,
            'NODE_ENV': 'test', 'NGINX_PORT': str(self.frontend_port), 'DEMO_API_PORT': str(self.api_port),
            'PLATFORM_API_KEY': 'lifecycle-service-' + 'k' * 32, 'LABOPS_SETUP_TOKEN': 'lifecycle-setup-' + 's' * 32,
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

    def test_edit_version_and_remove_from_the_entry_sheet(self):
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
            page.locator('[data-register="9000"]').click()
            page.locator('#libraryName').fill('Ubuntu lab base')
            page.locator('#libraryVersion').fill('1.0')
            page.locator('#registerSubmit').click()
            page.locator('#libraryEntries [data-open-entry]').first.click()

            page.locator('[data-entry-edit]').click()
            page.locator('#editVersion').fill('1.0.1')
            page.locator('#editChangelog').fill('Default sizing for the SOC course')
            page.locator('#editCores').fill('4')
            page.locator('#entryEditSubmit').click()
            page.wait_for_function("document.querySelector('#libraryHistory')?.textContent.includes('1.0.1')")
            self.assertIn('Default sizing for the SOC course', page.locator('.sheet').inner_text())

            page.locator('[data-entry-version]').first.click()
            page.locator('#versionSource').select_option('202')
            page.locator('#versionName').fill('1.1')
            page.locator('#versionChangelog').fill('Patched to the November updates; added Sysmon')
            page.wait_for_timeout(300)
            page.screenshot(path=str(folder / 'library-save-version.png'))
            page.locator('#entryVersionSubmit').click()
            page.wait_for_function("document.querySelector('#libraryEntries')?.textContent.includes('2 versions')", timeout=8000)
            self.assertNotIn('1.0.1 ·', page.locator('#libraryEntries').inner_text())
            page.locator('#libraryEntries [data-open-entry]').first.click()
            history = page.locator('#libraryHistory')
            history.locator('[data-history-version="1.0.1"]').wait_for()
            self.assertIn('saved from VM 202', history.inner_text())
            page.wait_for_timeout(300)
            page.screenshot(path=str(folder / 'library-version-history.png'))

            page.locator('[data-entry-remove]').click()
            page.locator('#entryRemovePhrase').fill('REMOVE Ubuntu lab base@1.1')
            page.locator('#entryRemoveSubmit').click()
            page.wait_for_function("document.querySelector('#libraryEntries')?.textContent.includes('1.0.1') && !document.querySelector('#libraryEntries')?.textContent.includes('2 versions')", timeout=8000)
            self.assertEqual(errors, [])
            browser.close()


if __name__ == '__main__':
    unittest.main()
