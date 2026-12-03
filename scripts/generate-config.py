#!/usr/bin/env python3
"""Generate private local configuration without printing secret values."""
from pathlib import Path
import argparse
import hashlib
import json
import secrets
import stat

parser = argparse.ArgumentParser()
parser.add_argument('--root', default=str(Path(__file__).resolve().parents[1]))
parser.add_argument('--force', action='store_true')
args = parser.parse_args()
root = Path(args.root)
target = root / '.env'
bootstrap = root / 'guacamole' / 'init' / '02-bootstrap.sql'
console_map = root / 'config' / 'console-credentials.json'
guest_map = root / 'config' / 'guest-credentials.json'
private_paths = (target, bootstrap, console_map, guest_map)
existing = [path for path in private_paths if path.exists()]
if existing and not args.force:
    names = ', '.join(str(path.relative_to(root)) for path in existing)
    raise SystemExit(f'Refusing to overwrite generated private files: {names}; use --force explicitly')

values = {
    'PLATFORM_API_KEY': secrets.token_urlsafe(36),
    'LABOPS_SETUP_TOKEN': secrets.token_urlsafe(36),
    'GUAC_ADMIN_PASSWORD': secrets.token_urlsafe(36),
    'GUAC_DB_PASSWORD': secrets.token_urlsafe(36),
}
lines = []
for line in (root / '.env.example').read_text().splitlines():
    key = line.split('=', 1)[0]
    if key in values:
        line = f'{key}={values[key]}'
    lines.append(line)
target.write_text('\n'.join(lines) + '\n')

# Guacamole JDBC authentication hashes password bytes followed by the uppercase hex salt text.
salt = secrets.token_bytes(32)
salt_hex = salt.hex().upper()
digest = hashlib.sha256(values['GUAC_ADMIN_PASSWORD'].encode('utf-8') + salt_hex.encode('ascii')).digest()
username = 'labops-broker'
bootstrap.parent.mkdir(parents=True, exist_ok=True)
bootstrap.write_text(f"""-- Generated locally. Never commit this file.
INSERT INTO guacamole_entity (name, type) VALUES ('{username}', 'USER');
INSERT INTO guacamole_user (entity_id, password_hash, password_salt, password_date)
SELECT entity_id, decode('{digest.hex().upper()}', 'hex'), decode('{salt_hex}', 'hex'), CURRENT_TIMESTAMP
FROM guacamole_entity WHERE name = '{username}' AND type = 'USER';
INSERT INTO guacamole_system_permission (entity_id, permission)
SELECT entity_id, permission::guacamole_system_permission_type
FROM (VALUES
  ('{username}', 'CREATE_CONNECTION'),
  ('{username}', 'CREATE_USER')
) permissions (username, permission)
JOIN guacamole_entity ON permissions.username = guacamole_entity.name AND guacamole_entity.type = 'USER';
INSERT INTO guacamole_user_permission (entity_id, affected_user_id, permission)
SELECT e.entity_id, u.user_id, permission::guacamole_object_permission_type
FROM (VALUES
  ('{username}', '{username}', 'READ'),
  ('{username}', '{username}', 'UPDATE'),
  ('{username}', '{username}', 'ADMINISTER')
) permissions (username, affected_username, permission)
JOIN guacamole_entity e ON permissions.username = e.name AND e.type = 'USER'
JOIN guacamole_entity affected ON permissions.affected_username = affected.name AND affected.type = 'USER'
JOIN guacamole_user u ON u.entity_id = affected.entity_id;
""")
console_map.parent.mkdir(parents=True, exist_ok=True)
console_map.write_text(json.dumps({}, indent=2) + '\n')
guest_map.write_text(json.dumps({'schemaVersion': 1, 'references': {}}, indent=2) + '\n')
for path in private_paths:
    path.chmod(stat.S_IRUSR | stat.S_IWUSR)
print('Generated .env, Guacamole broker bootstrap, and empty console/guest credential maps with mode 0600; secret values were not printed.')
