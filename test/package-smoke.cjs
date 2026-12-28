'use strict'
// Windows release check. Run ONLY on a trusted ZIP built from this repository.
// It executes the extracted installer. The desktop and shortcut targets below
// are replaced in the disposable copy before any installer code is run.
const assert=require('node:assert/strict')
const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const {execFileSync}=require('node:child_process')
const {version}=require('../package.json')
const releaseName=`Codex-Plugin-Management-System-v${version}-win-x64`
const skillName='codex-plugin-setup'
const skillFiles=['SKILL.md','agents/openai.yaml','references/adapters.md','references/managed.md',
  'references/native.md','scripts/configure.cjs','scripts/detect.cjs','scripts/plugin.cjs']

assert.equal(process.platform,'win32','Use Windows for the package smoke test')
assert.ok(process.argv[2],'Usage: node test/package-smoke.cjs <release.zip>')
const zip=fs.realpathSync(process.argv[2])
assert.equal(path.basename(zip),releaseName+'.zip')
const skillZip=path.join(path.dirname(zip),`${skillName}-v${version}.zip`)
// WScript normalizes 8.3 aliases in shortcut metadata.
const temp=fs.realpathSync.native(os.tmpdir())
const sandbox=fs.mkdtempSync(path.join(temp,'Codex package check-'))
const local=path.join(sandbox,'LocalAppData')
const dest=path.join(sandbox,'Extracted release')
const standalone=path.join(sandbox,'Extracted skill')
const ps=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe')
const env={...process.env}
for(const k of Object.keys(env)) {
  if (/^(LOCALAPPDATA|CLOSURE_SOURCE|USAGE_SOURCE|NODE_OPTIONS|CODEX_HOME)$/i.test(k)) delete env[k]
}
Object.assign(env,{LOCALAPPDATA:local,TEST_ROOT:sandbox,CODEX_MOD_NONINTERACTIVE:'1'})
function run(file,args,cwd=sandbox) {
  return execFileSync(file,args,{cwd,env,encoding:'utf8',stdio:'pipe',windowsHide:true,timeout:120000}).replace(/^\uFEFF/,'')
}
function shell(script,cwd) {
  return run(ps,['-NoProfile','-NonInteractive','-STA','-Command',
    "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; "+script],cwd)
}
function extract(file,destination) {
  Object.assign(env,{TEST_ZIP:file,TEST_DEST:destination})
  return JSON.parse(shell(String.raw`
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip=[IO.Compression.ZipFile]::OpenRead($env:TEST_ZIP)
    try {
      foreach($entry in $zip.Entries) {
        $name=$entry.FullName
        if ($name -match '^[\\/]|:|(^|[\\/])\.\.?([\\/]|$)' -or
            $name -match '(^|[\\/])codex-mod-installer([\\/]|$)' -or
            $name -match '(^|[\\/])(\.git|\.codex|\.env|node_modules|Mods|backup|state|sessions|data|runtime)([\\/]|$)' -or
            $name -match '(\.(lnk|exe|jar|log|sqlite|jsonl|pem|key)|installed-panel\.png|node-path\.txt|auth\.json|settings\.json)$') {
          throw "Unexpected release entry $name"
        }
      }
      ConvertTo-Json -InputObject @($zip.Entries.FullName) -Compress
    } finally { $zip.Dispose() }
    Expand-Archive -LiteralPath $env:TEST_ZIP -DestinationPath $env:TEST_DEST
  `))
}
try {
  fs.mkdirSync(local)
  const mainEntries=extract(zip,dest)
  const skillEntries=extract(skillZip,standalone)
  const expected=skillFiles.map(file=>skillName+'/'+file).sort()
  assert.deepEqual(skillEntries.sort(),expected,'Standalone Skill ZIP entries')
  assert.deepEqual(mainEntries.filter(name=>/(^|[\\/])skills[\\/]/i.test(name)).sort(),
    expected.map(name=>releaseName+'/skills/'+name),'Bundled Skill ZIP entries')
  const entries=fs.readdirSync(dest,{recursive:true})
  const installers=entries.filter(f=>path.basename(f).toLowerCase()==='install.cmd')
  assert.equal(installers.length,1,'Expected one Install.cmd')
  const root=path.dirname(path.join(dest,installers[0]))
  assert.equal(root,path.join(dest,releaseName))
  for (const file of ['Install.cmd','install.cjs','README.md','windows/desktop.ps1','windows/shortcuts.ps1',
    'windows/InstallOptions.ps1','lib/runtime.cjs','lib/control.cjs','lib/usage-identity.cjs','vendor/usage-3.3.8/LICENSE',
    'vendor/usage-3.3.8/NOTICE.md']) {
    assert.ok(fs.lstatSync(path.join(root,file)).isFile(),file)
  }
  const bundled=path.join(root,'skills',skillName)
  for(const file of skillFiles) {
    const source=fs.readFileSync(path.join(__dirname,'../skills',skillName,file),'utf8').replace(/\r\n/g,'\n')
    for(const dir of [bundled,path.join(standalone,skillName)]) {
      const copy=path.join(dir,file)
      assert.ok(fs.lstatSync(copy).isFile(),copy)
      assert.equal(fs.readFileSync(copy,'utf8'),source,copy)
    }
  }
  assert.match(fs.readFileSync(path.join(bundled,'SKILL.md'),'utf8'),/^name: codex-plugin-setup$/m)
  assert.match(fs.readFileSync(path.join(bundled,'agents/openai.yaml'),'utf8'),/^  display_name: "Codex 插件安装与配置"$/m)
  console.log('PASS  Bundled and standalone Skill ZIPs match all eight source files')
  // Route every shortcut mode to the same isolated profile, even on reinstall.
  const links=path.join(root,'windows/shortcuts.ps1')
  fs.copyFileSync(links,path.join(sandbox,'original-shortcuts.ps1'),fs.constants.COPYFILE_EXCL)
  fs.writeFileSync(links,`param([string]$Mode)
    $ErrorActionPreference='Stop'
    if (!$env:TEST_ROOT -or $env:LOCALAPPDATA -ne (Join-Path $env:TEST_ROOT 'LocalAppData')) {throw 'Wrong test profile'}
    & (Join-Path $env:TEST_ROOT 'original-shortcuts.ps1') -Mode $Mode -TestRoot $env:TEST_ROOT
  `)
  fs.writeFileSync(path.join(root,'windows/desktop.ps1'),`param([string]$Mode)
    if ($Mode -ne 'Inspect') {throw 'Unexpected desktop operation'}
    '{"version":"26.1.0.0","instances":0,"appId":"Fixture!App","executable":"ChatGPT.exe"}'
  `)
  const base=path.join(local,'Codex'), mods=path.join(base,'Mods'), home=path.join(base,'ModManager')
  const exe=path.join(home,'CodexMods.exe')
  assert.ok(!fs.existsSync(base))
  for(let pass=1;pass<=2;pass++) {
    shell("& '.\\Install.cmd'; exit $LASTEXITCODE",root)
    assert.ok(fs.statSync(exe).size>0)
    assert.deepEqual(fs.readdirSync(mods),[])
    const list=JSON.parse(run(process.execPath,[path.join(home,'manager.cjs'),'list']))
    assert.equal(list.root,mods)
    assert.deepEqual(list.mods,[])
    const shortcuts=JSON.parse(shell(`
      $w=New-Object -ComObject WScript.Shell
      $items=@(Get-ChildItem -LiteralPath $env:TEST_ROOT -Filter '*.lnk' -Recurse |
        ForEach-Object { $w.CreateShortcut($_.FullName) | Select-Object FullName,TargetPath,Arguments })
      ConvertTo-Json -InputObject $items -Compress
    `))
    assert.equal(shortcuts.length,4)
    for(const link of shortcuts) assert.equal(link.TargetPath,exe)
    for(const scope of ['Desktop','Programs']) {
      const items=shortcuts.filter(s=>path.dirname(s.FullName)===path.join(sandbox,scope))
      assert.deepEqual(items.map(s=>s.Arguments).sort(),['','--panel'])
    }
    console.log('PASS  Install.cmd pass '+pass+', empty Mods, CLI, four isolated links')
  }
  const panel=JSON.parse(run(ps,['-NoProfile','-NonInteractive','-STA','-File',path.join(home,'windows/Panel.ps1'),'-Check']))
  assert.equal(panel.root,mods)
  assert.deepEqual(panel.rows,[])
  console.log('PASS  Offline standalone panel check')
  run(process.execPath,[path.join(root,'install.cjs'),'--with-usage'],root)
  const selected=JSON.parse(run(process.execPath,[path.join(home,'manager.cjs'),'list']))
  assert.equal(selected.realtime,false)
  assert.equal(selected.mods.length,1)
  const [monitor]=selected.mods
  const skill=path.join(bundled,'scripts/plugin.cjs')
  const status=JSON.parse(run(process.execPath,[skill,'status']))
  assert.equal(status.root,selected.root)
  assert.equal(status.realtime,selected.realtime)
  assert.equal(status.mods.length,1)
  for(const key of ['id','kind','folderName','ready','enabled','state']) assert.equal(status.mods[0][key],monitor[key],key)
  const probe=JSON.parse(run(process.execPath,[skill,'inspect',path.join(mods,monitor.folderName)]))
  assert.equal(probe.probeRoute,'usage')
  assert.equal(probe.route,'usage-review')
  assert.equal(monitor.kind,'usage')
  assert.equal(monitor.ready,true)
  assert.equal(monitor.enabled,true)
  const cli=path.join(home,'manager.cjs')
  assert.equal(JSON.parse(run(process.execPath,[cli,'toggle',monitor.id,'off'])).mods[0].enabled,false)
  console.log('PASS  Offline opt-in monitor install and offline toggle')
  fs.renameSync(path.join(mods,monitor.folderName),path.join(mods,'Renamed after install'))
  run(process.execPath,[path.join(root,'install.cjs'),'--with-usage'],root)
  const after=JSON.parse(run(process.execPath,[cli,'list'])).mods
  assert.equal(after.length,1)
  assert.equal(after[0].id,monitor.id)
  assert.equal(after[0].enabled,false)
  assert.equal(after[0].folderName,'Renamed after install')
  console.log('PASS  Renamed monitor reused without changing its saved switch')
} finally {
  const target=fs.realpathSync.native(sandbox)
  assert.equal(target,sandbox)
  assert.equal(path.dirname(target),temp)
  assert.match(path.basename(target),/^Codex package check-[a-zA-Z0-9]+$/)
  fs.rmSync(target,{recursive:true,force:true,maxRetries:5,retryDelay:150})
}
