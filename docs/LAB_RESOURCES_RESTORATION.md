# Lab Resources restoration provenance and boundary

## Source provenance

- Immutable original revision: `bfa1cb9e8b4a43b613842bafb5d051ff21dea936`.
- Original browser workflow: `nginx/html/templates.html:221-290,653-721,1172-1212` — category tabs; DVWA and Juice Shop cards; status dots; Start, Stop, and Open controls; status refresh.
- Original backend workflow: `api/server.js:403-488,1876-1885` — fixed two-resource table plus status/start/stop handlers.
- Safety adaptation: the original backend mounted the host Docker socket and created/deleted containers from hard-coded public images. That control architecture was not restored.

## Restored workflow

In the redesigned interface these cards are the **Apps** tab of Library, and an unregistered resource shows its state with no action buttons instead of disabled ones ([INTERFACE_GUIDE.md](INTERFACE_GUIDE.md)). The candidate preserves the original resource names, descriptions, tags, category tabs, status indicators, and Start/Stop/Open interaction. `dvwa` and `juice-shop` are the only accepted IDs. The default is honest and inert: both cards show `unconfigured`, no open URL is emitted, and all actions are disabled.

An operator may explicitly register either fixed ID with an HTTPS open URL and bind one external HTTPS provider origin. LabOps then reads real provider state. Start/stop additionally requires the separate action gate, an authenticated administrator session, same-origin/CSRF validation, an exact confirmation phrase, and a state preflight. Browser requests cannot select a provider URL, image, container, executable, or arbitrary resource ID.

Provider contract:

- `GET /v1/resources/{dvwa|juice-shop}`
- `POST /v1/resources/{dvwa|juice-shop}/actions/{start|stop}`
- response: `{ "id": "<exact registered ID>", "state": "running|stopped|starting|stopping" }`
- server-to-server bearer authentication and verified TLS are mandatory; a private CA file is optional.

The repository now includes the independently runnable `scripts/lab-resources-provider.js`. It accepts only these fixed routes, invokes only container inspect/start/stop, and loads an owner-private registry of full immutable container IDs. Every request re-inspects the exact ID and requires both `com.labops.resource-provider.owner=<providerId>` and `com.labops.resource-provider.resource=<fixed-id>` to match before reading state or acting. It has no create, delete, pull, exec, image, registration, or arbitrary Docker API route.

The provider is a separate operator boundary, not part of the LabOps API image or Compose service. LabOps must never receive a Docker socket. The provider needs Node.js 20+, the Docker CLI, verified HTTPS key/certificate files, an owner-private bearer token and registry, and engine access to the already-existing registered containers. Ordinary shared Docker-socket membership is effectively broad host privilege even though the provider code is narrow; prefer a dedicated rootless engine/context containing only these containers or an authorization layer restricted to inspect/start/stop on the registered IDs. The operator must create and label the containers outside this project. Container creation/deletion and DVWA/Juice Shop deployment are deliberately not restored.

Copy `config/lab-resources-provider.example.json` to the ignored `config/lab-resources-provider.json`, replace the provider ID and full 64-character container IDs, and set mode `0600`. The registered containers must already carry the two labels above. Start the provider independently with:

```bash
export LABOPS_RESOURCE_PROVIDER_REGISTRY_FILE=/owner-private/lab-resources-provider.json
export LABOPS_RESOURCE_PROVIDER_TLS_KEY_FILE=/owner-private/provider.key
export LABOPS_RESOURCE_PROVIDER_TLS_CERT_FILE=/owner-private/provider.crt
export LABOPS_RESOURCE_PROVIDER_BIND_ADDRESS=127.0.0.1
export LABOPS_RESOURCE_PROVIDER_PORT=9444
# Inject LABOPS_RESOURCE_PROVIDER_TOKEN through the reviewed service secret store.
node scripts/lab-resources-provider.js
```

Do not put the token in the registry, command line, shell history, or repository. The key and registry must deny group/other access. Loopback is the default; use a private authenticated ingress or private network only after separately reviewing exposure and certificate trust.

## Exact tested boundary

`tests/test_lab_resources.py` retains the hermetic contract/browser checks. `tests/test_lab_resources_provider.py` additionally generates a disposable CA, starts the real provider and LabOps on loopback, and creates two uniquely named containers from the already-present benign `alpine:latest` image. It never pulls an image or launches either vulnerable application. It verifies:

- verified-HTTPS provider status/start/stop on the exact immutable fixture ID;
- denial when the immutable ID exists but its ownership label does not match;
- real fixed-path LabOps status/start/stop integration for registered DVWA and honest unconfigured Juice Shop state;
- bearer forwarding without browser disclosure;
- service-key mutation rejection, owner-session requirement, CSRF, payload-field rejection, exact confirmation, and stopped-state preflight;
- exact `GET /v1/resources/dvwa` and `POST /v1/resources/dvwa/actions/start` dispatch with an empty request body;
- browser rendering of both original cards, disabled unconfigured actions, confirmation dialog, accepted start, refreshed running status, and enabled Stop control.

The actual-provider test removes only its newly created, uniquely named fixture containers. It does not pull images, delete volumes, or touch pre-existing containers. This proves the real provider implementation and full LabOps provider path against a local Docker fixture. It does **not** deploy DVWA/Juice Shop, prove either open URL, register a real resource, choose a production engine privilege model, or approve a non-loopback listener. Those remain operator decisions.

## Local execution evidence

On 2026-11-23, with Docker Desktop 4.90.0 / Engine 29.7.2 and the pre-existing `alpine:latest` image, the actual-provider plus existing Lab Resources tests passed **3/3**. The complete `make validate` suite passed **107 tests with 1 skipped**; the skip was the optional externally supplied forbidden-secret/tenant fixture. Gitleaks scanned the working tree and complete local Git history with no leaks. Fixture cleanup left no container matching `labops-provider-test-*`. No vulnerable application, image pull, live LabOps service, VM, SSH target, or public listener was used.
