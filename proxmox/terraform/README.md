# Disposable lab desired state

This directory restores count-based, stateful provisioning as an **operator-run** workflow. It is separate from the LabOps API task store. The `disposable-lab` root owns one isolated local state file and uses a reusable VM module for workstation, unmanaged-workstation, and server counts.

Nothing here runs automatically. `make terraform-check` only formats/checks source. The `terraform-plan`, `terraform-apply`, and `terraform-destroy` targets print the exact command and exit unless the operator supplies the typed acknowledgement shown by `make help`. They never add `-auto-approve` and never use arbitrary purge flags.

## Prepare

1. Copy `profiles/disposable-lab/terraform.tfvars.example` to the ignored `terraform.tfvars` beside it.
2. Use a dedicated least-privilege token and a disposable lab node/storage/bridge. Keep each template outside all managed ID ranges.
3. Review counts, reserved ranges, `start_after_apply = false`, and the local backend path `state/disposable-lab.tfstate`.
4. Run `terraform -chdir=proxmox/terraform/profiles/disposable-lab init` yourself when provider installation is approved.
5. Run `make terraform-plan TF_ACK='PLAN DISPOSABLE LAB'`; inspect the saved plan before any apply.
6. Run `make terraform-apply TF_ACK='APPLY DISPOSABLE LAB'` only after approval. This consumes the reviewed saved plan.

## Stateful teardown

`make terraform-destroy TF_ACK='DESTROY DISPOSABLE LAB'` invokes an interactive destroy against only this profile's isolated state. Do not delete or move the state first. Review the destroy plan and answer Terraform's own prompt. If execution is interrupted or an outcome is uncertain, stop and reconcile state with the provider before retrying. Never substitute API bulk deletion for Terraform destroy when Terraform owns the resources.

The web/API deletion workflow is for stopped, explicitly allowlisted QEMU VMs that are not template/build IDs. Bulk requests preflight every selected VM before dispatch and retain an uncertain durable task if submission does not return a reliable task ID.
