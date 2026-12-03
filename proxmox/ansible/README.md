# Operator-run guest preparation

These workflows are packaged for an operator to run against a **disposable guest**. They are not API features and have not been validated against a real guest in this repository. The LabOps API has no arbitrary guest-command or QEMU guest-exec endpoint.

## Workflow matrix

| Workflow | Entrypoint | Mutates guest | Gate | Validation state |
| --- | --- | --- | --- | --- |
| WinRM HTTPS bootstrap | `proxmox/guest-preparation/Bootstrap-WinRMHttps.ps1` inside Windows guest | Yes | Administrator session plus PowerShell confirmation / `-WhatIf` | Static review only |
| Windows preparation | `scripts/guest-preparation.py windows-prepare` | Yes | Exact `PREPARE WINDOWS GUEST <host>` plus `--execute` | Static and mocked runner tests only |
| Windows generalization | `scripts/guest-preparation.py windows-generalize` | **Yes; Sysprep shuts down the guest** | Exact `GENERALIZE WINDOWS GUEST <host>` plus `--execute` | Static and mocked runner tests only |
| Linux preparation | `scripts/guest-preparation.py linux-prepare` | Yes | Exact `PREPARE LINUX GUEST <host>` plus `--execute` | Static and mocked runner tests only |
| Linux generalization | None | — | — | Not restored: no bounded source-backed original workflow was found |
| Proxmox template conversion | LabOps Image factory UI | Yes | Stopped build VM and `FINALIZE TEMPLATE <id>` | Hermetic API adapter tests |

Linux preparation remains a small clean-product counterpart (QEMU agent, OpenSSH service, no authentication-policy changes). It is not claimed as original parity. No Linux generalization workflow was source-backed, so none was invented.

## 1. Bootstrap WinRM HTTPS inside a disposable Windows guest

Copy `Bootstrap-WinRMHttps.ps1` into the guest through an operator-reviewed channel. Open an elevated PowerShell session **inside that guest** and review the planned changes first:

```powershell
.\Bootstrap-WinRMHttps.ps1 -DnsName image-01.lab.example -RemoteAddress 192.0.2.0/24 -WhatIf
```

Then run the same command without `-WhatIf` only after reviewing it. The script:

- creates or uses a Server Authentication certificate in `LocalMachine\My`;
- creates a non-exportable 3072-bit key when it owns the certificate;
- will remove only a certificate carrying its exact ownership marker, and only with `-ReplaceLabOpsOwnedCertificate`;
- refuses to replace a listener that uses another certificate;
- enables only WinRM HTTPS and a Domain/Private firewall rule scoped by `-RemoteAddress`;
- disables Basic authentication and unencrypted WinRM transport;
- does not disable Defender, UAC, Windows Firewall profiles, updates, or other protections.

For a CA-issued certificate, pass its 40-character thumbprint with `-CertificateThumbprint`. Configure the Ansible control host to trust the issuing CA. Do not set certificate validation to `ignore`.

## 2. Keep inventory and credentials private

Use a private inventory file outside Git. Configure one host alias per execution, WinRM HTTPS port `5986`, `ansible_winrm_scheme: https`, and `ansible_winrm_server_cert_validation: validate`. Supply credentials through an encrypted Ansible Vault or another reviewed credential provider. This project deliberately provides no password command-line example because command lines, shell history, and process listings are not secret stores.

The Windows preparation playbook optionally consumes:

- `qemu_guest_agent_msi`: an operator-provided local guest path or reviewed share;
- `virtio_driver_root`: an operator-provided guest directory containing reviewed drivers;
- `enable_remote_desktop`: defaults to `false`; when true, it enables NLA and only the built-in RDP firewall group.

It does not download packages or change Defender, UAC, update, credential, or firewall-profile policy.

## 3. Review, then explicitly execute one host

Omitting `--execute` records review intent and does not invoke Ansible:

```bash
python3 scripts/guest-preparation.py windows-prepare \
  --inventory /private/path/inventory.yml \
  --target image-01 \
  --ack 'PREPARE WINDOWS GUEST image-01'
```

After reviewing the target, inventory, certificate trust, and playbook, add `--execute`. Generalization uses the separate destructive phrase:

```bash
python3 scripts/guest-preparation.py windows-generalize \
  --inventory /private/path/inventory.yml \
  --target image-01 \
  --ack 'GENERALIZE WINDOWS GUEST image-01' \
  --execute
```

The runner always adds `--limit <target>`, suppresses Ansible stdout/stderr rather than risk retaining credentials, and writes only structured lifecycle metadata to `.labops/guest-preparation.jsonl`. The directory is mode `0700`, records are mode `0600`, and records contain no inventory path, acknowledgement, command output, or credential value. A failure intentionally reports only an exit code; inspect the guest through the reviewed console rather than weakening output suppression.

After Windows generalization, verify the guest is stopped in the hypervisor and review Sysprep logs through the guest console before using the UI's `FINALIZE TEMPLATE <id>` operation. Template conversion does not prove that preparation or Sysprep succeeded.

## Validation boundary

`make validate` performs static checks and invokes a mocked subprocess boundary. It never runs these PowerShell or Ansible mutation workflows, connects to a guest, or executes remote commands. Real disposable-guest acceptance remains required before calling the workflow live-verified.
