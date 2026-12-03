output "managed_vm_ids" {
  description = "VM IDs in this isolated state, grouped by desired-state profile."
  value = {
    workstations           = module.workstations.vm_ids
    unmanaged_workstations = module.unmanaged_workstations.vm_ids
    servers                = module.servers.vm_ids
  }
}
