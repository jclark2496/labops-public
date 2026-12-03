# This recipe has no input parameters. Only the official Stable x64 system MSI is eligible.
function Test-GoogleSignature([string]$Path) {
    $signature = Get-AuthenticodeSignature -LiteralPath $Path
    return ($signature.Status -eq 'Valid' -and $null -ne $signature.SignerCertificate -and
        $signature.SignerCertificate.GetNameInfo([Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false) -ceq 'Google LLC')
}

function Test-X64Executable([string]$Path) {
    $reader = [IO.BinaryReader]::new([IO.File]::OpenRead($Path))
    try {
        if ($reader.BaseStream.Length -lt 64 -or $reader.ReadUInt16() -ne 0x5a4d) { return $false }
        $reader.BaseStream.Position = 60
        $header = $reader.ReadUInt32()
        if ($header -lt 64 -or $header + 6 -gt $reader.BaseStream.Length) { return $false }
        $reader.BaseStream.Position = $header
        return ($reader.ReadUInt32() -eq 0x4550 -and $reader.ReadUInt16() -eq 0x8664)
    } finally {
        $reader.Dispose()
    }
}

function Get-ChromeVersion {
    # Older x64 system installations can still live in the x86 Program Files tree.
    foreach ($root in @($env:ProgramW6432, ${env:ProgramFiles(x86)})) {
        if (!$root) { continue }
        $path = Join-Path $root 'Google/Chrome/Application/chrome.exe'
        if (!(Test-Path -LiteralPath $path)) { continue }
        $info = (Get-Item -LiteralPath $path).VersionInfo
        if ($info.ProductName -cne 'Google Chrome' -or $info.OriginalFilename -ine 'chrome.exe' -or
            $info.ProductVersion -notmatch '\A[0-9]{1,5}(\.[0-9]{1,5}){3}\z' -or
            !(Test-GoogleSignature $path) -or !(Test-X64Executable $path)) {
            throw 'Existing browser identity could not be verified'
        }
        return $info.ProductVersion
    }
}

function Get-ChromeInspection {
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    $reason = 'platform-query'
    try {
        $windows = Get-CimInstance -ClassName Win32_OperatingSystem
        $processors = @(Get-CimInstance -ClassName Win32_Processor)
        if (!$windows.Version -or !$processors.Count -or
            @($processors | Where-Object { $null -eq $_.Architecture -or $null -eq $_.AddressWidth }).Count) {
            return @{status='inconclusive'; reason=$reason}
        }
        if (([version]$windows.Version).Major -lt 10 -or
            @($processors | Where-Object { $_.Architecture -ne 9 -or $_.AddressWidth -ne 64 }).Count) {
            return @{status='unsupported'}
        }
        $reason = 'install-paths'
        if (!$env:ProgramW6432 -or !${env:ProgramFiles(x86)}) { return @{status='inconclusive'; reason=$reason} }
        # A prior request may still be staging the MSI or waiting for Windows Installer.
        $reason = 'installer-query'
        if (@(Get-ChildItem -LiteralPath $env:ProgramW6432 -Directory -Filter 'LabOps-Chrome-*').Count -or
            @(Get-CimInstance -ClassName Win32_Process -Filter "Name='msiexec.exe'").Count) {
            return @{status='busy'}
        }
        $reason = 'browser-verification'
        $version = Get-ChromeVersion
        if ($version) { return @{status='present'; version=$version} }
        return @{status='absent'}
    } catch {
        return @{status='inconclusive'; reason=$reason}
    }
}

function Test-ChromeInstallPrivilege {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    try {
        return ([Security.Principal.WindowsPrincipal]::new($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    } finally { $identity.Dispose() }
}

function Invoke-ChromeMsi([string]$Msi) {
    try {
        $null = Invoke-WebRequest -UseBasicParsing -MaximumRedirection 0 -TimeoutSec 240 -OutFile $Msi -Uri 'https://dl.google.com/dl/chrome/install/googlechromestandaloneenterprise64.msi'
    } catch { return @{status='failed'; reason='download'} }

    $lock = $null
    try {
        try { $lock = [IO.File]::OpenRead($Msi) }
        catch { return @{status='failed'; reason='stage'} }
        try {
            if (!(Test-GoogleSignature $Msi)) { return @{status='failed'; reason='publisher'} }
        } catch { return @{status='failed'; reason='publisher'} }

        $installer = Join-Path $env:SystemRoot 'System32/msiexec.exe'
        try {
            $process = Start-Process -FilePath $installer -ArgumentList @('/i', ('"' + $Msi + '"'), '/qn', '/norestart', 'REBOOT=ReallySuppress') -Wait -PassThru
        } catch { return @{status='unverified'; reason='installer-observation'} }
        if ($null -eq $process.ExitCode) { return @{status='unverified'; reason='installer-observation'} }
        if ($process.ExitCode -eq 1641) { return @{status='unverified'; reason='installer-restart'} }
        if ($process.ExitCode -notin @(0, 3010)) { return @{status='failed'; reason='installer'} }
        $result = @{status='unverified'; installerFinished=$true; reason='readback-absent'}
        if ($process.ExitCode -eq 3010) { $result.rebootRequired = $true }
        try {
            $version = Get-ChromeVersion
            if ($version) {
                $result.status = 'installed'
                $result.version = $version
                $result.Remove('installerFinished')
                $result.Remove('reason')
            }
        } catch { $result.reason = 'readback-verification' }
        return $result
    } finally {
        if ($lock) { $lock.Dispose() }
    }
}

function Invoke-ChromeInstallLocked {
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    $inspection = Get-ChromeInspection
    if ($inspection.status -eq 'present') { return @{status='already-installed'; version=$inspection.version} }
    if ($inspection.status -eq 'unsupported') { return @{status='unsupported'} }
    if ($inspection.status -eq 'busy') { return @{status='failed'; reason='busy'} }
    if ($inspection.status -ne 'absent') { return @{status='failed'; reason=$inspection.reason} }

    try {
        if (!(Test-ChromeInstallPrivilege)) { return @{status='failed'; reason='privilege'} }
    } catch { return @{status='failed'; reason='privilege'} }

    $stage = $null
    $msi = $null
    $protocol = [Net.ServicePointManager]::SecurityProtocol
    $result = @{status='failed'; reason='stage'}
    try {
        $stage = (New-Item -ItemType Directory -Path (Join-Path $env:ProgramW6432 ("LabOps-Chrome-" + [guid]::NewGuid().ToString('N')))).FullName
        $msi = Join-Path $stage 'chrome.msi'
        if ($protocol -ne [Net.SecurityProtocolType]::SystemDefault) {
            [Net.ServicePointManager]::SecurityProtocol = $protocol -bor [Net.SecurityProtocolType]::Tls12
        }
        # Once the helper takes over, an unexpected exception cannot rule out dispatch.
        $result = @{status='unverified'; reason='installer-observation'}
        $result = Invoke-ChromeMsi $msi
    } catch {
        # Keep the last known stage. Never return guest exception text.
    } finally {
        try {
            if ($msi -and (Test-Path -LiteralPath $msi)) { Remove-Item -LiteralPath $msi -Force }
            if ($stage) { [IO.Directory]::Delete($stage) }
        } catch { $result.cleanupPending = $true }
        [Net.ServicePointManager]::SecurityProtocol = $protocol
    }
    return $result
}

# An interrupted controller can leave a guest script alive. Serialize on the guest too,
# and re-run every preflight after acquiring the mutex before touching the installer.
function Invoke-ChromeInstall {
    $mutex = $null
    $acquired = $false
    try {
        try {
            $mutex = [Threading.Mutex]::new($false, 'Global\LabOps.ChromeSystemMsi')
            try { $acquired = $mutex.WaitOne(0) }
            catch [Threading.AbandonedMutexException] { $acquired = $true }
        } catch { return @{status='failed'; reason='preflight'} }
        if (!$acquired) { return @{status='failed'; reason='busy'} }
        return Invoke-ChromeInstallLocked
    } finally {
        if ($acquired) { $mutex.ReleaseMutex() }
        if ($mutex) { $mutex.Dispose() }
    }
}
