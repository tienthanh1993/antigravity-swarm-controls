[CmdletBinding()]
param(
    [ValidateSet('Auto','App','IDE','Both')][string]$Target = 'Auto',
    [string]$Vsix,
    [string]$CatalogPath,
    [string]$ProviderLabel,
    [string]$Endpoint,
    [ValidateSet('responses','openai','anthropic','google')][string]$ApiFormat = 'responses'
)
$ErrorActionPreference = 'Stop'
$name = 'antigravity-swarm-controls'
$catalogArgs = @()
if ($PSBoundParameters.ContainsKey('CatalogPath') -or $PSBoundParameters.ContainsKey('ProviderLabel') -or $PSBoundParameters.ContainsKey('Endpoint') -or $PSBoundParameters.ContainsKey('ApiFormat')) {
    if (!$CatalogPath -or [string]::IsNullOrWhiteSpace($ProviderLabel) -or !$Endpoint) {
        throw 'To import a local catalog, supply -CatalogPath, -ProviderLabel and -Endpoint together.'
    }
    $catalogFile = Get-Item -LiteralPath $CatalogPath -ErrorAction Stop
    if ($catalogFile.PSIsContainer) { throw 'Select a catalog JSON file.' }
    $catalogArgs = @($catalogFile.FullName, $ProviderLabel, $Endpoint, $ApiFormat)
}
if (-not $Vsix) {
    $packages = @(Get-ChildItem -LiteralPath $PSScriptRoot -Filter "$name-*.vsix" -File)
    if ($packages.Count -ne 1) { throw 'Place this installer beside one release VSIX, or specify -Vsix.' }
    $Vsix = $packages[0].FullName
}
$archive = (Get-Item -LiteralPath $Vsix).FullName
$node = (Get-Command node.exe -ErrorAction Stop).Source
& $node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||a===22&&b>=13?0:1)"
if ($LASTEXITCODE) { throw 'Install Node.js 22.13 or newer.' }
$cli = Get-Command antigravity-ide.cmd -ErrorAction SilentlyContinue
if (!$cli) { $cli = Get-Item -LiteralPath (Join-Path $env:LOCALAPPDATA 'Programs\Antigravity IDE\bin\antigravity-ide.cmd') -ErrorAction SilentlyContinue }
$app = Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA 'Programs\antigravity\resources\app.asar')
if ($Target -eq 'Auto') {
    if ($app -and $cli) { $Target = 'Both' } elseif ($app) { $Target = 'App' } elseif ($cli) { $Target = 'IDE' } else { throw 'Install Antigravity app or Antigravity IDE first.' }
}
if ($Target -in 'IDE','Both' -and !$cli) { throw 'Antigravity IDE CLI was not found.' }
$base = [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'AntigravitySwarmControls'))
[IO.Directory]::CreateDirectory($base) | Out-Null
$stage = Join-Path $base ([guid]::NewGuid().ToString())
$digest = (Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash
$installed = Join-Path $base $digest
try {
    if (!(Test-Path -LiteralPath $installed)) {
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [IO.Compression.ZipFile]::ExtractToDirectory($archive, $stage)
        $manifest = Get-Content -Raw -LiteralPath (Join-Path $stage 'extension\package.json') | ConvertFrom-Json
        if ($manifest.name -ne $name -or $manifest.publisher -ne 'local-workspace') { throw 'Unexpected extension identity.' }
        [IO.Directory]::Move($stage, $installed)
    }
    if ($Target -in 'IDE','Both') {
        $command = if ($cli.Source) { $cli.Source } else { $cli.FullName }
        & $command --install-extension $archive --force
        if ($LASTEXITCODE) { throw 'Antigravity IDE could not install the VSIX.' }
    }
    & $node (Join-Path $installed 'extension\extension\setup.cjs') ($Target.ToLowerInvariant()) @catalogArgs
    if ($LASTEXITCODE) { throw 'Native setup did not finish. See the message above.' }
    Write-Output "Installed Antigravity Swarm Controls for $Target."
} finally {
    if ((Test-Path -LiteralPath $stage) -and [IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($stage)) -eq $base) {
        Remove-Item -Recurse -Force -LiteralPath $stage
    }
}
