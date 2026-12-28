'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const os=require('node:os')
const {execFile,spawn}=require('node:child_process')
const {promisify}=require('node:util')
const {setTimeout:delay}=require('node:timers/promises')
const {catalog,save,read,key,treeHash}=require('../lib/catalog.cjs')
const {run,paths,external}=require('../lib/host.cjs')
const {createRuntime}=require('../lib/runtime.cjs')
const {send}=require('../lib/control.cjs')

function sandbox(t) {
  const temp=fs.realpathSync(os.tmpdir())
  const local=fs.mkdtempSync(path.join(temp,'codex-live-'))
  const p=paths(path.join(local,'Codex'))
  fs.mkdirSync(p.root,{recursive:true})
  save(p.config,{version:1,mods:{}})
  t.after(()=>{
    assert.equal(path.dirname(fs.realpathSync(local)),temp)
    assert.match(path.basename(local),/^codex-live-[a-zA-Z0-9]+$/)
    fs.rmSync(local,{recursive:true,maxRetries:5})
  })
  return {...p,local,cat:catalog(p.root,p.config,async()=>true)}
}
test('明确区分 Skill、MCP、官方及其他宿主插件，随附 EXE 不被误启',async t=>{
  const p=sandbox(t)
  for (const [kind,entry] of [['skill','SKILL.md'],['codex','.codex-plugin/plugin.json'],
    ['mcp','.mcp.json'],['extension','codlet.json'],['extension2','codexpp.json']]) {
    const target=path.join(p.root,kind,entry)
    fs.mkdirSync(path.dirname(target),{recursive:true})
    fs.writeFileSync(target,'{}')
    fs.writeFileSync(path.join(p.root,kind,'helper.exe'),'')
  }
  const list=p.cat.list().mods
  assert.equal(list.length,5)
  for (const m of list) {
    assert.equal(m.kind,m.name.replace('2',''))
    assert.equal(m.ready,false)
    assert.equal(m.statusText,'需单独安装')
    await assert.rejects(p.cat.toggle(m.id,true),/无法加载/)
  }
  save(path.join(p.root,'skill/mod.json'),{entry:'helper.exe'})
  assert.equal(p.cat.list().mods.find(m=>m.name==='skill').kind,'exe')
})

test('跨进程 CLI 与内嵌页共用开关，停用时不重复开，移出目录后保留关闭入口',async t=>{
  const p=sandbox(t)
  const folder=path.join(p.root,'插件')
  fs.mkdirSync(path.join(folder,'scripts'),{recursive:true})
  fs.writeFileSync(path.join(folder,'scripts/injector.mjs'),'// inert')
  const id=key(folder)
  save(p.config,{version:1,mods:{[id]:{builtin:'usage',digest:treeHash(folder),enabled:false}}})
  const app=spawn(process.execPath,['-e','process.stdin.resume();setTimeout(()=>process.exit(),20000).unref()'],
    {windowsHide:true,stdio:['pipe','ignore','ignore']})
  const identity={appId:'fixture!App',pid:app.pid,version:'26.1.0.0',executable:'ChatGPT.exe'}
  let api,stopComplete,starts=0,stops=0
  const work=run(p,{
    desktop:async mode=>{
      if(mode==='Inspect') return {instances:0}
      if(mode==='Launch') return identity
      if(mode==='Verify') return {...identity,verified:true}
      throw Error('unexpected '+mode)
    },
    observer(opts){api=opts.api;opts.onStatus(true)},
    overrides:{usage:async()=>{
      starts++
      return {stop(){if(++stops===1)return new Promise(resolve=>{stopComplete=resolve})}}
    }}
  })
  const cli=async (...args)=>{
    const res=await promisify(execFile)(process.execPath,[path.join(__dirname,'../manager.cjs'),...args],
      {env:{...process.env,LOCALAPPDATA:p.local},windowsHide:true,timeout:8000})
    return JSON.parse(res.stdout)
  }
  try {
    for(let i=0;i<200&&!api;i++) await delay(10)
    assert.equal(api.list().realtime,true)
    const ctl=read(p.lock).control
    await assert.rejects(send({...ctl,key:'0'.repeat(32)},id,true))
    assert.equal(starts,0)
    const first=await cli('toggle',id,'on')
    assert.equal(first.realtime,true)
    assert.equal(first.control,undefined)
    assert.equal(api.list().mods[0].running,true)
    assert.equal(starts,1)
    await cli('toggle',id,'on')
    assert.equal(starts,1)
    const stopping=api.toggle(id,false)
    for(let i=0;i<50&&!stopComplete;i++) await delay(5)
    assert.equal(api.list().mods[0].state,'stopping')
    await assert.rejects(cli('toggle',id,'on'),/切换/)
    assert.equal(read(p.config).mods[id].enabled,false)
    stopComplete()
    assert.equal((await stopping).mods[0].state,'disabled')
    await api.toggle(id,true)
    await delay(10)
    assert.equal(starts,2)
    fs.renameSync(folder,path.join(p.base,'removed'))
    const [gone]=(await cli('list')).mods
    assert.equal(gone.detached,true)
    assert.equal(gone.running,true)
    assert.deepEqual((await cli('toggle',id,'off')).mods,[])
    assert.equal(stops,2)
    assert.equal(read(p.config).mods[id].enabled,false)
  } finally {
    stopComplete?.()
    app.stdin.end()
    await work
  }
  assert.equal(fs.existsSync(p.lock),false)
  assert.equal((await cli('list')).realtime,false)
})
test('拒绝关闭时保留句柄，重试停用成功，迟到回调不影响新实例',async t=>{
  const row={id:'one',kind:'exe',ready:true,enabled:true}
  const live=new Map(), exits=[]
  let attempts=0
  const runtime=createRuntime({live,session:{},log:()=>{},signal:new AbortController().signal,
    recheck:()=>row,adapters:{exe:async()=>({onExit(cb){exits.push(cb)},stop(){return ++attempts>1}})}})
  t.after(runtime.close)
  await runtime.load([row])
  await runtime.apply(row,false)
  assert.equal(live.get(row.id).stopFailed,true)
  await runtime.apply(row,true)
  assert.equal(exits.length,1)
  await runtime.apply(row,false)
  assert.equal(live.has(row.id),false)
  await runtime.apply(row,true)
  await delay(0)
  exits[0](0)
  assert.equal(live.get(row.id).running,true)
  assert.equal(exits.length,2)
})
test('加载期间即时停用可以取消握手，回收迟到服务且不误启',async t=>{
  const row={id:'one',kind:'usage',ready:true,enabled:true}
  const live=new Map()
  let cleaned=0
  const runtime=createRuntime({live,session:{},log:()=>{},signal:new AbortController().signal,
    recheck:()=>row,adapters:{usage:({signal})=>new Promise(resolve=>{
      signal.addEventListener('abort',()=>setImmediate(()=>resolve({stop(){cleaned++}})))
    })}})
  t.after(runtime.close)
  await runtime.apply(row,true)
  await runtime.apply(row,false)
  assert.equal(cleaned,1)
  assert.equal(live.size,0)
})
test('真实子进程仅在明确同意后强制停止，拒绝不影响其他同名实例',async()=>{
  const args=['-e','setTimeout(()=>process.exit(),12000)']
  const other=spawn(process.execPath,args,{stdio:'ignore',windowsHide:true})
  let consent=false,called=0,exit
  try {
    const handle=await external({row:{file:process.execPath,args,kind:'exe',dir:__dirname,name:'测试进程'},
      log:()=>{},request:async mode=>{
        if(mode==='CloseExternal') return true
        assert.equal(mode,'ConfirmStop')
        called++
        return consent
      }})
    handle.onExit(()=>{exit=true})
    assert.equal(await handle.stop({interactive:true}),false)
    assert.equal(exit,undefined)
    consent=true
    assert.equal(await handle.stop({interactive:true}),true)
    assert.equal(exit,true)
    assert.equal(called,2)
    assert.equal(other.exitCode,null)
    assert.equal(other.signalCode,null)
  } finally { other.kill() }
})

test('用量插件在停用前占有唯一运行位置，换目录和文件编号也不能双开',async t=>{
  const a={id:'a',kind:'usage',ready:true,enabled:true}
  const b={...a,id:'b'}
  const live=new Map(),started=[]
  let release
  const runtime=createRuntime({live,session:{},log:()=>{},signal:new AbortController().signal,
    recheck:row=>row,adapters:{usage:async({row})=>{
      started.push(row.id)
      return {stop:()=>row===a?new Promise(resolve=>{release=resolve}):true}
    }}})
  t.after(runtime.close)
  await runtime.load([a])
  await runtime.apply(b,true)
  assert.equal(live.get('b').reason,'duplicate')
  assert.deepEqual(started,['a'])
  const done=runtime.apply(a,false)
  await delay(0)
  await runtime.apply(b,true)
  assert.deepEqual(started,['a'])
  release(true)
  await done
  await runtime.apply(b,true)
  await delay(0)
  assert.deepEqual(started,['a','b'])
})

test('未登记的用量插件依据项目来源识别，同名工具独立可用',t=>{
  const p=sandbox(t)
  for (const name of ['real','other']) {
    const folder=path.join(p.root,name)
    fs.mkdirSync(folder)
    save(path.join(folder,'mod.json'),{name:'codex-usage-monitor',entry:'foo.exe',
      repository:name==='real'?'https://github.com/JiaYang-BUAA/Codex-Desktop-Usage-Monitor-Windows.git':undefined})
    fs.writeFileSync(path.join(folder,'foo.exe'),'fixture')
  }
  const list=p.cat.list().mods
  assert.equal(list.find(m=>m.name==='real').kind,'usage')
  assert.equal(list.find(m=>m.name==='real').ready,false)
  assert.equal(list.find(m=>m.name==='other').kind,'exe')
})
