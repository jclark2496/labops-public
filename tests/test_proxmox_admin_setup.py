import json
import tempfile
import unittest
from pathlib import Path

from test_distribution import PVE9_PRIVILEGES, FakeProxmox, RealApiProcess

PASSWORD = 'Synthetic-Wizard-Password-42'
ROOT_PASSWORD = 'Synthetic-Proxmox-Root-77'  # gitleaks:allow (synthetic test fixture)
PATH = '/settings/proxmox/admin-setup'


class Harness(unittest.TestCase):
    extra_env = {}

    @classmethod
    def setUpClass(cls):
        cls.fake = FakeProxmox()
        cls.temp = tempfile.TemporaryDirectory(prefix='labops-admin-setup-')
        cls.root = Path(cls.temp.name)
        cls.api = RealApiProcess(cls.fake, extra_env={
            'PROXMOX_URL': '', 'PROXMOX_TOKEN_ID': '', 'PROXMOX_TOKEN_SECRET': '',
            'LABOPS_SETTINGS_FILE': str(cls.root / 'settings.env'), 'LABOPS_TEST_ALLOW_LOOPBACK_PVE': 'true', **cls.extra_env,
        }, state_file=cls.root / 'state.json')
        cls.api.create_browser_admin()
        cls.access = cls.fake.server.state['access']

    @classmethod
    def tearDownClass(cls):
        cls.api.close()
        cls.fake.close()
        cls.temp.cleanup()

    def call(self, path, method='GET', body=None):
        return self.api.browser_request(path, method=method, body=body)

    def setup(self, **fields):
        body = {'endpoint': self.fake.url, 'username': 'root@pam', 'password': ROOT_PASSWORD, **fields}
        return self.call(PATH, 'POST', {key: value for key, value in body.items() if value is not None})

    def sent(self, suffix):
        return [item for item in self.fake.server.state['requests'] if item['path'].endswith(suffix)]


class AdminSetupConnectTests(Harness):
    """One Proxmox administrator sign-in makes LabOps its own role, user and token."""

    def test_01_it_is_for_a_signed_in_administrator_and_takes_only_its_fields(self):
        body = {'endpoint': self.fake.url, 'username': 'root@pam', 'password': ROOT_PASSWORD}
        self.assertEqual(self.api.request(PATH, method='POST', body=body)[0], 403)
        self.assertEqual(self.api.request(PATH, method='POST', body=body, auth=False)[0], 401)
        self.assertEqual(self.setup(role='Administrator')[0], 400)
        self.assertEqual(self.setup(username='root@pam; rm')[0], 400)
        self.assertEqual(self.setup(password='')[0], 400)
        # Repairing permissions needs a connection to repair.
        self.assertEqual(self.setup(endpoint=None)[0], 409)
        self.assertEqual(self.sent('/access/ticket'), [])

    def test_02_a_wrong_sign_in_creates_nothing(self):
        status, result = self.setup(password='not-the-password')
        self.assertEqual(status, 403)
        self.assertIn('didn’t accept that sign-in', result['error'])
        self.assertNotIn('LabOps', self.access['roles'])
        self.assertFalse(self.call('/settings/proxmox')[1]['configured'])

    def test_03_an_account_that_cannot_manage_permissions_is_explained(self):
        status, result = self.setup(username='limited@pve')
        self.assertEqual(status, 403)
        self.assertIn('isn’t allowed to manage users and permissions', result['error'])
        self.assertNotIn('LabOps', self.access['roles'])

    def test_04_two_factor_accounts_are_refused_honestly(self):
        self.access['tfa'] = True
        try:
            status, result = self.setup()
        finally:
            self.access['tfa'] = False
        self.assertEqual(status, 409)
        self.assertIn('two-factor', result['error'])
        self.assertFalse(self.call('/settings/proxmox')[1]['configured'])

    def test_05_it_creates_the_role_user_and_token_and_saves_a_read_only_connection(self):
        status, result = self.setup(username='root')
        self.assertEqual(status, 200, result)
        self.assertEqual((result['state'], result['mode'], result['tokenId'], result['role']), ('done', 'connect', 'labops@pve!labops', 'LabOps'))
        role = self.access['roles']['LabOps']
        # Only names this Proxmox version has: 8 uses VM.Monitor for the guest agent.
        self.assertIn('VM.Monitor', role)
        self.assertIn('VM.Clone', role)
        self.assertNotIn('VM.GuestAgent.Unrestricted', role)
        self.assertNotIn('Permissions.Modify', role)
        self.assertNotIn('Sys.Modify', role)
        # Library media: Proxmox's download-url needs both of these.
        self.assertIn('Datastore.AllocateTemplate', role)
        self.assertIn('Sys.AccessNetwork', role)
        self.assertIn('labops@pve', self.access['users'])
        self.assertEqual(self.access['acl'], [{'path': '/', 'roles': 'LabOps', 'users': 'labops@pve'}])
        secret = self.access['tokens']['labops@pve']['labops']['value']
        self.assertEqual(self.sent('/access/ticket')[-1]['fields']['username'], ['root@pam'])
        # The token is saved server-side; neither it nor the password comes back or is written down.
        self.assertNotIn(secret, json.dumps(result))
        self.assertNotIn(ROOT_PASSWORD, json.dumps(result))
        self.assertIn(secret, (self.root / 'settings.env').read_text())
        for file in self.root.rglob('*'):
            if file.is_file():
                self.assertNotIn(ROOT_PASSWORD, file.read_text(errors='ignore'), file.name)
        self.assertTrue(all(item['path'] == '/access/ticket' for item in self.fake.server.state['requests'] if 'password' in item['fields']))
        onboarding = result['onboarding']
        self.assertTrue(onboarding['configured'])
        self.assertFalse(onboarding['mutationsEnabled'])
        self.assertEqual(onboarding['allowlists']['nodes'], [])
        self.assertNotEqual(onboarding['activation'], 'active')
        # The token LabOps made works for the ordinary connection check.
        status, check = self.call('/settings/proxmox/test', 'POST')
        self.assertEqual((status, check['authentication']['state'], check['permissions']['state']), (200, 'accepted', 'read-ready'))

    @classmethod
    def tearDownClass(cls):
        # The audit log is the server's output: it names who did it and never carries the password.
        cls.api.process.terminate()
        out, error = cls.api.process.communicate(timeout=5)
        try:
            assert '"event":"settings.proxmox_admin_setup"' in out and '"administrator":"root@pam"' in out, out[-800:]
            assert '"event":"settings.proxmox_admin_rejected"' in out
            assert ROOT_PASSWORD not in out + error
            assert all(token['value'] not in out + error for token in cls.access['tokens']['labops@pve'].values())
        finally:
            super().tearDownClass()

    def test_07_a_second_run_leaves_the_existing_token_alone_and_never_shrinks_the_role(self):
        self.access['roles']['LabOps'].append('Sys.Modify')
        status, result = self.setup()
        self.assertEqual(status, 200, result)
        self.assertRegex(result['tokenId'], r'^labops@pve!labops-[0-9a-f]{6}$')
        self.assertIn('labops', self.access['tokens']['labops@pve'])
        self.assertIn('Sys.Modify', self.access['roles']['LabOps'])
        self.assertEqual(self.access['users'].count('labops@pve'), 1)


class AdminSetupRepairTests(Harness):
    """The same sign-in gives a token already in use the permissions it is missing, and nothing else."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        secret = cls.fake.server.state['token_secret']
        for path, method, body in (
            ('/settings/proxmox', 'PUT', {'endpoint': cls.fake.url, 'tokenId': 'tester@pve!labops', 'tokenSecret': secret}),
            ('/settings/proxmox/scope', 'PUT', {'nodes': ['lab-a'], 'vmIds': [201], 'templateIds': [9000], 'storages': ['fast-lvm']}),
            ('/settings/proxmox/activate', 'POST', None),
            ('/settings/management', 'PUT', {'enabled': True, 'password': PASSWORD, 'confirmation': 'ENABLE MANAGEMENT'}),
        ):
            status, result = cls.api.browser_request(path, method=method, body=body)
            assert status == 200, result

    def agent(self, management):
        return next(action for action in management['privileges']['actions'] if action['id'] == 'guestAgent')

    def test_01_management_names_the_guest_agent_privilege_for_this_version(self):
        management = self.call('/settings/management')[1]
        self.assertEqual(self.agent(management), {'id': 'guestAgent', 'required': ['VM.Monitor'], 'missing': ['VM.Monitor']})
        self.access['version'] = '9.0.3'
        try:
            self.assertEqual(self.agent(self.call('/settings/management')[1])['missing'], ['VM.GuestAgent.Unrestricted'])
        finally:
            self.access['version'] = '8.2'

    def test_02_repair_grants_the_role_to_the_token_in_use_and_changes_nothing_in_labops(self):
        before = (self.root / 'settings.env').read_text()
        self.assertEqual(self.setup(endpoint=None, fingerprint='ab' * 32)[0], 400)
        status, result = self.setup(endpoint=None)
        self.assertEqual(status, 200, result)
        self.assertEqual((result['mode'], result['tokenId']), ('repair', 'tester@pve!labops'))
        # This token shares its user's permissions, so the user is what gets the role.
        self.assertEqual(self.access['acl'], [{'path': '/', 'roles': 'LabOps', 'users': 'tester@pve'}])
        self.assertNotIn('labops@pve', self.access['users'])
        self.assertEqual(list(self.access['tokens']['tester@pve']), ['labops'])
        self.assertEqual((self.root / 'settings.env').read_text(), before)
        management = result['management']
        self.assertTrue(management['enabled'])
        self.assertTrue(all(not action['missing'] for action in management['privileges']['actions']), management['privileges'])
        self.assertEqual(result['onboarding']['activation'], 'active')

    def test_02b_a_narrower_grant_on_a_vm_path_does_not_hide_the_role(self):
        # The token was given a small role on /vms by hand. Proxmox uses that there and ignores
        # what is granted on /, which is what happened on the first real run of this.
        self.access['roles']['LabOpsManage'] = ['VM.Audit', 'VM.PowerMgmt']
        self.access['acl'].append({'path': '/vms', 'roles': 'LabOpsManage', 'users': 'tester@pve'})
        try:
            self.assertEqual(self.agent(self.call('/settings/management')[1])['missing'], ['VM.Monitor'])
            status, result = self.setup(endpoint=None)
            self.assertEqual(status, 200, result)
            self.assertIn({'path': '/vms', 'roles': 'LabOps', 'users': 'tester@pve'}, self.access['acl'])
            self.assertEqual(self.agent(result['management'])['missing'], [])
            self.assertNotIn({'path': '/vms', 'roles': 'LabOps', 'users': 'labops@pve'}, self.access['acl'])
        finally:
            self.access['acl'][:] = [entry for entry in self.access['acl'] if entry['path'] == '/' and entry['roles'] == 'LabOps']
            del self.access['roles']['LabOpsManage']

    def media(self, management):
        return next(action for action in management['privileges']['actions'] if action['id'] == 'media')

    def test_02c_media_permissions_are_detected_explained_and_accept_the_sys_modify_fallback(self):
        role = self.access['roles']['LabOps']
        saved = list(role)
        role[:] = [name for name in role if name not in ('Datastore.AllocateTemplate', 'Sys.AccessNetwork', 'Sys.Modify')]
        try:
            media = self.media(self.call('/settings/management')[1])
            self.assertEqual(media['missing'], ['Datastore.AllocateTemplate', 'Sys.AccessNetwork'])
            self.assertEqual(media['fallback'], {'privileges': ['Sys.Audit', 'Sys.Modify'], 'path': '/'})
            library = self.call('/library')[1]
            self.assertEqual(library['mediaPermissions']['state'], 'missing')
            # Proxmox also accepts Sys.Audit with Sys.Modify on / in place of Sys.AccessNetwork.
            role.append('Sys.Modify')
            media = self.media(self.call('/settings/management')[1])
            self.assertEqual((media['missing'], media['networkVia']), (['Datastore.AllocateTemplate'], 'sys-modify-fallback'))
            # Repair adds the two privileges back; it never removes what the role already has.
            status, result = self.setup(endpoint=None)
            self.assertEqual(status, 200, result)
            self.assertEqual(self.media(result['management'])['missing'], [])
            self.assertIn('Sys.Modify', self.access['roles']['LabOps'])
            self.assertIn('Sys.AccessNetwork', self.access['roles']['LabOps'])
        finally:
            self.access['roles']['LabOps'] = saved

    def test_03_a_token_with_separated_privileges_gets_the_role_itself_too(self):
        self.access['tokens']['tester@pve']['labops']['privsep'] = 1
        self.access['acl'].clear()
        try:
            self.assertEqual(self.setup(endpoint=None)[0], 200)
        finally:
            self.access['tokens']['tester@pve']['labops']['privsep'] = 0
        self.assertIn({'path': '/', 'roles': 'LabOps', 'tokens': 'tester@pve!labops'}, self.access['acl'])

    def test_04_proxmox_9_gets_its_own_guest_agent_privilege(self):
        self.access['version'] = '9.0.3'
        self.access['roles']['Administrator'] = list(PVE9_PRIVILEGES)
        del self.access['roles']['LabOps']
        status, result = self.setup(endpoint=None)
        self.assertEqual(status, 200, result)
        role = self.access['roles']['LabOps']
        self.assertIn('VM.GuestAgent.Unrestricted', role)
        self.assertNotIn('VM.Monitor', role)
        self.assertNotIn('VM.GuestAgent.FileRead', role)
        self.assertEqual(self.agent(result['management']), {'id': 'guestAgent', 'required': ['VM.GuestAgent.Unrestricted'], 'missing': []})


class AdminSetupKeptSignInTests(AdminSetupRepairTests):
    """An administrator sign-in the owner chose to keep fixes permissions later without asking."""

    locals().update({name: None for name in dir(AdminSetupRepairTests) if name.startswith('test_')})

    def kept(self):
        return self.call('/settings/proxmox')[1]['adminSignIn']

    def exec_count(self):
        return len(self.sent('/agent/exec'))

    def test_01_nothing_is_kept_unless_asked(self):
        self.assertEqual(self.kept(), {'saved': False, 'username': None, 'savedAt': None})
        self.assertEqual(self.call(PATH, 'POST', {'useSaved': True})[0], 409)
        self.assertEqual(self.setup(endpoint=None)[0], 200)
        self.assertFalse(self.kept()['saved'])
        self.assertFalse((self.root / 'proxmox-admin.json').exists())
        self.assertEqual(self.setup(endpoint=None, keep='yes')[0], 400)

    def test_02_kept_means_sealed_on_the_server_and_never_returned(self):
        status, result = self.setup(endpoint=None, keep=True)
        self.assertEqual(status, 200, result)
        kept = self.kept()
        self.assertEqual((kept['saved'], kept['username']), (True, 'root@pam'))
        file = self.root / 'proxmox-admin.json'
        self.assertEqual(file.stat().st_mode & 0o777, 0o600)
        self.assertNotIn(ROOT_PASSWORD, file.read_text())
        self.assertNotIn(ROOT_PASSWORD, json.dumps(result) + json.dumps(self.call('/settings/management')[1]))
        self.assertEqual(self.call(PATH, 'POST', {'useSaved': True, 'username': 'root@pam'})[0], 400)
        self.assertEqual(self.call(PATH, 'POST', {'useSaved': False})[0], 400)

    def test_03_a_missing_permission_is_fixed_without_asking(self):
        self.access['roles']['LabOps'].remove('VM.Monitor')
        self.assertEqual(self.agent(self.call('/settings/management')[1])['missing'], ['VM.Monitor'])
        tickets = len(self.sent('/access/ticket'))
        status, result = self.call(PATH, 'POST', {'useSaved': True})
        self.assertEqual(status, 200, result)
        self.assertEqual(self.agent(result['management'])['missing'], [])
        self.assertEqual(self.sent('/access/ticket')[tickets:][0]['fields'], {'username': ['root@pam'], 'password': [ROOT_PASSWORD]})

    def test_04_turning_winrm_on_repairs_the_permission_and_tries_again(self):
        # Proxmox refuses the first request; the kept sign-in fixes that and the second goes through.
        state = self.fake.server.state
        state['agent_exec_denied_once'] = True
        tickets, before = len(self.sent('/access/ticket')), self.exec_count()
        status, result = self.call('/vms/201/guest-setup/winrm', 'POST', {'confirmation': 'TURN ON WINRM IN 201'})
        self.assertEqual(self.exec_count() - before, 2, result)
        self.assertEqual(len(self.sent('/access/ticket')) - tickets, 1)
        self.assertNotIn('Proxmox refused', json.dumps(result))

    def test_05_a_sign_in_proxmox_no_longer_accepts_is_forgotten(self):
        self.access['admin_password'] = 'rotated-on-the-proxmox-side'
        try:
            status, result = self.call(PATH, 'POST', {'useSaved': True})
        finally:
            self.access['admin_password'] = ROOT_PASSWORD
        self.assertEqual(status, 409)
        self.assertIn('forgotten it', result['error'])
        self.assertFalse(self.kept()['saved'])
        self.assertFalse((self.root / 'proxmox-admin.json').exists())

    def test_06_it_can_be_forgotten_and_does_not_follow_a_new_connection(self):
        self.assertEqual(self.setup(endpoint=None, keep=True)[0], 200)
        self.assertEqual(self.api.request('/settings/proxmox/admin-credential', method='DELETE')[0], 403)
        status, onboarding = self.call('/settings/proxmox/admin-credential', 'DELETE')
        self.assertEqual((status, onboarding['adminSignIn']['saved']), (200, False))
        self.assertEqual(self.setup(endpoint=None, keep=True)[0], 200)
        # Saved for one Proxmox address; a different connection never gets it.
        record = json.loads((self.root / 'proxmox-admin.json').read_text())
        record['endpoint'] = 'https://other.example:8006'
        (self.root / 'proxmox-admin.json').write_text(json.dumps(record))
        self.assertFalse(self.kept()['saved'])
        self.assertEqual(self.call(PATH, 'POST', {'useSaved': True})[0], 409)

    @classmethod
    def tearDownClass(cls):
        cls.api.process.terminate()
        out, error = cls.api.process.communicate(timeout=5)
        try:
            assert ROOT_PASSWORD not in out + error
            assert '"kept":"saved"' in out and '"kept":"used"' in out and 'guest.winrm_permission_repaired' in out, out[-600:]
        finally:
            super().tearDownClass()


class AdminSetupCertificateTests(Harness):
    """A self-signed Proxmox is confirmed by fingerprint before the sign-in is sent to it."""

    extra_env = {'PROXMOX_CA_FILE': ''}

    def test_01_the_password_waits_for_the_certificate_to_be_confirmed(self):
        status, result = self.setup()
        self.assertEqual(status, 200, result)
        self.assertEqual(result['state'], 'certificate')
        fingerprint = result['certificate']['fingerprint']
        self.assertRegex(fingerprint, r'^[0-9a-f]{64}$')
        self.assertEqual(self.sent('/access/ticket'), [])
        self.assertEqual(self.setup(fingerprint='ab' * 32)[0], 409)
        self.assertEqual(self.sent('/access/ticket'), [])
        status, result = self.setup(fingerprint=fingerprint)
        self.assertEqual(status, 200, result)
        self.assertEqual(result['state'], 'done')
        self.assertEqual(result['onboarding']['certificate'], {'confirmed': True, 'fingerprint': fingerprint})
        status, check = self.call('/settings/proxmox/test', 'POST')
        self.assertEqual((check['tls']['trust'], check['permissions']['state']), ('confirmed-certificate', 'read-ready'))

    def test_02_an_address_nothing_answers_at_is_reported_as_unreachable(self):
        status, result = self.setup(endpoint='https://127.0.0.1:1')
        self.assertIn(status, (200, 400))
        if status == 200:
            self.assertEqual(result['state'], 'unreachable')


if __name__ == '__main__':
    unittest.main()
