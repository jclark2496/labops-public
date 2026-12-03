# Fixed operations on the local SAM. The playbook passes its request through a SecureString.
function Test-AccountName($name) {
    return ($name -is [string] -and $name -cmatch '^[A-Za-z][A-Za-z0-9 ._-]{0,19}\z' -and $name -notmatch '[. ]\z' -and
        $name -notmatch '^(root|administrator|administrators|guest|system|defaultaccount|wdagutilityaccount|krbtgt|con|prn|aux|nul|com[1-9]|lpt[1-9])$')
}

function Read-PrivilegeSids($lines) {
    $inRights = $false
    $foundRights = $false
    foreach ($line in $lines) {
        if ($line.Trim() -match '^\[') {
            $inRights = $line.Trim() -eq '[Privilege Rights]'
            continue
        }
        if (!$inRights -or !$line.Trim() -or $line.Trim().StartsWith(';')) { continue }
        if ($line -notmatch '^\s*(Se\w+)\s*=\s*(.*?)\s*$') { throw 'Unrecognized security policy' }
        $right = $Matches[1]
        $subjects = $Matches[2]
        $foundRights = $true
        # Baseline rights used by ordinary interactive Windows users.
        if ($right -in @('SeChangeNotifyPrivilege','SeIncreaseWorkingSetPrivilege','SeTimeZonePrivilege',
                'SeShutdownPrivilege','SeUndockPrivilege','SeNetworkLogonRight','SeInteractiveLogonRight',
                'SeRemoteInteractiveLogonRight') -or $right.StartsWith('SeDeny')) { continue }
        foreach ($subject in $subjects.Split(',')) {
            $id = $subject.Trim().TrimStart('*')
            if (!$id) { continue }
            if ($id -notmatch '^S-1-(\d+-)*\d+$') {
                $id = ([Security.Principal.NTAccount]::new($id)).Translate([Security.Principal.SecurityIdentifier]).Value
            }
            $id
        }
    }
    if (!$foundRights) { throw 'Missing security policy' }
}

function Get-AssignedPrivilegeSids {
    # Export effective user rights, including policy inherited from a domain.
    # The randomly named directory is under the connected administrator's TEMP.
    $dir = [IO.Directory]::CreateDirectory((Join-Path $env:TEMP ([guid]::NewGuid().ToString('N'))))
    $cfg = Join-Path $dir.FullName 'rights.inf'
    try {
        & "$env:SystemRoot\System32\secedit.exe" /export /mergedpolicy /areas USER_RIGHTS /cfg $cfg /log (Join-Path $dir.FullName 'export.log') /quiet | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'Unable to verify effective user rights' }
        Read-PrivilegeSids ([IO.File]::ReadAllLines($cfg))
    } finally {
        [IO.Directory]::Delete($dir.FullName, $true)
    }
}

function Get-AccountProtection {
    $blocked = @{}
    $usersGroup = 'S-1-5-32-545'
    $rdpGroup = 'S-1-5-32-555'
    try {
        $null = Get-LocalGroup -SID $usersGroup -ErrorAction Stop
        foreach ($sid in @(Get-AssignedPrivilegeSids)) { $blocked[$sid] = $true }
        # Ordinary local and Remote Desktop Users can sign in. Membership
        # in any additional local group can confer delegated access.
        # If Users or an implicit sign-in group belongs to such a group,
        # its members are protected too.
        foreach ($group in @(Get-LocalGroup -ErrorAction Stop)) {
            if ($group.SID.Value -in @($usersGroup, $rdpGroup)) { continue }
            foreach ($member in @(Get-LocalGroupMember -SID $group.SID -ErrorAction Stop)) {
                if (!$member.SID.Value) { throw 'Unresolved local group member' }
                $blocked[$member.SID.Value] = $true
            }
        }
        if ($blocked.ContainsKey($rdpGroup)) {
            foreach ($member in @(Get-LocalGroupMember -SID $rdpGroup -ErrorAction Stop)) {
                if (!$member.SID.Value) { throw 'Unresolved Remote Desktop Users member' }
                $blocked[$member.SID.Value] = $true
            }
        }
        foreach ($sid in @($usersGroup, 'S-1-1-0','S-1-2-0','S-1-2-1','S-1-5-2','S-1-5-4',
                            'S-1-5-11','S-1-5-14','S-1-5-113')) {
            if ($blocked.ContainsKey($sid)) { return @{Verified=$false} }
        }
        return @{Verified=$true; Blocked=$blocked}
    } catch {
        return @{Verified=$false}
    }
}

function Test-StandardLocalUser($user, $policy) {
    $sid = $user.SID.Value
    if (!$policy.Verified -or !(Test-AccountName $user.Name) -or $user.PrincipalSource -ne 'Local' -or
        $sid -notmatch '^(S-1-5-21-\d+-\d+-\d+)-(\d+)$') { return $false }
    $domainSid = $Matches[1]
    $rid = [uint64]$Matches[2]
    return ($rid -ge 1000 -and !$policy.Blocked.ContainsKey($sid) -and !$policy.Blocked.ContainsKey("$domainSid-513"))
}

function Invoke-AccountRecipe($account) {
    $ErrorActionPreference = 'Stop'
    $action = $account.action
    try {
        $role = (Get-CimInstance Win32_ComputerSystem).DomainRole
        if ($null -eq $role -or [int]$role -notin @(0,1,2,3)) {
            if ($action -ceq 'list') { return @{status='unverified'} }
            return @{status='protected'}
        }
        try { $users = @(Get-LocalUser -ErrorAction Stop) }
        catch {
            if ($action -ceq 'list' -and ($_.Exception -is [UnauthorizedAccessException] -or
                $_.CategoryInfo.Category -eq [Management.Automation.ErrorCategory]::PermissionDenied)) {
                return @{status='privilege-denied'}
            }
            throw
        }
        if ($action -ceq 'list') {
            $policy = Get-AccountProtection
            $valid = @($users | Where-Object {
                $_.Name -and $_.Name.Length -le 256 -and $_.Name -notmatch '[\x00-\x1f\x7f-\x9f]' -and
                $_.SID.Value -match '^S-1-(\d+-)*\d+$'
            } | Sort-Object Name)
            $rows = @(foreach ($user in @($valid | Select-Object -First 100)) {
                @{name=$user.Name; identity=$user.SID.Value; enabled=$user.Enabled; manageable=(Test-StandardLocalUser $user $policy)}
            })
            return @{status='listed'; accounts=$rows; truncated=($rows.Count -lt $users.Count)}
        }
        if ($action -cnotin @('create','disable','reset')) { return @{status='unverified'} }
        if (!(Test-AccountName $account.username)) { return @{status='protected'} }
        if ($action -in @('create','reset')) {
            if ($account.password -isnot [string] -or !$account.password.Length -or $account.password.Length -gt 512 -or
                $account.password -match '[\x00\r\n]') { return @{status='protected'} }
            $password = ConvertTo-SecureString $account.password -AsPlainText -Force
        }
        $user = $users | Where-Object Name -eq $account.username
        if ($action -ceq 'create') {
            if ($user) { return @{status='exists'} }
            if (!(Get-AccountProtection).Verified) { return @{status='protected'} }
            $user = New-LocalUser -Name $account.username -Password $password -Disabled -ErrorAction Stop
            $id = $user.SID
            $usersGroup = 'S-1-5-32-545'
            if ($id.Value -notin @((Get-LocalGroupMember -SID $usersGroup).SID.Value)) {
                Add-LocalGroupMember -SID $usersGroup -Member $user
            }
            $created = Get-LocalUser -SID $id
            if ($created.Name -cne $account.username -or $created.Enabled -or
                !(Test-StandardLocalUser $created (Get-AccountProtection)) -or
                $id.Value -notin @((Get-LocalGroupMember -SID $usersGroup).SID.Value)) { return @{status='unverified'} }
            Enable-LocalUser -SID $id
        } else {
            if (!$user) { return @{status='absent'} }
            $id = $user.SID
            if ($id.Value -cne $account.identity) { return @{status='changed'} }
            if (!(Test-StandardLocalUser $user (Get-AccountProtection))) { return @{status='protected'} }
            $wasEnabled = $user.Enabled
            $lastSet = $user.PasswordLastSet
            if ($action -ceq 'disable') { Disable-LocalUser -SID $id }
            else { Set-LocalUser -SID $id -Password $password }
        }
        $after = Get-LocalUser -SID $id
        if ($after.SID.Value -cne $id.Value -or $after.Name -ine $account.username -or
            !(Test-StandardLocalUser $after (Get-AccountProtection))) { return @{status='unverified'} }
        if ($action -ceq 'disable' -and $after.Enabled -eq $false) { return @{status='disabled'} }
        if ($action -ceq 'create' -and $after.Enabled -eq $true -and $after.PasswordLastSet) { return @{status='created'} }
        if ($action -ceq 'reset' -and $after.Enabled -eq $wasEnabled -and $after.PasswordLastSet -and
            (!$lastSet -or $after.PasswordLastSet -gt $lastSet)) { return @{status='password-reset'} }
    } catch {
        # Never expose a cmdlet exception, command argument, or incomplete change as success.
    }
    return @{status='unverified'}
}
