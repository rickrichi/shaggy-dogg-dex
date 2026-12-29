param([string]$AuthorityRoot = 'D:\mev-authority')
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath $AuthorityRoot).Path
$registry = Join-Path $root 'src/plugin.ts'
$package = Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json
if ($package.name -ne 'mev-authority') { throw 'Target must be the mev-authority repository' }
$text = [IO.File]::ReadAllText($registry)
if (!$text.Contains('export const PLUGIN_KINDS = {') -or !$text.Contains('export const EXTRA_INSTANCES: InstanceSpec[] = [')) {
    throw 'Unrecognized plug-in registry; refusing to edit'
}
$destination = Join-Path $root 'src/plugins/atomic-bracketing'
New-Item -ItemType Directory -Force -Path $destination | Out-Null
foreach ($name in @('main.ts', 'model.ts', 'operator-settlement.ts')) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination (Join-Path $destination $name)
}
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'authority-test.ts.template') -Destination (Join-Path $root 'test/atomic-bracketing.test.ts')
if (!$text.Contains('"atomic-bracketing": () =>')) {
    $text = $text.Replace('export const PLUGIN_KINDS = {', "export const PLUGIN_KINDS = {`n  `"atomic-bracketing`": () => import(`"./plugins/atomic-bracketing/main.js`") as Promise<PluginModule>,")
}
$approvedOps = '0x804E445427A0B867278a838C2d81a93A3A3200Be,0x9dC0a2E92cC1f08050D2c5F560A45229CcF47C98,0x88D67A5fEAafd4501B0E3510ebb3533b7d8245f2,0xb28f30A08dDC6B8B9F3D36349cC47EfbF51AB365,0x317fC8aC8e5f912d020a7f708Aa3924F1007C71D,0x9d59061818fA9c3Bc3EfB74cfC7cd7cB6897F335,0x88315fb3A3dC6ce4c997caeCdc74637C72857d28,0xCA49914DF14fD811eD2155f2454C4C04B2519e3a'
$instanceLine = "  { name: `"atomic-bracketing`", kind: `"atomic-bracketing`", env: { BRACKET_MODE: `"shadow`", BRACKET_ROUTER: `"0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D`", OPERATOR_SETTLEMENT_ADDRESS: `"0xfbC96FC2a512053c83a28c7516fBeDEba44EDDaF`", OPERATOR_SETTLEMENT_CODE_HASH: `"0xa2717cff4a76e801600fe3fff5d86dfbf860fae84cdf0fbca6edbab90d264633`", SETTLEMENT_OPERATOR_ADDRESS: `"0x804E445427A0B867278a838C2d81a93A3A3200Be`", SETTLEMENT_APPROVED_OPERATORS: `"$approvedOps`", SETTLEMENT_RELAY_URLS: `"https://relay.flashbots.net,https://rpc.titanbuilder.xyz,https://rpc.beaverbuild.org,https://rpc.quasar.win`", SETTLEMENT_TOKEN_ALLOWLIST: `"0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48`" } },"
if ($text -match '  \{ name: "atomic-bracketing", kind: "atomic-bracketing", env: \{[^\r\n]*\} \},') {
    $text = [regex]::Replace($text, '  \{ name: "atomic-bracketing", kind: "atomic-bracketing", env: \{[^\r\n]*\} \},', $instanceLine)
} elseif (!$text.Contains('name: "atomic-bracketing"')) {
    $text = $text.Replace('export const EXTRA_INSTANCES: InstanceSpec[] = [', "export const EXTRA_INSTANCES: InstanceSpec[] = [`n$instanceLine")
}
[IO.File]::WriteAllText($registry, $text)
Write-Output "Installed atomic-bracketing plug-in into $root. Existing instance selection and configuration preserved."
