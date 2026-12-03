# Original UI restoration inventory

> This is the record of the earlier restoration slice. The navigation and page layout it describes were replaced on `redesign/lab-library-flow`; see [INTERFACE_GUIDE.md](INTERFACE_GUIDE.md) for the current interface. The visual tokens, local fonts, icon, and the necessary differences below still apply.

Source of truth: immutable original revision `bfa1cb9e8b4a43b613842bafb5d051ff21dea936`. The original tree was inspected read-only. This document records only sanitized paths and UI behavior; it does not reproduce private configuration or excluded product content.

## Source-backed visual and workflow inventory

| Original surface | Original source evidence | Restored status |
| --- | --- | --- |
| Fixed translucent header with monospaced `LAB_OPS // page` wordmark, health badge, refresh state, and dropdown menu | `nginx/html/index.html`, `nginx/html/lab-manager.html`, `nginx/html/shared.css` | Restored with generic LabOps branding, session sign-out, safe page navigation, and synthetic/live badge. |
| Deep blue radial canvas, subtle grid, cyan/green status accents, glass panels, compact uppercase panel headers, monospace metadata, and short entry motion | `nginx/html/shared.css` | Restored from the original token values and component geometry. Excluded labels were removed. |
| Lab Manager / Lab Bench tab pair | `nginx/html/lab-manager.html` | Restored. Lab Manager opens the operations dashboard; Lab Bench opens approved template provisioning. |
| Lab Manager VM cards with state, address/resource metadata, connect/lifecycle actions, and destructive confirmation | `nginx/html/lab-manager.html` | Restored as the original wide rows with inline Connect RDP, gear, Reset, Reboot, Stop/Start, and Destroy controls. Mutations remain disabled unless the server gate is enabled, and destructive operations retain exact confirmation. |
| Dashboard composition: full-width VM workspace followed by compact node, service, and operations panels | `nginx/html/index.html`, `nginx/html/lab-manager.html` | Restored to keep the original VM rows and controls readable at desktop width. Container-admin and vendor-service panels were not carried over. |
| Template selection and VM provisioning | `nginx/html/index.html`, `nginx/html/lab-manager.html`, `nginx/html/templates.html` | Restored inline beneath the VM list using the clean API's allowlisted templates and guarded clone dialog; the expanded Lab Bench remains available. |
| Collapsible secondary panels and menu interactions | `nginx/html/lab-manager.html`, `nginx/html/shared.css` | Restored for the operations panel and menu; clicking outside closes the menu. |
| Original hex/circuit LabOps icon | `assets/icon.png` | Copied unchanged after visual and secret scan review; used in header and auth/onboarding dialogs. |
| Settings, storage/media, task activity, image/template lifecycle, and support pages | Original navigation plus `nginx/html/settings.html`, `nginx/html/templates.html` | Kept as useful clean-product pages and restyled inside the original visual system. |

## Necessary differences

1. Original vendor wordmarks, vendor-management panels, external vendor links, and vendor-specific state badges are removed.
2. Attack/simulation consoles, scenario authoring, red-tool navigation, vulnerable-lab shortcuts, and configuration toggles that weakened guests are removed. No replacement attack tool was created.
3. The original browser-held API key flow is replaced by the clean first-run username/password setup, HttpOnly session cookie, CSRF protection, logout, rate limiting, and session expiry.
4. Browser secret editing and live self-update controls remain replaced by reviewed local operator workflows. The UI displays only nonsecret status and instructions.
5. Original one-click guest bootstrapping/configuration is not restored because the clean backend intentionally keeps guest commands outside the API. Image preparation stays operator-run.
6. Container administration and direct hypervisor links are omitted; the clean product exposes bounded health status and allowlisted operations instead.
7. The original Google Fonts dependency is replaced by local copies of the same Outfit, Orbitron, and JetBrains Mono faces. The visual font roles and weights are preserved without a runtime third-party request.
8. The original gear opened a guest configuration/bootstrap surface that the clean backend intentionally does not implement. The restored gear opens supported snapshot management instead; Reset remains a separate inline control so the safe baseline-reset operation is not hidden.

## Remaining original UI pages not restored in this slice

- Full standalone original Settings form and its browser secret editor (intentionally excluded for safety).
- Standalone architecture/help/tour pages.
- The original full template-catalog configurator beyond source-backed clean clone and image-factory operations.
- Vendor endpoint management and all attack/simulation/scenario/tool pages (intentionally excluded product surface, not restoration backlog).

The current slice restores the main dashboard, global navigation, Lab Manager, Lab Bench entrypoint, original visual system, and original generic icon while retaining all current safe backend operations and authentication controls.

## Reproducible local preview

```bash
cd /path/to/labops-clean
make init-config                 # only when private local config is absent
LABOPS_MUTATIONS_ENABLED=true make demo
# open http://127.0.0.1:18080 and complete the private first-admin flow
```

The demo is loopback-only, deletes Proxmox connection variables before startup, and uses synthetic in-memory inventory. For repeatable screenshots, use a 1440×900 viewport and wait for `document.fonts.ready`, authenticated inventory rendering, and at least 500 ms of settled layout. Stop the foreground demo with Ctrl-C when finished; no preview server is intended to remain running.
