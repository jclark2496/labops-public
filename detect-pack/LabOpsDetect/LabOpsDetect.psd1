@{
    RootModule        = 'LabOpsDetect.psm1'
    ModuleVersion     = '0.6.1'
    GUID              = 'b6d1e2a7-5c9f-4f2a-9b3d-0a1c2d3e4f50'
    Author            = 'LabOps'
    CompanyName       = 'LabOps'
    Description       = 'Portable, self-contained Windows endpoint/AI detection pack. Benign test artifacts only; allowlist-enforced.'
    PowerShellVersion = '5.1'
    FunctionsToExport = @('ConvertFrom-LabOpsQueryUser','Get-LabOpsSessions','Restore-LabOpsConsoleSession','Get-LabOpsDetectCatalog','Get-LabOpsDetectCategories','Get-LabOpsDetectChains','Invoke-LabOpsDetectChain','Invoke-LabOpsChainStep','Invoke-LabOpsIsolatedScenario','Invoke-LabOpsScenarioOnce','Get-LabOpsStepStatus','Repair-LabOpsPack','Update-LabOpsPackBackup','Invoke-LabOpsDetect','Get-LabOpsDetectStatus','Clear-LabOpsDetect','Get-LabOpsDetectVersion','Get-LabOpsManifest','Register-LabOpsScenario','Invoke-InteractiveOnce','Assert-UrlAllowed','Get-ActiveConsoleUser','Get-LabOpsBrowseCommand')
    CmdletsToExport   = @()
    VariablesToExport = @()
    AliasesToExport   = @()
    PrivateData = @{ PSData = @{ Tags = @('security','sophos','detection','lab','test'); Prerelease = '' } }
}
