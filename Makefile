SHELL := /bin/bash
.DEFAULT_GOAL := help
.PHONY: help install doctor check-config setup init-config setup-admin lan-pairing validate preflight demo preview preview-reset up down status logs terraform-check terraform-plan terraform-apply terraform-destroy guest-workflow-help wsl-review settings-status update-help
help:
	@printf '%s\n' 'LabOps' '  make install      Guided install (recommended): python3 scripts/install.py' '  make doctor       Check prerequisites and print the command that fixes anything missing' '  make setup        Generate private config and run offline validation' '  make init-config  Generate API, setup, database, and console-broker credentials' '  make setup-admin  Create the first browser administrator through a hidden local prompt' '  make lan-pairing  Generate a one-use pairing code in the Compose state volume' '  make demo         Run loopback-only synthetic demo (no Proxmox access)' '  make preview      Run the synthetic demo with throwaway state and changes enabled (UI review)' '  make preview-reset  Clear the preview state (administrator, settings, simulated history)' '  make validate     Run syntax and hermetic HTTPS adapter tests' '  make preflight    Run the test suite, then check config and Compose syntax' '  make up           Check config and Compose syntax, then start the stack' '  make down         Stop the stack' '  make guest-workflow-help  Show operator-run guest workflow entrypoint' '  make wsl-review       Review WSL prerequisites without changing the host' '  make settings-status  Show local settings with every secret masked' '  make update-help      Show staged update/rollback workflow; no live change' '  make terraform-check   Offline Terraform formatting/static checks only' '  make terraform-plan    Requires TF_ACK="PLAN DISPOSABLE LAB"' '  make terraform-apply   Requires TF_ACK="APPLY DISPOSABLE LAB"; uses saved plan' '  make terraform-destroy Requires TF_ACK="DESTROY DISPOSABLE LAB"; interactive'
install:
	@python3 scripts/install.py
doctor:
	@python3 scripts/doctor.py
setup: init-config validate
	@printf '%s\n' 'Setup complete. Review .env and config/console-credentials.json; no containers were pulled or started.'
init-config:
	@python3 scripts/generate-config.py
setup-admin:
	@python3 scripts/setup-admin.py
lan-pairing:
	@docker compose -f docker-compose.yml -f compose.lan.yml run --rm --no-deps --entrypoint node api /app/setup-pairing.js /var/lib/labops/setup-pairing.json
validate:
	@python3 tests/run_tests.py
	@node --test tests/*.test.js tests/sim/*.test.js
	@node --check api/server.js
	@node --check nginx/html/shared.js
	@node --check scripts/demo-server.js
	@node --check scripts/lab-bench-guest-runner.js
	@node --check scripts/lab-resources-provider.js
	@node --check scripts/setup-pairing.js
demo:
	@test -f .env || (echo 'Missing .env; run make init-config' >&2; exit 1)
	@set -a; source ./.env; set +a; node scripts/demo-server.js
preview:
	@bash scripts/preview.sh
preview-reset:
	@bash scripts/preview.sh --reset
# Starting the stack needs valid config, not the developer test suite.
check-config:
	@test -f .env || (echo 'Missing .env. Fix: make init-config' >&2; exit 1)
	@set -a; source ./.env; set +a; test "$$LABOPS_DEMO_MODE" = false || (echo 'Real stack requires LABOPS_DEMO_MODE=false in .env' >&2; exit 1)
	@docker compose config --quiet
preflight: validate check-config
up: check-config
	@set -a; source ./.env; set +a; docker compose up -d $$(test -n "$$LABOPS_API_IMAGE" || echo --build)
down:
	@docker compose down
status:
	@docker compose ps
logs:
	@docker compose logs --tail=200
guest-workflow-help:
	@python3 scripts/guest-preparation.py --help
	@printf '%s\n' 'Read proxmox/ansible/README.md. No guest action occurs without --execute and an exact per-host acknowledgement.'
wsl-review:
	@python3 scripts/wsl-bootstrap.py
settings-status:
	@python3 scripts/manage-settings.py status
update-help:
	@python3 scripts/platform-update.py --help
	@printf '%s\n' 'Start with review and a full locally available commit SHA. This workflow never activates or resets the live checkout.'
TF_ROOT := proxmox/terraform/profiles/disposable-lab
terraform-check:
	@terraform fmt -check -recursive proxmox/terraform
terraform-plan:
	@test "$(TF_ACK)" = 'PLAN DISPOSABLE LAB' || (echo 'Refusing: set TF_ACK="PLAN DISPOSABLE LAB"' >&2; exit 1)
	@terraform -chdir=$(TF_ROOT) plan -out=disposable-lab.tfplan
terraform-apply:
	@test "$(TF_ACK)" = 'APPLY DISPOSABLE LAB' || (echo 'Refusing: set TF_ACK="APPLY DISPOSABLE LAB"' >&2; exit 1)
	@test -f $(TF_ROOT)/disposable-lab.tfplan || (echo 'Missing reviewed disposable-lab.tfplan; run the guarded plan target first' >&2; exit 1)
	@terraform -chdir=$(TF_ROOT) apply disposable-lab.tfplan
terraform-destroy:
	@test "$(TF_ACK)" = 'DESTROY DISPOSABLE LAB' || (echo 'Refusing: set TF_ACK="DESTROY DISPOSABLE LAB"' >&2; exit 1)
	@terraform -chdir=$(TF_ROOT) destroy
