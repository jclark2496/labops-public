#requires -RunAsAdministrator
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [ValidatePattern('^[A-Fa-f0-9]{40}$')]
    [string]$CertificateThumbprint,

    [ValidatePattern('^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$')]
    [string]$DnsName = $env:COMPUTERNAME,

    [ValidateRange(1, 65535)]
    [int]$Port = 5986,

    [ValidatePattern('^[A-Za-z0-9:./,-]+$')]
    [string]$RemoteAddress = 'LocalSubnet',

    [switch]$ReplaceLabOpsOwnedCertificate
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ownerMarker = 'LabOps operator-owned WinRM HTTPS'
$ruleName = "LabOps WinRM HTTPS $Port"

function Get-OwnedCertificate {
    Get-ChildItem Cert:\LocalMachine\My |
        Where-Object { $_.FriendlyName -eq $ownerMarker } |
        Sort-Object NotAfter -Descending |
        Select-Object -First 1
}

if ($CertificateThumbprint) {
    $certificate = Get-Item "Cert:\LocalMachine\My\$CertificateThumbprint" -ErrorAction Stop
    if (-not $certificate.HasPrivateKey) {
        throw 'The supplied certificate must have a private key in LocalMachine\My.'
    }
    $serverAuthOid = '1.3.6.1.5.5.7.3.1'
    if ($certificate.EnhancedKeyUsageList.ObjectId.Value -notcontains $serverAuthOid) {
        throw 'The supplied certificate is not valid for Server Authentication.'
    }
} else {
    $certificate = Get-OwnedCertificate
    if ($certificate -and $certificate.NotAfter -le (Get-Date).AddDays(14)) {
        if (-not $ReplaceLabOpsOwnedCertificate) {
            throw 'The LabOps-owned certificate expires within 14 days. Re-run with -ReplaceLabOpsOwnedCertificate after review.'
        }
        if ($PSCmdlet.ShouldProcess($certificate.Thumbprint, 'Remove expired LabOps-owned certificate')) {
            Remove-Item -LiteralPath $certificate.PSPath -Force
            $certificate = $null
        }
    }
    if (-not $certificate) {
        if ($PSCmdlet.ShouldProcess($DnsName, 'Create operator-owned WinRM HTTPS certificate')) {
            $certificate = New-SelfSignedCertificate `
                -CertStoreLocation Cert:\LocalMachine\My `
                -DnsName $DnsName `
                -FriendlyName $ownerMarker `
                -KeyAlgorithm RSA `
                -KeyLength 3072 `
                -KeyExportPolicy NonExportable `
                -KeyUsage DigitalSignature,KeyEncipherment `
                -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.1') `
                -NotAfter (Get-Date).AddYears(1)
        }
    }
}

if (-not $certificate) {
    throw 'No certificate was selected or created.'
}

$existing = @(Get-WSManInstance -ResourceURI winrm/config/Listener -Enumerate |
    Where-Object { $_.Transport -eq 'HTTPS' })
if ($existing) {
    if ($existing.Count -ne 1) {
        throw 'More than one HTTPS listener exists. Review them manually; this script will not choose or replace one.'
    }
    $existingThumbprint = [string]$existing.CertificateThumbprint
    if ($existingThumbprint -ne $certificate.Thumbprint -or [int]$existing.Port -ne $Port) {
        throw "An HTTPS listener already exists with another certificate or port. Review and remove it manually; this script will not replace it."
    }
} elseif ($PSCmdlet.ShouldProcess("WinRM HTTPS port $Port", 'Create listener')) {
    New-WSManInstance -ResourceURI winrm/config/Listener `
        -SelectorSet @{ Address = '*'; Transport = 'HTTPS' } `
        -ValueSet @{
            CertificateThumbprint = $certificate.Thumbprint
            Hostname = $DnsName
            Port = [string]$Port
        } | Out-Null
}

if ($PSCmdlet.ShouldProcess('WinRM service policy', 'Require encrypted transport and disable Basic authentication')) {
    Set-Item WSMan:\localhost\Service\AllowUnencrypted -Value $false
    Set-Item WSMan:\localhost\Service\Auth\Basic -Value $false
    Set-Service WinRM -StartupType Automatic
    Start-Service WinRM
}

$firewallRule = Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue
if (-not $firewallRule) {
    if ($PSCmdlet.ShouldProcess($ruleName, "Allow TCP $Port from $RemoteAddress")) {
        New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Action Allow `
            -Protocol TCP -LocalPort $Port -RemoteAddress $RemoteAddress `
            -Profile Domain,Private | Out-Null
    }
} else {
    $portFilter = $firewallRule | Get-NetFirewallPortFilter
    $addressFilter = $firewallRule | Get-NetFirewallAddressFilter
    $profileText = [string]$firewallRule.Profile
    if ($portFilter.LocalPort -ne [string]$Port -or
        $portFilter.Protocol -ne 'TCP' -or
        $firewallRule.Direction -ne 'Inbound' -or
        $firewallRule.Action -ne 'Allow' -or
        $profileText -match 'Public|Any' -or
        $addressFilter.RemoteAddress -notcontains $RemoteAddress) {
        throw "Firewall rule '$ruleName' exists with unexpected settings; refusing to modify it."
    }
    if ($PSCmdlet.ShouldProcess($ruleName, 'Enable existing owned firewall rule')) {
        Enable-NetFirewallRule -DisplayName $ruleName
    }
}

[pscustomobject]@{
    Status = 'configured'
    Transport = 'HTTPS'
    Port = $Port
    CertificateThumbprint = $certificate.Thumbprint
    CertificateOwnedByLabOps = ($certificate.FriendlyName -eq $ownerMarker)
    RemoteAddress = $RemoteAddress
    BasicAuthentication = 'disabled'
    UnencryptedTransport = 'disabled'
}
