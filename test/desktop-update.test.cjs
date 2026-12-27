'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const {execFileSync}=require('node:child_process')

// Shadow the Windows cmdlets in a private PowerShell instance. Neither COM
// activation, a real process query, nor a client connection is permitted here.
const harness=String.raw`
$ErrorActionPreference='Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
class ModManagerApp {
  static [int] Start([string]$id,[string]$arguments) {
    if ($id -ne $env:FAKE_EXPECTED_ID -or !$arguments.Contains('--remote-debugging-address=127.0.0.1')) {
      throw 'unexpected activation'
    }
    return 431
  }
}
function Add-Type([string]$TypeDefinition) {
  if (!$TypeDefinition.Contains('IActivate')) { throw 'unexpected type' }
}
function Start-Process { throw 'no real processes' }
function Get-AppxPackage([string]$Name) {
  if ($Name -ne 'OpenAI.Codex') { throw 'wrong package' }
  $fixture.packages
}
function Get-AppxPackageManifest([string]$Package) {
  $pkg=@($fixture.packages | Where-Object { $_.PackageFullName -eq $Package })
  if ($pkg.Count -ne 1) { throw 'unknown package' }
  [xml]$pkg[0].manifest
}
function Get-CimInstance([string]$ClassName,[string]$Filter) {
  if ($ClassName -ne 'Win32_Process') { throw 'wrong class' }
  foreach ($row in $fixture.processes) {
    $name=[IO.Path]::GetFileName($row.ExecutablePath)
    if ($Filter -eq "Name='$name'") { $row }
  }
}
function Get-NetTCPConnection([int]$LocalPort,[string]$State,[string]$ErrorAction) {
  if ($State -ne 'Listen' -or $LocalPort -ne 34961) { throw 'unexpected listener request' }
  $fixture.listeners
}
foreach ($fixture in (Get-Content -LiteralPath $env:FAKE_CASES -Raw -Encoding UTF8 | ConvertFrom-Json)) {
  $env:CODEX_MOD_PORT=$fixture.port
  $env:CODEX_MOD_OWNER='431'
  $env:CODEX_MOD_PROFILE=''
  $env:FAKE_EXPECTED_ID=$fixture.expectedId
  try { & $env:FAKE_SCRIPT -Mode $fixture.mode }
  catch { [Console]::WriteLine((ConvertTo-Json -InputObject @{error=$_.Exception.Message} -Compress)) }
}
`

const family='OpenAI.Codex_2p2nqsd0c76g0'
const entry=(id,exe,extra='',visual='')=>
  '<Application Id="'+id+'" Executable="'+exe+'" EntryPoint="Windows.FullTrustApplication" '+extra+'>'+
  '<uap:VisualElements DisplayName="Desktop" '+visual+'/></Application>'

function setup(t) {
  const temp=fs.realpathSync.native(os.tmpdir())
  const root=fs.mkdtempSync(path.join(temp,'codex-store-check-'))
  t.after(()=>{
    assert.equal(path.dirname(fs.realpathSync.native(root)),temp)
    assert.match(path.basename(root),/^codex-store-check-[a-z0-9]+$/i)
    fs.rmSync(root,{recursive:true,force:true,maxRetries:3})
  })
  const driver=path.join(root,'driver.ps1'),cases=path.join(root,'cases.json')
  const script=path.resolve(__dirname,'../windows/desktop.ps1')
  assert.deepEqual([...fs.readFileSync(script).subarray(0,3)],[239,187,191])
  fs.writeFileSync(driver,'\ufeff'+harness)
  const pkg=(version,relative,entries)=>{
    const name='OpenAI.Codex_'+version+'_x64__2p2nqsd0c76g0'
    const dir=path.join(root,'应用 商店',name)
    const exe=path.join(dir,relative)
    fs.mkdirSync(path.dirname(exe),{recursive:true})
    fs.writeFileSync(exe,'inert')
    return {Version:version,Name:'OpenAI.Codex',PackageFamilyName:family,PackageFullName:name,
      Publisher:'CN=fixture',InstallLocation:dir,exe,
      manifest:'<Package xmlns:uap="urn:fixture"><Identity Name="OpenAI.Codex" Publisher="CN=fixture" Version="'+
        version+'"/><Applications>'+entries+'</Applications></Package>'}
  }
  const run=rows=>{
    fs.writeFileSync(cases,JSON.stringify(rows))
    const output=execFileSync(path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile','-NonInteractive','-File',driver],{windowsHide:true,encoding:'utf8',timeout:25000,
        env:{...process.env,FAKE_SCRIPT:script,FAKE_CASES:cases},stdio:['ignore','pipe','pipe']})
    const results=output.trim().split(/\r?\n/).map(x=>JSON.parse(x))
    assert.equal(results.length,rows.length)
    return results
  }
  return {pkg,run}
}
const options={skip:process.platform!=='win32'}
test('商店升级后重新定位登记目录、版本和唯一桌面入口，同名隐藏入口不可启动',options,t=>{
  const {pkg,run}=setup(t)
  const old=pkg('26.9.1.0','app/ChatGPT.exe',entry('App','app/ChatGPT.exe')+
    entry('Skydive','app/ChatGPT.exe','uap:Parameters="--open-skydive"','AppListEntry="none"'))
  const latest=pkg('26.10.1.0','desktop/Codex.exe',entry('NewDesktop','desktop\\Codex.exe')+
    entry('Hidden','desktop/Codex.exe','','AppListEntry="none"')+
    entry('Other','desktop/Codex.exe','uap:Parameters="--special"')+
    entry('CLI','app/resources/codex.exe'))
  const foreign={...latest,Version:'88.1.1.0',PackageFullName:'another',PackageFamilyName:'untrusted'}
  const next={packages:[old,foreign,latest],port:'34961',expectedId:family+'!NewDesktop'}
  const processes=[
    {ProcessId:430,ExecutablePath:old.exe,CommandLine:'old'},
    {ProcessId:431,ExecutablePath:latest.exe,CommandLine:'desktop --remote-debugging-port=34961'},
    {ProcessId:432,ExecutablePath:latest.exe,CommandLine:'desktop --type=renderer'}
  ]
  const [before,launch,existing,after,verified]=run([
    {packages:[old],mode:'Inspect'},
    {...next,mode:'Launch'},
    {...next,mode:'Launch',processes},
    {...next,mode:'Inspect',processes},
    {...next,mode:'Verify',processes,listeners:[{OwningProcess:431,LocalAddress:'127.0.0.1'}]}
  ])
  assert.deepEqual(before,{appId:family+'!App',executable:old.exe,version:old.Version,instances:0})
  const identity={appId:next.expectedId,executable:latest.exe,version:latest.Version}
  assert.deepEqual(launch,{...identity,existing:false,pid:431})
  assert.deepEqual(existing,{...identity,existing:true})
  assert.deepEqual(after,{...identity,instances:1})
  assert.deepEqual(verified,{...identity,pid:431,verified:true})
})
test('拒绝身份或清单不匹配、多个主入口、隐藏入口、命令行助手和越界路径',options,t=>{
  const {pkg,run}=setup(t)
  const rel='app/ChatGPT.exe'
  const good=pkg('26.1.2.3',rel,entry('App',rel))
  const altered=(before,after)=>({...good,manifest:good.manifest.replace(before,after)})
  const cases=[
    {...good,PackageFamilyName:'untrusted'},
    altered('CN=fixture','CN=other'),
    altered('26.1.2.3','26.1.2.4'),
    pkg('26.1.2.4',rel,entry('A',rel)+entry('B',rel)),
    pkg('26.1.2.5',rel,entry('App',rel,'','AppListEntry="none"')),
    pkg('26.1.2.6','app/resources/codex.exe',entry('App','app/resources/codex.exe')),
    pkg('26.1.2.7',rel,entry('App','app/../app/ChatGPT.exe')),
    pkg('26.1.2.8',rel,entry('App',good.exe)),
    pkg('26.1.2.9',rel,entry('App','missing/ChatGPT.exe')),
    pkg('26.1.2.10','app/helper.exe',entry('App','app/helper.exe'))
  ]
  const results=run(cases.map(p=>({packages:[p],mode:'Inspect'})))
  for (const [i,r] of results.entries()) assert.ok(r.error,'should reject '+i)
})
test('独立程序只核验进程身份，内嵌接入另需指定进程和回环端口',options,t=>{
  const {pkg,run}=setup(t)
  const good=pkg('26.10.1.0','app/ChatGPT.exe',entry('App','app/ChatGPT.exe'))
  const processRow={ExecutablePath:good.exe,ProcessId:431,CommandLine:'desktop'}
  const base={mode:'VerifyDesktop',packages:[good],processes:[processRow]}
  const attach={...base,mode:'Verify',port:'34961'}
  const listening={...attach,processes:[{...processRow,CommandLine:'desktop --remote-debugging-port=34961'}]}
  const [identity,...failed]=run([
    base,
    ...[{ProcessId:432},{ExecutablePath:path.join(good.InstallLocation,'old','ChatGPT.exe')},
      {CommandLine:'desktop --type=renderer'},{CommandLine:'desktop --open-skydive'}].map(
      patch=>({...base,processes:[{...processRow,...patch}]})),
    attach,listening,
    {...listening,listeners:[{OwningProcess:432,LocalAddress:'127.0.0.1'}]},
    {...listening,listeners:[{OwningProcess:431,LocalAddress:'0.0.0.0'}]}
  ])
  assert.deepEqual(identity,{identityVerified:true,pid:431,version:good.Version,appId:family+'!App',executable:good.exe})
  for (const [i,r] of failed.entries()) assert.ok(r.error,'expected identity/port rejection '+i)
})
