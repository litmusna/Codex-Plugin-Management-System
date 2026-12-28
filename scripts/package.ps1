#requires -Version 5.1
# Include only the release allowlist, opt-in upstream files and the standalone skill.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
$root = Split-Path -Parent $PSScriptRoot
$version = (Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid release version.' }
$base = "Codex-Plugin-Management-System-v$version-win-x64"
$files = @(
    'Install.cmd', 'README.md', 'README.zh-CN.md', 'restore.cmd', 'install.cjs', 'manager.cjs',
    'lib/bridge.cjs', 'lib/catalog.cjs', 'lib/usage-identity.cjs', 'lib/host.cjs', 'lib/status.cjs', 'lib/control.cjs', 'lib/runtime.cjs',
    'adapters/closure.cjs', 'adapters/usage.cjs',
    'windows/desktop.ps1', 'windows/Panel.ps1', 'windows/shortcuts.ps1', 'windows/Start.cs',
    'ui/settings.js', 'ui/preview.png', 'windows/InstallOptions.ps1',
    'skills/codex-plugin-setup/SKILL.md', 'skills/codex-plugin-setup/agents/openai.yaml',
    'skills/codex-plugin-setup/references/managed.md', 'skills/codex-plugin-setup/references/adapters.md',
    'skills/codex-plugin-setup/references/native.md', 'skills/codex-plugin-setup/scripts/plugin.cjs',
    'skills/codex-plugin-setup/scripts/detect.cjs', 'skills/codex-plugin-setup/scripts/configure.cjs'
)
$usage = @(
    'LICENSE','NOTICE.md','VERSION',
    'assets/usage-constants.js','assets/usage-i18n.js','assets/usage-inject.js','assets/usage-placement.js','assets/usage-history.js',
    'scripts/start-monitor.ps1','scripts/monitor-utils.ps1','scripts/configure-from-panel.ps1','scripts/configure-token-baseline.ps1',
    'scripts/resolve-desktop-queue-cli.ps1','scripts/auto-resume.mjs','scripts/current-thread.mjs','scripts/desktop-request.mjs',
    'scripts/injector.mjs','scripts/ui-settings.mjs','scripts/usage-client.mjs','scripts/usage/scheduling.mjs',
    'scripts/usage/history.mjs','scripts/validate-provider.mjs'
)
foreach ($name in $usage) { $files += "vendor/usage-3.3.8/$name" }
$dist = Join-Path $root 'dist'
[void][IO.Directory]::CreateDirectory($dist)
if ((Get-Item -LiteralPath $dist -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Invalid dist directory.' }
function Write-ReleaseZip($base, $files, $prefixToDrop = '') {
    $zipPath = Join-Path $dist "$base.zip"
    $tmp = Join-Path $dist ([guid]::NewGuid().ToString('N') + '.tmp')
    $utf8 = [Text.UTF8Encoding]::new($false, $true)
    try {
        $stream = [IO.File]::Open($tmp, 'CreateNew', 'ReadWrite', 'None')
        try {
            $zip = [IO.Compression.ZipArchive]::new($stream, 'Create', $true)
            try {
                foreach ($name in $files) {
                    $item = Get-Item -LiteralPath (Join-Path $root $name)
                    if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw "Invalid file $name" }
                    $bytes = [IO.File]::ReadAllBytes($item.FullName)
                    if ($name -notmatch '\.png$|^vendor/') {
                        # Match .gitattributes regardless of how the checkout was made.
                        $content = $utf8.GetString($bytes).Replace("`r`n", "`n")
                        if ($name -match '\.(cmd|ps1|cs)$') { $content = $content.Replace("`n", "`r`n") }
                        if ($name -match '\.ps1$' -and $content[0] -ne [char]0xFEFF) { throw "$name needs a UTF-8 BOM for Windows PowerShell." }
                        $bytes = $utf8.GetBytes($content)
                    }
                    $relative = $name.Substring($prefixToDrop.Length)
                    $folder = if ($prefixToDrop) { 'codex-plugin-setup' } else { $base }
                    $entry = $zip.CreateEntry("$folder/$relative", [IO.Compression.CompressionLevel]::Optimal)
                    $entry.LastWriteTime = [DateTimeOffset]::new(2000,1,1,0,0,0,[TimeSpan]::Zero)
                    $out = $entry.Open()
                    try { $out.Write($bytes,0,$bytes.Length) } finally { $out.Dispose() }
                }
            } finally { $zip.Dispose() }
        } finally { $stream.Dispose() }
        if ([IO.File]::Exists($zipPath)) { [IO.File]::Replace($tmp,$zipPath,[Management.Automation.Language.NullString]::Value) }
        else { [IO.File]::Move($tmp,$zipPath) }
    } finally {
        if ([IO.File]::Exists($tmp)) { [IO.File]::Delete($tmp) }
    }
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $hash = [BitConverter]::ToString($sha.ComputeHash([IO.File]::ReadAllBytes($zipPath))).Replace('-', '').ToLowerInvariant() }
    finally { $sha.Dispose() }
    [IO.File]::WriteAllText("$zipPath.sha256", "$hash  $base.zip" + [Environment]::NewLine, $utf8)
    Write-Output "$zipPath ($($files.Count) files)"
    Write-Output "SHA256  $hash"
}
$prefix = 'skills/codex-plugin-setup/'
$skill = Get-Content -LiteralPath (Join-Path $root ($prefix + 'SKILL.md')) -Encoding UTF8 -Raw
if ($skill -cnotmatch '(?m)^name: codex-plugin-setup\r?$') { throw 'Invalid skill name.' }
Write-ReleaseZip $base $files
Write-ReleaseZip "codex-plugin-setup-v$version" @($files | Where-Object { $_.StartsWith($prefix) }) $prefix
