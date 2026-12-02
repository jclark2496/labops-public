resource "proxmox_virtual_environment_vm" "this" {
  count = var.instance_count

  node_name = var.node_name
  vm_id     = var.base_vm_id + count.index
  name      = "${var.name_prefix}-${format("%02d", count.index + 1)}"
  tags      = concat(["labops-managed", var.profile_name], var.tags)
  started   = var.started

  clone {
    vm_id = var.template_vm_id
    full  = true
  }

  cpu {
    cores = var.cores
    type  = var.cpu_type
  }

  memory {
    dedicated = var.memory_mb
  }

  network_device {
    bridge = var.network_bridge
    model  = "virtio"
  }

  disk {
    datastore_id = var.datastore_id
    interface    = "scsi0"
    file_format  = var.disk_format
    size         = var.disk_size_gb
  }

  operating_system {
    type = var.os_type
  }

  lifecycle {
    precondition {
      condition     = var.base_vm_id + var.instance_count - 1 <= var.max_vm_id
      error_message = "The profile count exceeds its reserved VM ID range."
    }
    precondition {
      condition     = var.template_vm_id < var.base_vm_id || var.template_vm_id > var.max_vm_id
      error_message = "Template IDs must not overlap the managed VM ID range."
    }
  }
}
