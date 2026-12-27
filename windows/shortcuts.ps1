[CmdletBinding()]
param(
    [ValidateSet('Plan','Install','Restore')]
    [string]$Mode = 'Plan',
    [string]$TestRoot
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

if ($PSBoundParameters.ContainsKey('TestRoot')) {
    if ([string]::IsNullOrWhiteSpace($TestRoot) -or ![IO.Path]::IsPathRooted($TestRoot)) {
        throw '测试目录必须是绝对路径。'
    }
    $root = [IO.Path]::GetFullPath($TestRoot)
    $desktop = Join-Path $root 'Desktop'
    $programs = Join-Path $root 'Programs'
    $local = Join-Path $root 'LocalAppData'
    if ($desktop -eq [Environment]::GetFolderPath('DesktopDirectory') -or
        $programs -eq [Environment]::GetFolderPath('Programs') -or
        $local -eq [Environment]::GetFolderPath('LocalApplicationData')) {
        throw '测试目录不能指向真实用户目录。'
    }
} else {
    $desktop = [Environment]::GetFolderPath('DesktopDirectory')
    $programs = [Environment]::GetFolderPath('Programs')
    $local = [Environment]::GetFolderPath('LocalApplicationData')
}
$manager = Join-Path $local 'Codex\ModManager'
$exe = Join-Path $manager 'CodexMods.exe'
$backupDir = Join-Path $manager 'backup'
$marker = '通过 Codex 模组管理器启动 Codex'
$ws = New-Object -ComObject WScript.Shell

function Test-UsageShortcut($Link) {
    if ($Link.TargetPath -ne (Join-Path $env:SystemRoot 'System32\wscript.exe')) { return $false }
    if ($Link.WorkingDirectory -notmatch '^[a-z]:\\(?:[^\\]+\\)*Codex Desktop Usage Monitor Windows\\\d+\.\d+\.\d+$') {
        return $false
    }
    if ($Link.Arguments -notmatch '^\s*"([^"]+)"\s+"([^"]+)"\s+(\d{1,5})\s*$') { return $false }
    $scriptPath = Join-Path $Link.WorkingDirectory 'scripts\launch-codex-monitor-hidden.vbs'
    $psPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    return ($Matches[1] -eq $scriptPath -and $Matches[2] -eq $psPath -and
        [int]$Matches[3] -ge 1024 -and [int]$Matches[3] -le 65535)
}

function Test-ManagerShortcut($Link) {
    return ($Link.TargetPath -eq $exe -and $Link.WorkingDirectory -eq $manager -and
        $Link.Arguments -eq '' -and $Link.Description -eq $marker)
}

function Get-ContentHash([string]$File) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($sha.ComputeHash([IO.File]::ReadAllBytes($File))).Replace('-','') }
    finally { $sha.Dispose() }
}

function Assert-RegularPath([string]$File) {
    if (Test-Path -LiteralPath $File) {
        $item = Get-Item -LiteralPath $File -Force
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw "不处理符号链接或目录联接 $File"
        }
    }
}

function Test-OurLink($link,$item) {
    return ($link.TargetPath -eq $exe -and $link.WorkingDirectory -eq $manager -and
        $link.Arguments -ceq $item.arguments -and $link.Description -ceq $item.description)
}

function New-ShortcutPlan([string]$Scope, [string]$Dir, [string]$Kind) {
    $panel = $Kind -eq 'Panel'
    $name = if ($panel) { 'Codex 插件管理.lnk' } else { 'Codex（带插件）.lnk' }
    $item = [pscustomobject]@{
        scope = $Scope
        kind = $Kind
        path = Join-Path $Dir $name
        backup = Join-Path $backupDir ($Scope + '.Codex.lnk')
        status = if ($Mode -eq 'Restore') { 'Missing' } else { 'Install' }
        arguments = if ($panel) { '--panel' } else { '' }
        description = if ($panel) { '打开 Codex 插件管理面板' } else { $marker }
        hash = ''
    }
    if (!(Test-Path -LiteralPath $item.path)) { return $item }
    $item.status = 'Unrelated'
    try {
        Assert-RegularPath $item.path
        $item.hash = Get-ContentHash $item.path
        if (Test-OurLink ($ws.CreateShortcut($item.path)) $item) {
            $item.status = if ($Mode -eq 'Restore') { 'Remove' } else { 'Managed' }
        }
    } catch { $item.status = 'Unrelated' }
    return $item
}

function Get-ShortcutIcon($Item) {
    if ($Item.kind -eq 'Panel') { return "$env:SystemRoot\System32\shell32.dll,21" }
    if ([IO.File]::Exists($Item.backup)) {
        try {
            Assert-RegularPath $Item.backup
            $icon = $ws.CreateShortcut($Item.backup).IconLocation
            if ($icon -match '^([A-Za-z]:\\.+),\s*-?\d+$' -and [IO.File]::Exists($Matches[1])) {
                return $icon
            }
        } catch { }
    }
    return "$exe,0"
}

function Install-Shortcut($Item) {
    $folder = [IO.Path]::GetDirectoryName($Item.path)
    [void][IO.Directory]::CreateDirectory($folder)
    $tmp = Join-Path $folder ([guid]::NewGuid().ToString('N') + '.lnk')
    try {
        $link = $ws.CreateShortcut($tmp)
        $link.TargetPath = $exe
        $link.Arguments = $Item.arguments
        $link.WorkingDirectory = $manager
        $link.IconLocation = Get-ShortcutIcon $Item
        $link.Description = $Item.description
        $link.WindowStyle = 1
        $link.Save()
        if (!(Test-OurLink ($ws.CreateShortcut($tmp)) $Item)) {
            throw "新快捷方式校验失败 $($Item.path)"
        }
        $Item.hash = Get-ContentHash $tmp
        # Move will fail if someone has created a new entry since the plan.
        [IO.File]::Move($tmp, $Item.path)
        $Item.status = 'Installed'
    } finally {
        if ([IO.File]::Exists($tmp)) { [IO.File]::Delete($tmp) }
    }
}

function Remove-ManagedShortcut($Item) {
    Assert-RegularPath $Item.path
    if ((Get-ContentHash $Item.path) -ne $Item.hash -or
        !(Test-OurLink ($ws.CreateShortcut($Item.path)) $Item)) {
        throw "快捷方式已变化，未删除 $($Item.path)"
    }
    [IO.File]::Delete($Item.path)
    $Item.status = 'Removed'
}

# Do not recreate deleted Codex.lnk files. Only undo earlier in-place upgrades.
function Restore-LegacyShortcut([string]$Scope, [string]$Dir) {
    $file = Join-Path $Dir 'Codex.lnk'
    if (![IO.File]::Exists($file)) { return }
    Assert-RegularPath $file
    $oldHash = Get-ContentHash $file
    try { $managed = Test-ManagerShortcut ($ws.CreateShortcut($file)) } catch { return }
    if (!$managed) { return }
    $backup = Join-Path $backupDir ($Scope + '.Codex.lnk')
    Assert-RegularPath $backup
    if (![IO.File]::Exists($backup) -or !(Test-UsageShortcut ($ws.CreateShortcut($backup)))) {
        throw "原快捷方式备份缺失或不匹配，已保留旧入口 $file"
    }
    $tmp = Join-Path $Dir ([guid]::NewGuid().ToString('N') + '.tmp')
    try {
        [IO.File]::Copy($backup, $tmp, $false)
        if ((Get-ContentHash $file) -ne $oldHash) { throw "旧入口已变化，未覆盖 $file" }
        [IO.File]::Replace($tmp, $file, [System.Management.Automation.Language.NullString]::Value)
    } finally {
        if ([IO.File]::Exists($tmp)) { [IO.File]::Delete($tmp) }
    }
}

Assert-RegularPath $manager
Assert-RegularPath $backupDir
if ($PSBoundParameters.ContainsKey('TestRoot')) {
    foreach ($dir in @($root,$desktop,$programs,$local)) { Assert-RegularPath $dir }
}
$items = @(
    New-ShortcutPlan 'Desktop' $desktop 'Launch'
    New-ShortcutPlan 'Desktop' $desktop 'Panel'
    New-ShortcutPlan 'Programs' $programs 'Launch'
    New-ShortcutPlan 'Programs' $programs 'Panel'
)
if ($Mode -eq 'Install') {
    Assert-RegularPath $exe
    if (![IO.File]::Exists($exe)) { throw "未找到启动程序 $exe" }
    foreach ($item in $items) {
        if ($item.status -eq 'Unrelated') { throw "已存在同名非受管入口，未覆盖 $($item.path)" }
    }
    try {
        foreach ($item in $items) {
            if ($item.status -eq 'Install') { Install-Shortcut $item }
        }
    } catch {
        $reason = $_.Exception.Message
        foreach ($item in $items) {
            if ($item.status -ne 'Installed') { continue }
            try { Remove-ManagedShortcut $item }
            catch { $reason += "。回滚失败 $($item.path)" }
        }
        throw $reason
    }
} elseif ($Mode -eq 'Restore') {
    foreach ($item in $items) {
        if ($item.status -eq 'Remove') { Remove-ManagedShortcut $item }
    }
    Restore-LegacyShortcut 'Desktop' $desktop
    Restore-LegacyShortcut 'Programs' $programs
}

[pscustomobject]@{
    mode = $Mode
    items = @($items | Select-Object scope,kind,path,backup,status)
} | ConvertTo-Json -Depth 4 -Compress
