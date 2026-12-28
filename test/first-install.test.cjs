'use strict'

const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const {execFileSync}=require('node:child_process')
const {paths}=require('../lib/host.cjs')
const {save,read,key}=require('../lib/catalog.cjs')

// Install from a clean, dependency-free copy. Desktop inspection is simulated.
// The real shortcut code runs only with -TestRoot, including during restoration.
function fixture(t) {
  const temp=fs.realpathSync(os.tmpdir())
  const root=fs.mkdtempSync(path.join(temp,'codex-first-install-'))
  t.after(()=>{
    const target=fs.realpathSync(root)
    assert.equal(path.dirname(target),temp)
    assert.match(path.basename(target),/^codex-first-install-[a-zA-Z0-9]+$/)
    fs.rmSync(target,{recursive:true,maxRetries:4})
  })
  const source=path.join(root,'unpacked release 安装')
  const local=path.join(root,'LocalAppData')
  const p=paths(path.join(local,'Codex'))
  fs.mkdirSync(local)
  for (const file of ['install.cjs','manager.cjs','restore.cmd','windows/Start.cs','windows/Panel.ps1',
    'lib/status.cjs','lib/catalog.cjs','lib/usage-identity.cjs','lib/bridge.cjs','lib/host.cjs','lib/runtime.cjs','lib/control.cjs','ui/settings.js',
    'adapters/usage.cjs','adapters/closure.cjs']) {
    const dest=path.join(source,file)
    fs.mkdirSync(path.dirname(dest),{recursive:true})
    fs.copyFileSync(path.join(__dirname,'..',file),dest)
  }
  fs.writeFileSync(path.join(source,'windows/desktop.ps1'),[
    'param([string]$Mode)',
    'if ($Mode -ne "Inspect") { throw "Unexpected desktop action" }',
    '[Console]::WriteLine('+"'"+'{"version":"26.1.2.3","instances":0}'+"'"+')'
  ].join('\n'))
  fs.writeFileSync(path.join(source,'windows/shortcuts.ps1'),[
    'param([string]$Mode)',
    '$ErrorActionPreference="Stop"',
    'if (!$env:FIXTURE_ROOT -or $env:LOCALAPPDATA -ne (Join-Path $env:FIXTURE_ROOT LocalAppData)) { throw "Unsafe test root" }',
    '& $env:FIXTURE_SHORTCUTS -TestRoot $env:FIXTURE_ROOT -Mode $Mode'
  ].join('\n'))
  const env={...process.env,LOCALAPPDATA:local,CLOSURE_SOURCE:'',USAGE_SOURCE:'',
    FIXTURE_ROOT:root,FIXTURE_SHORTCUTS:path.resolve(__dirname,'../windows/shortcuts.ps1')}
  const run=(entry,args,vars={})=>execFileSync(process.execPath,[entry,...args],{
    env:{...env,...vars},encoding:'utf8',cwd:temp,stdio:'pipe',windowsHide:true,timeout:60000
  })
  const install=(mode,vars)=>run(path.join(source,'install.cjs'),mode?[mode]:[],vars)
  const list=()=>JSON.parse(run(path.join(p.home,'manager.cjs'),['list']))
  const links=()=>['Desktop','Programs'].flatMap(folder=>fs.readdirSync(path.join(root,folder)))
  return {...p,source,install,list,links}
}

function includeMonitor(p) {
  const vendor=path.resolve(__dirname,'../vendor/usage-3.3.8')
  copyFiles(vendor,path.join(p.source,'vendor/usage-3.3.8'))
}

function copyFiles(vendor,destination) {
  for(const file of fs.readdirSync(vendor,{recursive:true})) {
    const original=path.join(vendor,file)
    if(!fs.statSync(original).isFile()) continue
    const target=path.join(destination,file)
    fs.mkdirSync(path.dirname(target),{recursive:true})
    fs.copyFileSync(original,target)
  }
}

const windowsOnly={skip:process.platform!=='win32'}
test('clean Windows install creates a launcher, four shortcuts, settings and an empty Mods directory',windowsOnly,t=>{
  const p=fixture(t)
  const log=p.install()
  assert.match(log,/Installation complete/)
  assert.deepEqual(fs.readdirSync(p.root),[])
  assert.deepEqual(read(p.config),{version:1,mods:{}})
  assert.equal(fs.readFileSync(path.join(p.home,'CodexMods.exe')).subarray(0,2).toString(),'MZ')
  assert.equal(fs.readFileSync(path.join(p.home,'node-path.txt'),'utf8'),process.execPath)
  assert.deepEqual(p.list().mods,[])
  assert.deepEqual(p.links().sort(),['Codex（带插件）.lnk','Codex 插件管理.lnk','Codex（带插件）.lnk','Codex 插件管理.lnk'].sort())
  p.install('--restore')
  assert.deepEqual(p.links(),[])
  p.install('--link')
  assert.equal(p.links().length,4)
  assert.deepEqual(p.list().mods,[])
})

test('plan and stage do not create shortcuts, reinstallation preserves user settings and mod files',windowsOnly,t=>{
  const p=fixture(t)
  p.install('--plan')
  assert.equal(fs.existsSync(p.base),false)
  p.install('--stage')
  assert.throws(p.links,{code:'ENOENT'})
  const dir=path.join(p.root,'Renamed')
  fs.mkdirSync(dir)
  const program=path.join(dir,'sample.exe')
  fs.writeFileSync(program,'inert test fixture')
  const config={version:1,mods:{[key(dir)]:{customName:'Personal label',enabled:false}}}
  save(p.config,config)
  const before=fs.readFileSync(p.config)
  p.install()
  assert.equal(p.links().length,4)
  assert.deepEqual(fs.readFileSync(p.config),before)
  assert.equal(fs.readFileSync(program,'utf8'),'inert test fixture')
  assert.equal(p.list().mods[0].name,'Personal label')
  assert.equal(p.list().mods[0].enabled,false)
})

test('missing explicit imports and invalid settings fail closed without creating shortcuts',windowsOnly,t=>{
  const p=fixture(t)
  for(const name of ['CLOSURE_SOURCE','USAGE_SOURCE']) {
    assert.throws(()=>p.install(undefined,{[name]:path.join(p.base,'missing')}),e=>e.status===1 && /ENOENT/.test(e.stderr))
    assert.equal(fs.existsSync(p.base),false)
  }
  save(p.config,{version:1,mods:null})
  const before=fs.readFileSync(p.config)
  assert.throws(()=>p.install(),e=>e.status===1 && /Unrecognized settings/.test(e.stderr))
  assert.deepEqual(fs.readFileSync(p.config),before)
  assert.throws(p.links,{code:'ENOENT'})
})

test('installer offers an unchecked, optional offline monitor and preserves its configuration on reinstall',windowsOnly,t=>{
  const p=fixture(t)
  const choice=execFileSync(path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile','-NonInteractive','-STA','-File',path.resolve(__dirname,'../windows/InstallOptions.ps1'),'-Check'],
    {encoding:'utf8',windowsHide:true})
  assert.equal(choice.trim(),'manager')
  includeMonitor(p)
  p.install('--with-usage')
  const [mod]=p.list().mods
  assert.equal(mod.kind,'usage')
  assert.equal(mod.ready,true)
  assert.equal(mod.enabled,true)
  const metadata=read(path.join(p.root,mod.folderName,'managed.json'))
  assert.deepEqual(metadata,{pluginId:require('../lib/usage-identity.cjs').usageId,version:'3.3.8',dataDir:path.join(p.state,'usage')})
  assert.deepEqual(fs.readdirSync(metadata.dataDir),[])
  fs.writeFileSync(path.join(metadata.dataDir,'history.fixture'),'preserve')
  const config=read(p.config)
  config.mods[mod.id].enabled=false
  save(p.config,config)
  fs.renameSync(path.join(p.root,mod.folderName),path.join(p.root,'Renamed'))
  p.install('--with-usage')
  const after=p.list().mods
  assert.equal(after.length,1)
  assert.equal(after[0].folderName,'Renamed')
  assert.equal(after[0].enabled,false)
  assert.deepEqual(read(p.config),config)
  assert.equal(fs.readFileSync(path.join(metadata.dataDir,'history.fixture'),'utf8'),'preserve')
})

test('interactive cancellation changes no profile files',windowsOnly,t=>{
  const p=fixture(t)
  fs.writeFileSync(path.join(p.source,'windows/InstallOptions.ps1'),"[Console]::WriteLine('cancel')")
  assert.throws(()=>p.install('--interactive'),e=>e.status===2)
  assert.equal(fs.existsSync(p.base),false)
  assert.throws(p.links,{code:'ENOENT'})
})

test('usage identity survives a new file ID, a renamed directory and a renamed display label',windowsOnly,t=>{
  const p=fixture(t)
  includeMonitor(p)
  p.install('--with-usage')
  const [mod]=p.list().mods
  const original=path.join(p.root,mod.folderName)
  const recovered=path.join(p.root,'custom-id')
  const config=read(p.config)
  const pref=config.mods[mod.id]
  Object.assign(pref,{enabled:false,customName:'custom display'})
  save(p.config,config)
  copyFiles(original,recovered)
  fs.renameSync(original,path.join(p.base,'previous'))
  assert.notEqual(key(recovered),mod.id)
  p.install('--with-usage')
  assert.deepEqual(read(p.config).mods,{[key(recovered)]:pref})
  assert.equal(p.list().mods[0].ready,true)
  assert.deepEqual(fs.readdirSync(p.root),['custom-id'])
})

test('only exact unregistered duplicates are moved out, with the original copy and preferences retained',windowsOnly,t=>{
  const p=fixture(t)
  includeMonitor(p)
  p.install('--with-usage')
  const [mod]=p.list().mods
  const original=path.join(p.root,mod.folderName)
  const duplicate=path.join(p.root,'a copy')
  copyFiles(original,duplicate)
  const cfg=fs.readFileSync(p.config)
  p.install()
  assert.equal(p.list().mods.filter(x=>x.ready).length,1)
  assert.ok(fs.existsSync(duplicate))
  p.install('--with-usage')
  assert.deepEqual(fs.readdirSync(p.root),[mod.folderName])
  assert.deepEqual(fs.readFileSync(p.config),cfg)
  const backup=path.join(p.home,'backup')
  const dir=fs.readdirSync(backup).find(name=>name.startsWith('usage-copies-'))
  assert.deepEqual(fs.readFileSync(path.join(backup,dir,'a copy','managed.json')),fs.readFileSync(path.join(original,'managed.json')))
  copyFiles(original,duplicate)
  fs.appendFileSync(path.join(duplicate,'scripts','injector.mjs'),'// edited')
  const cli=path.join(p.home,'manager.cjs')
  fs.writeFileSync(cli,'// earlier version')
  assert.throws(()=>p.install('--with-usage'),e=>/不同副本/.test(e.stderr))
  assert.equal(fs.readFileSync(cli,'utf8'),'// earlier version')
  assert.deepEqual(fs.readFileSync(p.config),cfg)
  assert.equal(fs.readdirSync(p.root).length,2)
})

test('a fresh bundled copy with lost registration is verified and recovered disabled',windowsOnly,t=>{
  const p=fixture(t)
  includeMonitor(p)
  p.install('--with-usage')
  const [mod]=p.list().mods
  const recovered=path.join(p.root,'without registration')
  fs.renameSync(path.join(p.root,mod.folderName),recovered)
  fs.renameSync(p.config,path.join(p.base,'previous.json'))
  p.install('--with-usage')
  assert.deepEqual(fs.readdirSync(p.root),['without registration'])
  const [row]=p.list().mods
  assert.equal(row.kind,'usage')
  assert.equal(row.ready,true)
  assert.equal(row.enabled,false)
  save(p.config,{version:1,mods:{}})
  fs.appendFileSync(path.join(recovered,'scripts','injector.mjs'),'// custom')
  assert.throws(()=>p.install('--with-usage'),e=>/未登记/.test(e.stderr))
  assert.deepEqual(read(p.config).mods,{})
  assert.deepEqual(fs.readdirSync(p.root),['without registration'])
})

test('portable and upstream monitor copies block a second install before any manager files are replaced',windowsOnly,t=>{
  const p=fixture(t)
  includeMonitor(p)
  const wrapped=path.join(p.root,'nothing recognizable','any version')
  copyFiles(path.join(p.source,'vendor/usage-3.3.8'),wrapped)
  assert.throws(()=>p.install('--with-usage'),e=>/不同副本/.test(e.stderr))
  const direct=path.join(p.root,'other plugin name')
  fs.renameSync(wrapped,direct)
  assert.throws(()=>p.install('--with-usage'),e=>/未登记/.test(e.stderr))
  assert.equal(fs.existsSync(p.config),false)
  assert.equal(fs.existsSync(path.join(p.home,'CodexMods.exe')),false)
  assert.equal(fs.existsSync(path.join(p.root,'Codex 详细用量')),false)
})

test('the default folder name alone does not identify the monitor or grant trust',windowsOnly,t=>{
  const p=fixture(t)
  includeMonitor(p)
  const unrelated=path.join(p.root,'Codex 详细用量')
  fs.mkdirSync(unrelated,{recursive:true})
  fs.writeFileSync(path.join(unrelated,'helper.exe'),'fixture')
  p.install('--with-usage')
  p.install('--with-usage')
  const rows=p.list().mods
  assert.equal(rows.length,2)
  assert.equal(rows.filter(m=>m.kind==='usage' && m.ready).length,1)
  assert.equal(rows.find(m=>m.folderName==='Codex 详细用量').kind,'exe')
  assert.equal(fs.readFileSync(path.join(unrelated,'helper.exe'),'utf8'),'fixture')
})

test('only the remaining registration is kept after a conflict, and a missing mod can be reinstalled',windowsOnly,t=>{
  const p=fixture(t)
  includeMonitor(p)
  p.install('--with-usage')
  const [row]=p.list().mods
  const original=path.join(p.root,row.folderName)
  const extra=path.join(p.root,'second')
  copyFiles(original,extra)
  const config=read(p.config)
  const pref=config.mods[row.id]
  Object.assign(pref,{enabled:false,customName:'my monitor'})
  config.mods[key(extra)]={...pref,enabled:true}
  save(p.config,config)
  assert.equal(p.list().mods.filter(m=>m.ready).length,0)
  assert.throws(()=>p.install('--with-usage'),e=>/不同副本/.test(e.stderr))
  fs.renameSync(extra,path.join(p.base,'moved-away'))
  p.install('--with-usage')
  assert.deepEqual(read(p.config).mods,{[row.id]:pref})
  fs.renameSync(original,path.join(p.base,'removed'))
  p.install('--with-usage')
  const [fresh]=p.list().mods
  assert.equal(fresh.enabled,false)
  assert.equal(fresh.customName,'my monitor')
  assert.deepEqual(Object.keys(read(p.config).mods),[fresh.id])
})
