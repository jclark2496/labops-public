"""Protection tab: tamper on/off and the policies that apply to a VM."""
import json
import os
import tempfile
import time
import unittest
from pathlib import Path

from playwright.sync_api import sync_playwright

from test_distribution import FakeProxmox, RealApiProcess, free_port
from test_setup_connect_browser import PASSWORD as SETUP_PASSWORD, Frontend
from test_sophos_integration import (
    CLIENT_ID, CLIENT_SECRET, PASSWORD, TAMPER_PASSWORD, VM_MAC, FakeSophos, now,
)

ENDPOINT = '11111111-1111-4111-8111-111111111111'
GROUP = '22222222-2222-4222-8222-222222222222'
PERSON = '33333333-3333-4333-8333-333333333333'
LAB_POLICY = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

WINDOWS_TYPES = [
    'threat-protection', 'peripheral-control', 'application-control',
    'agent-updating', 'data-collection-and-investigation', 'device-encryption',
    'windows-firewall', 'endpoint-dns-protection', 'web-control',
]


def policy(policy_id, name, type, priority=0, applies_to=None, enabled=True):
    return {
        'id': policy_id, 'name': name, 'type': type, 'priority': priority,
        'tenant': {'id': 'tenant-lab'}, 'enabled': enabled,
        'lockedByManagingAccount': False,
        'appliesTo': applies_to or {'endpoints': [], 'endpointGroups': []},
        'updatedAt': '2026-12-04T12:00:00.000Z',
    }


def base_policies():
    rows = []
    for index, typ in enumerate(WINDOWS_TYPES, start=1):
        applies = {'users': [], 'userGroups': []} if typ == 'web-control' else {'endpoints': [], 'endpointGroups': []}
        rows.append(policy(f'00000000-0000-4000-8000-{index:012d}', 'Base Policy', typ, 0, applies))
    return rows


class ProtectionControlsTests(unittest.TestCase):
    def setUp(self):
        self.fake, self.sophos = FakeProxmox(), FakeSophos()
        self.temp = tempfile.TemporaryDirectory(prefix='labops-protection-099-')
        self.root = Path(self.temp.name)
        self.api = RealApiProcess(self.fake, extra_env={
            'PROXMOX_URL': '', 'PROXMOX_TOKEN_ID': '', 'PROXMOX_TOKEN_SECRET': '', 'LABOPS_WINRM_CA_FILE': '',
            'LABOPS_SETTINGS_FILE': str(self.root / 'settings.env'), 'LABOPS_TEST_ALLOW_LOOPBACK_PVE': 'true',
            'LABOPS_TEST_SOPHOS_URL': self.sophos.url, 'LABOPS_TEST_SOPHOS_POLL_MS': '80', 'LABOPS_TEST_SOPHOS_WAIT_MS': '1500',
        }, state_file=self.root / 'state.json')
        self.api.create_browser_admin()
        secret = self.fake.server.state['token_secret']
        for path, method, body in (
            ('/settings/proxmox', 'PUT', {'endpoint': self.fake.url, 'tokenId': 'tester@pve!labops', 'tokenSecret': secret}),
            ('/settings/proxmox/scope', 'PUT', {'nodes': ['lab-a'], 'vmIds': [201], 'templateIds': [9000], 'storages': ['fast-lvm']}),
            ('/settings/proxmox/activate', 'POST', None),
        ):
            status, result = self.api.browser_request(path, method=method, body=body)
            self.assertEqual(status, 200, result)
        status, result = self.call('/sophos/connection', 'PUT', {
            'clientId': CLIENT_ID, 'clientSecret': CLIENT_SECRET, 'password': PASSWORD,
        })
        self.assertEqual(status, 200, result)
        status, _ = self.call('/settings/management', 'PUT', {
            'enabled': True, 'password': PASSWORD, 'confirmation': 'ENABLE MANAGEMENT',
        })
        self.assertEqual(status, 200)
        self.sophos.endpoints = [self.sophos.endpoint(
            ENDPOINT, VM_MAC, now(5), groupId=GROUP,
            associatedPerson={'id': PERSON, 'name': 'Lab User', 'viaLogin': 'labuser'},
        )]
        self.sophos.policies = base_policies() + [policy(
            LAB_POLICY, 'Lab Windows', 'threat-protection', 10,
            {'endpoints': [ENDPOINT], 'endpointGroups': []},
        )]
        self.sophos.tamper[ENDPOINT] = {'enabled': True}

    def tearDown(self):
        self.api.close()
        output = self.api.captured_output
        files = ''.join(path.read_text(errors='ignore') for path in self.root.rglob('*') if path.is_file() and path.suffix in ('.json', '.env'))
        self.temp.cleanup()
        self.sophos.close()
        self.fake.close()
        for secret in (CLIENT_SECRET, TAMPER_PASSWORD):
            self.assertNotIn(secret, output)
            self.assertNotIn(secret, files)
        if getattr(self, 'expect_tamper_audit', False):
            self.assertIn('sophos.tamper', output)

    def call(self, path, method='GET', body=None):
        return self.api.browser_request(path, method=method, body=body)

    def wait(self, task_id, timeout=8):
        deadline = time.time() + timeout
        while time.time() < deadline:
            task = self.call(f'/tasks/{task_id}')[1]['task']
            if task['state'] in ('complete', 'manual-reconciliation'):
                return task
            time.sleep(0.05)
        self.fail('task did not settle')

    def test_applied_policies_fall_back_to_base_and_show_direct_assignment(self):
        status, data = self.call('/vms/201/sophos/controls')
        self.assertEqual(status, 200, data)
        self.assertTrue(data['canManage'])
        self.assertEqual(data['tamper'], {'enabled': True, 'supported': True, 'reportedAt': data['tamper']['reportedAt']})
        applied = {row['type']: row for row in data['policies']['applied']}
        self.assertEqual(applied['threat-protection']['name'], 'Lab Windows')
        self.assertEqual(applied['threat-protection']['source'], 'device')
        self.assertFalse(applied['threat-protection']['base'])
        self.assertEqual(applied['peripheral-control']['name'], 'Base Policy')
        self.assertTrue(applied['peripheral-control']['base'])
        self.assertEqual(applied['peripheral-control']['source'], 'base')
        self.assertIn('web-control', applied)

    def test_tamper_off_and_on_require_the_phrase_and_post_enabled_only(self):
        status, data = self.call('/vms/201/sophos/controls')
        self.assertEqual(status, 200, data)
        key = data['reviewKey']
        refused = self.call('/vms/201/sophos/controls', 'POST', {
            'reviewKey': key, 'action': 'tamper-off', 'confirmation': 'yes',
        })
        self.assertIn(refused[0], (400, 409))
        self.assertEqual(self.sophos.write_bodies, [])
        status, started = self.call('/vms/201/sophos/controls', 'POST', {
            'reviewKey': key, 'action': 'tamper-off', 'confirmation': 'DISABLE TAMPER PROTECTION ON 201',
        })
        self.assertEqual(status, 202, started)
        task = self.wait(started['task']['id'])
        self.assertEqual(task['outcome'], 'confirmed')
        self.assertEqual(task['controlAction'], 'tamper-off')
        self.assertIn('off', task['progress']['lines'][-1].lower())
        self.assertEqual(self.sophos.write_bodies, [{
            'path': f'/endpoint/v1/endpoints/{ENDPOINT}/tamper-protection',
            'body': {'enabled': False},
        }])
        self.assertFalse(self.sophos.tamper[ENDPOINT]['enabled'])

        status, data = self.call('/vms/201/sophos/controls')
        self.assertEqual(data['tamper']['enabled'], False)
        status, started = self.call('/vms/201/sophos/controls', 'POST', {
            'reviewKey': data['reviewKey'], 'action': 'tamper-on',
            'confirmation': 'ENABLE TAMPER PROTECTION ON 201',
        })
        self.assertEqual(status, 202, started)
        task = self.wait(started['task']['id'])
        self.assertEqual(task['outcome'], 'confirmed')
        self.assertEqual(self.sophos.write_bodies[-1]['body'], {'enabled': True})
        self.assertNotIn(TAMPER_PASSWORD, json.dumps(data))
        self.assertNotIn(TAMPER_PASSWORD, json.dumps(task))
        self.expect_tamper_audit = True


class ProtectionBrowserTests(unittest.TestCase):
    def setUp(self):
        self.fake, self.sophos = FakeProxmox(), FakeSophos()
        self.temp = tempfile.TemporaryDirectory(prefix='labops-protection-099-ui-')
        root = Path(self.temp.name)
        port = free_port()
        self.origin = f'http://127.0.0.1:{port}'
        self.api = RealApiProcess(self.fake, extra_env={
            'PROXMOX_URL': '', 'PROXMOX_TOKEN_ID': '', 'PROXMOX_TOKEN_SECRET': '', 'PROXMOX_CA_FILE': '',
            'LABOPS_MUTATIONS_ENABLED': 'false', 'LABOPS_WINRM_CA_FILE': '', 'LABOPS_GUEST_CREDENTIAL_KEY_FILE': '',
            'LABOPS_SETTINGS_FILE': str(root / 'settings.env'), 'LABOPS_SETUP_ALLOWED_ORIGINS': self.origin,
            'LABOPS_TEST_ALLOW_LOOPBACK_PVE': 'true', 'LABOPS_CONSOLE_ENABLED': 'false',
            'LABOPS_TEST_SOPHOS_URL': self.sophos.url, 'LABOPS_TEST_SOPHOS_POLL_MS': '150',
        }, state_file=root / 'state.json')
        self.frontend = Frontend(port, self.api.port)
        self.secret = self.fake.server.state['token_secret']
        self.root = root
        self.sophos.endpoints = [self.sophos.endpoint(
            ENDPOINT, VM_MAC, now(5), groupId=GROUP, hostname='WIN-LAB-01',
            associatedPerson={'id': PERSON, 'name': 'Lab User', 'viaLogin': 'labuser'},
        )]
        self.sophos.policies = base_policies() + [policy(
            LAB_POLICY, 'Lab Windows', 'threat-protection', 10,
            {'endpoints': [ENDPOINT], 'endpointGroups': []},
        )]
        self.sophos.tamper[ENDPOINT] = {'enabled': True}

    def tearDown(self):
        self.frontend.close()
        self.api.close()
        output = self.api.captured_output
        self.sophos.close()
        self.fake.close()
        self.temp.cleanup()
        self.assertNotIn(TAMPER_PASSWORD, output)
        self.assertNotIn(CLIENT_SECRET, output)

    def connect(self, page):
        page.goto(self.origin)
        page.locator('#setupUsername').fill('setup-owner')
        page.locator('#setupPassword').fill(SETUP_PASSWORD)
        page.locator('#setupConfirmPassword').fill(SETUP_PASSWORD)
        page.locator('#setupButton').click()
        page.wait_for_function("document.body.classList.contains('setup-connect')")
        page.locator('#proxmoxEndpoint').fill(f'127.0.0.1:{self.fake.server.server_port}')
        page.locator('#proxmoxTokenId').fill('tester@pve!labops')
        page.locator('#proxmoxTokenSecret').fill(self.secret)
        page.locator('#saveConnectionBtn').click()
        page.locator('[data-confirm-certificate]').click()
        page.locator('#scopeSubmit').click()
        page.locator('#skipSophosBtn').click()
        page.locator('#instance-201').wait_for()
        page.locator('.nav-link[data-view="system"]').click()
        page.evaluate("go('system/sophos')")
        page.locator('#sophosCard [data-sophos-connect]').wait_for(state='visible')
        page.locator('#sophosCard [data-sophos-connect]').click()
        page.locator('#sophosClientId').fill(CLIENT_ID)
        page.locator('#sophosClientSecret').fill(CLIENT_SECRET)
        page.locator('#sophosPassword').fill(SETUP_PASSWORD)
        page.locator('#saveSophosBtn').click()
        page.locator('#sophosDialog').wait_for(state='hidden')
        page.evaluate(
            """async (password) => {
              await api('/settings/management', { method: 'PUT', body: JSON.stringify({ enabled: true, password, confirmation: 'ENABLE MANAGEMENT' }) });
              await loadAll();
            }""",
            SETUP_PASSWORD,
        )
        page.wait_for_function("state.management?.enabled === true")

    def open_protection(self, page):
        page.locator('.nav-link[data-view="lab"]').click()
        page.locator('#vms [data-open-instance="201"]').first.click()
        page.locator('#sheet [data-sheet-tab="protection"]').first.click()
        page.locator('.fusion-membership').wait_for()

    def test_protection_shows_policies_and_confirms_turning_tamper_off(self):
        shots = Path(os.environ['LABOPS_099_SHOTS']) if os.environ.get('LABOPS_099_SHOTS') else None
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            page = browser.new_page(viewport={'width': 1440, 'height': 900}, color_scheme='light')
            self.connect(page)
            self.open_protection(page)
            pane = page.locator('.fusion-controls')
            pane.locator('.fusion-membership').wait_for()
            text = pane.inner_text()
            self.assertIn('Lab Windows', text)
            self.assertIn('Threat protection', text)
            self.assertIn('Assigned to this device', text)
            self.assertIn('Peripheral control', text)
            self.assertIn('Base policy', text)
            self.assertIn('Tamper protection', text)
            switch = pane.locator('[data-fusion-action="tamper-off"]')
            self.assertTrue(switch.is_checked())
            self.assertIn('On', pane.locator('.fusion-action').nth(1).inner_text())
            page.locator('#notice').evaluate("element => element.classList.add('hidden')")
            for scheme in ('light', 'dark'):
                page.emulate_media(color_scheme=scheme)
                if shots:
                    pane.screenshot(path=str(shots / f'099-policies-{scheme}.png'))
                switch.click()
                dialog = page.locator('#actionDialog')
                dialog.wait_for()
                body = dialog.inner_text()
                self.assertIn('Turn off tamper protection', body)
                self.assertIn('VM 201', body)
                self.assertEqual(dialog.locator('#confirmPhrase').inner_text().strip().lower(), 'disable')
                self.assertEqual(self.sophos.write_bodies, [])
                if shots:
                    dialog.screenshot(path=str(shots / f'099-tamper-{scheme}.png'))
                dialog.get_by_role('button', name='Cancel').click()
                dialog.wait_for(state='hidden')
                self.assertEqual(self.sophos.write_bodies, [])
            self.assertNotIn(TAMPER_PASSWORD, page.content())
            browser.close()


if __name__ == '__main__':
    unittest.main()
