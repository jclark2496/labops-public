# Trusted LAN HTTPS operator guide

LabOps LAN mode is a named HTTPS reverse-proxy deployment. Caddy is the only
service published on the approved LAN address; nginx remains loopback-bound,
and the API, Guacamole, guacd, and database are not published. The Caddyfile
sets the officially supported global `skip_install_trust` option, so the
container does not attempt to install its local root CA. Certificate trust is
an explicit client-administration step, never part of `make up`.

Official Caddy references:

- `skip_install_trust` global option: <https://caddyserver.com/docs/caddyfile/options#skip-install-trust>
- `tls internal` and local-root behavior: <https://caddyserver.com/docs/caddyfile/directives/tls#internal>

## 1. Review the exact route before starting

Use one hostname that clients resolve to the already-approved LAN address. Do
not use an IP address in the browser when the certificate names a hostname.
Do not change DNS, router, firewall, or host trust as part of these commands.

Required private `.env` values for LAN pairing mode:

```dotenv
LAB_BIND_ADDRESS=127.0.0.1
LABOPS_LAN_BIND_ADDRESS=192.0.2.10
LABOPS_HTTPS_PORT=443
LABOPS_LAN_HOST=labops.example.lan
LABOPS_SETUP_MODE=pairing
LABOPS_PUBLIC_ORIGIN=https://labops.example.lan
LABOPS_SETUP_ALLOWED_ORIGINS=https://labops.example.lan
LABOPS_SECURE_COOKIES=true
LABOPS_DEMO_MODE=false
LABOPS_MUTATIONS_ENABLED=false
```

When a non-default HTTPS port is used, include it in all three origin/host
values, for example `labops.example.lan:19443` for `LABOPS_LAN_HOST` and
`https://labops.example.lan:19443` for the origin values. Validate without
starting containers:

```bash
docker compose -f docker-compose.yml -f compose.lan.yml config --quiet
docker compose -f docker-compose.yml -f compose.lan.yml config > /dev/null
```

Start or update only the isolated, approved deployment:

```bash
docker compose -f docker-compose.yml -f compose.lan.yml up -d
```

## 2. Export and authenticate the public root

The public root is stored in Caddy's named data volume at
`/data/caddy/pki/authorities/local/root.crt`. Export only that certificate;
never export `root.key`, intermediates' private keys, the Caddy data volume,
or application secrets.

```bash
mkdir -p .labops/lan-public
chmod 700 .labops/lan-public
docker compose -f docker-compose.yml -f compose.lan.yml \
  cp caddy:/data/caddy/pki/authorities/local/root.crt \
  .labops/lan-public/labops-caddy-root.crt
chmod 644 .labops/lan-public/labops-caddy-root.crt
openssl x509 -in .labops/lan-public/labops-caddy-root.crt \
  -noout -subject -issuer -serial -dates -fingerprint -sha256
```

Record the SHA-256 fingerprint over a separate authenticated channel. On each
client, calculate the same command locally and compare every hexadecimal pair
before approving trust. A fingerprint mismatch is a hard stop.

Prove hostname and TLS trust without changing system trust:

```bash
curl --fail --show-error --silent \
  --cacert /path/to/labops-caddy-root.crt \
  --resolve labops.example.lan:443:192.0.2.10 \
  https://labops.example.lan/api/setup/status
```

This proves the supplied CA validates the named route. It does not prove that
the operating system or a normal browser trusts that CA.

## 3. Client trust is a separate approval gate

Importing a private root allows it to authenticate certificates issued by that
CA. Perform this only after the operator approves the exact client, trust
scope, root subject, and SHA-256 fingerprint. LabOps does not run these
commands automatically.

- **macOS:** use Keychain Access to import the `.crt` into the explicitly
  chosen keychain, inspect its fingerprint, and approve trust only for the
  intended clients. Do not run `security add-trusted-cert` without a separate
  approval. Remove the certificate from the same keychain during teardown.
- **Windows:** use Certificate Manager for the intended user or managed-device
  policy, select Trusted Root Certification Authorities only after fingerprint
  verification, and remove the exact certificate during teardown. Do not use
  the machine store unless machine-wide trust is explicitly approved.
- **Linux:** browser and OS trust stores vary. Prefer an administrator-managed
  distribution mechanism. Firefox may use its own Authorities store; Chromium
  commonly follows the platform/NSS policy. Verify the exact root fingerprint
  in the selected store and document removal.

After approved trust enrollment, use a fresh normal browser profile and open
only the named origin. The address bar must show HTTPS without an interstitial;
do not click through a certificate warning. Generate a one-use pairing code
locally with `make lan-pairing`, enter it only at that origin, create the first
administrator, sign out, sign back in, and review Settings. Keep mutations off
until a dedicated Proxmox token has passed read-only acceptance.

## 4. Isolated acceptance without system trust changes

For disposable automated acceptance only, Chromium can be launched in a new
temporary user-data directory with `--ignore-certificate-errors-spki-list`
set to the Base64 SHA-256 SPKI hash of the exact current leaf certificate.
This is narrower than `--ignore-certificate-errors`: it applies only to that
public key and disappears with the temporary browser process/profile. It is
test evidence, not client trust enrollment and not production readiness.

Derive the exact served leaf SPKI hash without private-key access:

```bash
openssl s_client -connect 192.0.2.10:443 \
  -servername labops.example.lan </dev/null 2>/dev/null |
  openssl x509 -pubkey -noout |
  openssl pkey -pubin -outform DER |
  openssl dgst -sha256 -binary | openssl base64 -A
```

Never combine this with `--ignore-certificate-errors`, `ignoreHTTPSErrors`, a
certificate-warning click-through, an existing browser profile, or existing
account credentials. Recompute the SPKI hash after certificate/key rotation.

## Readiness gates

- **Finished:** Caddy skips automatic trust installation; named TLS route and
  public-root export/fingerprint procedure are documented; HTTPS can be proved
  with `curl --cacert`; pairing, login, logout, and Settings can be exercised
  against disposable state.
- **Needs explicit approval:** import the authenticated root into each real
  client trust store, then repeat the normal-browser journey with no flags.
- **Needs infrastructure input:** a dedicated read-only Proxmox API token,
  approved endpoint, private CA if applicable, and exact node/VM/storage scope.
- **Still acceptance-only:** real Proxmox diagnostics/inventory, real remote
  console path, and the original workflows listed in `docs/UI_RESTORATION.md`.