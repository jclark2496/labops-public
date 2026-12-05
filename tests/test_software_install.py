"""Run any saved installer on a running machine: a hermetic fake guest, plus the real guest scripts.

The fake guest below stands in for the machine. It follows the same contract the guest scripts do (download, check the
SHA-256, run, report the exit code) so the API, the runner and the task history are the real code. The shell script is
also run for real, against a loopback https server, because that part is cheap to run. The PowerShell script and the
Ansible playbooks cannot run here (no pwsh, no Windows guest); they get static checks only.
"""
import base64
import hashlib
import http.client
import json
import os
import re
import shutil
import ssl
import subprocess
import tempfile
import threading
import time
import unittest
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from test_distribution import FakeProxmox, FakeProxmoxHandler, RealApiProcess
from test_guest_setup_journey import GUEST_PASSWORD, GUEST_USER, GuestFixture

ROOT = Path(__file__).resolve().parents[1]
PASSWORD = 'Synthetic-Wizard-Password-42'
FILES = {
    'good.msi': b'msi bytes', 'good.exe': b'exe bytes', 'reboot.exe': b'reboot bytes', 'fails.exe': b'fails bytes', 'tool.sh': b'echo ok\n',
    'good.deb': b'deb bytes',
}
HOST = 'https://downloads.example.org/'
digest = lambda data: hashlib.sha256(data).hexdigest()


class FakeGuest(BaseHTTPRequestHandler):
    """A machine that follows the install contract. `exit` in the arguments picks the installer's exit code."""
    requests = []
    files = []
    served = {HOST + name: data for name, data in FILES.items()}

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get('content-length', '0'))))
        expected = 'Basic ' + base64.b64encode(f'{GUEST_USER}:{GUEST_PASSWORD}'.encode()).decode()
        accepted = self.headers.get('authorization') == expected
        self.__class__.requests.append({'accepted': accepted, 'body': body})
        if not accepted:
            self.send_response(401); self.end_headers(); self.wfile.write(b'{}'); return
        report = {}
        if body.get('outcome') == 'software-install':
            report = self.install(body['install'])
        self.send_response(200); self.end_headers(); self.wfile.write(json.dumps(report).encode())

    def install(self, job):
        if job.get('file'):
            # An uploaded file: the runner copied it over the connection it already had, so there is no address to fetch.
            self.__class__.files.append({'size': job.get('size'), 'sha256': job['sha256'], 'kind': job['kind'], 'url': job.get('url')})
            match = re.search(r'--exit (\d+)', job['args'])
            code = int(match.group(1)) if match else 0
            return {'status': 'installed', 'exitCode': 0} if code == 0 else {'status': 'failed', 'reason': 'exit-code', 'exitCode': code}
        data = self.served.get(job['url'])
        if data is None:
            return {'status': 'failed', 'reason': 'download'}
        if job['sha256'] and digest(data) != job['sha256']:
            return {'status': 'failed', 'reason': 'checksum'}
        match = re.search(r'--exit (\d+)', job['args'])
        code = int(match.group(1)) if match else (3010 if job['url'].endswith('reboot.exe') else 1603 if job['url'].endswith('fails.exe') else 0)
        if code == 0:
            return {'status': 'installed', 'exitCode': 0}
        if code == 3010:
            return {'status': 'reboot-required', 'exitCode': 3010}
        return {'status': 'failed', 'reason': 'exit-code', 'exitCode': code}

    def log_message(self, *_):
        pass


class IdentifiedProxmox(FakeProxmoxHandler):
    """The shared fake gives VM 201 no hardware identity; a guest job needs one to know it is the same machine."""

    def _send(self, status, data=None, message=None):
        if self.command == 'GET' and self.path.split('?')[0].endswith('/nodes/lab-a/qemu/201/config') and isinstance(data, dict):
            data = {**data, 'smbios1': 'uuid=9f1c0b7e-3c1d-4f3a-9a52-0a1b2c3d4e5f'}
        super()._send(status, data, message)


class SoftwareInstallTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.fake = FakeProxmox()
        cls.fake.server.RequestHandlerClass = IdentifiedProxmox
        cls.temp = tempfile.TemporaryDirectory(prefix='labops-install-')
        cls.root = Path(cls.temp.name)
        FakeGuest.requests = []
        cls.guest = GuestFixture(cls.root)
        cls.guest.server.RequestHandlerClass = FakeGuest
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
            ('/settings/management', 'PUT', {'enabled': True, 'password': PASSWORD, 'confirmation': 'ENABLE MANAGEMENT'}),
        ):
            status, result = cls.api.browser_request(path, method=method, body=body)
            assert status == 200, result
        status, review = cls.api.browser_request('/guest-credentials/vms/201')
        assert status == 200 and review['machineIdentified'], review
        status, saved = cls.api.browser_request('/guest-credentials/vms/201', method='PUT', body={
            'username': GUEST_USER, 'domain': '', 'password': GUEST_PASSWORD, 'reviewRevision': review['reviewRevision']})
        assert status == 200, saved
        cls.items = {}

    @classmethod
    def tearDownClass(cls):
        cls.api.close()
        output = cls.api.captured_output
        cls.guest.close()
        cls.fake.close()
        cls.temp.cleanup()
        assert GUEST_PASSWORD not in output and cls.fake.server.state['token_secret'] not in output

    def call(self, path, method='GET', body=None):
        return self.api.browser_request(path, method=method, body=body)

    def add(self, name, file, os_name='any', data=None, args=None, sha=None):
        body = {'name': name, 'os': os_name, 'artifactUrl': HOST + file, 'sha256': sha or digest(data if data is not None else FILES[file]), 'useAs': '', 'password': PASSWORD}
        if args is not None:
            body['args'] = args
        status, result = self.call('/settings/installer-items', 'POST', body)
        self.assertEqual(status, 201, result)
        return next(entry for entry in result['items'] if entry['name'] == name)

    def install(self, item, vmid=201, **extra):
        body = {'installerId': item['id'], 'confirmation': f"INSTALL {item['id']} ON VM {vmid}", **extra}
        return self.call(f'/vms/{vmid}/software/install', 'POST', body)

    def wait(self, task_id):
        deadline = time.time() + 10
        while time.time() < deadline:
            task = self.call(f'/tasks/{task_id}')[1]['task']
            if task['state'] in ('complete', 'manual-reconciliation'):
                return task
            time.sleep(0.05)
        self.fail('task did not settle')

    def run_install(self, item, **extra):
        status, started = self.install(item, **extra)
        self.assertEqual(status, 202, started)
        return self.wait(started['task']['id'] if 'task' in started else started['id'])

    def test_01_a_machine_is_not_ready_until_its_system_and_certificate_are_confirmed(self):
        item = self.add('Agent MSI', 'good.msi', 'windows')
        self.assertEqual(item['installKind'], 'msi')
        status, refused = self.install(item)
        self.assertEqual(status, 409)
        self.assertIn('operating system', refused['error'])
        self.assertEqual(FakeGuest.requests, [])
        self.assertEqual(self.call('/vms/201/guest-setup/os', 'PUT', {'os': 'windows'})[0], 200)
        status, ready = self.call('/vms/201/guest-setup/check', 'POST')
        self.assertEqual(status, 200)
        fingerprint = ready['lastCheck']['connection']['certificate']['fingerprint']
        self.assertEqual(self.call('/vms/201/guest-setup/certificate', 'PUT', {'fingerprint': fingerprint})[0], 200)
        FakeGuest.requests = []
        type(self).items['msi'] = item

    def test_02_what_the_request_must_say(self):
        item = self.items['msi']
        self.assertEqual(self.call('/vms/201/software/install', 'POST', {'installerId': item['id'], 'confirmation': 'yes'})[0], 409)  # the confirmation must be exact
        self.assertEqual(self.call('/vms/201/software/install', 'POST', {'installerId': 'nope', 'confirmation': 'x'})[0], 404)
        self.assertEqual(self.call('/vms/201/software/install', 'POST', {'installerId': item['id'], 'confirmation': 'INSTALL x ON VM 201', 'extra': 1})[0], 400)
        self.assertEqual(self.install(item, args='/quiet')[0], 400)           # an .msi takes no arguments
        self.assertEqual(self.install(item, kind='deb')[0], 400)              # a Windows installer is not a .deb
        self.assertEqual(self.install(item, kind='bat')[0], 400)
        exe = self.add('Needs args', 'good.exe', 'windows')
        self.assertEqual(self.install(exe, args='/S {{ lookup("env","HOME") }}')[0], 400)
        self.assertEqual(self.install(exe, args='/S\n&& calc')[0], 400)
        self.assertEqual(self.install(exe, args='x' * 401)[0], 400)
        self.assertIn(self.install(exe, vmid=999)[0], (400, 403, 404))  # a machine outside the lab is refused
        self.assertEqual(FakeGuest.requests, [])
        type(self).items['exe'] = exe

    def test_03_success_for_an_msi_with_no_role(self):
        item = self.items['msi']
        self.assertEqual(item['useAs'], '')
        task = self.run_install(item)
        self.assertEqual((task['outcome'], task['state']), ('installed', 'complete'))
        self.assertEqual(task['install']['exitCode'], 0)
        self.assertFalse(task['install'].get('rebootRequired'))
        self.assertIn('Installed Agent MSI', task['progress']['lines'][0])
        sent = FakeGuest.requests[-1]['body']
        self.assertEqual((sent['outcome'], sent['install']['kind'], sent['install']['args'], sent['install']['sha256']), ('software-install', 'msi', '', item['sha256']))

    def test_04_an_exe_runs_with_the_arguments_that_were_sent(self):
        task = self.run_install(self.items['exe'], args='/S /D=C:\\Tools')
        self.assertEqual(task['outcome'], 'installed')
        self.assertEqual(FakeGuest.requests[-1]['body']['install']['args'], '/S /D=C:\\Tools')

    def test_05_exit_code_3010_is_success_that_needs_a_restart(self):
        item = self.add('Reboots', 'reboot.exe', 'windows')
        task = self.run_install(item, args='/S')
        self.assertEqual((task['outcome'], task['install']['exitCode'], task['install']['rebootRequired']), ('installed', 3010, True))
        self.assertIn('needs a restart', task['progress']['lines'][0])
        self.assertIn('did not restart it', task['progress']['lines'][0])

    def test_06_a_non_zero_exit_code_is_a_failure_with_the_code(self):
        item = self.add('Fails', 'fails.exe', 'windows')
        task = self.run_install(item, args='/S')
        self.assertEqual((task['outcome'], task['install']['exitCode'], task['install']['reason']), ('failed', 1603, 'exit-code'))
        self.assertIn('code 1603', task['progress']['lines'][0])
        again = self.run_install(self.items['exe'], args='/S --exit 5')
        self.assertEqual((again['outcome'], again['install']['exitCode']), ('failed', 5))

    def test_07_a_checksum_mismatch_runs_nothing_and_says_so(self):
        item = self.add('Wrong sum', 'good.exe', 'windows', sha='ab' * 32)
        task = self.run_install(item, args='/S')
        self.assertEqual((task['outcome'], task['install']['reason']), ('failed', 'checksum'))
        self.assertIsNone(task['install']['exitCode'])
        self.assertIn('SHA-256', task['progress']['lines'][0])

    def test_08_a_download_failure_is_reported(self):
        item = self.add('Missing', 'gone.exe', 'windows', data=b'x')
        task = self.run_install(item, args='/S')
        self.assertEqual((task['outcome'], task['install']['reason']), ('failed', 'download'))

    def test_09_one_install_at_a_time_and_the_task_is_in_activity(self):
        item = self.items['msi']
        status, started = self.install(item)
        self.assertEqual(status, 202)
        self.assertEqual(self.install(item)[0], 409)
        self.wait(started['id'] if 'id' in started else started['task']['id'])
        tasks = self.call('/tasks')[1]['tasks']
        self.assertTrue(any(task['operation'] == 'software-install' and task['install']['name'] == 'Agent MSI' for task in tasks))

    def test_10_a_bad_report_from_the_machine_is_not_trusted(self):
        original = FakeGuest.install
        FakeGuest.install = lambda self, job: {'status': 'installed', 'exitCode': 7}
        try:
            task = self.run_install(self.items['msi'])
        finally:
            FakeGuest.install = original
        # The runner refuses a report that doesn't fit the contract, so the result is unknown rather than a success.
        self.assertEqual((task['state'], task['outcome']), ('manual-reconciliation', 'unverified'))
        self.assertNotIn('Installed', task['progress']['lines'][0])

    def test_11_no_secret_or_file_url_leaks_into_task_views(self):
        views = json.dumps(self.call('/tasks')[1])
        self.assertNotIn(GUEST_PASSWORD, views)
        self.assertNotIn('sha256', views.replace('"sha256": ""', ''))  # the checksum stays in the Library, not in the task
        self.assertNotIn(HOST, views)

    def test_12_the_installer_view_carries_its_type_and_default_arguments(self):
        item = self.add('Inno tool', 'good.exe', 'windows', args='/VERYSILENT /SUPPRESSMSGBOXES /NORESTART')
        self.assertEqual((item['args'], item['installKind']), ('/VERYSILENT /SUPPRESSMSGBOXES /NORESTART', 'exe'))
        status, bad = self.call('/settings/installer-items', 'POST', {'name': 'Bad args', 'os': 'any', 'artifactUrl': HOST + 'a.exe', 'sha256': 'c' * 64,
                                                                    'useAs': '', 'args': 'x {{ y }}', 'password': PASSWORD})
        self.assertEqual(status, 400)

    def test_20_a_linux_machine_installs_a_script_and_a_package_over_ssh_trust(self):
        """The same job for Linux. The loopback fixture has no SSH server, so its certificate digest stands in for the host key."""
        self.assertEqual(self.call('/vms/201/guest-setup/os', 'PUT', {'os': 'linux'})[0], 200)
        script = self.add('Hardening', 'tool.sh', 'linux', args='--strict')
        package = self.add('Agent deb', 'good.deb', 'any')
        status, refused = self.install(script)
        self.assertEqual(status, 409)                                         # the host key isn't confirmed yet
        status, ready = self.call('/vms/201/guest-setup/check', 'POST')
        key = ready['lastCheck']['connection']['certificate']['fingerprint']
        self.assertEqual(self.call('/vms/201/guest-setup/certificate', 'PUT', {'fingerprint': key})[0], 200)
        self.assertEqual(self.install(self.items['msi'])[0], 409)             # a Windows installer can't run on a Linux machine
        self.assertEqual(self.install(script, kind='sh', args='--strict {{ x }}')[0], 400)
        task = self.run_install(script, kind='sh', args='--strict')
        self.assertEqual((task['outcome'], task['install']['os']), ('installed', 'linux'))
        sent = FakeGuest.requests[-1]['body']
        self.assertEqual((sent['os'], sent['install']['kind'], sent['install']['args']), ('linux', 'sh', '--strict'))
        task = self.run_install(package, kind='deb')
        self.assertEqual((task['outcome'], FakeGuest.requests[-1]['body']['install']['kind']), ('installed', 'deb'))
        self.assertEqual(self.install(package, kind='deb', args='--force')[0], 400)   # a package takes no arguments
        self.assertEqual(self.install(package, kind='exe')[0], 409)

    # ---- Add installer: upload a file (the default), or a web address whose checksum is optional ----
    def raw_upload(self, filename, data, headers=None, declared=None):
        """POST a file as the raw request body, the way the browser does."""
        connection = http.client.HTTPConnection('127.0.0.1', self.api.port, timeout=10)
        request = {'Host': f'127.0.0.1:{self.api.port}', 'Cookie': self.api.browser_cookie, 'Origin': self.api.browser_origin, 'X-CSRF-Token': self.api.browser_csrf,
                   'Content-Type': 'application/octet-stream', 'Content-Length': str(len(data) if declared is None else declared), **(headers or {})}
        try:
            connection.putrequest('POST', f'/settings/installer-uploads?filename={urllib.parse.quote(filename)}', skip_host=True, skip_accept_encoding=True)
            for key, value in request.items():
                connection.putheader(key, value)
            connection.endheaders()
            if declared is None:
                connection.send(data)
            response = connection.getresponse()
            return response.status, json.loads(response.read() or b'{}')
        finally:
            connection.close()

    def add_upload(self, name, upload_id, **extra):
        body = {'name': name, 'os': 'any', 'uploadId': upload_id, 'useAs': '', 'password': PASSWORD, **extra}
        return self.call('/settings/installer-items', 'POST', body)

    def test_30_an_uploaded_file_is_stored_hashed_by_labops_and_installed_without_a_web_address(self):
        data = b'#!/bin/sh\necho uploaded\n' * 5000
        status, up = self.raw_upload('Tool 1.0.sh', data)
        self.assertEqual(status, 201, up)
        self.assertEqual((up['sha256'], up['size'], up['kind']), (digest(data), len(data), 'sh'))
        status, added = self.add_upload('Uploaded tool', up['uploadId'], os='linux', args='--quiet')
        self.assertEqual(status, 201, added)
        item = next(entry for entry in added['items'] if entry['name'] == 'Uploaded tool')
        self.assertEqual((item['sha256'], item['verified'], item['artifactUrl'], item['installKind']), (digest(data), True, None, 'sh'))
        self.assertEqual(item['upload'], {'filename': 'Tool 1.0.sh', 'size': len(data)})
        self.assertEqual(added['uploadMaxBytes'], 1024 * 1024 * 1024)
        stored = self.root / 'installers' / item['id'] / 'installer.sh'
        self.assertEqual(stored.read_bytes(), data)
        self.assertEqual(stored.stat().st_mode & 0o777, 0o600)
        self.assertEqual(list((self.root / 'installers' / 'pending').glob('*')), [])
        before = len(FakeGuest.files)
        task = self.run_install(item, kind='sh', args='--quiet')
        self.assertEqual(task['outcome'], 'installed')
        self.assertEqual(task['install']['host'], 'LabOps')
        sent = FakeGuest.files[before:]
        self.assertEqual(sent, [{'size': len(data), 'sha256': digest(data), 'kind': 'sh', 'url': None}])
        self.assertNotIn(str(self.root), json.dumps(task))
        self.assertEqual(self.install(item, kind='deb')[0], 400)            # an uploaded .sh can only run as a .sh
        self.items['upload'] = item

    def test_31_what_an_upload_must_be(self):
        self.assertEqual(self.raw_upload('notes.txt', b'hello')[0], 400)
        self.assertEqual(self.raw_upload('a\\b<c>.exe', b'hello')[0], 400)
        self.assertEqual(self.raw_upload('empty.exe', b'')[0], 411)
        status, refused = self.raw_upload('huge.exe', b'', declared=2 * 1024 ** 3)
        self.assertEqual(status, 413)
        self.assertIn('1024 MB', refused['error'])
        self.assertEqual(list((self.root / 'installers' / 'pending').glob('*.part')), [])

    def test_32_an_upload_needs_the_password_and_cannot_stand_in_for_labops_own_installers(self):
        data = b'#!/bin/sh\necho hi\n'
        status, up = self.raw_upload('hello.sh', data)
        self.assertEqual(status, 201, up)
        status, wrong = self.add_upload('Wrong password', up['uploadId'], password='nope-nope-nope-1')
        self.assertIn(status, (401, 403), wrong)
        status, bad = self.add_upload('Role', up['uploadId'], useAs='endpoint')
        self.assertEqual(status, 400)
        self.assertIn('web address', bad['error'])
        self.assertEqual(self.add_upload('Both', up['uploadId'], artifactUrl=HOST + 'x.exe')[0], 400)
        self.assertEqual(self.add_upload('Sum', up['uploadId'], sha256=digest(data))[0], 400)
        self.assertEqual(self.add_upload('Unknown', 'f' * 32)[0], 409)
        status, ok = self.add_upload('Hello script', up['uploadId'], os='linux')    # the file is still there after the refusals
        self.assertEqual(status, 201, ok)
        self.assertEqual(self.add_upload('Again', up['uploadId'])[0], 409)           # one upload, one installer
        item = next(entry for entry in ok['items'] if entry['name'] == 'Hello script')
        status, role = self.call(f"/settings/installer-items/{item['id']}", 'PUT', {'useAs': 'browser', 'password': PASSWORD})
        self.assertEqual(status, 400)
        # Removing the installer deletes the file LabOps held.
        folder = self.root / 'installers' / item['id']
        self.assertTrue(folder.exists())
        self.assertEqual(self.call(f"/settings/installer-items/{item['id']}", 'DELETE')[0], 200)
        self.assertFalse(folder.exists())

    def test_33_a_web_address_needs_no_checksum_and_says_it_is_unverified(self):
        body = {'name': 'No checksum', 'os': 'linux', 'artifactUrl': HOST + 'good.deb', 'useAs': '', 'password': PASSWORD}
        status, result = self.call('/settings/installer-items', 'POST', body)
        self.assertEqual(status, 201, result)
        item = next(entry for entry in result['items'] if entry['name'] == 'No checksum')
        self.assertEqual((item['sha256'], item['verified'], item['upload']), ('', False, None))
        self.assertEqual(self.call('/settings/installer-items', 'POST', {**body, 'name': 'Bad sum', 'sha256': 'zz'})[0], 400)
        status, role = self.call('/settings/installer-items', 'POST', {**body, 'name': 'Role no sum', 'useAs': 'browser'})
        self.assertEqual(status, 400)
        self.assertIn('checksum', role['error'])
        self.assertEqual(self.call(f"/settings/installer-items/{item['id']}", 'PUT', {'useAs': 'browser', 'password': PASSWORD})[0], 400)
        task = self.run_install(item, kind='deb')
        self.assertEqual(task['outcome'], 'installed')
        self.assertFalse(task['install']['verified'])
        self.assertIn('download wasn’t checked', ' '.join(task['progress']['lines']))
        self.assertEqual(FakeGuest.requests[-1]['body']['install']['sha256'], '')
        # With a checksum it is verified, as before.
        sha = self.add('Has checksum', 'good.deb', 'linux')
        self.assertTrue(sha['verified'])

    def test_34_a_file_that_changed_on_disk_is_not_sent_to_a_machine(self):
        data = b'original bytes'
        status, up = self.raw_upload('swap.sh', data)
        item = next(entry for entry in self.add_upload('Swapped', up['uploadId'], os='linux')[1]['items'] if entry['name'] == 'Swapped')
        (self.root / 'installers' / item['id'] / 'installer.sh').write_bytes(b'tampered bytes')
        before = len(FakeGuest.files)
        task = self.run_install(item, kind='sh')
        self.assertEqual((task['outcome'], task['install']['reason']), ('failed', 'checksum'))
        self.assertEqual(len(FakeGuest.files), before)                       # nothing reached the machine
        (self.root / 'installers' / item['id'] / 'installer.sh').unlink()
        status, gone = self.install(item, kind='sh')
        self.assertEqual(status, 409)                                         # LabOps says the file is gone

    def test_35_an_upload_nobody_adds_can_be_discarded_and_only_a_few_wait_at_once(self):
        first = self.raw_upload('one.sh', b'echo 1\n')[1]
        second = self.raw_upload('two.sh', b'echo 2\n')[1]
        status, refused = self.raw_upload('three.sh', b'echo 3\n')
        self.assertEqual(status, 429, refused)
        self.assertEqual(self.call(f"/settings/installer-uploads/{first['uploadId']}", 'DELETE')[0], 200)
        self.assertEqual(self.add_upload('Discarded', first['uploadId'])[0], 409)
        self.assertEqual(len(list((self.root / 'installers' / 'pending').glob('*.part'))), 1)
        status, third = self.raw_upload('three.sh', b'echo 3\n')
        self.assertEqual(status, 201, third)
        for entry in (second, third):
            self.assertEqual(self.call(f"/settings/installer-uploads/{entry['uploadId']}", 'DELETE')[0], 200)
        self.assertEqual(list((self.root / 'installers' / 'pending').glob('*.part')), [])


class GuestScriptTests(unittest.TestCase):
    """The real Linux guest script, against a loopback https server. It needs curl and sha256sum."""

    @classmethod
    def setUpClass(cls):
        if not (shutil.which('curl') and shutil.which('sha256sum') and shutil.which('openssl')):
            raise unittest.SkipTest('curl, sha256sum and openssl are needed')
        cls.temp = tempfile.TemporaryDirectory(prefix='labops-install-script-')
        cls.root = Path(cls.temp.name)
        key, cls.cert = cls.root / 's.key', cls.root / 's.crt'
        subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
                        '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1', '-keyout', str(key), '-out', str(cls.cert)],
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        marker = cls.root / 'ran.txt'
        cls.marker = marker
        cls.files = {
            '/ok.sh': f'echo "ran $@" > "{marker}"\n'.encode(),
            '/reboot.sh': b'exit 3010\n',
            '/fail.sh': b'exit 7\n',
        }
        files = cls.files

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                data = files.get(self.path)
                self.send_response(200 if data is not None else 404)
                self.send_header('Content-Length', str(len(data or b'')))
                self.end_headers()
                if data is not None:
                    self.wfile.write(data)

            def log_message(self, *_):
                pass

        cls.server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(cls.cert, key)
        cls.server.socket = context.wrap_socket(cls.server.socket, server_side=True)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown(); cls.server.server_close(); cls.temp.cleanup()

    def run_script(self, path, sha=None, kind='sh', args='', url=None):
        env = {**os.environ, 'CURL_CA_BUNDLE': str(self.cert), 'LABOPS_URL': url or f'https://127.0.0.1:{self.server.server_port}{path}',
               'LABOPS_SHA256': sha or digest(self.files.get(path, b'')), 'LABOPS_KIND': kind, 'LABOPS_ARGS': args}
        done = subprocess.run(['sh', str(ROOT / 'proxmox/ansible/files/software_install.sh')], env=env, capture_output=True, text=True, timeout=60)
        self.assertEqual(done.returncode, 0, done.stderr)
        line = next(line for line in done.stdout.splitlines() if line.startswith('LABOPS_SOFTWARE_INSTALL_'))
        return json.loads(base64.b64decode(line.removeprefix('LABOPS_SOFTWARE_INSTALL_')))

    def run_staged(self, data, sha, staged=None, kind='sh', args=''):
        """A file LabOps copied here: no address, a private folder under /tmp, removed afterwards."""
        folder = Path(tempfile.mkdtemp(prefix='labops-install.', dir='/tmp'))
        path = staged or str(folder / f'installer.{kind}')
        if data is not None:
            (folder / f'installer.{kind}').write_bytes(data)
        env = {**os.environ, 'LABOPS_URL': '', 'LABOPS_STAGED': path, 'LABOPS_SHA256': sha, 'LABOPS_KIND': kind, 'LABOPS_ARGS': args}
        try:
            done = subprocess.run(['sh', str(ROOT / 'proxmox/ansible/files/software_install.sh')], env=env, capture_output=True, text=True, timeout=60)
            self.assertEqual(done.returncode, 0, done.stderr)
            line = next(line for line in done.stdout.splitlines() if line.startswith('LABOPS_SOFTWARE_INSTALL_'))
            return json.loads(base64.b64decode(line.removeprefix('LABOPS_SOFTWARE_INSTALL_'))), folder.exists()
        finally:
            shutil.rmtree(folder, ignore_errors=True)

    def test_a_copied_file_is_checked_run_and_its_folder_removed(self):
        data = f'echo "ran $@" > "{self.marker}"\n'.encode()
        report, left_behind = self.run_staged(data, digest(data), args='--copied')
        self.assertFalse(left_behind)
        self.assertEqual(report, {'status': 'installed', 'exitCode': 0})
        self.assertEqual(self.marker.read_text().strip(), 'ran --copied')
        report, left_behind = self.run_staged(b'exit 7\n', digest(b'exit 7\n'))
        self.assertFalse(left_behind)
        self.assertEqual(report, {'status': 'failed', 'exitCode': 7, 'reason': 'exit-code'})

    def test_a_copied_file_with_the_wrong_checksum_or_no_checksum_runs_nothing(self):
        self.marker.unlink(missing_ok=True)
        data = f'echo ran > "{self.marker}"\n'.encode()
        self.assertEqual(self.run_staged(data, digest(b'other'))[0], {'status': 'failed', 'reason': 'checksum'})
        self.assertEqual(self.run_staged(data, '')[0], {'status': 'failed', 'reason': 'checksum'})   # an uploaded file always has one
        self.assertFalse(self.marker.exists())

    def test_a_copied_file_must_be_in_labops_own_folder_and_must_exist(self):
        self.assertEqual(self.run_staged(b'exit 0\n', digest(b'exit 0\n'), staged='/etc/hosts')[0], {'status': 'failed', 'reason': 'unsupported'})
        self.assertEqual(self.run_staged(b'exit 0\n', digest(b'exit 0\n'), staged='/tmp/labops-install.x/../../etc/installer.sh')[0], {'status': 'failed', 'reason': 'unsupported'})
        self.assertEqual(self.run_staged(None, 'a' * 64, staged='/tmp/labops-install.missing/installer.sh')[0], {'status': 'failed', 'reason': 'download'})

    def test_a_web_address_with_no_checksum_is_downloaded_and_run_unverified(self):
        self.marker.unlink(missing_ok=True)
        env = {**os.environ, 'CURL_CA_BUNDLE': str(self.cert), 'LABOPS_URL': f'https://127.0.0.1:{self.server.server_port}/ok.sh', 'LABOPS_SHA256': '', 'LABOPS_KIND': 'sh', 'LABOPS_ARGS': '--blank'}
        done = subprocess.run(['sh', str(ROOT / 'proxmox/ansible/files/software_install.sh')], env=env, capture_output=True, text=True, timeout=60)
        line = next(line for line in done.stdout.splitlines() if line.startswith('LABOPS_SOFTWARE_INSTALL_'))
        self.assertEqual(json.loads(base64.b64decode(line.removeprefix('LABOPS_SOFTWARE_INSTALL_'))), {'status': 'installed', 'exitCode': 0})
        self.assertEqual(self.marker.read_text().strip(), 'ran --blank')

    def test_success_runs_the_file_with_its_arguments_and_cleans_up(self):
        before = set(Path('/tmp').glob('labops-install.*'))
        self.assertEqual(self.run_script('/ok.sh', args='--one two'), {'status': 'installed', 'exitCode': 0})
        self.assertEqual(self.marker.read_text().strip(), 'ran --one two')
        self.assertEqual(set(Path('/tmp').glob('labops-install.*')), before)

    def test_arguments_are_split_but_never_run_as_commands(self):
        self.run_script('/ok.sh', args='a;touch /tmp/labops-injected $(id) *')
        self.assertFalse(Path('/tmp/labops-injected').exists())
        self.assertTrue(self.marker.read_text().startswith('ran a;touch /tmp/labops-injected $(id) '))

    def test_linux_exit_codes_stop_at_255_so_a_restart_code_never_appears_there(self):
        # 3010 is a Windows Installer code. A shell reports it modulo 256, which is an ordinary failure code.
        self.assertEqual(self.run_script('/reboot.sh'), {'status': 'failed', 'exitCode': 3010 % 256, 'reason': 'exit-code'})

    def test_a_non_zero_exit_is_a_failure_with_its_code(self):
        self.assertEqual(self.run_script('/fail.sh'), {'status': 'failed', 'exitCode': 7, 'reason': 'exit-code'})

    def test_a_checksum_mismatch_runs_nothing(self):
        self.marker.unlink(missing_ok=True)
        self.assertEqual(self.run_script('/ok.sh', sha='0' * 64), {'status': 'failed', 'reason': 'checksum'})
        self.assertFalse(self.marker.exists())

    def test_a_missing_file_or_an_unreachable_address_is_a_download_failure(self):
        self.assertEqual(self.run_script('/nope.sh', sha='1' * 64), {'status': 'failed', 'reason': 'download'})
        self.assertEqual(self.run_script('/ok.sh', url='http://127.0.0.1:1/ok.sh'), {'status': 'failed', 'reason': 'download'})

    def test_an_unknown_type_is_refused(self):
        self.assertEqual(self.run_script('/ok.sh', kind='exe'), {'status': 'failed', 'reason': 'unsupported'})


class StaticChecks(unittest.TestCase):
    def read(self, path):
        return (ROOT / path).read_text()

    def test_the_msi_runs_quietly_without_a_restart_and_the_exe_takes_arguments(self):
        script = self.read('proxmox/ansible/files/software_install.ps1')
        self.assertIn("'/i'", script)
        self.assertIn("'/qn'", script)
        self.assertIn("'/norestart'", script)
        self.assertIn('3010', script)
        self.assertIn('Get-FileHash -Algorithm SHA256', script)
        self.assertNotIn('Invoke-Expression', script)
        self.assertNotIn('iex ', script)

    def test_values_reach_the_guest_as_parameters_not_script_text(self):
        windows = self.read('proxmox/ansible/software-install-windows.yml')
        linux = self.read('proxmox/ansible/software-install-linux.yml')
        for value in ('install_url', 'install_sha256', 'install_kind', 'install_args'):
            self.assertIn(value, windows)
            self.assertIn(value, linux)
        params = windows.split('parameters:')[1].split('script:')[0]
        self.assertEqual(re.findall(r'\{\{\s*install_\w+\s*\}\}', params).__len__(), 4)
        self.assertIn('StagedFile:', params)                                    # the copied file's path is a parameter too
        for value in ('install_file', 'install_stage'):
            self.assertIn(value, windows)
            self.assertIn(value, linux)
        self.assertNotIn('install_args', ''.join(re.findall(r'script: \|.*', windows, re.S)))
        self.assertIn('environment:', linux)
        self.assertEqual(self.read('proxmox/ansible/files/software_install.sh').count('eval '), 0)

    def test_an_uploaded_file_is_copied_over_the_existing_connection_and_never_fetched_by_the_machine(self):
        windows = self.read('proxmox/ansible/software-install-windows.yml')
        linux = self.read('proxmox/ansible/software-install-linux.yml')
        self.assertIn('ansible.windows.win_copy', windows)
        self.assertIn('ansible.builtin.copy', linux)
        self.assertIn('install_file | length > 0', windows)
        script = self.read('proxmox/ansible/files/software_install.ps1')
        self.assertIn('StagedFile', script)
        self.assertIn("'LabOps\\installers'", script)                            # only LabOps' own folder is accepted
        self.assertIn('IsNullOrEmpty($Sha256)', script)                          # a web address may have no checksum
        shell = self.read('proxmox/ansible/files/software_install.sh')
        self.assertIn('/tmp/labops-install.*/installer.deb', shell)

    def test_the_runner_takes_a_labops_file_or_an_address_never_both(self):
        runner = ROOT / 'scripts/lab-bench-guest-runner.js'
        base = {'jobType': 'software-install', 'vmid': 201, 'options': [], 'os': 'windows', 'address': '127.0.0.1', 'port': 5986,
                'trust': {'mode': 'confirmed-certificate', 'certSha256': 'a' * 64}, 'credential': {'username': 'u', 'password': 'p', 'transport': 'ntlm'}}
        folder = '/var/lib/labops/installers/' + '0123abcd-0123-4abc-8def-0123456789ab'
        good = {'name': 'Tool', 'kind': 'exe', 'file': folder + '/installer.exe', 'sha256': 'a' * 64, 'args': ''}
        for install in ({**good, 'file': '/etc/passwd'}, {**good, 'file': folder + '/../x/installer.exe'}, {**good, 'file': folder + '/installer.msi'},
                        {**good, 'url': 'https://example.org/t.exe'}, {**good, 'sha256': ''}, {**good, 'file': 'installers/x/installer.exe'}):
            done = subprocess.run(['node', str(runner)], input=json.dumps({**base, 'install': install}), capture_output=True, text=True, timeout=30)
            self.assertNotEqual(done.returncode, 0, install)
            self.assertNotIn('"phase":"software-install"', done.stdout)

    def test_the_image_ships_the_playbooks_and_scripts(self):
        docker = self.read('api/Dockerfile')
        for name in ('software-install-windows.yml', 'software-install-linux.yml', 'software_install.sh', 'software_install.ps1'):
            self.assertIn(name, docker)

    def test_the_runner_rejects_a_malformed_job(self):
        runner = ROOT / 'scripts/lab-bench-guest-runner.js'
        base = {'jobType': 'software-install', 'vmid': 201, 'options': [], 'os': 'windows', 'address': '127.0.0.1', 'port': 5986,
                'trust': {'mode': 'confirmed-certificate', 'certSha256': 'a' * 64}, 'credential': {'username': 'u', 'password': 'p', 'transport': 'ntlm'}}
        good = {'name': 'Tool', 'kind': 'exe', 'url': 'https://example.org/t.exe', 'sha256': 'a' * 64, 'args': '/S'}
        for install in ({**good, 'kind': 'bat'}, {**good, 'url': 'http://example.org/t.exe'}, {**good, 'sha256': 'zz'}, {**good, 'args': '{{ x }}'},
                        {**good, 'args': 'a\nb'}, {**good, 'kind': 'msi', 'args': '/x'}, {**good, 'kind': 'deb'}, None):
            done = subprocess.run(['node', str(runner)], input=json.dumps({**base, 'install': install}), capture_output=True, text=True, timeout=30)
            self.assertNotEqual(done.returncode, 0, install)
            self.assertNotIn('"phase":"software-install","status":"installed"', done.stdout)


if __name__ == '__main__':
    unittest.main()
