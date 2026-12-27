'use strict'
// The "desktop" is an inert Node child whose only job is to keep a PID alive
// until stdin closes. No Store application, user profile or real mod is opened.
const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const {spawn}=require('node:child_process')
const {setTimeout:sleep}=require('node:timers/promises')
const {save,read,key,treeHash,catalog}=require('../lib/catalog.cjs')
const {paths,run,status,desktopHistory}=require('../lib/host.cjs')

const release=version=>({version,appId:'Fixture!App',executable:'C:\\Store\\Fixture_'+version+'\\app\\ChatGPT.exe'})
const old=release('26.9.7.0'), next=release('26.10.1.0')

async function fixture(t) {
  const temp=fs.realpathSync(os.tmpdir())
  const p=paths(fs.mkdtempSync(path.join(temp,'codex-relaunch-')))
  t.after(()=>{
    const target=fs.realpathSync(p.base)
    assert.equal(path.dirname(target),temp)
    assert.match(path.basename(target),/^codex-relaunch-[a-zA-Z0-9]+$/)
    fs.rmSync(target,{recursive:true,maxRetries:3})
  })
  const integrated=path.join(p.root,'插件一')
  fs.mkdirSync(path.join(integrated,'scripts'),{recursive:true})
  fs.writeFileSync(path.join(integrated,'scripts/injector.mjs'),'// inert')
  const id=key(integrated)
  save(p.config,{version:1,mods:{[id]:{builtin:'usage',enabled:true,digest:treeHash(integrated),customName:'已保存的名称'}}})
  const cat=catalog(p.root,p.config,async()=>true)
  for(const file of ['second.exe','third.jar','disabled.exe']) {
    fs.writeFileSync(path.join(p.root,file),'inert')
    if (file!=='disabled.exe') await cat.toggle(key(path.join(p.root,file)),true)
  }
  return {...p,cat,id}
}

async function boot(p,{first=old,launch=next,failures=0,unavailable=false,identity=launch,
    missingView=false,disconnect=false,wrongPid=false,launchError=false,recover=false}={}) {
  const app=spawn(process.execPath,['-e','process.stdin.resume();setTimeout(()=>process.exit(),10000).unref()'],
    {windowsHide:true,stdio:['pipe','ignore','ignore']})
  const events=[],starts=[],stops=[]
  const simulated=async ({row,port,version})=>{
    starts.push({kind:row.kind,name:row.name,port,version})
    return {stop:()=>stops.push(row.kind)}
  }
  const work=run(p,{
    connectionWaitMs:0,panelWaitMs:10,retryDelays:[0,0,0],lateChecks:recover?[1,1]:[],
    async desktop(mode,env) {
      events.push(mode)
      if (mode==='Inspect') {
        if (failures-->0) throw Error('transient registration gap')
        return {...first,instances:0}
      }
      if (mode==='Launch') {
        if (launchError) throw Error('activation result unknown')
        return {...launch,pid:app.pid}
      }
      if (mode==='Verify') {
        if (unavailable || (recover && events.filter(e=>e==='Verify').length<3)) throw Error('no desktop interface')
        return {...identity,pid:wrongPid?app.pid+1:app.pid,verified:true}
      }
      if (mode==='VerifyDesktop') {
        if (env.CODEX_MOD_OWNER!==String(app.pid)) throw Error('wrong PID')
        return {...identity,pid:app.pid,identityVerified:true}
      }
      if (mode!=='Notice') throw Error('unexpected call')
    },
    observer({onStatus}) {
      events.push('observe')
      if(missingView) throw Error('unavailable settings renderer')
      onStatus(true)
      if(disconnect) onStatus(false)
    },
    openPanel:async()=>{events.push('panel')},
    overrides:{usage:simulated,exe:simulated,jar:simulated}
  })
  let live
  try {
    for(let i=0;i<100;i++) {
      if (events.includes('Notice') || starts.length>=(recover?3:1)) break
      await sleep(10)
    }
    await sleep(35)
    live=status(p,p.cat)
  } finally {
    app.stdin.end()
    await work
  }
  assert.equal(fs.existsSync(p.lock),false)
  assert.deepEqual(stops.sort(),starts.map(m=>m.kind).sort())
  return {events,starts,live}
}
test('冷启动跨商店更新，短暂注册中断自动重试，保留原有名称和四个开关',async t=>{
  const p=await fixture(t)
  const before=fs.readFileSync(p.config)
  const a=await boot(p,{launch:old})
  assert.equal(a.live.connected,true)
  assert.equal(a.live.version,old.version)
  fs.renameSync(path.join(p.root,'插件一'),path.join(p.root,'目录已改名'))
  const b=await boot(p,{failures:2})
  assert.deepEqual(b.events,['Inspect','Inspect','Inspect','Launch','Verify','observe'])
  assert.equal(b.live.version,next.version)
  assert.equal(b.live.connected,true)
  assert.equal(b.starts.length,3)
  assert.ok(b.starts.every(m=>m.version===next.version && m.port))
  assert.equal(b.starts.find(m=>m.kind==='usage').name,'已保存的名称')
  assert.equal(b.live.mods.find(m=>m.name==='disabled').state,'disabled')
  assert.deepEqual(desktopHistory(p),{lastVersion:next.version,lastConnected:next.version})
  assert.match(fs.readFileSync(path.join(p.state,'manager.log'),'utf8'),/26\.9\.7\.0 → 26\.10\.1\.0/)
  assert.deepEqual(fs.readFileSync(p.config),before)
})
test('桌面连接失效时仅在确认新版官方进程后加载独立程序，恢复时原开关仍生效',async t=>{
  const p=await fixture(t)
  const before=read(p.config)
  const a=await boot(p,{unavailable:true})
  assert.deepEqual(a.events,['Inspect','Launch','Verify','VerifyDesktop','panel'])
  assert.equal(a.live.managed,true)
  assert.equal(a.live.connected,false)
  assert.equal(a.live.standaloneOnly,true)
  assert.deepEqual(a.starts.map(x=>x.kind).sort(),['exe','jar'])
  assert.ok(a.starts.every(x=>!x.port))
  const mod=a.live.mods.find(x=>x.id===p.id)
  assert.equal(mod.enabled,true)
  assert.equal(mod.state,'failed')
  assert.match(mod.error,/桌面接口/)
  assert.equal(desktopHistory(p).lastConnected,undefined)
  assert.deepEqual(read(p.config),before)
  const b=await boot(p)
  assert.equal(b.live.mods.find(x=>x.id===p.id).state,'running')
  assert.deepEqual(read(p.config),before)
})
test('未核验、版本或主进程不一致时均不加载，激活结果不明时不重复发起',async t=>{
  const p=await fixture(t)
  for(const scenario of [{unavailable:true,identity:old},{wrongPid:true},{identity:{...next,executable:'C:\\other.exe'}},
      {launchError:true},{failures:8}]) {
    const r=await boot(p,scenario)
    assert.equal(r.starts.length,0)
    assert.equal(r.live.managed,false)
    assert.equal(r.events.at(-1),'Notice')
    assert.equal(r.events.filter(e=>e==='Launch').length,scenario.failures?0:1)
    assert.ok(!r.events.includes('observe'))
    assert.equal(fs.existsSync(p.history),false)
  }
})
test('更新后首次启动较慢时自动补载内嵌插件，不重复启动主程序、独立面板和 EXE、JAR',async t=>{
  const p=await fixture(t)
  const result=await boot(p,{recover:true})
  assert.deepEqual(result.events,['Inspect','Launch','Verify','VerifyDesktop','panel','Verify','Verify','observe'])
  assert.deepEqual(result.starts.map(m=>m.kind).sort(),['exe','jar','usage'])
  assert.equal(result.starts.at(-1).kind,'usage')
  assert.ok(result.starts.at(-1).port)
  assert.equal(result.live.connected,true)
  assert.equal(result.live.standaloneOnly,false)
  assert.equal(result.live.mods.filter(m=>m.running).length,3)
  assert.equal(desktopHistory(p).lastConnected,next.version)
})
test('设置脚本失败只回退一次，不影响独立加载；已连接的设置页短暂消失不再误弹面板',async t=>{
  const p=await fixture(t)
  const a=await boot(p,{missingView:true})
  assert.equal(a.starts.length,3)
  assert.equal(a.events.filter(e=>e==='panel').length,1)
  const b=await boot(p,{disconnect:true})
  assert.equal(b.starts.length,3)
  assert.equal(b.live.connected,false)
  assert.ok(!b.events.includes('panel'))
})
