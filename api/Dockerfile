FROM node:20.18-alpine@sha256:053c1d99e608fe9fa0db6821edd84276277c0a663cd181f4a3e59ee20f5f07ea
LABEL description="LabOps operations API"
ARG LABOPS_VERSION=
ARG LABOPS_COMMIT=
ARG LABOPS_BUILT_AT=
ENV LABOPS_VERSION=${LABOPS_VERSION} LABOPS_COMMIT=${LABOPS_COMMIT} LABOPS_BUILT_AT=${LABOPS_BUILT_AT}
WORKDIR /app
ARG ANSIBLE_CORE_VERSION=2.19.15
ARG ANSIBLE_WINDOWS_VERSION=3.9.2
ARG PYWINRM_VERSION=0.5.0
ARG REQUESTS_NTLM_VERSION=1.3.0
ARG PYSPNEGO_VERSION=0.12.4
RUN apk add --no-cache python3 py3-pip openssh-client sshpass \
    && python3 -m pip install --no-cache-dir --break-system-packages \
      "ansible-core==${ANSIBLE_CORE_VERSION}" \
      "pywinrm==${PYWINRM_VERSION}" \
      "requests-ntlm==${REQUESTS_NTLM_VERSION}" \
      "pyspnego==${PYSPNEGO_VERSION}" \
    && ansible-galaxy collection install \
      "ansible.windows:${ANSIBLE_WINDOWS_VERSION}" \
      --collections-path /usr/share/ansible/collections \
    && rm -rf /root/.ansible /root/.cache \
    && install -d -m 0700 -o node -g node /var/lib/labops \
    && install -d -m 0755 -o node -g node /srv/labops-web
COPY --chown=node:node api/server.js ./server.js
COPY --chown=node:node api/sophos.js api/fusion-policies.js api/fusion-controls.js ./
COPY --chown=node:node api/ai-activity.js api/ai-http-ingest.js api/ai-pilot.js api/fusion-simulations.js ./
COPY --chown=node:node api/fusion-pilot.js ./
COPY --chown=node:node api/sim/ ./sim/
COPY --chown=node:node api/fusion-batch-evidence.js api/guest-session.js ./
COPY --chown=node:node api/detect-pack-catalog.js api/detect-pack-install.js api/detect-schedules.js api/container-log-variety.js api/fusion-readback.js api/ai-defense-findings.js api/fusion-licenses.js api/sim-settings.js api/demo-data.js ./
COPY --chown=node:node api/version.js api/updates.js api/preview-sophos.js ./
COPY --chown=node:node api/media.js ./
COPY --chown=node:node api/easy-signin.js ./
COPY --chown=node:node api/vendor/ ./vendor/
COPY --chown=node:node VERSION /app/VERSION
COPY --chown=node:node CHANGELOG.md /app/CHANGELOG.md
COPY --chown=node:node detect-pack/manifest.json /detect-pack/manifest.json
COPY --chown=node:node nginx/html/ai-event.js /nginx/html/
# The web UI ships in the same image so upgrades and rollbacks keep the UI and API in step.
COPY --chown=node:node nginx/html/ ./ui/
COPY --chown=node:node scripts/setup-pairing.js scripts/setup-network-owner.js ./
COPY --chown=node:node scripts/lab-bench-guest-runner.js /scripts/lab-bench-guest-runner.js
COPY --chown=node:node scripts/guest-diagnostics.js /scripts/
COPY --chown=node:node proxmox/ansible/lab-bench-configure.yml /proxmox/ansible/lab-bench-configure.yml
COPY --chown=node:node proxmox/ansible/files/labops_signed_in.ps1 proxmox/ansible/files/labops_return_to_console.ps1 /proxmox/ansible/files/
COPY --chown=node:node proxmox/ansible/generalize-windows.yml /proxmox/ansible/generalize-windows.yml
COPY --chown=node:node proxmox/ansible/guest-sign-in-check.yml /proxmox/ansible/guest-sign-in-check.yml
COPY --chown=node:node proxmox/ansible/sophos-install-windows.yml /proxmox/ansible/sophos-install-windows.yml
COPY --chown=node:node proxmox/ansible/sophos-inspect-windows.yml /proxmox/ansible/
COPY --chown=node:node proxmox/ansible/files/sophos_inspect.ps1 /proxmox/ansible/files/
COPY --chown=node:node proxmox/ansible/sophos-install-linux.yml /proxmox/ansible/sophos-install-linux.yml
COPY --chown=node:node proxmox/ansible/guest-sign-in-check-linux.yml /proxmox/ansible/guest-sign-in-check-linux.yml
COPY --chown=node:node proxmox/ansible/image-user-*.yml /proxmox/ansible/
COPY --chown=node:node proxmox/ansible/files/image_local_user.py /proxmox/ansible/files/image_local_user.py
COPY --chown=node:node proxmox/ansible/vm-accounts-*.yml /proxmox/ansible/
COPY --chown=node:node proxmox/ansible/files/vm_accounts.py proxmox/ansible/files/vm_accounts.ps1 /proxmox/ansible/files/
COPY --chown=node:node proxmox/ansible/software-chrome-windows.yml proxmox/ansible/software-chrome-inspect-windows.yml /proxmox/ansible/
COPY --chown=node:node proxmox/ansible/files/software_chrome.ps1 /proxmox/ansible/files/
# Generic installer job: the playbooks and the guest scripts that download, verify and run any saved installer.
COPY --chown=node:node proxmox/ansible/software-install-windows.yml proxmox/ansible/software-install-linux.yml /proxmox/ansible/
COPY --chown=node:node proxmox/ansible/files/software_install.sh proxmox/ansible/files/software_install.ps1 /proxmox/ansible/files/
# Detection Pack (LabOpsDetect) hookup: the shared catalog module beside the guest runner, the two new
# playbooks + their helper, and the pack payload the software-labops-detect role deploys to the VM.
COPY --chown=node:node api/detect-pack-catalog.js /scripts/detect-pack-catalog.js
COPY --chown=node:node proxmox/ansible/software-labops-detect-windows.yml proxmox/ansible/run-detections-windows.yml /proxmox/ansible/
COPY --chown=node:node proxmox/ansible/files/labops_detect.ps1 /proxmox/ansible/files/
# Console session check (read-only): who is signed in at a VM's console, and is it locked.
COPY --chown=node:node proxmox/ansible/session-check-windows.yml /proxmox/ansible/
COPY --chown=node:node proxmox/ansible/files/session_check.ps1 /proxmox/ansible/files/
COPY --chown=node:node detect-pack/ /detect-pack/
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=6 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "server.js"]
