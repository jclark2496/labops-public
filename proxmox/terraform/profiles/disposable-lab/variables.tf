variable "proxmox_endpoint" {
  type        = string
  description = "HTTPS API endpoint."
  validation {
    condition     = can(regex("^https://", var.proxmox_endpoint))
    error_message = "proxmox_endpoint must use HTTPS."
  }
}
variable "proxmox_token_id" { type = string }
variable "proxmox_token_secret" {
  type      = string
  sensitive = true
}
variable "node_name" { type = string }
variable "datastore_id" { type = string }
variable "network_bridge" { type = string }
variable "workstation_template_id" { type = number }
variable "unmanaged_template_id" { type = number }
variable "server_template_id" { type = number }
variable "workstation_count" {
  type    = number
  default = 1
}
variable "unmanaged_count" {
  type    = number
  default = 0
}
variable "server_count" {
  type    = number
  default = 0
}
variable "workstation_base_id" {
  type    = number
  default = 200
}
variable "workstation_max_id" {
  type    = number
  default = 239
}
variable "unmanaged_base_id" {
  type    = number
  default = 240
}
variable "unmanaged_max_id" {
  type    = number
  default = 259
}
variable "server_base_id" {
  type    = number
  default = 260
}
variable "server_max_id" {
  type    = number
  default = 299
}
variable "workstation_cores" {
  type    = number
  default = 4
}
variable "workstation_memory_mb" {
  type    = number
  default = 8192
}
variable "workstation_disk_size_gb" {
  type    = number
  default = 80
}
variable "server_cores" {
  type    = number
  default = 4
}
variable "server_memory_mb" {
  type    = number
  default = 8192
}
variable "server_disk_size_gb" {
  type    = number
  default = 80
}
variable "start_after_apply" {
  type        = bool
  default     = false
  description = "Start managed guests after apply. Defaults off for safer review."
}
