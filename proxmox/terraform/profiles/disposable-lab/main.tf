provider "proxmox" {
  endpoint  = var.proxmox_endpoint
  api_token = "${var.proxmox_token_id}=${var.proxmox_token_secret}"
}

module "workstations" {
  source = "../../modules/lab-vm"

  profile_name   = "workstations"
  name_prefix    = "lab-workstation"
  node_name      = var.node_name
  template_vm_id = var.workstation_template_id
  instance_count = var.workstation_count
  base_vm_id     = var.workstation_base_id
  max_vm_id      = var.workstation_max_id
  datastore_id   = var.datastore_id
  network_bridge = var.network_bridge
  cores          = var.workstation_cores
  memory_mb      = var.workstation_memory_mb
  disk_size_gb   = var.workstation_disk_size_gb
  started        = var.start_after_apply
  tags           = ["workstation"]
}

module "unmanaged_workstations" {
  source = "../../modules/lab-vm"

  profile_name   = "unmanaged-workstations"
  name_prefix    = "lab-unmanaged"
  node_name      = var.node_name
  template_vm_id = var.unmanaged_template_id
  instance_count = var.unmanaged_count
  base_vm_id     = var.unmanaged_base_id
  max_vm_id      = var.unmanaged_max_id
  datastore_id   = var.datastore_id
  network_bridge = var.network_bridge
  cores          = var.workstation_cores
  memory_mb      = var.workstation_memory_mb
  disk_size_gb   = var.workstation_disk_size_gb
  started        = var.start_after_apply
  tags           = ["workstation", "unmanaged"]
}

module "servers" {
  source = "../../modules/lab-vm"

  profile_name   = "servers"
  name_prefix    = "lab-server"
  node_name      = var.node_name
  template_vm_id = var.server_template_id
  instance_count = var.server_count
  base_vm_id     = var.server_base_id
  max_vm_id      = var.server_max_id
  datastore_id   = var.datastore_id
  network_bridge = var.network_bridge
  cores          = var.server_cores
  memory_mb      = var.server_memory_mb
  disk_size_gb   = var.server_disk_size_gb
  started        = var.start_after_apply
  tags           = ["server"]
}
