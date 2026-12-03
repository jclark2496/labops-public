# Read-only checks. Only enumerated comparisons leave the guest.
function Get-SophosReadFailure($Record) {
    if ($Record.CategoryInfo.Category -in 'PermissionDenied','SecurityError' -or
        $Record.Exception -is [UnauthorizedAccessException] -or
        $Record.Exception.StatusCode -eq 'AccessDenied') { return 'inaccessible' }
    return 'failed'
}

function Read-SophosIdentity($File, $Expected, [ref]$Identity) {
    try {
        $path = Join-Path $env:ProgramData ('Sophos\Management Communications System\Endpoint\Persist\' + $File)
        $raw = Get-Content -LiteralPath $path -Raw -ErrorAction Stop
    } catch [System.Management.Automation.ItemNotFoundException] { return 'missing' }
      catch { return Get-SophosReadFailure $_ }
    $value = [guid]::Empty
    if (-not [guid]::TryParse([string]$raw, [ref]$value) -or $value -eq [guid]::Empty) { return 'unknown' }
    $Identity.Value = $value.ToString('D')
    if (-not $Expected) { return 'present' }
    $reviewed = [guid]::Empty
    if (-not [guid]::TryParse($Expected, [ref]$reviewed)) { return 'unknown' }
    if ($value -eq $reviewed) { return 'matches' }
    return 'different'
}

function Get-SophosComponentState {
    try {
        # Wildcards return an empty list when Sophos services don't exist.
        $agentServices = @(Get-Service -Name 'Sophos*','SEDService*','SAVService*' -ErrorAction Stop)
        $mcs = @($agentServices | Where-Object { $_.Name -in 'Sophos MCS Client','Sophos MCS Agent' })
        $services = if ($mcs.Count -eq 0) { 'missing' }
            elseif ($mcs.Count -ne 2) { 'incomplete' }
            elseif (@($mcs | Where-Object Status -ne 'Running').Count) { 'stopped' }
            else { 'running' }
        $components = if ($agentServices.Count) { 'detected' } else { 'none-found' }
    } catch {
        $components = $services = Get-SophosReadFailure $_
    }
    foreach ($dir in @(@($env:ProgramFiles, 'Sophos\Sophos Endpoint Agent'), @($env:ProgramData, 'Sophos\Management Communications System'))) {
        if ($components -eq 'detected') { break }
        try {
            if (Test-Path -LiteralPath (Join-Path $dir[0] $dir[1]) -ErrorAction Stop) { $components = 'detected' }
        } catch { $components = Get-SophosReadFailure $_ }
    }
    try {
        $installer = if (@(Get-Process -Name 'SophosSetup*' -ErrorAction Stop).Count) { 'busy' } else { 'idle' }
    } catch { $installer = Get-SophosReadFailure $_ }
    return @{ components = $components; services = $services; installer = $installer }
}

function Get-SophosInspection($Tenant, $Endpoint, $Mac) {
    $facts = Get-SophosComponentState
    $localTenant = $localEndpoint = ''
    $facts.tenant = Read-SophosIdentity 'CustomerIdentifier.txt' $Tenant ([ref]$localTenant)
    $facts.endpoint = Read-SophosIdentity 'EndpointIdentity.txt' $Endpoint ([ref]$localEndpoint)
    # Bind an explicitly reviewed transfer to this exact registration without returning its IDs.
    if ($facts.tenant -eq 'different' -and $facts.endpoint -eq 'different') {
        $hash = [Security.Cryptography.SHA256]::Create()
        try {
            $bytes = [Text.Encoding]::ASCII.GetBytes("$localTenant/$localEndpoint")
            $facts.registrationHash = [BitConverter]::ToString($hash.ComputeHash($bytes)).Replace('-','').ToLowerInvariant()
        } finally { $hash.Dispose() }
    }
    $facts.tamper = 'unknown'
    try {
        $key = 'HKLM:\SYSTEM\CurrentControlSet\Services\Sophos Endpoint Defense\TamperProtection\Config'
        $flag = Get-ItemPropertyValue -LiteralPath $key -Name SEDEnabled -ErrorAction Stop
        if ($flag -is [int] -and $flag -eq 0) { $facts.tamper = 'off' }
        if ($flag -is [int] -and $flag -eq 1) { $facts.tamper = 'on' }
    } catch [System.Management.Automation.ItemNotFoundException] { $facts.tamper = 'missing' }
      catch { $facts.tamper = Get-SophosReadFailure $_ }
    $facts.hardware = 'unknown'
    if ($Mac) {
        try {
            $adapters = @(Get-CimInstance Win32_NetworkAdapterConfiguration -ErrorAction Stop)
            $addresses = @($adapters | ForEach-Object { $_.MACAddress -replace '[:-]', '' } | Where-Object { $_ -match '^[0-9a-f]{12}$' })
            if ($addresses.Count) {
                $expectedMacs = $Mac -split ','
                $facts.hardware = if (@($addresses | Where-Object { $_ -in $expectedMacs }).Count) { 'matches' } else { 'different' }
            }
        } catch { $facts.hardware = Get-SophosReadFailure $_ }
    }
    try {
        $productType = (Get-CimInstance Win32_OperatingSystem -ErrorAction Stop).ProductType
        $facts.edition = if ($productType -eq 1) { 'computer' } elseif ($productType -in 2,3) { 'server' } else { 'unknown' }
    } catch { $facts.edition = Get-SophosReadFailure $_ }
    return $facts
}

function Test-SophosRegistrationReady($Observed, $Edition, $ReviewedSource = '') {
    $identityVerified = if ($ReviewedSource) {
        $Observed.tenant -eq 'different' -and $Observed.endpoint -eq 'different' -and $Observed.registrationHash -ceq $ReviewedSource
    } else { $Observed.tenant -eq 'matches' -and $Observed.endpoint -eq 'matches' }
    return ($Observed.components -eq 'detected' -and $Observed.hardware -eq 'matches' -and $identityVerified -and
        $Observed.services -eq 'running' -and
        $Observed.tamper -eq 'off' -and $Observed.installer -eq 'idle' -and
        $Edition -in 'computer','server' -and $Observed.edition -eq $Edition)
}

function Test-SophosFreshInstallReady($Observed, $Edition) {
    return ($Observed.components -eq 'none-found' -and $Observed.services -eq 'missing' -and
        $Observed.tenant -eq 'missing' -and $Observed.endpoint -eq 'missing' -and $Observed.tamper -eq 'missing' -and
        $Observed.hardware -eq 'matches' -and $Observed.installer -eq 'idle' -and $Observed.edition -eq $Edition)
}
