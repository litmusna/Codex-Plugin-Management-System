param([ValidateSet('Inspect','Launch','Verify','VerifyDesktop','Focus','Confirm','ConfirmStop','Notice','CloseExternal')][string]$Mode='Inspect')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
function Reply($o) { [Console]::WriteLine((ConvertTo-Json -InputObject $o -Compress -Depth 5)) }
if ($Mode -in 'Confirm','ConfirmStop','Notice') {
  Add-Type -AssemblyName System.Windows.Forms
  $message = $env:CODEX_MOD_TEXT
  if ($Mode -ne 'Notice') {
    $title = if ($Mode -eq 'ConfirmStop') { 'Codex · 确认强制停止' } else { 'Codex · 确认启用外部程序' }
    $yes=[System.Windows.Forms.MessageBox]::Show($message,$title,'YesNo','Warning','Button2')
    Reply ($yes -eq 'Yes')
  } else { [void][System.Windows.Forms.MessageBox]::Show($message,'Codex · 插件管理','OK','Information'); Reply $true }
  exit 0
}
if ($Mode -eq 'CloseExternal') {
  $c = Get-Process -Id ([int]$env:CODEX_MOD_CHILD) -ErrorAction SilentlyContinue
  if ($c -and $c.Path -eq $env:CODEX_MOD_EXECUTABLE -and $c.MainWindowHandle -ne 0) { [void]$c.CloseMainWindow() }
  Reply $true
  exit 0
}
# Re-resolve registration on every operation. Store package directory names
# change across updates, and the Version property may be a string in PS 5.1.
$family = 'OpenAI.Codex_2p2nqsd0c76g0'
$pkg = Get-AppxPackage -Name 'OpenAI.Codex' | Where-Object {
  $_.Name -eq 'OpenAI.Codex' -and $_.PackageFamilyName -eq $family -and
  !$_.IsFramework -and !$_.IsResourcePackage
} | Sort-Object { [version]$_.Version } -Descending | Select-Object -First 1
if (!$pkg -or !$pkg.PackageFullName -or !$pkg.InstallLocation) { throw '未找到受支持的商店版 Codex。' }
$manifest = (Get-AppxPackageManifest -Package $pkg.PackageFullName).Package
if ($manifest.Identity.Name -ne $pkg.Name -or !$manifest.Identity.Publisher -or
    $manifest.Identity.Publisher -ne $pkg.Publisher -or [version]$manifest.Identity.Version -ne [version]$pkg.Version) {
  throw '商店版 Codex 注册信息与应用清单不一致。'
}
$version = [string]$pkg.Version
$base = [IO.Path]::GetFullPath($pkg.InstallLocation).TrimEnd('\') + '\'
# Hidden helpers may share ChatGPT.exe. Keep the known visible main entry or
# accept a single unambiguous full-trust GUI entry if the Store ID changes.
$candidates = @($manifest.Applications.Application | Where-Object {
  $_.Id -match '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$' -and
  $_.EntryPoint -eq 'Windows.FullTrustApplication' -and $_.VisualElements -and
  $_.VisualElements.AppListEntry -ne 'none' -and !$_.Parameters -and
  $_.Executable -notmatch '(^|[\\/])(resources|cli|plugins)([\\/]|$)' -and
  $_.Executable -match '(^|[\\/])(ChatGPT|Codex)\.exe$'
})
$preferred = @($candidates | Where-Object { $_.Id -eq 'App' })
if ($preferred.Count -eq 1) { $app = $preferred[0] }
elseif ($candidates.Count -eq 1) { $app = $candidates[0] }
else { throw '无法唯一确定 Codex 主入口。' }
$relative = [string]$app.Executable
if ([IO.Path]::IsPathRooted($relative) -or $relative -match '[:]|(^|[\\/])\.\.?([\\/]|$)') {
  throw '官方应用清单中的路径无效。'
}
$exe = [IO.Path]::GetFullPath([IO.Path]::Combine($base, $relative))
if (!$exe.StartsWith($base, [StringComparison]::OrdinalIgnoreCase) -or !(Test-Path -LiteralPath $exe -PathType Leaf)) {
  throw '找不到当前版本的官方桌面程序。'
}
$exeName = [IO.Path]::GetFileName($exe)
$appId = "$family!$($app.Id)"
function Mains {
  Get-CimInstance Win32_Process -Filter "Name='$exeName'" | Where-Object {
    $_.ExecutablePath -eq $exe -and $_.CommandLine -and
    $_.CommandLine -notmatch '(?:^|\s)"?--(?:type|open-skydive)(?:=|\s|"|$)'
  }
}
if ($Mode -eq 'Focus') {
  Start-Process -FilePath "$env:WINDIR\explorer.exe" -ArgumentList ('shell:AppsFolder\' + $appId) -WindowStyle Hidden
  Reply $true
  exit 0
}
if ($Mode -eq 'Inspect') {
  $m=@(Mains)
  Reply @{version=$version;executable=$exe;appId=$appId;instances=$m.Count}
  exit 0
}
if ($Mode -in 'Verify','VerifyDesktop') {
  $processId=[int]$env:CODEX_MOD_OWNER
  $owner=@(Mains | Where-Object { $_.ProcessId -eq $processId })
  if ($processId -lt 1 -or $owner.Count -ne 1) { throw '已启动的客户端不匹配。' }
  if ($Mode -eq 'VerifyDesktop') {
    # No debugger or renderer capability. This is only an identity check.
    Reply @{pid=$processId;identityVerified=$true;version=$version;appId=$appId;executable=$exe}
    exit 0
  }
}
$port=[int]$env:CODEX_MOD_PORT
if ($port -lt 1024 -or $port -gt 65535) { throw '端口无效。' }
$profileDir = $env:CODEX_MOD_PROFILE
if ($profileDir -and ($profileDir -ne (Join-Path $env:APPDATA 'Codex\web\Codex') -or $profileDir -match '["\r\n]')) {
  throw '无法确认桌面版的配置目录。'
}
if ($Mode -eq 'Verify') {
  if ($owner[0].CommandLine -notmatch "(?:^|\s)--remote-debugging-port=$port(?:\s|$)") { throw '已启动的客户端不匹配。' }
  $listeners=@(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
  if (!$listeners.Count -or @($listeners | Where-Object {$_.OwningProcess -ne $processId -or $_.LocalAddress -ne '127.0.0.1'}).Count) {
    throw '等待官方客户端的本机连接。'
  }
  Reply @{pid=$processId;verified=$true;version=$version;appId=$appId;executable=$exe}
  exit 0
}
# Use the Store package activation API rather than a path pinned to one release.
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class ModManagerApp {
    [ComImport, Guid("2E941141-7F97-4756-BA1D-9DECDE894A3D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IActivate {
        [PreserveSig] int ActivateApplication([MarshalAs(UnmanagedType.LPWStr)] string id,
            [MarshalAs(UnmanagedType.LPWStr)] string args, uint flags, out uint pid);
    }
    [ComImport, Guid("45BA127D-10A8-46EA-8AB7-56EA9078943C")] class AppManager {}
    public static int Start(string id, string args) {
        uint pid;
        var manager = (IActivate)new AppManager();
        Marshal.ThrowExceptionForHR(manager.ActivateApplication(id, args, 2, out pid));
        return checked((int)pid);
    }
}
'@
if (@(Mains).Count) { Reply @{existing=$true;version=$version;appId=$appId;executable=$exe}; exit 0 }
$opts="--remote-debugging-port=$port --remote-debugging-address=127.0.0.1"
if ($profileDir) { $opts += ' --user-data-dir="' + $profileDir + '"' }
$processId=[ModManagerApp]::Start($appId,$opts)
Reply @{existing=$false;pid=$processId;version=$version;appId=$appId;executable=$exe}
