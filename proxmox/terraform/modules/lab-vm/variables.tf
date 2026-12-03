variable "profile_name" { type = string }
variable "name_prefix" { type = string }
variable "node_name" { type = string }
variable "template_vm_id" { type = number }
variable "instance_count" {
  type = number
  validation {
    condition     = var.instance_count >= 0 && var.instance_count <= 50 && floor(var.instance_count) == var.instance_count
    error_message = "instance_count must be an integer from 0 to 50."
  }
}
variable "base_vm_id" { type = number }
variable "max_vm_id" { type = number }
variable "datastore_id" { type = string }
variable "network_bridge" { type = string }
variable "cores" { type = number }
variable "memory_mb" { type = number }
variable "disk_size_gb" { type = number }
variable "disk_format" {
  type    = string
  default = "raw"
}
variable "cpu_type" {
  type    = string
  default = "host"
}
variable "os_type" {
  type    = string
  default = "win11"
}
variable "started" {
  type    = bool
  default = false
}
variable "tags" {
  type    = list(string)
  default = []
}
