<#
.SYNOPSIS
Inspect or configure the existing arbitrage service on GCE market-data.
.DESCRIPTION
The default invocation is read-only. Applying requires explicit positive profit
floors, a bid cap, a per-guard daily loss limit, and -RestartAuthority. That switch
acknowledges a restart of the shared mev-authority container and its strategies.
The script never enables live mode, changes keys, clears risk state, or guarantees profit.
#>
[CmdletBinding()]
param(
    [ValidatePattern('^[a-z][a-z0-9-]{4,62}$')]
    [string]$Project = 'gen-lang-client-0684646719',
    [ValidatePattern('^[a-z][a-z0-9-]{0,62}$')]
    [string]$Instance = 'market-data',
    [ValidatePattern('^[a-z0-9-]+$')]
    [string]$Zone = 'us-central1-a',
    [ValidatePattern('^[a-f0-9]{64}$')]
    [string]$ExpectedRuntimeSha256 = '6d27def882fba1caff8dd074026650730a3abc3a3339020b0c0c1849da04ff5d',
    [ValidatePattern('^[0-9]+$')][string]$MinNetWeiEthereum,
    [ValidatePattern('^[0-9]+$')][string]$MinNetWeiBase,
    [ValidatePattern('^[0-9]+$')][string]$BackrunMinNetWei,
    [ValidatePattern('^[0-9]+$')][string]$MaxBribeWei,
    [ValidatePattern('^[0-9]+$')][string]$DailyLossLimitWei,
    [ValidateRange(1, 1000)][int]$MaxConsecutiveFailures = 5,
    [ValidatePattern('^[A-Za-z0-9._-]+(,[A-Za-z0-9._-]+)*$')][string]$BackrunBuilders,
    [switch]$Apply,
    [switch]$RestartAuthority
)

$ErrorActionPreference = 'Stop'
$helper = Join-Path $PSScriptRoot 'ops/positive_arbitrage.py'
if (-not (Test-Path -LiteralPath $helper -PathType Leaf)) { throw "Missing helper: $helper" }
if ($Apply) {
    if (-not $RestartAuthority) {
        throw 'Applying requires -RestartAuthority: the shared container also hosts other strategies.'
    }
    foreach ($value in @($MinNetWeiEthereum, $MinNetWeiBase, $BackrunMinNetWei, $MaxBribeWei, $DailyLossLimitWei)) {
        if ([string]::IsNullOrEmpty($value) -or [System.Numerics.BigInteger]::Parse($value) -le 0) {
            throw 'Supply positive MinNetWeiEthereum, MinNetWeiBase, BackrunMinNetWei, MaxBribeWei, and DailyLossLimitWei explicitly.'
        }
    }
}

# All remote arguments below are fixed tokens or validated decimal/hex strings.
$remoteHelper = '/tmp/lumsian-positive-arbitrage.py'
& gcloud compute scp $helper "${Instance}:$remoteHelper" "--project=$Project" "--zone=$Zone" --quiet
if ($LASTEXITCODE -ne 0) { throw 'Uploading the operational helper failed.' }
$remoteArgs = @('sudo', '-n', 'python3', $remoteHelper, '--expected-runtime-sha256', $ExpectedRuntimeSha256)
$values = @{
    '--min-net-wei-ethereum' = $MinNetWeiEthereum
    '--min-net-wei-base' = $MinNetWeiBase
    '--backrun-min-net-wei' = $BackrunMinNetWei
    '--max-bribe-wei' = $MaxBribeWei
    '--daily-loss-limit-wei' = $DailyLossLimitWei
    '--backrun-builders' = $BackrunBuilders
}
foreach ($name in ($values.Keys | Sort-Object)) {
    if (-not [string]::IsNullOrEmpty($values[$name])) { $remoteArgs += @($name, $values[$name]) }
}
$remoteArgs += @('--max-consecutive-failures', "$MaxConsecutiveFailures")
if ($Apply) { $remoteArgs += @('--apply', '--restart-authority') }
& gcloud compute ssh $Instance "--project=$Project" "--zone=$Zone" "--command=$($remoteArgs -join ' ')" --quiet
if ($LASTEXITCODE -ne 0) { throw 'Arbitrage configuration inspection/application failed; review the reported reason.' }
