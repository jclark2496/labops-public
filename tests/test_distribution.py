import json
import re
import hashlib
import http.client
import os
from pathlib import Path
import secrets
import socket
import ssl
import subprocess
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse
from urllib.error import HTTPError
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
KEY = 'local-test-key-' + ('x' * 32)


def free_port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]



def compose_services(text):
    """Top-level services of a Compose file as {name: block text} (two-space indented keys)."""
    import re as _re
    body = text.split('\nservices:\n', 1)[1]
    body = _re.split(r'\n(?=\S)', body, 1)[0]
    parts = _re.split(r'\n(?=  [A-Za-z0-9_-]+:\s*$)', '\n' + body, flags=_re.M)
    return {p.strip().split(':', 1)[0]: p for p in parts if p.strip() and not p.lstrip().startswith('#')}

class ApiProcess:
    def __init__(self, mutations=True, failures='stop', state_file=None):
        self.port = free_port()
        self.state_temp = tempfile.TemporaryDirectory(prefix='labops-state-') if state_file is None else None
        self.state_file = Path(self.state_temp.name) / 'state.json' if self.state_temp else Path(state_file)
        env = {
            **os.environ,
            'NODE_ENV': 'test',
            'PORT': str(self.port),
            'API_BIND_ADDRESS': '127.0.0.1',
            'PLATFORM_API_KEY': KEY,
            'LABOPS_DEMO_MODE': 'true',
            'LABOPS_MUTATIONS_ENABLED': 'true' if mutations else 'false',
            'LABOPS_TEST_FAIL_OPERATIONS': failures,
            'LABOPS_STATE_FILE': str(self.state_file),
        }
        for name in ('PROXMOX_URL', 'PROXMOX_TOKEN_ID', 'PROXMOX_TOKEN_SECRET', 'PROXMOX_CA_FILE', 'LABOPS_GUEST_JOBS_ENABLED'):
            env.pop(name, None)
        self.process = subprocess.Popen(
            ['node', str(ROOT / 'api/server.js')], env=env,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
        )
        deadline = time.time() + 5
        while time.time() < deadline:
            if self.process.poll() is not None:
                out, error = self.process.communicate()
                raise RuntimeError(f'API exited early: {out} {error}')
            try:
                self.request('/health', auth=False)
                return
            except OSError:
                time.sleep(0.03)
        raise RuntimeError('API did not become ready')

    def close(self):
        self.process.terminate()
        try:
            self.process.wait(timeout=3)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait(timeout=3)
        if self.process.stdout:
            self.process.stdout.close()
        if self.process.stderr:
            self.process.stderr.close()
        if self.state_temp:
            self.state_temp.cleanup()

    def request(self, path, method='GET', body=None, auth=True, key=KEY):
        payload = json.dumps(body).encode() if body is not None else None
        headers = {}
        if auth:
            headers['X-Api-Key'] = key
        if payload:
            headers['Content-Type'] = 'application/json'
        request = Request(f'http://127.0.0.1:{self.port}{path}', data=payload, headers=headers, method=method)
        try:
            with urlopen(request, timeout=3) as response:
                return response.status, json.loads(response.read())
        except HTTPError as error:
            try:
                return error.code, json.loads(error.read())
            finally:
                error.close()

    def wait_task(self, task_id):
        deadline = time.time() + 3
        while time.time() < deadline:
            _, result = self.request(f'/tasks/{task_id}')
            if result['task']['state'] == 'complete':
                return result['task']
            time.sleep(0.03)
        raise AssertionError('task did not complete')


PVE_COMMON_PRIVILEGES = (
    'Sys.Audit', 'Sys.Modify', 'VM.Audit', 'Datastore.Audit', 'Datastore.AllocateSpace', 'VM.PowerMgmt', 'VM.Snapshot',
    'VM.Snapshot.Rollback', 'VM.Clone', 'VM.Allocate', 'VM.Config.CPU', 'VM.Config.Memory', 'VM.Config.CDROM', 'VM.Config.Disk',
    'VM.Config.Network', 'VM.Config.Options', 'VM.Config.HWType', 'SDN.Use', 'Permissions.Modify', 'User.Modify',
    'Datastore.AllocateTemplate', 'Sys.AccessNetwork',
)
PVE8_PRIVILEGES = PVE_COMMON_PRIVILEGES + ('VM.Monitor',)
PVE9_PRIVILEGES = PVE_COMMON_PRIVILEGES + ('VM.GuestAgent.Audit', 'VM.GuestAgent.FileRead', 'VM.GuestAgent.Unrestricted')


class FakeProxmoxHandler(BaseHTTPRequestHandler):
    server_version = 'FakeProxmox/1'

    def log_message(self, _format, *_args):
        pass

    def _send(self, status, data=None, message=None):
        payload = {'data': data}
        if message is not None:
            payload['message'] = message
        encoded = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(encoded)))
        self.end_headers()
        try:
            self.wfile.write(encoded)
        except (BrokenPipeError, ConnectionResetError, ssl.SSLError):
            pass

    def _request(self):
        parsed = urlparse(self.path)
        path = parsed.path.removeprefix('/api2/json')
        length = int(self.headers.get('Content-Length', 0))
        fields = parse_qs(self.rfile.read(length).decode()) if length else {}
        state = self.server.state
        state['requests'].append({
            'method': self.command,
            'path': path,
            'query': parsed.query,
            'fields': fields,
            'authorization': self.headers.get('Authorization'),
        })

        access = state['access']
        path = unquote(path)
        authorization = self.headers.get('Authorization') or ''
        token_user = None
        if authorization.startswith('PVEAPIToken='):
            token_id, _, token_secret = authorization.removeprefix('PVEAPIToken=').partition('=')
            user, _, name = token_id.partition('!')
            known = access['tokens'].get(user, {}).get(name)
            if token_id == 'tester@pve!labops' and token_secret == state['token_secret'] or known and known.get('value') == token_secret:
                token_user = user
        cookie = (self.headers.get('Cookie') or '').removeprefix('PVEAuthCookie=')
        session = access['tickets'].get(cookie)
        if path == '/access/ticket' and self.command == 'POST':
            username, password = fields.get('username', [''])[0], fields.get('password', [''])[0]
            if password != access['admin_password'] or username not in ('root@pam', 'limited@pve'):
                return self._send(401, None, 'authentication failure')
            if access['tfa']:
                return self._send(200, {'ticket': 'PVE:!tfa!challenge', 'NeedTFA': 1, 'username': username})
            ticket = f'PVE:{username}:{secrets.token_hex(8)}'
            access['tickets'][ticket] = username
            return self._send(200, {'ticket': ticket, 'CSRFPreventionToken': 'csrf-' + ticket, 'username': username})
        if path == '/version':
            return self._send(200, {'version': access['version']}) if token_user or session else self._send(401, None, 'unauthorized')
        if path.startswith('/access/') and path != '/access/permissions':
            if not session:
                return self._send(401, None, 'no ticket')
            if session != 'root@pam' or self.command != 'GET' and self.headers.get('CSRFPreventionToken') != 'csrf-' + cookie:
                return self._send(403, None, 'Permission check failed')
            field = lambda name: fields.get(name, [''])[0]
            parts = path.split('/')[2:]
            if parts == ['roles'] and self.command == 'GET':
                return self._send(200, [{'roleid': name, 'privs': ','.join(privs), 'special': int(name != 'LabOps')} for name, privs in access['roles'].items()])
            if parts == ['roles'] and self.command == 'POST':
                access['roles'][field('roleid')] = field('privs').split(',')
                return self._send(200, None)
            if len(parts) == 2 and parts[0] == 'roles' and self.command == 'PUT':
                access['roles'][parts[1]] = field('privs').split(',')
                return self._send(200, None)
            if parts == ['users'] and self.command == 'GET':
                return self._send(200, [{'userid': user} for user in access['users']])
            if parts == ['users'] and self.command == 'POST':
                access['users'].append(field('userid'))
                return self._send(200, None)
            if len(parts) == 3 and parts[0] == 'users' and parts[2] == 'token' and self.command == 'GET':
                return self._send(200, [{'tokenid': name} for name in access['tokens'].get(parts[1], {})])
            if len(parts) == 4 and parts[0] == 'users' and parts[2] == 'token':
                tokens = access['tokens'].setdefault(parts[1], {})
                if self.command == 'GET':
                    return self._send(200, {'privsep': tokens[parts[3]]['privsep']}) if parts[3] in tokens else self._send(404, None, 'no such token')
                if self.command == 'POST':
                    value = secrets.token_hex(18)
                    tokens[parts[3]] = {'privsep': int(field('privsep') or 1), 'value': value}
                    return self._send(200, {'full-tokenid': f'{parts[1]}!{parts[3]}', 'value': value})
            if parts == ['acl'] and self.command == 'GET':
                return self._send(200, [
                    {'path': entry['path'], 'roleid': entry['roles'], 'propagate': 1,
                     'type': 'token' if entry.get('tokens') else 'user', 'ugid': entry.get('tokens') or entry.get('users')}
                    for entry in access['acl']])
            if parts == ['acl'] and self.command == 'PUT':
                access['acl'].append({key: field(key) for key in ('path', 'roles', 'users', 'tokens') if field(key)})
                return self._send(200, None)
            return self._send(404, None, 'missing fake access route')
        if path == '/access/permissions':
            # As in Proxmox, a path with its own grant does not inherit from the path above it.
            mine = [entry for entry in access['acl'] if entry.get('users') == (token_user or 'tester@pve')]
            report = {}
            asked = parse_qs(parsed.query).get('path', [None])[0]
            for path in sorted({'/', *(entry['path'] for entry in mine), *([asked] if asked else [])}):
                nearest = max((entry['path'] for entry in mine if path == entry['path'] or path.startswith(entry['path'].rstrip('/') + '/')), key=len, default=None)
                granted = {'Sys.Audit': 1, 'VM.Audit': 1, 'Datastore.Audit': 1}
                for entry in mine:
                    if entry['path'] == nearest:
                        granted.update({name: 1 for name in access['roles'].get(entry['roles'], [])})
                report[path] = granted
            return self._send(200, state.get('permissions') or report)
        if path == '/cluster/resources' and not parsed.query:
            return self._send(200, [
                {'type': 'node', 'node': 'lab-a', 'status': 'online'},
                {'type': 'qemu', 'vmid': 201, 'node': 'lab-a', 'name': 'allowed-vm', 'template': 0},
                {'type': 'qemu', 'vmid': 9000, 'node': 'lab-a', 'name': 'allowed-template', 'template': 1},
                {'type': 'lxc', 'vmid': 202, 'node': 'lab-a', 'name': 'excluded-lxc', 'template': 0},
            ])
        if path == '/cluster/resources' and parsed.query == 'type=node':
            return self._send(200, [
                {'type': 'node', 'node': 'lab-a', 'status': 'online', 'maxcpu': 8},
                {'type': 'node', 'node': 'other', 'status': 'online', 'maxcpu': 8},
            ])
        if path == '/cluster/resources' and parsed.query == 'type=vm':
            if state['fail_resources']:
                return self._send(
                    500,
                    None,
                    f"token={state['token_secret']} password=upstream-password",
                )
            resources = [
                {'type': 'qemu', 'vmid': 201, 'node': 'lab-a', 'name': 'allowed-vm', 'status': 'running', 'template': 0},
                {'type': 'qemu', 'vmid': 203, 'node': 'lab-a', 'name': 'stopped-a', 'status': 'stopped', 'template': 0},
                {'type': 'qemu', 'vmid': 204, 'node': 'lab-a', 'name': 'stopped-b', 'status': 'stopped', 'template': 0},
                {'type': 'lxc', 'vmid': 202, 'node': 'lab-a', 'name': 'excluded-lxc', 'status': 'running', 'template': 0},
                {'type': 'qemu', 'vmid': 9000, 'node': 'lab-a', 'name': 'allowed-template', 'status': 'stopped', 'template': 1},
                {'type': 'lxc', 'vmid': 9001, 'node': 'lab-a', 'name': 'excluded-lxc-template', 'status': 'stopped', 'template': 1},
                {'type': 'lxc', 'vmid': 9003, 'node': 'lab-a', 'name': 'occupied-template-id', 'status': 'stopped', 'template': 0},
            ]
            if state['clone_exists']:
                resources.append({'type': 'qemu', 'vmid': 250, 'node': 'lab-a', 'name': 'real-clone', 'status': 'stopped', 'template': 0})
            resources.extend(state['image_resources'])
            return self._send(200, resources)
        if path == '/cluster/tasks':
            if state['fail_reconciliation_tasks']:
                return self._send(403, None, 'insufficient task audit privilege')
            return self._send(200, state['target_tasks'])
        if path == '/nodes/lab-a/qemu' and self.command == 'GET':
            if state['fail_reconciliation_config']:
                return self._send(403, None, 'insufficient VM audit privilege')
            rows = [{'vmid': 201, 'name': 'allowed-vm'}]
            if state['target_config_exists']:
                rows.append({'vmid': 250, 'name': 'target-config'})
            return self._send(200, rows)
        if path == '/nodes/lab-a/qemu/201/agent/exec' and self.command == 'POST':
            if state.get('agent_exec_denied') or state.pop('agent_exec_denied_once', False):
                return self._send(403, None, 'Permission check failed (/vms/201, VM.Monitor)')
            return self._send(200, {'pid': 4242})
        if path == '/nodes/lab-a/qemu/201/agent/exec-status' and self.command == 'GET':
            return self._send(200, state.get('agent_exec_status') or {'exited': 0})
        if path == '/nodes/lab-a/qemu/201/config' and self.command == 'GET':
            return self._send(200, {'name': 'allowed-vm', 'net0': 'virtio=BC:24:11:AA:BB:01,bridge=vmbr0,firewall=1'})
        if path == '/nodes/lab-a/qemu/201/agent/network-get-interfaces' and self.command == 'GET':
            if state['guest_agent_error']:
                return self._send(500, None, 'guest agent unavailable')
            return self._send(200, {'result': state['guest_interfaces']})
        if path == '/nodes/lab-a/storage':
            return self._send(200, [
                {'storage': 'fast-lvm', 'type': 'lvmthin', 'active': 1, 'content': 'images'},
                {'storage': 'iso-library', 'type': 'dir', 'active': 1, 'content': state.get('iso_library_content', 'iso')},
            ])
        if path == '/nodes/lab-a/storage/iso-library/content':
            if parsed.query == 'vmid=250':
                if state['fail_reconciliation_volumes']:
                    return self._send(403, None, 'insufficient datastore audit privilege')
                return self._send(200, state['target_volumes'])
            if parsed.query:
                return self._send(400, None, 'content accepts one type, not a comma-separated list')
            return self._send(200, [
                {'volid': 'iso-library:iso/test-installer.iso', 'content': 'iso', 'size': 1024},
                {'volid': 'iso-library:iso/virtio-drivers.iso', 'content': 'iso', 'size': 2048},
                {'volid': 'iso-library:backup/ignored.vma.zst', 'content': 'backup', 'size': 4096},
                *state.get('extra_volumes', []),
            ])
        if path == '/nodes/lab-a/storage/iso-library/import-metadata':
            state.setdefault('metadata_queries', []).append(parsed.query)
            return self._send(200, state.get('ova_metadata'))
        if path == '/nodes/lab-a/storage/iso-library/download-url' and self.command == 'POST':
            if state.get('download_refusal'):
                return self._send(*state['download_refusal'])
            state.setdefault('downloads', []).append(fields)
            return self._send(200, f"UPID:download:{len(state['downloads'])}")
        if path == '/nodes/lab-a/storage/fast-lvm/content' and parsed.query == 'vmid=250':
            if state['fail_reconciliation_volumes']:
                return self._send(403, None, 'insufficient datastore audit privilege')
            return self._send(200, state['target_volumes'])
        if path == '/health-ok':
            return self._send(204, None)
        if path == '/health-fail':
            return self._send(503, None)
        if path == '/nodes/lab-a/qemu/201/snapshot' and self.command == 'GET':
            return self._send(200, [
                {'name': 'current'},
                {'name': 'baseline', 'description': 'fixture', 'snaptime': 1700000000},
            ])
        if path == '/nodes/lab-a/qemu/9000/clone' and self.command == 'POST':
            if state['reject_clone_before_side_effect']:
                return self._send(400, None, 'parameter rejected before worker dispatch')
            state['clone_exists'] = True
            state['clone_received'].set()
            if state['hold_clone_response']:
                state['release_clone'].wait(timeout=3)
            return self._send(200, 'UPID:clone')
        if path == '/nodes/lab-a/qemu/250/config' and self.command == 'PUT':
            state['config_fields'] = fields
            state['config_started'].set()
            time.sleep(0.3)
            state['config_complete'].set()
            return self._send(200, None)
        if path == '/nodes/lab-a/qemu/201/status/start' and self.command == 'POST':
            return self._send(200, 'UPID:power')
        if path in ('/nodes/lab-a/qemu/203', '/nodes/lab-a/qemu/204') and self.command == 'DELETE':
            vmid = int(path.rsplit('/', 1)[-1])
            if vmid in state['fail_delete_ids']:
                return self._send(503, None, 'delete response unavailable')
            state['deleted_vmids'].append(vmid)
            return self._send(200, f'UPID:delete:{vmid}')
        if path == '/nodes/lab-a/qemu/201/snapshot' and self.command == 'POST':
            return self._send(200, 'UPID:snapshot')
        if path == '/nodes/lab-a/qemu/201/snapshot/baseline/rollback' and self.command == 'POST':
            return self._send(200, 'UPID:reset')
        if path == '/nodes/lab-a/qemu' and self.command == 'POST':
            vmid = int(fields['vmid'][0])
            state['image_create_fields'] = fields
            state['image_resources'].append({
                'type': 'qemu', 'vmid': vmid, 'node': 'lab-a',
                'name': fields['name'][0], 'status': 'stopped', 'template': 0,
            })
            return self._send(200, 'UPID:image-create')
        if path == '/nodes/lab-a/qemu/9002/template' and self.command == 'POST':
            for resource in state['image_resources']:
                if resource['vmid'] == 9002:
                    resource['template'] = 1
            return self._send(200, 'UPID:finalize')
        clone_match = re.fullmatch(r'/nodes/lab-a/qemu/(\d+)/clone', path)
        if clone_match and self.command == 'POST':
            newid = int(fields['newid'][0])
            state['image_resources'].append({
                'type': 'qemu', 'vmid': newid, 'node': 'lab-a',
                'name': fields['name'][0], 'status': 'stopped', 'template': 0,
            })
            return self._send(200, f'UPID:vclone:{clone_match.group(1)}:{newid}')
        template_match = re.fullmatch(r'/nodes/lab-a/qemu/(\d+)/template', path)
        if template_match and self.command == 'POST':
            if state.get('refuse_template'):
                return self._send(400, None, 'refusing to convert')
            for resource in state['image_resources']:
                if resource['vmid'] == int(template_match.group(1)):
                    resource['template'] = 1
            return self._send(200, f'UPID:vtemplate:{template_match.group(1)}')
        if path.endswith('/log') and '/tasks/' in path:
            return self._send(200, [
                {'n': 1, 't': 'starting supported operation'},
                {'n': 2, 't': f"token={state['token_secret']} password=fixture-secret"},
                {'n': 3, 't': 'operation complete'},
            ])
        if path.endswith('/status') and '/tasks/' in path and 'UPID:download' in path and state.get('download_exitstatus'):
            return self._send(200, {'status': 'stopped', 'exitstatus': state['download_exitstatus']})
        if path.endswith('/status') and '/tasks/' in path:
            if state['hold_tasks']:
                return self._send(200, {'status': 'running'})
            return self._send(200, {'status': 'stopped', 'exitstatus': 'OK'})
        self._send(404, None, 'missing fake route')

    do_GET = _request
    do_POST = _request
    do_PUT = _request
    do_DELETE = _request


class FakeProxmox:
    def __init__(self):
        self.temp = tempfile.TemporaryDirectory(prefix='labops-fake-pve-')
        root = Path(self.temp.name)
        self.ca = root / 'ca.pem'
        key = root / 'ca.key'
        server_key = root / 'server.key'
        request = root / 'server.csr'
        certificate = root / 'server.pem'
        extension = root / 'server.ext'
        extension.write_text('subjectAltName=IP:127.0.0.1\nextendedKeyUsage=serverAuth\n')
        commands = [
            ['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=LabOps Test CA', '-keyout', key, '-out', self.ca],
            ['openssl', 'req', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=127.0.0.1', '-keyout', server_key, '-out', request],
            ['openssl', 'x509', '-req', '-days', '1', '-in', request, '-CA', self.ca, '-CAkey', key, '-CAcreateserial', '-extfile', extension, '-out', certificate],
        ]
        for command in commands:
            subprocess.run(command, check=True, capture_output=True, text=True)
        self.server = ThreadingHTTPServer(('127.0.0.1', 0), FakeProxmoxHandler)
        self.server.state = {
            'requests': [],
            'fail_resources': False,
            'clone_exists': False,
            'reject_clone_before_side_effect': False,
            'hold_clone_response': False,
            'clone_received': threading.Event(),
            'release_clone': threading.Event(),
            'image_resources': [],
            'image_create_fields': None,
            'config_fields': None,
            'config_started': threading.Event(),
            'config_complete': threading.Event(),
            'hold_tasks': False,
            'fail_reconciliation_tasks': False,
            'fail_reconciliation_config': False,
            'fail_reconciliation_volumes': False,
            'target_tasks': [],
            'target_config_exists': False,
            'target_volumes': [],
            'guest_agent_error': False,
            'deleted_vmids': [],
            'fail_delete_ids': set(),
            'guest_interfaces': [
                {'name': 'lo', 'ip-addresses': [
                    {'ip-address': '127.0.0.1', 'ip-address-type': 'ipv4'},
                    {'ip-address': '::1', 'ip-address-type': 'ipv6'},
                ]},
                {'name': 'eth0', 'ip-addresses': [
                    {'ip-address': '169.254.8.9', 'ip-address-type': 'ipv4'},
                    {'ip-address': '192.0.2.44', 'ip-address-type': 'ipv4'},
                    {'ip-address': '192.0.2.44', 'ip-address-type': 'ipv4'},
                    {'ip-address': 'FE80::1234%eth0', 'ip-address-type': 'ipv6'},
                    {'ip-address': '::FFFF:7F00:1', 'ip-address-type': 'ipv6'},
                    {'ip-address': '::FFFF:A9FE:0102', 'ip-address-type': 'ipv6'},
                    {'ip-address': '2001:DB8::20', 'ip-address-type': 'ipv6'},
                    {'ip-address': 'not-an-address', 'ip-address-type': 'ipv4'},
                ]},
            ],
            'token_secret': secrets.token_urlsafe(24),
            'access': {
                'admin_password': 'Synthetic-Proxmox-Root-77', 'version': '8.2', 'tfa': False, 'tickets': {}, 'acl': [],  # gitleaks:allow (synthetic test fixture)
                'roles': {'Administrator': list(PVE8_PRIVILEGES), 'PVEAuditor': ['Sys.Audit', 'VM.Audit', 'Datastore.Audit']},
                'users': ['root@pam', 'tester@pve'], 'tokens': {'tester@pve': {'labops': {'privsep': 0}}},
            },
        }
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(certificate, server_key)
        self.server.socket = context.wrap_socket(self.server.socket, server_side=True)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    @property
    def url(self):
        return f'https://127.0.0.1:{self.server.server_port}'

    def close(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=3)
        self.temp.cleanup()


class FakeGuacamoleHandler(BaseHTTPRequestHandler):
    server_version = 'FakeGuacamole/1'

    def log_message(self, _format, *_args):
        pass

    def _send(self, status, payload=None):
        encoded = b'' if payload is None else json.dumps(payload).encode()
        self.send_response(status)
        if encoded:
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(encoded)))
        self.end_headers()
        if encoded:
            self.wfile.write(encoded)

    def _request(self):
        parsed = urlparse(self.path)
        path = parsed.path.removeprefix('/guacamole')
        length = int(self.headers.get('Content-Length', 0))
        raw = self.rfile.read(length) if length else b''
        content_type = self.headers.get('Content-Type', '')
        if content_type.startswith('application/x-www-form-urlencoded'):
            payload = {key: values[0] for key, values in parse_qs(raw.decode()).items()}
        elif raw:
            payload = json.loads(raw)
        else:
            payload = None
        state = self.server.state
        state['requests'].append({
            'method': self.command, 'path': path, 'query': parsed.query,
            'content_type': content_type, 'payload': payload,
        })
        if path == '/api/tokens' and self.command == 'POST':
            if payload.get('username') == state['admin_user'] and payload.get('password') == state['admin_password']:
                return self._send(200, {'authToken': 'admin-token', 'dataSource': 'postgresql'})
            if (not state['fail_scoped'] and payload.get('username') in state['users']
                    and payload.get('password') == state['users'][payload['username']]['password']):
                state['scoped_logins'].append(payload['username'])
                return self._send(200, {'authToken': 'scoped-token', 'dataSource': 'postgresql'})
            return self._send(403, {'message': 'denied'})
        if path == '/api/session/data/postgresql/connections' and self.command == 'POST':
            connection_id = str(state['next_connection'])
            state['next_connection'] += 1
            state['connections'][connection_id] = payload
            return self._send(200, {'identifier': connection_id})
        if path == '/api/session/data/postgresql/connections' and self.command == 'GET':
            return self._send(200, state['connections'])
        if '/connections/' in path and self.command == 'GET':
            connection = state['connections'].get(path.rsplit('/', 1)[-1])
            return self._send(200, connection) if connection else self._send(404, {'message': 'missing'})
        if path == '/api/session/data/postgresql/users' and self.command == 'POST':
            state['users'][payload['username']] = payload
            return self._send(204)
        if '/users/' in path and self.command == 'GET':
            username = path.rsplit('/', 1)[-1]
            user = state['users'].get(username)
            return self._send(200, user) if user else self._send(404, {'message': 'missing'})
        if path.endswith('/permissions') and self.command == 'PATCH':
            username = path.split('/')[-2]
            state['permissions'][username] = payload
            return self._send(204)
        if '/connections/' in path and self.command == 'DELETE':
            state['connections'].pop(path.rsplit('/', 1)[-1], None)
            state['deleted_connections'].append(path.rsplit('/', 1)[-1])
            return self._send(204)
        if '/users/' in path and self.command == 'DELETE':
            username = path.rsplit('/', 1)[-1]
            state['users'].pop(username, None)
            state['deleted_users'].append(username)
            return self._send(204)
        return self._send(404, {'message': 'missing fake route'})

    do_POST = _request
    do_GET = _request
    do_PATCH = _request
    do_DELETE = _request


class FakeGuacamole:
    def __init__(self):
        self.temp = tempfile.TemporaryDirectory(prefix='labops-fake-guac-')
        root = Path(self.temp.name)
        self.ca = root / 'ca.pem'
        ca_key = root / 'ca.key'
        server_key = root / 'server.key'
        csr = root / 'server.csr'
        certificate = root / 'server.pem'
        extension = root / 'server.ext'
        extension.write_text('subjectAltName=IP:127.0.0.1\nextendedKeyUsage=serverAuth\n')
        for command in (
            ['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=LabOps Console Test CA', '-keyout', ca_key, '-out', self.ca],
            ['openssl', 'req', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=127.0.0.1', '-keyout', server_key, '-out', csr],
            ['openssl', 'x509', '-req', '-days', '1', '-in', csr, '-CA', self.ca, '-CAkey', ca_key, '-CAcreateserial', '-extfile', extension, '-out', certificate],
        ):
            subprocess.run(command, check=True, capture_output=True, text=True)
        self.server = ThreadingHTTPServer(('127.0.0.1', 0), FakeGuacamoleHandler)
        self.server.state = {
            'requests': [], 'admin_user': 'test-broker',
            'admin_password': secrets.token_urlsafe(24), 'next_connection': 41,
            'connections': {}, 'users': {}, 'permissions': {}, 'scoped_logins': [],
            'deleted_connections': [], 'deleted_users': [], 'fail_scoped': False,
        }
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(certificate, server_key)
        self.server.socket = context.wrap_socket(self.server.socket, server_side=True)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    @property
    def url(self):
        return f'https://127.0.0.1:{self.server.server_port}/guacamole'

    def close(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=3)
        self.temp.cleanup()


class RealApiProcess(ApiProcess):
    def __init__(self, fake, extra_env=None, state_file=None):
        self.port = free_port()
        self.state_temp = tempfile.TemporaryDirectory(prefix='labops-state-') if state_file is None else None
        self.state_file = Path(self.state_temp.name) / 'state.json' if self.state_temp else Path(state_file)
        env = {
            **os.environ,
            'NODE_ENV': 'test',
            'PORT': str(self.port),
            'API_BIND_ADDRESS': '127.0.0.1',
            'PLATFORM_API_KEY': KEY,
            'LABOPS_DEMO_MODE': 'false',
            'LABOPS_MUTATIONS_ENABLED': 'true',
            'LABOPS_ALLOWED_NODES': 'lab-a',
            'LABOPS_ALLOWED_STORAGES': 'fast-lvm,iso-library',
            'LABOPS_ALLOWED_BRIDGES': 'vmbr0',
            'LABOPS_ALLOWED_VM_IDS': '200-299',
            'LABOPS_ALLOWED_TEMPLATE_IDS': '9000-9099',
            'LABOPS_ALLOWED_DELETE_VM_IDS': '200-299',
            'LABOPS_TASK_POLL_MS': '20',
            'LABOPS_TASK_TIMEOUT_MS': '3000',
            'PROXMOX_URL': fake.url,
            'PROXMOX_TOKEN_ID': 'tester@pve!labops',
            'PROXMOX_TOKEN_SECRET': fake.server.state['token_secret'],
            'PROXMOX_CA_FILE': str(fake.ca),
            'LABOPS_STATE_FILE': str(self.state_file),
            'LABOPS_BROWSER_SETUP_ENABLED': 'true',
            'LABOPS_SETUP_ALLOWED_ORIGINS': f'http://127.0.0.1:{self.port}',
            'LABOPS_TEST_ALLOW_LOOPBACK_PVE': 'true',
        }
        if extra_env:
            env.update(extra_env)
        self.process = subprocess.Popen(
            ['node', str(ROOT / 'api/server.js')], env=env,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
        )
        deadline = time.time() + 5
        while time.time() < deadline:
            if self.process.poll() is not None:
                out, error = self.process.communicate()
                raise RuntimeError(f'Real API exited early: {out} {error}')
            try:
                self.request('/health', auth=False)
                return
            except OSError:
                time.sleep(0.03)
        raise RuntimeError('Real API did not become ready')

    def _browser_exchange(self, path, method='GET', body=None, headers=None):
        payload = json.dumps(body).encode() if body is not None else None
        request_headers = {'Host': f'127.0.0.1:{self.port}', **(headers or {})}
        if payload is not None:
            request_headers['Content-Type'] = 'application/json'
        connection = http.client.HTTPConnection('127.0.0.1', self.port, timeout=3)
        try:
            connection.request(method, path, payload, request_headers)
            response = connection.getresponse()
            raw = response.read()
            return response.status, json.loads(raw or b'{}'), dict(response.getheaders())
        finally:
            connection.close()

    def create_browser_admin(self):
        origin = f'http://127.0.0.1:{self.port}'
        proxy_headers = {'X-LabOps-Local-Setup': '1', 'X-Forwarded-Proto': 'http'}
        status, setup, response_headers = self._browser_exchange('/auth/setup/status', headers=proxy_headers)
        if status != 200 or not setup.get('csrfToken'):
            raise RuntimeError(f'Browser setup unavailable: {status} {setup}')
        setup_cookie = response_headers['Set-Cookie'].split(';', 1)[0]
        status, result, _ = self._browser_exchange('/auth/setup', 'POST', {
            'username': 'wizard-admin', 'password': 'Synthetic-Wizard-Password-42',
            'confirmPassword': 'Synthetic-Wizard-Password-42',
        }, {**proxy_headers, 'Origin': origin, 'Cookie': setup_cookie, 'X-CSRF-Token': setup['csrfToken']})
        if status != 201:
            raise RuntimeError(f'Browser admin creation failed: {status} {result}')
        status, login, response_headers = self._browser_exchange('/auth/login', 'POST', {
            'username': 'wizard-admin', 'password': 'Synthetic-Wizard-Password-42',
        }, {'Origin': origin, 'X-Forwarded-Proto': 'http'})
        if status != 200:
            raise RuntimeError(f'Browser login failed: {status} {login}')
        self.browser_cookie = response_headers['Set-Cookie'].split(';', 1)[0]
        self.browser_csrf = login['csrfToken']
        self.browser_origin = origin

    def browser_request(self, path, method='GET', body=None):
        headers = {'Cookie': self.browser_cookie, 'Origin': self.browser_origin, 'X-Forwarded-Proto': 'http'}
        if method not in ('GET', 'HEAD'):
            headers['X-CSRF-Token'] = self.browser_csrf
        status, result, _ = self._browser_exchange(path, method, body, headers)
        return status, result

    def close(self):
        self.process.terminate()
        try:
            out, error = self.process.communicate(timeout=3)
        except subprocess.TimeoutExpired:
            self.process.kill()
            out, error = self.process.communicate(timeout=3)
        self.captured_output = out + error
        if self.state_temp:
            self.state_temp.cleanup()


class OperationsApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.api = ApiProcess()

    @classmethod
    def tearDownClass(cls):
        cls.api.close()

    def test_health_is_public_but_inventory_fails_closed(self):
        status, health = self.api.request('/health', auth=False)
        self.assertEqual(status, 200)
        self.assertEqual(health['mode'], 'demo')
        status, result = self.api.request('/inventory', auth=False)
        self.assertEqual(status, 401)
        self.assertEqual(result['error'], 'Unauthorized')
        status, _ = self.api.request('/inventory', key='wrong')
        self.assertEqual(status, 401)

    def test_demo_inventory_templates_and_storage_are_labeled_synthetic(self):
        _, config = self.api.request('/config')
        self.assertTrue(config['syntheticData'])
        self.assertEqual(config['mode'], 'demo')
        _, inventory = self.api.request('/inventory')
        _, templates = self.api.request('/templates')
        _, storage = self.api.request('/storage')
        self.assertTrue(inventory['synthetic'])
        self.assertTrue(templates['synthetic'])
        self.assertTrue(storage['synthetic'])
        self.assertGreaterEqual(len(inventory['vms']), 2)
        self.assertGreaterEqual(len(templates['templates']), 2)
        self.assertGreaterEqual(len(storage['storages']), 2)

    def test_lab_bench_options_are_authenticated_default_on_until_a_vm_is_chosen_and_provider_safe(self):
        status, result = self.api.request('/lab-bench/options', auth=False)
        self.assertEqual((status, result['error']), (401, 'Unauthorized'))
        status, result = self.api.request('/lab-bench/options')
        self.assertEqual(status, 200)
        self.assertEqual([item['name'] for item in result['profiles']], ['Unmanaged', 'Managed'])
        self.assertFalse(result['deployment']['available'])
        self.assertIn('guest-job allowlist', result['deployment']['reason'])
        options = [item for group in result['groups'] for item in group['options']]
        self.assertEqual(len(options), 18)
        self.assertTrue(all(not item['selectable'] for item in options))
        self.assertTrue(all(not item['defaultSelected'] for item in options))
        self.assertEqual({item['id'] for item in options if item['highImpact']}, {
            'firewall', 'defender', 'windows-update', 'lsass', 'credential-guard',
            'smb-signing', 'uac', 'autologin',
        })
        self.assertIn('every network', next(item for item in options if item['id'] == 'firewall')['detail'])
        self.assertIn('registry', next(item for item in options if item['id'] == 'autologin')['detail'])
        self.assertIn('Deletes nothing', next(item for item in options if item['id'] == 'clean-desktop')['detail'])
        self.assertTrue(all(item['id'] != 'signed-in-restore' for item in options))
        signed = next(item for item in options if item['id'] == 'signed-in')
        self.assertEqual(signed.get('offAction'), 'signed-in-restore')
        self.assertIn('applied', signed)
        self.assertTrue(all(len(item['detail']) <= 90 for item in options))
        self.assertEqual(next(item for item in options if item['id'] == 'agent')['state'], 'provider-unconfigured')
        serialized = json.dumps(result).casefold()
        self.assertNotIn('sophos', serialized)
        self.assertNotIn('caldera', serialized)
        self.assertNotIn('tenant', serialized.replace('old account or tenant', '').replace('does not move tenants.', ''))

    def test_power_workflow_and_async_status(self):
        status, result = self.api.request('/vms/202/actions', 'POST', {'action': 'start', 'confirmation': 'START 202'})
        self.assertEqual(status, 202)
        task = self.api.wait_task(result['task']['id'])
        self.assertEqual(task['outcome'], 'ok')
        _, inventory = self.api.request('/inventory')
        vm = next(item for item in inventory['vms'] if item['vmid'] == 202)
        self.assertEqual(vm['status'], 'running')

    def test_snapshot_create_list_and_rollback(self):
        status, result = self.api.request('/vms/202/snapshots', 'POST', {
            'name': 'qa-baseline', 'description': 'Synthetic test point',
            'confirmation': 'CREATE SNAPSHOT 202',
        })
        self.assertEqual(status, 202)
        self.assertEqual(self.api.wait_task(result['task']['id'])['outcome'], 'ok')
        _, listed = self.api.request('/vms/202/snapshots')
        self.assertIn('qa-baseline', [item['name'] for item in listed['snapshots']])
        status, result = self.api.request('/vms/202/snapshots/qa-baseline/rollback', 'POST', {
            'confirmation': 'ROLLBACK 202 qa-baseline',
        })
        self.assertEqual(status, 202)
        self.assertEqual(self.api.wait_task(result['task']['id'])['outcome'], 'ok')

    def test_reset_requires_exact_confirmation_and_existing_baseline(self):
        status, result = self.api.request('/vms/201/reset', 'POST', {
            'confirmation': 'RESET 201',
        })
        self.assertEqual(status, 409)
        self.assertIn('RESET 201 TO baseline', result['error'])
        status, result = self.api.request('/vms/202/reset', 'POST', {
            'confirmation': 'RESET 202 TO baseline',
        })
        self.assertEqual(status, 409)
        self.assertIn('snapshot is missing', result['error'])

    def test_clone_from_existing_template_with_explicit_options(self):
        payload = {'targetVmid': 250, 'name': 'integration-clone', 'node': 'lab-a', 'storage': 'fast-lvm', 'cores': 3, 'memory': 6144, 'full': True, 'confirmation': 'CLONE 9000 TO 250'}
        status, result = self.api.request('/templates/9000/clone', 'POST', payload)
        self.assertEqual(status, 202)
        self.assertEqual(self.api.wait_task(result['task']['id'])['outcome'], 'ok')
        _, inventory = self.api.request('/inventory')
        clone = next(item for item in inventory['vms'] if item['vmid'] == 250)
        self.assertEqual((clone['name'], clone['maxcpu'], clone['maxmem']), ('integration-clone', 3, 6144 * 1024 * 1024))

    def test_input_allowlists_and_confirmation_are_enforced(self):
        status, _ = self.api.request('/vms/999/actions', 'POST', {'action': 'start', 'confirmation': 'START 999'})
        self.assertEqual(status, 400)
        status, result = self.api.request('/vms/201/actions', 'POST', {'action': 'reboot', 'confirmation': 'yes'})
        self.assertEqual(status, 409)
        self.assertIn('REBOOT 201', result['error'])
        status, _ = self.api.request('/templates/9000/clone', 'POST', {
            'targetVmid': 251, 'name': 'bad clone name!', 'node': 'lab-a', 'storage': 'fast-lvm',
            'cores': 2, 'memory': 4096, 'full': True, 'confirmation': 'CLONE 9000 TO 251',
        })
        self.assertEqual(status, 400)

    def test_failed_async_task_is_reported(self):
        status, result = self.api.request('/vms/201/actions', 'POST', {'action': 'stop', 'confirmation': 'STOP 201'})
        self.assertEqual(status, 202)
        task = self.api.wait_task(result['task']['id'])
        self.assertEqual((task['state'], task['outcome']), ('complete', 'failed'))

    def test_mutation_gate_defaults_to_denial(self):
        api = ApiProcess(mutations=False, failures='')
        try:
            status, result = api.request('/vms/201/actions', 'POST', {'action': 'reboot', 'confirmation': 'REBOOT 201'})
            self.assertEqual(status, 403)
            self.assertIn('disabled', result['error'])
        finally:
            api.close()

    def test_malformed_absolute_url_does_not_crash_server(self):
        with socket.create_connection(('127.0.0.1', self.api.port), timeout=2) as connection:
            connection.sendall(b'GET http://[ HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n')
            response = connection.recv(4096)
        self.assertIn(b'400', response)
        status, health = self.api.request('/health', auth=False)
        self.assertEqual((status, health['status']), (200, 'ok'))


class SetupWizardAdapterTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.fake = FakeProxmox()
        cls.temp = tempfile.TemporaryDirectory(prefix='labops-onboarding-')
        cls.settings = Path(cls.temp.name) / 'settings.env'
        cls.state_file = Path(cls.temp.name) / 'state.json'
        cls.api = RealApiProcess(cls.fake, extra_env={
            'LABOPS_MUTATIONS_ENABLED': 'false',
            'LABOPS_SETTINGS_FILE': str(cls.settings),
            'LABOPS_TEST_ALLOW_LOOPBACK_PVE': 'true',
        }, state_file=cls.state_file)
        cls.api.create_browser_admin()

    @classmethod
    def tearDownClass(cls):
        cls.api.close()
        cls.fake.close()
        cls.temp.cleanup()

    def test_01_secret_safe_save_verified_https_diagnostics_and_scope(self):
        secret = self.fake.server.state['token_secret']
        status, saved = self.api.browser_request('/settings/proxmox', method='PUT', body={
            'endpoint': self.fake.url,
            'tokenId': 'tester@pve!labops',
            'tokenSecret': secret,
        })
        self.assertEqual(status, 200)
        self.assertTrue(saved['configured'])
        self.assertTrue(saved['tokenSecretConfigured'])
        self.assertNotIn(secret, json.dumps(saved))
        self.assertEqual(self.settings.stat().st_mode & 0o777, 0o600)
        backups = list((self.settings.parent / '.labops/settings-backups').glob('*.env'))
        self.assertEqual(len(backups), 1)
        self.assertEqual(backups[0].stat().st_mode & 0o777, 0o600)
        self.assertEqual(backups[0].parent.stat().st_mode & 0o777, 0o700)

        before = len(self.fake.server.state['requests'])
        status, result = self.api.browser_request('/settings/proxmox/test', method='POST')
        self.assertEqual(status, 200)
        self.assertEqual(result['tls']['state'], 'verified')
        self.assertEqual(result['authentication']['state'], 'accepted')
        self.assertEqual(result['permissions'], {'state': 'read-ready', 'missing': []})
        self.assertEqual(result['resources']['nodes'], ['lab-a'])
        self.assertEqual([row['vmid'] for row in result['resources']['vms']], [201])
        self.assertEqual([row['vmid'] for row in result['resources']['templates']], [9000])
        requests = self.fake.server.state['requests'][before:]
        self.assertTrue(requests)
        self.assertTrue(all(item['method'] == 'GET' for item in requests))
        self.assertEqual({item['path'] for item in requests}, {
            '/version', '/access/permissions', '/cluster/resources', '/nodes/lab-a/storage'
        })

        status, scoped = self.api.browser_request('/settings/proxmox/scope', method='PUT', body={
            'nodes': ['lab-a'], 'vmIds': [201], 'templateIds': [9000], 'storages': ['fast-lvm'],
        })
        self.assertEqual(status, 200)
        self.assertEqual(scoped['allowlists']['nodes'], ['lab-a'])
        text = self.settings.read_text()
        self.assertIn('LABOPS_MUTATIONS_ENABLED=false', text)
        self.assertIn('LABOPS_ALLOWED_VM_IDS=201', text)
        self.assertNotIn(secret, self.api.captured_output if hasattr(self.api, 'captured_output') else '')

        status, denied = self.api.request('/settings/proxmox/activate', method='POST')
        self.assertEqual((status, denied['error']), (403, 'Administrator session required'))
        status, activated = self.api.browser_request('/settings/proxmox/activate', method='POST')
        self.assertEqual(status, 200)
        self.assertEqual(activated['activation'], 'active')
        self.assertIn('LABOPS_SETTINGS_ACTIVE=true', self.settings.read_text())
        status, inventory = self.api.request('/inventory')
        self.assertEqual(status, 200)
        self.assertEqual([item['vmid'] for item in inventory['vms']], [201])

    def test_03_active_settings_restore_after_restart_without_enabling_mutations(self):
        self.api.close()
        self.__class__.api = RealApiProcess(self.fake, extra_env={
            'LABOPS_MUTATIONS_ENABLED': 'true',
            'LABOPS_SETTINGS_FILE': str(self.settings),
            'LABOPS_TEST_ALLOW_LOOPBACK_PVE': 'true',
        }, state_file=self.state_file)
        status, config = self.api.request('/config')
        self.assertEqual(status, 200)
        self.assertFalse(config['mutationsEnabled'])
        status, inventory = self.api.request('/inventory')
        self.assertEqual(status, 200)
        self.assertEqual([item['vmid'] for item in inventory['vms']], [201])

    def test_02_endpoint_policy_rejects_metadata_and_non_https(self):
        for endpoint in ('http://pve.example:8006', 'https://169.254.169.254:8006', 'https://localhost:8006'):
            with self.subTest(endpoint=endpoint):
                status, result = self.api.browser_request('/settings/proxmox', method='PUT', body={
                    'endpoint': endpoint, 'tokenId': 'tester@pve!labops', 'tokenSecret': 'x' * 24,
                })
                self.assertEqual(status, 400)
                self.assertNotIn('x' * 24, json.dumps(result))


class RealAdapterTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.fake = FakeProxmox()
        cls.api = RealApiProcess(cls.fake)

    @classmethod
    def tearDownClass(cls):
        cls.api.close()
        assert cls.fake.server.state['token_secret'] not in cls.api.captured_output
        cls.fake.close()

    def test_01_inventory_templates_filter_lxc_and_forward_auth(self):
        status, inventory = self.api.request('/inventory')
        self.assertEqual(status, 200)
        self.assertEqual([item['vmid'] for item in inventory['vms']], [201, 203, 204])
        self.assertEqual(inventory['vms'][0]['ipAddresses'], ['192.0.2.44', '2001:db8::20'])
        self.assertEqual(inventory['vms'][0]['ipDiscovery'], 'available')
        agent_requests = [item for item in self.fake.server.state['requests']
                          if item['path'] == '/nodes/lab-a/qemu/201/agent/network-get-interfaces']
        self.assertEqual([item['method'] for item in agent_requests], ['GET'])
        status, templates = self.api.request('/templates')
        self.assertEqual(status, 200)
        self.assertEqual([item['vmid'] for item in templates['templates']], [9000])
        expected = f"PVEAPIToken=tester@pve!labops={self.fake.server.state['token_secret']}"
        self.assertTrue(self.fake.server.state['requests'])
        self.assertTrue(all(item['authorization'] == expected for item in self.fake.server.state['requests']))
        self.assertNotIn(self.fake.server.state['token_secret'], json.dumps(inventory))

    def test_01b_inventory_clears_addresses_when_guest_agent_is_unavailable(self):
        self.fake.server.state['guest_agent_error'] = True
        try:
            status, inventory = self.api.request('/inventory')
            self.assertEqual(status, 200)
            self.assertEqual(inventory['vms'][0]['ipAddresses'], [])
            self.assertEqual(inventory['vms'][0]['ipDiscovery'], 'unavailable')
        finally:
            self.fake.server.state['guest_agent_error'] = False

    def test_01c_ip_ui_is_display_only_and_does_not_fill_connection_targets(self):
        source = (ROOT / 'nginx/html/shared.js').read_text()
        self.assertNotIn('Reported by QEMU guest agent; reachability not tested', source)
        self.assertIn('address-more', source)
        self.assertIn('copyAddressButton', source)
        self.assertIn('Guest agent unavailable', source)
        self.assertNotIn('ipAddresses[0]', source)

    def test_01d_storage_reads_media_without_invalid_multi_type_query(self):
        status, storage = self.api.request('/storage')
        self.assertEqual(status, 200)
        self.assertFalse(storage['synthetic'])
        self.assertEqual(
            [item['volid'] for item in storage['images']],
            ['iso-library:iso/test-installer.iso', 'iso-library:iso/virtio-drivers.iso'],
        )
        requests = [item for item in self.fake.server.state['requests']
                    if item['path'] == '/nodes/lab-a/storage/iso-library/content']
        self.assertEqual([item['query'] for item in requests], [''])

    def test_02_clone_is_not_complete_until_autonomous_followup_finishes(self):
        status, result = self.api.request('/templates/9000/clone', 'POST', {
            'targetVmid': 250,
            'name': 'real-clone',
            'node': 'lab-a',
            'storage': 'fast-lvm',
            'cores': 3,
            'memory': 6144,
            'full': False,
            'confirmation': 'CLONE 9000 TO 250',
        })
        self.assertEqual(status, 202)
        self.assertEqual((result['task']['state'], result['task']['outcome']), ('running', None))
        self.assertTrue(self.fake.server.state['config_started'].wait(timeout=3))
        results = []
        pollers = [
            threading.Thread(
                target=lambda: results.append(self.api.request(f"/tasks/{result['task']['id']}")),
            )
            for _ in range(2)
        ]
        for poller in pollers:
            poller.start()
        for poller in pollers:
            poller.join(timeout=3)
        self.assertTrue(self.fake.server.state['config_complete'].is_set())
        self.assertEqual(len(results), 2)
        self.assertTrue(all(item[1]['task']['outcome'] == 'ok' for item in results))
        task = results[0][1]['task']
        self.assertEqual((task['state'], task['outcome']), ('complete', 'ok'))
        self.assertEqual(self.fake.server.state['config_fields'], {'cores': ['3'], 'memory': ['6144']})
        clone_request = next(item for item in self.fake.server.state['requests']
                             if item['path'] == '/nodes/lab-a/qemu/9000/clone')
        self.assertEqual(clone_request['fields']['full'], ['0'])
        self.assertNotIn('storage', clone_request['fields'])
        config_requests = [
            item for item in self.fake.server.state['requests']
            if item['method'] == 'PUT' and item['path'] == '/nodes/lab-a/qemu/250/config'
        ]
        self.assertEqual(len(config_requests), 1)

    def test_03_power_and_snapshots_use_qemu_routes(self):
        status, result = self.api.request(
            '/vms/201/actions',
            'POST',
            {'action': 'start', 'confirmation': 'START 201'},
        )
        self.assertEqual(status, 202)
        self.assertEqual(self.api.wait_task(result['task']['id'])['outcome'], 'ok')
        status, listed = self.api.request('/vms/201/snapshots')
        self.assertEqual(status, 200)
        self.assertEqual([item['name'] for item in listed['snapshots']], ['baseline'])
        status, result = self.api.request('/vms/201/snapshots', 'POST', {
            'name': 'real-test',
            'description': 'offline fixture',
            'confirmation': 'CREATE SNAPSHOT 201',
        })
        self.assertEqual(status, 202)
        self.assertEqual(self.api.wait_task(result['task']['id'])['outcome'], 'ok')

    def test_04_upstream_errors_are_generic_and_do_not_echo_secrets(self):
        self.fake.server.state['fail_resources'] = True
        try:
            status, result = self.api.request('/templates')
        finally:
            self.fake.server.state['fail_resources'] = False
        self.assertEqual(status, 502)
        rendered = json.dumps(result)
        self.assertEqual(result['error'], 'Upstream operation failed')
        self.assertNotIn(self.fake.server.state['token_secret'], rendered)
        self.assertNotIn('upstream-password', rendered)
        status, health = self.api.request('/health', auth=False)
        self.assertEqual((status, health['status']), (200, 'ok'))

    def test_05_image_create_finalize_and_reset_use_guarded_qemu_routes(self):
        payload = {
            'vmid': 9002, 'name': 'test-image', 'node': 'lab-a',
            'storage': 'fast-lvm', 'iso': 'iso-library:iso/test-installer.iso',
            'driverIso': 'iso-library:iso/virtio-drivers.iso',
            'preset': 'windows-virtio', 'bridge': 'vmbr0', 'cores': 4, 'memory': 8192,
            'diskGb': 80, 'confirmation': 'CREATE IMAGE VM 9002 USING windows-virtio',
        }
        status, result = self.api.request('/image-builds', 'POST', payload)
        self.assertEqual(status, 202)
        self.assertEqual(self.api.wait_task(result['task']['id'])['outcome'], 'ok')
        fields = self.fake.server.state['image_create_fields']
        self.assertEqual(fields['scsi0'], ['fast-lvm:80,iothread=1'])
        self.assertEqual(fields['net0'], ['virtio,bridge=vmbr0'])
        self.assertEqual(fields['ide2'], ['iso-library:iso/test-installer.iso,media=cdrom'])
        self.assertEqual(fields['ide0'], ['iso-library:iso/virtio-drivers.iso,media=cdrom'])
        self.assertEqual(fields['bios'], ['ovmf'])
        self.assertEqual(fields['machine'], ['q35'])
        self.assertEqual(fields['tpmstate0'], ['fast-lvm:1,version=v2.0'])
        self.assertEqual(fields['efidisk0'], ['fast-lvm:1,efitype=4m,pre-enrolled-keys=1'])
        status, builds = self.api.request('/image-builds')
        self.assertEqual((status, [item['vmid'] for item in builds['builds']]), (200, [9002]))

        status, result = self.api.request('/image-builds/9002/finalize', 'POST', {
            'confirmation': 'FINALIZE TEMPLATE 9002',
        })
        self.assertEqual(status, 202)
        self.assertEqual(self.api.wait_task(result['task']['id'])['outcome'], 'ok')
        _, templates = self.api.request('/templates')
        self.assertIn(9002, [item['vmid'] for item in templates['templates']])

        status, result = self.api.request('/vms/201/reset', 'POST', {
            'confirmation': 'RESET 201 TO baseline',
        })
        self.assertEqual(status, 202)
        self.assertEqual(self.api.wait_task(result['task']['id'])['outcome'], 'ok')
        paths = [item['path'] for item in self.fake.server.state['requests']]
        self.assertIn('/nodes/lab-a/qemu/201/snapshot/baseline/rollback', paths)

    def test_05b_linux_preset_preserves_generic_single_iso_path(self):
        payload = {
            'vmid': 9006, 'name': 'linux-image', 'node': 'lab-a',
            'storage': 'fast-lvm', 'iso': 'iso-library:iso/test-installer.iso',
            'preset': 'linux-standard', 'bridge': 'vmbr0', 'cores': 2, 'memory': 4096,
            'diskGb': 32, 'confirmation': 'CREATE IMAGE VM 9006 USING linux-standard',
        }
        status, result = self.api.request('/image-builds', 'POST', payload)
        self.assertEqual(status, 202)
        task = self.api.wait_task(result['task']['id'])
        self.assertEqual(task['outcome'], 'ok')
        fields = self.fake.server.state['image_create_fields']
        self.assertEqual(fields['ostype'], ['l26'])
        self.assertEqual(fields['scsihw'], ['virtio-scsi-pci'])
        self.assertEqual(fields['scsi0'], ['fast-lvm:32'])
        for windows_only in ('ide0', 'bios', 'machine', 'tpmstate0', 'efidisk0', 'cpu'):
            self.assertNotIn(windows_only, fields)
        self.assertEqual(task['progress']['source'], 'proxmox-task-log')
        self.assertEqual(task['progress']['status'], 'available')
        rendered = json.dumps(task['progress'])
        self.assertIn('operation complete', rendered)
        self.assertNotIn(self.fake.server.state['token_secret'], rendered)
        self.assertNotIn('fixture-secret', rendered)

    def test_05c_presets_validate_second_media_and_all_selected_resources(self):
        base = {
            'vmid': 9007, 'name': 'guarded-image', 'node': 'lab-a',
            'storage': 'fast-lvm', 'iso': 'iso-library:iso/test-installer.iso',
            'preset': 'windows-virtio', 'bridge': 'vmbr0', 'cores': 4, 'memory': 8192,
            'diskGb': 80, 'confirmation': 'CREATE IMAGE VM 9007 USING windows-virtio',
        }
        status, result = self.api.request('/image-builds', 'POST', base)
        self.assertEqual(status, 400)
        self.assertIn('requires a second driver ISO', result['error'])
        for field, value in (
            ('driverIso', 'iso-library:iso/missing.iso'),
            ('storage', 'outside-storage'),
            ('bridge', 'outside-bridge'),
            ('node', 'outside-node'),
        ):
            payload = {**base, 'driverIso': 'iso-library:iso/virtio-drivers.iso', field: value}
            status, _ = self.api.request('/image-builds', 'POST', payload)
            self.assertIn(status, (400, 404))
        payload = {**base, 'driverIso': base['iso']}
        status, result = self.api.request('/image-builds', 'POST', payload)
        self.assertEqual(status, 400)
        self.assertIn('must be different', result['error'])
        payload = {**base, 'preset': 'linux-standard', 'driverIso': 'iso-library:iso/virtio-drivers.iso',
                   'confirmation': 'CREATE IMAGE VM 9007 USING linux-standard'}
        status, result = self.api.request('/image-builds', 'POST', payload)
        self.assertEqual(status, 400)
        self.assertIn('does not accept', result['error'])

    def test_06_image_guards_reject_collision_and_wrong_confirmation(self):
        payload = {
            'vmid': 9003, 'name': 'collision', 'node': 'lab-a',
            'storage': 'fast-lvm', 'iso': 'iso-library:iso/test-installer.iso',
            'preset': 'linux-standard', 'bridge': 'vmbr0', 'cores': 2, 'memory': 2048,
            'diskGb': 32, 'confirmation': 'CREATE IMAGE VM 9003 USING linux-standard',
        }
        status, result = self.api.request('/image-builds', 'POST', payload)
        self.assertEqual(status, 409)
        self.assertIn('already exists', result['error'])
        payload['vmid'] = 9004
        status, result = self.api.request('/image-builds', 'POST', payload)
        self.assertEqual(status, 409)
        self.assertIn('CREATE IMAGE VM 9004 USING linux-standard', result['error'])
        self.fake.server.state['image_resources'].append({
            'type': 'qemu', 'vmid': 9005, 'node': 'lab-a', 'name': 'running-build',
            'status': 'running', 'template': 0,
        })
        status, result = self.api.request('/image-builds/9005/finalize', 'POST', {
            'confirmation': 'FINALIZE TEMPLATE 9005',
        })
        self.assertEqual(status, 409)
        self.assertIn('must be stopped', result['error'])

    def test_07_delete_uses_https_adapter_without_purge_fields(self):
        before = len(self.fake.server.state['requests'])
        status, result = self.api.request('/vms/203', 'DELETE', {
            'confirmation': 'DELETE VM 203',
        })
        self.assertEqual(status, 202)
        self.assertEqual(self.api.wait_task(result['task']['id'])['outcome'], 'ok')
        dispatched = [row for row in self.fake.server.state['requests'][before:]
                      if row['method'] == 'DELETE']
        self.assertEqual([(row['path'], row['fields']) for row in dispatched], [
            ('/nodes/lab-a/qemu/203', {}),
        ])

    def test_08_delete_preflight_rejects_running_template_and_invalid_target_without_dispatch(self):
        before = len([row for row in self.fake.server.state['requests'] if row['method'] == 'DELETE'])
        status, result = self.api.request('/vms/203', 'DELETE', {
            'confirmation': 'DELETE VM 203', 'purge': True,
        })
        self.assertEqual(status, 400)
        self.assertIn('only the confirmation', result['error'])
        self.assertEqual(len([row for row in self.fake.server.state['requests'] if row['method'] == 'DELETE']), before)
        for path, phrase, expected in (
            ('/vms/201', 'DELETE VM 201', 'must be stopped'),
            ('/vms/9000', 'DELETE VM 9000', 'reserved for templates'),
            ('/vms/299', 'DELETE VM 299', 'not a deletable'),
        ):
            before = len([row for row in self.fake.server.state['requests'] if row['method'] == 'DELETE'])
            status, result = self.api.request(path, 'DELETE', {'confirmation': phrase})
            self.assertIn(status, (403, 404, 409))
            self.assertIn(expected, result['error'])
            after = len([row for row in self.fake.server.state['requests'] if row['method'] == 'DELETE'])
            self.assertEqual(after, before)

    def test_09_bulk_teardown_preflights_all_targets_before_any_dispatch(self):
        before = len([row for row in self.fake.server.state['requests'] if row['method'] == 'DELETE'])
        status, result = self.api.request('/vms/teardown', 'POST', {
            'vmids': [203, 201], 'confirmation': 'DELETE VMS 201,203',
        })
        self.assertEqual(status, 409)
        self.assertIn('must be stopped', result['error'])
        after = len([row for row in self.fake.server.state['requests'] if row['method'] == 'DELETE'])
        self.assertEqual(after, before)

    def test_10_bulk_teardown_reports_partial_uncertain_submission_durably(self):
        self.fake.server.state['fail_delete_ids'] = {204}
        try:
            status, result = self.api.request('/vms/teardown', 'POST', {
                'vmids': [204, 203], 'confirmation': 'DELETE VMS 203,204',
            })
        finally:
            self.fake.server.state['fail_delete_ids'] = set()
        self.assertEqual(status, 207)
        self.assertEqual([task['vmid'] for task in result['batch']['accepted']], [203])
        self.assertEqual([item['vmid'] for item in result['batch']['uncertain']], [204])
        uncertain = result['batch']['uncertain'][0]['task']
        self.assertEqual((uncertain['state'], uncertain['outcome']), ('manual-reconciliation', 'ambiguous'))
        durable = json.loads(self.api.state_file.read_text())
        stored = next(task for task in durable['tasks'] if task['id'] == uncertain['id'])
        self.assertEqual((stored['state'], stored['outcome']), ('manual-reconciliation', 'ambiguous'))


class ServiceHealthTests(unittest.TestCase):
    def setUp(self):
        self.fake = FakeProxmox()
        endpoints = f"api={self.fake.url}/health-ok;broker={self.fake.url}/health-fail"
        self.api = RealApiProcess(self.fake, {
            'LABOPS_HEALTH_ENDPOINTS': endpoints,
            'LABOPS_HEALTH_CA_FILE': str(self.fake.ca),
        })

    def tearDown(self):
        self.api.close()
        self.fake.close()

    def test_fixed_https_checks_report_healthy_and_error_honestly(self):
        status, result = self.api.request('/service-health')
        self.assertEqual(status, 200)
        self.assertEqual((result['status'], result['healthy'], result['total']), ('degraded', 1, 2))
        self.assertEqual([(row['name'], row['state'], row['statusCode']) for row in result['checks']], [
            ('api', 'healthy', 204), ('broker', 'error', 503),
        ])
        health_requests = [row for row in self.fake.server.state['requests'] if row['path'].startswith('/health-')]
        self.assertEqual([(row['method'], row['path']) for row in health_requests], [
            ('GET', '/health-ok'), ('GET', '/health-fail'),
        ])
        self.assertNotIn(self.fake.url, json.dumps(result))

    def test_no_configured_checks_is_unknown_not_healthy(self):
        plain = RealApiProcess(self.fake)
        try:
            status, result = plain.request('/service-health')
            self.assertEqual((status, result['status'], result['checks']), (200, 'unknown', []))
        finally:
            plain.close()


class ConsoleAdapterTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pve = FakeProxmox()
        cls.guac = FakeGuacamole()
        cls.temp = tempfile.TemporaryDirectory(prefix='labops-console-map-')
        cls.mapping = Path(cls.temp.name) / 'console.json'
        cls.guest_password = secrets.token_urlsafe(24)
        cls.mapping.write_text(json.dumps({
            '201': {
                'protocol': 'rdp', 'hostname': 'guest-201.lab.invalid',
                'port': 3389, 'username': 'operator', 'password': cls.guest_password,
                'domain': 'LAB',
            },
        }))
        cls.mapping.chmod(0o600)
        cls.api = RealApiProcess(cls.pve, {
            'LABOPS_CONSOLE_ENABLED': 'true',
            # Long enough that a busy CI runner can finish the grant before it expires (1.5 s was a timing flake).
            'LABOPS_CONSOLE_TTL_MS': '5000',
            'LABOPS_CONSOLE_CREDENTIALS_FILE': str(cls.mapping),
            'GUACAMOLE_INTERNAL_URL': cls.guac.url,
            'GUACAMOLE_CA_FILE': str(cls.guac.ca),
            'GUAC_ADMIN_USER': cls.guac.server.state['admin_user'],
            'GUAC_ADMIN_PASSWORD': cls.guac.server.state['admin_password'],
        })

    @classmethod
    def tearDownClass(cls):
        cls.api.close()
        output = cls.api.captured_output
        assert cls.guest_password not in output
        assert cls.guac.server.state['admin_password'] not in output
        cls.guac.close()
        cls.pve.close()
        cls.temp.cleanup()

    def test_01_console_route_requires_platform_auth_confirmation_and_scope(self):
        before = len(self.guac.server.state['requests'])
        status, _ = self.api.request('/vms/201/console-sessions', 'POST', {
            'confirmation': 'OPEN CONSOLE 201',
        }, key='wrong')
        self.assertEqual(status, 401)
        self.assertEqual(len(self.guac.server.state['requests']), before)
        status, _ = self.api.request('/vms/201/console-sessions', 'POST', {
            'confirmation': 'wrong',
        })
        self.assertEqual(status, 409)
        self.assertEqual(len(self.guac.server.state['requests']), before)

        status, result = self.api.request('/vms/201/console-sessions', 'POST', {
            'confirmation': 'OPEN CONSOLE 201',
        })
        self.assertEqual(status, 201)
        session = result['session']
        self.assertTrue(session['url'].startswith('/guacamole/#/client/'))
        rendered = json.dumps(result)
        self.assertNotIn(self.guest_password, rendered)
        self.assertNotIn(self.guac.server.state['admin_password'], rendered)
        self.assertNotIn('admin-token', rendered)
        self.assertIn('scoped-token', rendered)
        username = self.guac.server.state['scoped_logins'][-1]
        permission = self.guac.server.state['permissions'][username]
        self.assertEqual(permission, [
            {'op': 'add', 'path': '/connectionPermissions/41', 'value': 'READ'},
        ])
        connection = self.guac.server.state['connections']['41']
        self.assertEqual(connection['attributes'], {
            'max-connections': '1', 'max-connections-per-user': '1',
        })

        deadline = time.time() + 12
        while time.time() < deadline and username not in self.guac.server.state['deleted_users']:
            time.sleep(0.03)
        self.assertIn(username, self.guac.server.state['deleted_users'])
        self.assertIn('41', self.guac.server.state['deleted_connections'])
        self.assertNotIn(username, self.guac.server.state['users'])
        self.assertNotIn('41', self.guac.server.state['connections'])

    def test_02_scoped_login_failure_cleans_partial_resources(self):
        self.guac.server.state['fail_scoped'] = True
        try:
            status, result = self.api.request('/vms/201/console-sessions', 'POST', {
                'confirmation': 'OPEN CONSOLE 201',
            })
        finally:
            self.guac.server.state['fail_scoped'] = False
        self.assertEqual(status, 502)
        self.assertEqual(result['error'], 'Upstream operation failed')
        self.assertIn('42', self.guac.server.state['deleted_connections'])
        self.assertEqual(self.guac.server.state['connections'], {})
        self.assertEqual(self.guac.server.state['users'], {})

    def test_03_console_mapping_and_ui_contract_disclose_no_credentials(self):
        status, _ = self.api.request('/vms/202/console-sessions', 'POST', {
            'confirmation': 'OPEN CONSOLE 202',
        })
        self.assertEqual(status, 404)
        source = (ROOT / 'nginx/html/shared.js').read_text()
        self.assertIn('OPEN CONSOLE ${id}', source)
        self.assertNotIn('GUAC_ADMIN_PASSWORD', source)
        self.assertNotIn('console-credentials', source)


class RestartRecoveryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='labops-restart-')
        self.root = Path(self.temp.name)
        self.state_file = self.root / 'state.json'
        self.pve = FakeProxmox()

    def tearDown(self):
        self.pve.close()
        self.temp.cleanup()

    def rejected_clone_task(self, api):
        self.pve.server.state['reject_clone_before_side_effect'] = True
        status, result = api.request('/templates/9000/clone', 'POST', {
            'targetVmid': 250, 'name': 'reconcile-test', 'node': 'lab-a',
            'storage': 'fast-lvm', 'cores': 2, 'memory': 2048, 'full': False,
            'confirmation': 'CLONE 9000 TO 250',
        })
        self.assertEqual((status, result['error']), (502, 'Upstream operation failed'))
        _, recovery = api.request('/recovery')
        return recovery['tasks'][0]

    def test_owner_clears_finished_activity_but_never_running_or_unresolved_items(self):
        api = RealApiProcess(self.pve, state_file=self.state_file)
        try:
            api.create_browser_admin()
            finished = []
            for _ in range(2):
                status, result = api.request('/vms/201/actions', 'POST', {'action': 'start', 'confirmation': 'START 201'})
                self.assertEqual(status, 202)
                finished.append(api.wait_task(result['task']['id'])['id'])
            unresolved = self.rejected_clone_task(api)['id']
            self.pve.server.state['hold_tasks'] = True
            status, result = api.request('/vms/201/actions', 'POST', {'action': 'start', 'confirmation': 'START 201'})
            self.assertEqual(status, 202)
            running = result['task']['id']
            _, listed = api.browser_request('/tasks')
            clearable = {row['id']: row['clearable'] for row in listed['tasks']}
            self.assertEqual(clearable, {finished[0]: True, finished[1]: True, unresolved: False, running: False})

            # Owner only: the service key, a missing CSRF token, or no session cannot clear anything.
            status, _ = api.request('/activity/clear', 'POST', {'all': True})
            self.assertEqual(status, 403)
            status, _, _ = api._browser_exchange('/activity/clear', 'POST', {'all': True},
                                                 {'Cookie': api.browser_cookie, 'Origin': api.browser_origin, 'X-Forwarded-Proto': 'http'})
            self.assertEqual(status, 403)
            status, _ = api.request('/activity/clear', 'POST', {'all': True}, auth=False)
            self.assertEqual(status, 401)
            # Running and unresolved items refuse a single clear; unknown items are 404.
            for task_id in (running, unresolved):
                status, result = api.browser_request('/activity/clear', 'POST', {'id': task_id})
                self.assertEqual(status, 409, task_id)
                self.assertIn('still running or needs you', result['error'])
            status, _ = api.browser_request('/activity/clear', 'POST', {'id': '00000000-0000-0000-0000-000000000000'})
            self.assertEqual(status, 404)
            status, _ = api.browser_request('/activity/clear', 'POST', {})
            self.assertEqual(status, 400)

            status, result = api.browser_request('/activity/clear', 'POST', {'id': finished[0]})
            self.assertEqual((status, result), (200, {'cleared': 1, 'kept': 0}))
            _, listed = api.browser_request('/tasks')
            self.assertNotIn(finished[0], [row['id'] for row in listed['tasks']])
            status, result = api.browser_request('/activity/clear', 'POST', {'all': True})
            self.assertEqual((status, result), (200, {'cleared': 1, 'kept': 2}))
            _, listed = api.browser_request('/tasks')
            self.assertEqual({row['id'] for row in listed['tasks']}, {unresolved, running})
            # The task records stay for the rest of LabOps; only Activity hides them.
            status, result = api.request(f'/tasks/{finished[0]}')
            self.assertEqual((status, result['task']['state']), (200, 'complete'))
            saved = json.loads((self.root / 'activity.json').read_text())
            self.assertEqual(set(saved['cleared']), set(finished))
            self.assertEqual((self.root / 'activity.json').stat().st_mode & 0o777, 0o600)
        finally:
            api.close()
        audits = [json.loads(line) for line in api.captured_output.splitlines() if '"activity.cleared"' in line]
        self.assertEqual([(a['scope'], a['cleared'], a['kept'], a['username']) for a in audits],
                         [('one', 1, 0, 'wizard-admin'), ('all', 1, 2, 'wizard-admin')])
        # Cleared items stay cleared after a restart; running and unresolved items are still listed.
        again = RealApiProcess(self.pve, state_file=self.state_file)
        try:
            _, listed = again.request('/tasks')
            ids = {row['id'] for row in listed['tasks']}
            self.assertTrue(ids.isdisjoint(finished))
            self.assertIn(unresolved, ids)
        finally:
            again.close()

    def test_owner_reconciliation_is_authenticated_audited_and_preserves_history(self):
        api = RealApiProcess(self.pve, state_file=self.state_file)
        try:
            task = self.rejected_clone_task(api)
            retry_status, retry = api.request('/templates/9000/clone', 'POST', {
                'targetVmid': 250, 'name': 'blocked-retry', 'node': 'lab-a',
                'storage': 'fast-lvm', 'cores': 2, 'memory': 2048, 'full': False,
                'confirmation': 'CLONE 9000 TO 250',
            })
            self.assertEqual(retry_status, 409)
            self.assertIn('unresolved clone task', retry['error'])

            path = f"/tasks/{task['id']}/reconcile-absent"
            status, _ = api._browser_exchange(path, 'POST', {
                'confirmation': 'RECONCILE CLONE 250 ABSENT',
            })[:2]
            self.assertEqual(status, 401)
            status, denied = api.request(path, 'POST', {'confirmation': 'RECONCILE CLONE 250 ABSENT'})
            self.assertEqual((status, denied['error']), (403, 'Administrator session required'))

            api.create_browser_admin()
            status, denied, _ = api._browser_exchange(path, 'POST', {
                'confirmation': 'RECONCILE CLONE 250 ABSENT',
            }, {'Cookie': api.browser_cookie, 'Origin': api.browser_origin, 'X-Forwarded-Proto': 'http'})
            self.assertEqual(status, 403)

            status, result = api.browser_request(path, 'POST', {
                'confirmation': 'RECONCILE CLONE 250 ABSENT',
            })
            self.assertEqual(status, 200)
            reconciled = result['task']
            self.assertEqual((reconciled['state'], reconciled['outcome']), ('complete', 'failed'))
            self.assertEqual(reconciled['reconciliation']['kind'], 'clone-target-absent')
            self.assertEqual(reconciled['reconciliation']['verifiedBy'], 'wizard-admin')
            _, listed = api.request('/tasks')
            stored = next(item for item in listed['tasks'] if item['id'] == task['id'])
            self.assertEqual(stored['reconciliation'], reconciled['reconciliation'])
            self.assertFalse(self.pve.server.state['clone_exists'])
            evidence_paths = {(item['path'], item['query']) for item in self.pve.server.state['requests']}
            self.assertIn(('/cluster/tasks', ''), evidence_paths)
            self.assertIn(('/nodes/lab-a/qemu', ''), evidence_paths)
            self.assertIn(('/nodes/lab-a/storage/fast-lvm/content', 'vmid=250'), evidence_paths)
        finally:
            api.close()

    def test_reconciliation_fails_closed_for_target_inflight_volumes_or_missing_evidence(self):
        api = RealApiProcess(self.pve, state_file=self.state_file)
        try:
            task = self.rejected_clone_task(api)
            api.create_browser_admin()
            path = f"/tasks/{task['id']}/reconcile-absent"
            payload = {'confirmation': 'RECONCILE CLONE 250 ABSENT'}
            blockers = [
                ('clone_exists', True, 'Target VM exists'),
                ('target_config_exists', True, 'configuration exists'),
                ('target_tasks', [{'id': '250', 'type': 'qmclone'}], 'still in flight'),
                ('target_volumes', [{'volid': 'fast-lvm:vm-250-disk-0'}], 'volumes exist'),
                ('fail_reconciliation_tasks', True, 'evidence is unavailable'),
                ('fail_reconciliation_config', True, 'configuration evidence is unavailable'),
                ('fail_reconciliation_volumes', True, 'volume evidence is unavailable'),
            ]
            for key, value, message in blockers:
                self.pve.server.state[key] = value
                status, result = api.browser_request(path, 'POST', payload)
                self.assertEqual(status, 409, key)
                self.assertIn(message, result['error'], key)
                self.pve.server.state[key] = [] if key in ('target_tasks', 'target_volumes') else False
                _, current = api.request(f"/tasks/{task['id']}")
                self.assertEqual(current['task']['state'], 'manual-reconciliation')
        finally:
            api.close()

    def test_running_task_survives_restart_and_resumes_bounded_polling(self):
        self.pve.server.state['hold_tasks'] = True
        first = RealApiProcess(self.pve, state_file=self.state_file)
        status, result = first.request('/vms/201/actions', 'POST', {
            'action': 'start', 'confirmation': 'START 201',
        })
        self.assertEqual(status, 202)
        task_id = result['task']['id']
        self.assertEqual(self.state_file.stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.state_file.parent.stat().st_mode & 0o777, 0o700)
        first.close()
        self.pve.server.state['hold_tasks'] = False
        second = RealApiProcess(self.pve, state_file=self.state_file)
        try:
            task = second.wait_task(task_id)
            self.assertEqual((task['state'], task['outcome']), ('complete', 'ok'))
            _, listed = second.request('/tasks')
            self.assertIn(task_id, [item['id'] for item in listed['tasks']])
        finally:
            second.close()

    def test_crash_during_clone_followup_is_ambiguous_and_not_repeated(self):
        first = RealApiProcess(self.pve, state_file=self.state_file)
        status, result = first.request('/templates/9000/clone', 'POST', {
            'targetVmid': 250, 'name': 'restart-clone', 'node': 'lab-a',
            'storage': 'fast-lvm', 'cores': 3, 'memory': 6144, 'full': True,
            'confirmation': 'CLONE 9000 TO 250',
        })
        self.assertEqual(status, 202)
        self.assertTrue(self.pve.server.state['config_started'].wait(timeout=3))
        first.close()
        self.assertTrue(self.pve.server.state['config_complete'].wait(timeout=3))
        second = RealApiProcess(self.pve, state_file=self.state_file)
        try:
            _, recovery = second.request('/recovery')
            task = next(item for item in recovery['tasks'] if item['id'] == result['task']['id'])
            self.assertEqual((task['state'], task['outcome']), ('manual-reconciliation', 'ambiguous'))
            self.assertIn('not repeated', task['recoveryNote'])
            config_requests = [item for item in self.pve.server.state['requests']
                               if item['method'] == 'PUT' and item['path'] == '/nodes/lab-a/qemu/250/config']
            self.assertEqual(len(config_requests), 1)
        finally:
            second.close()

    def test_crash_during_clone_submission_leaves_safe_ambiguous_record(self):
        self.pve.server.state['hold_clone_response'] = True
        first = RealApiProcess(self.pve, state_file=self.state_file)
        errors = []
        def submit():
            try:
                first.request('/templates/9000/clone', 'POST', {
                    'targetVmid': 250, 'name': 'submission-crash', 'node': 'lab-a',
                    'storage': 'fast-lvm', 'cores': 2, 'memory': 2048, 'full': True,
                    'confirmation': 'CLONE 9000 TO 250',
                })
            except OSError as error:
                errors.append(error)
        thread = threading.Thread(target=submit)
        thread.start()
        self.assertTrue(self.pve.server.state['clone_received'].wait(timeout=3))
        persisted = json.loads(self.state_file.read_text())
        task_id = persisted['tasks'][0]['id']
        self.assertEqual(persisted['tasks'][0]['state'], 'submitting')
        first.close()
        self.pve.server.state['release_clone'].set()
        thread.join(timeout=3)
        second = RealApiProcess(self.pve, state_file=self.state_file)
        try:
            _, recovery = second.request('/recovery')
            task = next(item for item in recovery['tasks'] if item['id'] == task_id)
            self.assertEqual((task['state'], task['outcome']), ('manual-reconciliation', 'ambiguous'))
            clone_requests = [item for item in self.pve.server.state['requests']
                              if item['method'] == 'POST' and item['path'] == '/nodes/lab-a/qemu/9000/clone']
            self.assertEqual(len(clone_requests), 1)
        finally:
            second.close()

    def test_expired_console_is_revoked_after_restart_without_touching_arbitrary_resources(self):
        guac = FakeGuacamole()
        mapping = self.root / 'console.json'
        guest_password = secrets.token_urlsafe(24)
        mapping.write_text(json.dumps({'201': {
            'protocol': 'rdp', 'hostname': 'guest.invalid', 'port': 3389,
            'username': 'operator', 'password': guest_password,
        }}))
        mapping.chmod(0o600)
        settings = {
            'LABOPS_CONSOLE_ENABLED': 'true', 'LABOPS_CONSOLE_TTL_MS': '1500',
            'LABOPS_CONSOLE_CREDENTIALS_FILE': str(mapping),
            'GUACAMOLE_INTERNAL_URL': guac.url, 'GUACAMOLE_CA_FILE': str(guac.ca),
            'GUAC_ADMIN_USER': guac.server.state['admin_user'],
            'GUAC_ADMIN_PASSWORD': guac.server.state['admin_password'],
        }
        first = RealApiProcess(self.pve, settings, state_file=self.state_file)
        status, _ = first.request('/vms/201/console-sessions', 'POST', {'confirmation': 'OPEN CONSOLE 201'})
        self.assertEqual(status, 201)
        owned_user = guac.server.state['scoped_logins'][-1]
        first.close()
        guac.server.state['connections']['999'] = {'name': 'administrator-owned', 'protocol': 'rdp'}
        guac.server.state['users']['administrator'] = {'username': 'administrator', 'password': 'unrelated'}
        time.sleep(1.7)  # past the 1.5 s TTL; long enough that slow CI runners can still issue the grant
        second = RealApiProcess(self.pve, settings, state_file=self.state_file)
        try:
            self.assertNotIn(owned_user, guac.server.state['users'])
            self.assertIn('administrator', guac.server.state['users'])
            self.assertIn('999', guac.server.state['connections'])
            persisted = self.state_file.read_text()
            for secret in (guest_password, guac.server.state['admin_password'], 'admin-token', 'scoped-token'):
                self.assertNotIn(secret, persisted)
            _, recovery = second.request('/recovery')
            self.assertEqual(recovery['sessions'], [])
        finally:
            second.close()
            guac.close()

    def test_corrupt_state_fails_closed_before_server_start(self):
        self.state_file.write_text('{not-json')
        env = {
            **os.environ, 'NODE_ENV': 'test', 'PORT': str(free_port()),
            'API_BIND_ADDRESS': '127.0.0.1', 'PLATFORM_API_KEY': KEY,
            'LABOPS_DEMO_MODE': 'true', 'LABOPS_STATE_FILE': str(self.state_file),
        }
        result = subprocess.run(['node', str(ROOT / 'api/server.js')], env=env,
                                capture_output=True, text=True, timeout=3)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('unreadable or corrupt', result.stderr)
        self.assertEqual(self.state_file.read_text(), '{not-json')

    def test_tasks_ui_distinguishes_ambiguous_expired_and_success_states(self):
        source = (ROOT / 'nginx/html/shared.js').read_text()
        page = (ROOT / 'nginx/html/index.html').read_text()
        self.assertIn('t.state === "manual-reconciliation"', source)
        self.assertIn('"manual reconciliation"', source)
        self.assertIn('expired ? "expired"', source)
        self.assertIn('t.recoveryNote ||', source)
        self.assertIn('do not repeat the operation', source)
        self.assertIn('Every change you confirm is tracked here', page)


class DistributionTests(unittest.TestCase):
    def test_demo_mode_rejects_real_connection_settings(self):
        env = {
            **os.environ,
            'PLATFORM_API_KEY': KEY,
            'LABOPS_SETUP_TOKEN': 'synthetic-setup-token-' + ('s' * 32),
            'LABOPS_DEMO_MODE': 'true',
            'PROXMOX_URL': 'https://127.0.0.1:9',
            'PROXMOX_TOKEN_ID': 'synthetic',
            'PROXMOX_TOKEN_SECRET': 'synthetic',
        }
        result = subprocess.run(
            ['node', str(ROOT / 'api/server.js')], env=env,
            capture_output=True, text=True, timeout=3,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('cannot be combined', result.stderr)

    def test_health_endpoint_configuration_rejects_unsafe_urls(self):
        base = {
            **os.environ, 'NODE_ENV': 'test', 'PORT': str(free_port()),
            'API_BIND_ADDRESS': '127.0.0.1', 'PLATFORM_API_KEY': KEY,
            'LABOPS_DEMO_MODE': 'true', 'LABOPS_STATE_FILE': str(Path(tempfile.mkdtemp()) / 'state.json'),
        }
        for endpoint in ('probe=http://127.0.0.1/health', 'probe=https://user:pass@example.invalid/health',
                         'bad name=https://example.invalid/health'):
            result = subprocess.run(['node', str(ROOT / 'api/server.js')],
                                    env={**base, 'LABOPS_HEALTH_ENDPOINTS': endpoint},
                                    capture_output=True, text=True, timeout=3)
            self.assertNotEqual(result.returncode, 0)

    def test_privileged_execution_dependencies_are_absent(self):
        compose = (ROOT / 'docker-compose.yml').read_text()
        self.assertNotIn('privileged: true', compose.casefold())
        # Only the updater holds the Docker socket, and it is boxed in: no network, no extra
        # capabilities, the project read-only except .env, and the script read-only.
        services = compose_services(compose)
        holders = [name for name, block in services.items() if 'docker.sock' in block]
        self.assertEqual(holders, ['updater'])
        updater = services['updater']
        for needle in ('network_mode: none', 'cap_drop:\n      - ALL\n', 'no-new-privileges:true', './:/compose:ro',
                       './ops/updater:/opt/labops:ro', './.env:/compose/.env\n'):
            self.assertIn(needle, updater.replace('\r', ''))
        self.assertNotIn('ports:', updater)
        self.assertNotIn('privileged', updater)
        self.assertEqual(re.findall(r'^      - ([A-Z_]+)$', updater.split('cap_add:', 1)[1], re.M), ['CHOWN', 'DAC_OVERRIDE', 'FOWNER'])

    def test_no_distributed_secrets_or_private_keys(self):
        # An initialized install has a private .env and generated credential files, so the check is
        # on what the project distributes, not on everything in the folder. With Git metadata that
        # is every tracked file plus every untracked file Git would not ignore, which also catches
        # a secret that is about to be committed.
        listed = subprocess.run(
            ['git', '-C', str(ROOT), 'ls-files', '-z', '--cached', '--others', '--exclude-standard'],
            capture_output=True,
        )
        if listed.returncode == 0:
            distributed = [ROOT / path.decode() for path in listed.stdout.split(b'\0') if path]
            distributed = [path for path in distributed if path.is_file()]
            ignored = subprocess.run(['git', '-C', str(ROOT), 'check-ignore', '-q', '.env'])
            self.assertEqual(ignored.returncode, 0, '.env must stay ignored by Git')
        else:
            # Source archives have no Git metadata. Exclude only documented runtime/generated paths
            # so an initialized archive can still be validated without treating private local config
            # as content that the project distributes.
            generated = {
                Path('.env'),
                Path('config/console-credentials.json'),
                Path('config/guest-credentials.json'),
                Path('config/lab-resources-provider.json'),
                Path('guacamole/init/02-bootstrap.sql'),
            }

            def is_distributed(path):
                relative = path.relative_to(ROOT)
                if relative in generated or path.name == '.DS_Store' or path.suffix in {'.log', '.pid'}:
                    return False
                if relative.parts[0] in {'.git', '.labops', 'coverage', 'data', 'node_modules', '__pycache__', '.pytest_cache'}:
                    return False
                return relative.parts[0] != 'certs' or relative == Path('certs/.gitkeep')

            distributed = [path for path in ROOT.rglob('*') if path.is_file() and is_distributed(path)]

        relative_paths = {path.relative_to(ROOT) for path in distributed}
        self.assertNotIn(Path('.env'), relative_paths)
        self.assertFalse(any(path.suffix.casefold() in {'.pem', '.key', '.p12', '.pfx'} for path in distributed))
        values = dict(line.split('=', 1) for line in (ROOT / '.env.example').read_text().splitlines() if '=' in line and not line.startswith('#'))
        for name in ('PLATFORM_API_KEY', 'LABOPS_SETUP_TOKEN', 'PROXMOX_TOKEN_ID', 'PROXMOX_TOKEN_SECRET'):
            self.assertEqual(values[name], '')

    def test_generated_setup_files_are_private_complete_and_secret_safe(self):
        with tempfile.TemporaryDirectory(prefix='labops-config-test-') as temp:
            root = Path(temp)
            (root / '.env.example').write_text((ROOT / '.env.example').read_text())
            result = subprocess.run(
                ['python3', str(ROOT / 'scripts/generate-config.py'), '--root', str(root)],
                check=True, capture_output=True, text=True,
            )
            self.assertNotIn('=', result.stdout)
            env_file = root / '.env'
            bootstrap = root / 'guacamole/init/02-bootstrap.sql'
            mapping = root / 'config/console-credentials.json'
            for path in (env_file, bootstrap, mapping):
                self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            values = dict(
                line.split('=', 1) for line in env_file.read_text().splitlines()
                if '=' in line and not line.startswith('#')
            )
            for name in ('PLATFORM_API_KEY', 'LABOPS_SETUP_TOKEN', 'GUAC_ADMIN_PASSWORD', 'GUAC_DB_PASSWORD'):
                self.assertGreaterEqual(len(values[name]), 32)
            sql = bootstrap.read_text()
            self.assertNotIn(values['GUAC_ADMIN_PASSWORD'], sql)
            self.assertIn("'CREATE_CONNECTION'", sql)
            self.assertIn("'CREATE_USER'", sql)
            hex_values = __import__('re').findall(r"decode\('([0-9A-F]+)', 'hex'\)", sql)
            self.assertGreaterEqual(len(hex_values), 2)
            expected = hashlib.sha256(
                values['GUAC_ADMIN_PASSWORD'].encode() + hex_values[1].encode('ascii')
            ).hexdigest().upper()
            self.assertEqual(hex_values[0], expected)
            self.assertEqual(json.loads(mapping.read_text()), {})

    def test_server_security_contract(self):
        source = (ROOT / 'api/server.js').read_text()
        compact = ''.join(source.split())
        self.assertIn('rejectUnauthorized:true', compact)
        # Chain verification is skipped in exactly two handshakes, and neither may carry a request:
        # reading a certificate for an administrator to compare, and opening a socket whose
        # certificate is then matched against the administrator-confirmed SHA-256 before the HTTP
        # client is given it. Every https.request keeps verification on.
        self.assertEqual(compact.count('rejectUnauthorized:false'), 2)
        for name in ('confirmedCertificateSocket', 'probeProxmoxCertificate'):
            start = source.index(f'function {name}(')
            end = min(index for index in (source.find('\nfunction ', start + 1), source.find('\nclass ', start + 1)) if index > 0)
            body = source[start:end]
            self.assertEqual(''.join(body.split()).count('rejectUnauthorized:false'), 1, name)
            self.assertIn('tls.connect(', body)
            for forbidden in ('.write(', 'Authorization', 'tokenSecret', 'https.request'):
                self.assertNotIn(forbidden, body, name)
        self.assertIn('crypto.timingSafeEqual(presented, expected)', source)
        for call in source.split('https.request(')[1:]:
            self.assertNotIn('rejectUnauthorized:false', ''.join(call[:600].split()))
        self.assertNotIn('exec(', source)
        self.assertEqual(source.count('childProcess.spawn('), 1)
        self.assertIn('childProcess.spawn(process.execPath, [GUEST_RUNNER]', source)
        runner = (ROOT / 'scripts/lab-bench-guest-runner.js').read_text()
        self.assertNotIn('exec(', runner)
        self.assertIn('["--inventory", "/dev/fd/3", "--limit", "labops-target"', runner)
        self.assertIn("MUTATE=env.LABOPS_MUTATIONS_ENABLED===\"true\"", compact)
        page = (ROOT / 'nginx/html/index.html').read_text()
        browser = (ROOT / 'nginx/html/shared.js').read_text()
        self.assertIn('autocomplete="username"', page)
        self.assertIn('autocomplete="current-password"', page)
        self.assertNotIn('Platform access key', page)
        self.assertNotIn('sessionStorage', browser)
        self.assertNotIn('X-Api-Key', browser)
        self.assertNotIn('X-Setup-Token', browser)
        self.assertIn('Confirm password', page)
        self.assertIn('Creating administrator', browser)
        compose = (ROOT / 'docker-compose.yml').read_text()
        nginx = (ROOT / 'nginx/conf/default.conf').read_text()
        self.assertIn('${LAB_BIND_ADDRESS:?set LAB_BIND_ADDRESS}:${NGINX_PORT:?set NGINX_PORT}:8080', compose)
        self.assertIn('LABOPS_BROWSER_SETUP_ENABLED', compose)
        self.assertIn('proxy_set_header X-LabOps-Local-Setup 1', nginx)
        self.assertNotIn('proxy_set_header X-Setup-Token', nginx)

    def test_forbidden_secret_or_tenant_value_absent_when_supplied(self):
        values = [value for name in ('LABOPS_FORBIDDEN_SECRET_VALUE', 'LABOPS_FORBIDDEN_TENANT_VALUE')
                  if (value := os.environ.get(name, ''))]
        if not values:
            self.skipTest('No external secret or tenant value supplied')
        matches = []
        for path in ROOT.rglob('*'):
            if not path.is_file() or '.git' in path.parts:
                continue
            try:
                text = path.read_text()
            except UnicodeDecodeError:
                continue
            for value in values:
                if value.casefold() in str(path.relative_to(ROOT)).casefold() or value.casefold() in text.casefold():
                    matches.append(str(path.relative_to(ROOT)))
                    break
        self.assertEqual(matches, [])

    def test_javascript_syntax(self):
        for path in (ROOT / 'api/server.js', ROOT / 'nginx/html/shared.js', ROOT / 'scripts/demo-server.js'):
            subprocess.run(['node', '--check', str(path)], check=True, capture_output=True, text=True)

    @unittest.skipUnless(__import__('shutil').which('terraform'), 'terraform is not installed')
    def test_terraform_profile_is_static_validated_and_execution_is_guarded(self):
        subprocess.run(['terraform', 'fmt', '-check', '-recursive', str(ROOT / 'proxmox/terraform')],
                       check=True, capture_output=True, text=True)
        makefile = (ROOT / 'Makefile').read_text()
        self.assertIn("TF_ACK)\" = 'PLAN DISPOSABLE LAB'", makefile)
        self.assertIn("TF_ACK)\" = 'APPLY DISPOSABLE LAB'", makefile)
        self.assertIn("TF_ACK)\" = 'DESTROY DISPOSABLE LAB'", makefile)
        execution_lines = [line for line in makefile.splitlines() if 'terraform -chdir=' in line]
        self.assertTrue(execution_lines)
        self.assertTrue(all('-auto-approve' not in line and 'purge' not in line for line in execution_lines))
        versions = (ROOT / 'proxmox/terraform/profiles/disposable-lab/versions.tf').read_text()
        self.assertIn('state/disposable-lab.tfstate', versions)
        self.assertFalse(any((ROOT / 'proxmox/terraform').rglob('*.tfstate')))

    def test_deletion_ui_requires_stopped_selection_and_exact_phrases(self):
        source = (ROOT / 'nginx/html/shared.js').read_text()
        self.assertIn('v.status === "stopped"', source)
        self.assertIn('DELETE VM ${selected[0]}', source)
        self.assertIn('DELETE VMS ${selected.join(",")}', source)
        self.assertIn('Templates and image builds are excluded', source)


if __name__ == '__main__':
    unittest.main()
