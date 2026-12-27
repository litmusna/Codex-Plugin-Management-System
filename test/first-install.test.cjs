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
    'lib/status.cjs','lib/catalog.cjs','lib/bridge.cjs','lib/host.cjs','ui/settings.js',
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
  return {...p,install,list,links}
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
