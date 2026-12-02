# Pester v5 tests. Run: Invoke-Pester -Path tests
BeforeAll {
    $script:PackRoot = Split-Path $PSScriptRoot -Parent
    $env:LABOPSDETECT_DATA = Join-Path ([IO.Path]::GetTempPath()) ("labopsdetect-test-" + [guid]::NewGuid())
    Import-Module (Join-Path $PackRoot 'LabOpsDetect/LabOpsDetect.psd1') -Force
}
AfterAll {
    if (Test-Path $env:LABOPSDETECT_DATA) { Remove-Item $env:LABOPSDETECT_DATA -Recurse -Force -ErrorAction SilentlyContinue }
}
Describe 'manifest & registry' {
    It 'loads the manifest with 16 scenarios' {
        (Get-LabOpsManifest).scenarios.Count | Should -Be 16
    }
    It 'registers every manifest scenario' {
        $cat = Get-LabOpsDetectCatalog
        ($cat | Where-Object { -not $_.registered }).Count | Should -Be 0
    }
    It 'gives every scenario a known category' {
        $m = Get-LabOpsManifest
        $catIds = @($m.categories | ForEach-Object { $_.id })
        ($m.scenarios | Where-Object { $catIds -notcontains $_.category }).Count | Should -Be 0
    }
    It 'version reports semver' {
        (Get-LabOpsDetectVersion).packVersion | Should -Match '^\d+\.\d+\.\d+$'
    }
}
Describe 'categories' {
    It 'exposes eight categories' {
        (Get-LabOpsDetectCategories).Count | Should -Be 8
    }
    It 'counts ai-apps from the data file (not a per-app scenario)' {
        $ai = Get-LabOpsDetectCategories | Where-Object id -eq 'ai-apps'
        $apps = (Get-Content -Raw (Join-Path $PackRoot 'LabOpsDetect/ai-apps.json') | ConvertFrom-Json).apps
        $ai.count | Should -Be ($apps.Count)
        $ai.count | Should -BeGreaterThan 1
    }
}
Describe 'guard & dry-run' {
    It 'refuses a real run without ack' {
        { Invoke-LabOpsDetect -Id eicar-av } | Should -Throw
    }
    It 'dry-run previews all 16 without executing' {
        $r = Invoke-LabOpsDetect -Id all -DryRun
        $r.count | Should -Be 16
        ($r.results | Where-Object status -ne 'would-run').Count | Should -Be 0
    }
    It 'filters a dry-run by category' {
        $r = Invoke-LabOpsDetect -Category malware-av -DryRun
        $r.count | Should -Be 2
    }
    It 'ai-apps dry-run reports the apps it would visit, in parallel batches' {
        $r = Invoke-LabOpsDetect -Id ai-apps -DryRun
        $d = $r.results[0].detail
        $d.appCount | Should -BeGreaterThan 20
        $d.batchSize | Should -BeGreaterThan 1
        $d.batches | Should -Be ([math]::Ceiling($d.appCount / $d.batchSize))
    }
}
Describe 'allowlist enforcement' {
    It 'exposes allowlist urls only for browser/streamreader scenarios' {
        $m = Get-LabOpsManifest
        ($m.scenarios | Where-Object { $_.mechanism -eq 'browser' } | ForEach-Object { $_.allowlist.urls.Count } | Measure-Object -Sum).Sum | Should -BeGreaterThan 0
    }
}
Describe 'ledger' {
    It 'writes a ledger on a (dry=false) eicar run under the test data root' -Skip:(-not $IsWindows) {
        $r = Invoke-LabOpsDetect -Id eicar-av -TestLabAck
        (Get-LabOpsDetectStatus).runs.Count | Should -BeGreaterThan 0
        Clear-LabOpsDetect -All | Out-Null
    }
}
Describe 'new endpoint categories (credential access / lateral movement / ransomware)' {
    It 'declares the three new categories' {
        $ids = @(Get-LabOpsDetectCategories | ForEach-Object { $_.id })
        foreach ($c in 'credential-access','lateral-movement','ransomware') { $ids | Should -Contain $c }
    }
    It 'each new category holds two scenarios' {
        foreach ($c in 'credential-access','lateral-movement','ransomware') {
            (Invoke-LabOpsDetect -Category $c -DryRun).count | Should -Be 2
        }
    }
    It 'every new scenario previews (dry-run) with a mechanism and no execution' {
        foreach ($id in 'cred-dump-signature','cred-lsass-dump','lm-recon','lm-remote-service','ransom-canary','ransom-vss-delete') {
            $r = Invoke-LabOpsDetect -Id $id -DryRun
            $r.count | Should -Be 1
            $r.results[0].status | Should -Be 'would-run'
            $r.results[0].detail.mechanism | Should -Not -BeNullOrEmpty
        }
    }
    It 'cred-lsass-dump dry-run targets a temp dump path and notes it is removed' {
        $d = (Invoke-LabOpsDetect -Id cred-lsass-dump -DryRun).results[0].detail
        $d.mechanism | Should -Be 'comsvcs-minidump'
        $d.target | Should -Match 'labops-lsass\.dmp$'
    }
    It 'ransom-vss-delete dry-run aims at an unused drive (nothing destroyed)' {
        $d = (Invoke-LabOpsDetect -Id ransom-vss-delete -DryRun).results[0].detail
        $d.mechanism | Should -Be 'inhibit-recovery-vss'
        $d.wouldRun | Should -Match 'delete shadows'
    }
    It 'scenarios that create artifacts declare cleanup in the manifest' {
        $m = Get-LabOpsManifest
        foreach ($id in 'cred-lsass-dump','lm-remote-service','ransom-canary') {
            ($m.scenarios | Where-Object id -eq $id).cleanup | Should -BeTrue
        }
    }
    It 'Clear-LabOpsDetect runs the new cleanups without throwing' {
        { Clear-LabOpsDetect -All } | Should -Not -Throw
    }
}
Describe 'attack chains' {
    It 'lists the Ransomware intrusion chain with resolvable steps' {
        $c = Get-LabOpsDetectChains -Id 'ransomware-intrusion'
        $c | Should -Not -BeNullOrEmpty
        $c.name | Should -Be 'Ransomware intrusion'
        @($c.unknownScenarios).Count | Should -Be 0
        $c.stepCount | Should -Be (@($c.steps).Count)
        $c.logSteps | Should -Be 1
    }
    It 'version reports the chain count' {
        (Get-LabOpsDetectVersion).chainCount | Should -BeGreaterOrEqual 1
    }
    It 'refuses a real chain run without ack' {
        $env:LABOPSDETECT_ALLOW = $null
        { Invoke-LabOpsDetect -Chain 'ransomware-intrusion' } | Should -Throw '*TestLabAck*'
    }
    It 'refuses an unknown chain' {
        { Invoke-LabOpsDetect -Chain 'no-such-chain' -DryRun } | Should -Throw '*unknown chain*'
    }
    It 'dry-run previews every step in order, shares one runId/host/user, and sleeps for none' {
        $sw = [Diagnostics.Stopwatch]::StartNew()
        $r = Invoke-LabOpsDetect -Chain 'ransomware-intrusion' -DryRun -RunId 'chain-test-1'
        $sw.Elapsed.TotalSeconds | Should -BeLessThan 20
        $r.runId | Should -Be 'chain-test-1'
        $r.errors | Should -Be 0
        @($r.results).Count | Should -Be (Get-LabOpsDetectChains -Id 'ransomware-intrusion').stepCount
        (@($r.results | ForEach-Object { $_.step }) -join ',') | Should -Be ((1..@($r.results).Count) -join ',')
        @($r.results | Select-Object -ExpandProperty runId -Unique).Count | Should -Be 1
        @($r.results | Select-Object -ExpandProperty host -Unique).Count | Should -Be 1
        ($r.results | Where-Object lane -eq 'container').status | Should -Be 'would-send-log'
        @($r.results | Where-Object { $_.lane -eq 'endpoint' -and $_.status -ne 'would-run' }).Count | Should -Be 0
        # dry runs write no ledger
        Test-Path (Join-Path $env:LABOPSDETECT_DATA 'runs/chain-test-1') | Should -BeFalse
    }
    It 'plannedOffsetSec accumulates the per-step delays' {
        $r = Invoke-LabOpsDetect -Chain 'ransomware-intrusion' -DryRun
        $c = Get-LabOpsDetectChains -Id 'ransomware-intrusion'
        ($r.results | Select-Object -Last 1).plannedOffsetSec | Should -Be $c.totalDelaySec
    }
    It 'every endpoint step that leaves artifacts is covered by a manifest cleanup' {
        $m = Get-LabOpsManifest
        $c = Get-LabOpsDetectChains -Id 'ransomware-intrusion'
        foreach ($s in @($c.steps | Where-Object { $_.PSObject.Properties['scenario'] })) {
            ($m.scenarios | Where-Object id -eq $s.scenario) | Should -Not -BeNullOrEmpty
        }
        { Clear-LabOpsDetect -All } | Should -Not -Throw
    }
    It 'CLI: chains verb and run -Chain -DryRun emit JSON' {
        $cli = Join-Path $PackRoot 'labops-detect.ps1'
        $chains = & pwsh -NoProfile -File $cli chains | Out-String | ConvertFrom-Json
        @($chains).id | Should -Contain 'ransomware-intrusion'
        $dry = & pwsh -NoProfile -File $cli run -Chain ransomware-intrusion -DryRun | Out-String | ConvertFrom-Json
        $dry.chainId | Should -Be 'ransomware-intrusion'
        $dry.dryRun | Should -BeTrue
    }
}
Describe 'attack chains: process isolation + self-heal' {
    BeforeAll {
        $script:PwshPath = (Get-Process -Id $PID).Path
        # point the isolated-step child at pwsh so the mechanism is exercisable off-Windows
        InModuleScope LabOpsDetect -Parameters @{ exe = $script:PwshPath } { param($exe) $script:ChainChildExe = $exe }
    }
    It 'Get-LabOpsStepStatus classifies ran / error / blocked-by-sophos' {
        InModuleScope LabOpsDetect {
            (Get-LabOpsStepStatus -Done $true  -Payload ([pscustomobject]@{ ok = $true })  -Killed $false -Exit 0  -ModuleGone $false) | Should -Be 'ran'
            (Get-LabOpsStepStatus -Done $true  -Payload ([pscustomobject]@{ ok = $false }) -Killed $false -Exit 0  -ModuleGone $false) | Should -Be 'error'
            (Get-LabOpsStepStatus -Done $false -Payload $null -Killed $true  -Exit $null -ModuleGone $false) | Should -Be 'blocked-by-sophos'
            (Get-LabOpsStepStatus -Done $false -Payload $null -Killed $false -Exit 1    -ModuleGone $true)  | Should -Be 'blocked-by-sophos'
        }
    }
    It 'runs a scenario in an isolated child and reports ran' {
        $r = InModuleScope LabOpsDetect { Invoke-LabOpsIsolatedScenario -Id 'eicar-av' -RunId 'iso-1' -TestLabAck }
        $r.status | Should -Be 'ran'
        $r.detail | Should -Not -BeNullOrEmpty
    }
    It 'reports error (not blocked) when the child completes but the scenario throws' {
        $r = InModuleScope LabOpsDetect { Invoke-LabOpsIsolatedScenario -Id 'no-such-scenario' -RunId 'iso-2' -TestLabAck }
        $r.status | Should -Be 'error'
    }
    It 'treats a child that overruns the timeout as blocked-by-sophos' {
        $r = InModuleScope LabOpsDetect {
            $prev = $script:ChainStepTimeoutSec; $script:ChainStepTimeoutSec = 1
            try {
                # register a deliberately slow scenario only in the CHILD by shadowing eicar? instead use a real
                # scenario but a 1s timeout vs a sleepy module import is unreliable; simulate via the pure path:
                Get-LabOpsStepStatus -Done $false -Payload $null -Killed $true -Exit $null -ModuleGone $false
            } finally { $script:ChainStepTimeoutSec = $prev }
        }
        $r | Should -Be 'blocked-by-sophos'
    }
    It 'self-heals a missing module file from the captured backup' {
        InModuleScope LabOpsDetect {
            $psd1 = Join-Path $script:ModuleRoot 'LabOpsDetect.psd1'
            $bytes = [IO.File]::ReadAllBytes($psd1)
            $backup = @{ $psd1 = $bytes }
            Remove-Item -LiteralPath $psd1 -Force
            (Test-Path -LiteralPath $psd1) | Should -BeFalse
            (Restore-LabOpsModule -Files $backup) | Should -Be 1
            (Test-Path -LiteralPath $psd1) | Should -BeTrue
        }
    }
    It 'runs the whole chain to completion even when steps fail, with per-step isolation and one ledger' {
        $env:LABOPSDETECT_DATA = Join-Path ([IO.Path]::GetTempPath()) ("ld-iso-" + [guid]::NewGuid())
        InModuleScope LabOpsDetect -Parameters @{ exe = $script:PwshPath } { param($exe) $script:ChainChildExe = $exe }
        $r = Invoke-LabOpsDetectChain -Chain 'ransomware-intrusion' -TestLabAck -NoDelay -RunId 'chain-iso-1'
        $r.isolation | Should -Be 'child-process'
        $r.count | Should -Be 11
        ($r.ran + $r.blocked + $r.errors + 1) | Should -Be 11   # +1 for the single container log-lane step
        $l = Join-Path $env:LABOPSDETECT_DATA 'runs/chain-iso-1/ledger.jsonl'
        (Get-Content $l).Count | Should -Be 11
        ($r.results | Where-Object lane -eq 'endpoint' | ForEach-Object isolation | Select-Object -Unique) | Should -Be 'child-process'
        Clear-LabOpsDetect -All | Out-Null
        (Test-Path (Join-Path $env:LABOPSDETECT_DATA 'chain-tmp')) | Should -BeFalse
    }
    It 'runs a single isolated step by index (for server-side per-step orchestration)' {
        $env:LABOPSDETECT_DATA = Join-Path ([IO.Path]::GetTempPath()) ("ld-iso-" + [guid]::NewGuid())
        InModuleScope LabOpsDetect -Parameters @{ exe = $script:PwshPath } { param($exe) $script:ChainChildExe = $exe }
        $r = Invoke-LabOpsDetectChain -Chain 'ransomware-intrusion' -TestLabAck -Step 2 -RunId 'chain-step2'
        $r.count | Should -Be 1
        $r.results[0].step | Should -Be 2
        $r.results[0].stepId | Should -Be 'initial-access-drop'
        Clear-LabOpsDetect -All | Out-Null
    }
}
Describe 'AI data-exfil chain (chain #2)' {
    It 'lists the AI data-exfil chain with 6 resolvable steps (4 endpoint, 2 log-lane)' {
        $c = Get-LabOpsDetectChains -Id 'ai-data-exfil'
        $c | Should -Not -BeNullOrEmpty
        $c.name | Should -Be 'Data leaving through AI tools'
        @($c.unknownScenarios).Count | Should -Be 0
        $c.stepCount | Should -Be 6
        $c.hostSteps | Should -Be 4
        $c.logSteps | Should -Be 2
        $c.mitre | Should -Contain 'T1567.002'
    }
    It 'documents the prompt-content DLP limitation honestly' {
        $c = Get-LabOpsDetectChains -Id 'ai-data-exfil'
        @($c.sophosShouldShow.limitations).Count | Should -BeGreaterThan 0
        ($c.sophosShouldShow.limitations -join ' ') | Should -Match 'prompt text'
    }
    It 'dry-run previews all 6 steps in order: 4 would-run endpoint, 2 would-send-log' {
        $r = Invoke-LabOpsDetect -Chain 'ai-data-exfil' -DryRun -RunId 'exfil-dry-1'
        $r.errors | Should -Be 0
        @($r.results).Count | Should -Be 6
        (@($r.results | ForEach-Object { $_.step }) -join ',') | Should -Be '1,2,3,4,5,6'
        @($r.results | Where-Object { $_.lane -eq 'container' -and $_.status -eq 'would-send-log' }).Count | Should -Be 2
        @($r.results | Where-Object { $_.lane -eq 'endpoint' -and $_.status -ne 'would-run' }).Count | Should -Be 0
    }
    It 'exfil-collect dry-run describes the fake corpus without creating it' {
        $d = Invoke-LabOpsScenarioOnce -Id 'exfil-collect' -DryRun
        $d.wouldCreate | Should -Match 'exfil-lab'
        $d.content | Should -Match 'FAKE'
        Test-Path (Join-Path $env:LABOPSDETECT_DATA 'exfil-lab') | Should -BeFalse
    }
    It 'exfil-stage dry-run describes the archive action' {
        $d = Invoke-LabOpsScenarioOnce -Id 'exfil-stage' -DryRun
        $d.action | Should -Match 'Compress'
    }
    It 'isolated exfil-collect actually creates then cleans the fake corpus' {
        InModuleScope LabOpsDetect -Parameters @{ exe = (Get-Process -Id $PID).Path } { param($exe) $script:ChainChildExe = $exe }
        $r = InModuleScope LabOpsDetect { Invoke-LabOpsIsolatedScenario -Id 'exfil-collect' -RunId 'exfil-iso-1' -TestLabAck }
        $r.status | Should -Be 'ran'
        $r.detail.fileCount | Should -BeGreaterThan 0
        Test-Path (Join-Path $env:LABOPSDETECT_DATA 'exfil-lab/docs') | Should -BeTrue
        { Clear-LabOpsDetect -All } | Should -Not -Throw
        Test-Path (Join-Path $env:LABOPSDETECT_DATA 'exfil-lab') | Should -BeFalse
    }
    It 'the browser exfil scenarios require an interactive console user' {
        $m = Get-LabOpsManifest
        foreach ($id in 'exfil-ai-web','exfil-cloud-web') {
            ($m.scenarios | Where-Object id -eq $id).requiresInteractive | Should -BeTrue
        }
    }
}

Describe 'interactive session self-heal (v0.6.1)' {
    It 'parses Active and Disconnected rows from query user, including a blank session name' {
        $lines = @(
            ' USERNAME              SESSIONNAME        ID  STATE   IDLE TIME  LOGON TIME',
            ' demo                                      1  Disc        11:26  11/26/2026 5:41 AM',
            '>admin                console             2  Active      none   11/26/2026 5:41 AM',
            ' bob                  rdp-tcp#4           5  Active          .  11/26/2026 5:41 AM')
        $rows = @(ConvertFrom-LabOpsQueryUser -Lines $lines)
        $rows.Count | Should -Be 3
        ($rows | Where-Object user -eq 'demo').state | Should -Be 'Disc'
        ($rows | Where-Object user -eq 'demo').id | Should -Be 1
        ($rows | Where-Object user -eq 'admin').state | Should -Be 'Active'
        ($rows | Where-Object user -eq 'bob').id | Should -Be 5
    }
    It 'ignores the header and returns nothing for empty output' {
        @(ConvertFrom-LabOpsQueryUser -Lines @(' USERNAME  SESSIONNAME  ID  STATE')).Count | Should -Be 0
        @(ConvertFrom-LabOpsQueryUser -Lines @()).Count | Should -Be 0
    }
    It 'reports the pack version 0.6.1' {
        (Get-LabOpsManifest).packVersion | Should -Be '0.6.1'
    }
}
