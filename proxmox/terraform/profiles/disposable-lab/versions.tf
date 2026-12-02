terraform {
  required_version = ">= 1.5.0"

  backend "local" {
    path = "state/disposable-lab.tfstate"
  }

  required_providers {
    proxmox = {
      source  = "bpg/proxmox"
      version = "~> 0.50"
    }
  }
}
