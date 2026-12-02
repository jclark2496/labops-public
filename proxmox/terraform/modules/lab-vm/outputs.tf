output "vm_ids" {
  description = "VM IDs managed by this profile."
  value       = proxmox_virtual_environment_vm.this[*].vm_id
}
