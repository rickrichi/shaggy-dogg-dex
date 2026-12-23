param(
    [ValidateRange(0, 2147483647)]
    [int]$DurationSeconds = 0
)

$ErrorActionPreference = 'Stop'
$workspaceDirectory = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
$pidFile = Join-Path $PSScriptRoot 'monitor.pid'
if (Test-Path -LiteralPath $pidFile) {
    $existingPid = 0
    if ([int]::TryParse((Get-Content -LiteralPath $pidFile -Raw).Trim(), [ref]$existingPid)) {
        $existing = Get-Process -Id $existingPid -ErrorAction SilentlyContinue
        if ($existing) {
            Write-Output "Monitor already running with PID $existingPid"
            return
        }
    }
}

$nodeExecutable = (Get-Command node -ErrorAction Stop).Source
$monitorArguments = @(
    'node_modules/tsx/dist/cli.mjs',
    '--tsconfig', '.gemini/flash-arbitrage/tsconfig.json',
    '.gemini/flash-arbitrage/monitor.ts',
    '--duration-seconds', [string]$DurationSeconds
)

Start-Process -FilePath $nodeExecutable -ArgumentList $monitorArguments `
    -WorkingDirectory $workspaceDirectory -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $PSScriptRoot 'monitor.stdout.log') `
    -RedirectStandardError (Join-Path $PSScriptRoot 'monitor.stderr.log') `
    -PassThru | Select-Object Id, ProcessName
