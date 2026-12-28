'use strict'
const test=require('node:test'), assert=require('node:assert/strict')
const path=require('node:path'),os=require('node:os'),fs=require('node:fs')
const {catalog,key,save,read,treeHash}=require('../lib/catalog.cjs')
const {startAll,claim,paths,run,status}=require('../lib/host.cjs')
const {describe,timeoutMs}=require('../lib/status.cjs')
const {execFileSync,spawn}=require('node:child_process')
const {validTarget,appPage,dispatch,renderer}=require('../lib/bridge.cjs')
const {JSDOM}=require('jsdom')
function fixture(t) {
  const p=paths(fs.mkdtempSync(path.join(os.tmpdir(),'codex-mod-test-')))
  t.after(()=>fs.rmSync(p.base,{recursive:true,force:true}))
  fs.mkdirSync(p.root)
  save(p.config,{version:1,mods:{}})
  return {...p,cat:catalog(p.root,p.config,async()=>true)}
}
function file(dir,relative,text='example') {
  const f=path.join(dir,relative)
  fs.mkdirSync(path.dirname(f),{recursive:true})
  fs.writeFileSync(f,text)
  return f
}
test('未登记 EXE 保持关闭，确认后重命名文件夹保留开关，替换程序需要重新确认',async t=>{
  const p=fixture(t)
  const before=file(p.root,'测试 1/helper.exe')
  let row=p.cat.list().mods[0]
  assert.equal(row.enabled,false);assert.equal(row.isNew,true)
  const deny=catalog(p.root,p.config,async()=>false)
  assert.equal((await deny.toggle(row.id,true)).mods[0].enabled,false)
  assert.equal((await p.cat.toggle(row.id,true)).mods[0].enabled,true)
  fs.renameSync(path.dirname(before),path.join(p.root,'新名字'))
  const again=p.cat.list().mods[0]
  assert.equal(again.id,row.id);assert.equal(again.enabled,true);assert.equal(again.name,'新名字')
  file(p.root,'新名字/helper.exe','different')
  assert.equal(p.cat.list().mods[0].enabled,false)
  assert.match(p.cat.list().mods[0].error,/更改/)
})
test('目录别名优先，改名不启用、不改目录、恢复后跟随目录，副本不继承',async t=>{
  const p=fixture(t)
  file(p.root,'一号/widget.exe')
  file(p.root,'一号/mod.json',JSON.stringify({name:'忽略清单名称',description:'用途说明'}))
  const [{id,name}]=p.cat.list().mods
  assert.equal(name,'一号')
  const alias='桌虫 🍀'
  const row=p.cat.rename(id,' '+alias+' ').mods[0]
  assert.equal(row.name,alias)
  assert.equal(row.folderName,'一号')
  assert.equal(row.isNew,true)
  assert.deepEqual(read(p.config).mods[id],{customName:alias})
  assert.equal(fs.existsSync(path.join(p.root,'一号/widget.exe')),true)
  fs.renameSync(path.join(p.root,'一号'),path.join(p.root,'二号'))
  const fresh=catalog(p.root,p.config,async()=>true)
  assert.equal(fresh.list().mods[0].name,alias)
  assert.equal(fresh.list().mods[0].folderName,'二号')
  await fresh.toggle(id,true)
  assert.equal(read(p.config).mods[id].customName,alias)
  const restored=fresh.rename(id,'').mods[0]
  assert.equal(restored.customName,null)
  assert.equal(restored.enabled,true)
  assert.equal(restored.name,'二号')
  fs.renameSync(path.join(p.root,'二号'),path.join(p.root,'三号'))
  assert.equal(fresh.list().mods[0].name,'三号')
  fresh.rename(id,'三号')
  fs.renameSync(path.join(p.root,'三号'),path.join(p.root,'四号'))
  file(p.root,'三号/widget.exe')
  const reload=catalog(p.root,p.config).list().mods
  assert.equal(reload.find(m=>m.id===id).name,'三号')
  assert.equal(reload.find(m=>m.id!==id).customName,null)
  assert.equal(reload.find(m=>m.id!==id).enabled,false)
})
test('重命名校验、开关确认期间的并发改名、桌面 CLI 和内嵌消息共用设置',async t=>{
  const p=fixture(t)
  file(p.root,'A/test.exe')
  const id=p.cat.snapshot()[0].id
  for (const name of [undefined,{},'   ','a\n','a\u202eb','a\0','a'.repeat(65),'\ud800'])
    assert.throws(()=>p.cat.rename(id,name),/显示名/)
  assert.throws(()=>p.cat.rename('__proto__','x'),/目录/)
  assert.deepEqual(read(p.config).mods,{})
  const msg=name=>dispatch(p.cat,JSON.stringify({action:'rename',id:1,mod:id,name}))
  assert.ok((await msg(false)).error)
  const other=catalog(p.root,p.config,async()=>{await msg('🌿'.repeat(64));return true})
  const [row]=(await other.toggle(id,true)).mods
  assert.equal(row.name,'🌿'.repeat(64))
  assert.equal(row.enabled,true)
  if (process.platform!=='win32') return
  const cli=arg=>JSON.parse(execFileSync(process.execPath,[path.join(__dirname,'../manager.cjs'),'rename',id,arg],
    {env:{...process.env,LOCALAPPDATA:user},windowsHide:true,encoding:'utf8',stdio:'pipe'}))
  // Restrict the CLI to a private LOCALAPPDATA/Codex installation.
  const user=path.join(p.base,'user')
  fs.mkdirSync(user)
  const copy=paths(path.join(user,'Codex'))
  fs.mkdirSync(copy.base)
  fs.renameSync(p.root,copy.root)
  save(copy.config,read(p.config))
  const label='别名 "<&>" 🐈'
  assert.equal(cli('b64:'+Buffer.from(label).toString('base64')).mods[0].name,label)
  assert.throws(()=>cli('b64:??'))
  assert.equal(read(copy.config).mods[id].customName,label)
  assert.equal(cli('b64:').mods[0].name,'A')
  assert.equal(read(copy.config).mods[id].enabled,true)
})
test('单独放入的 JAR、多个入口、嵌套入口与恶意清单',async t=>{
  const p=fixture(t)
  file(p.root,'自定义.jar')
  file(p.root,'多入口/a.exe');file(p.root,'多入口/b.jar')
  file(p.root,'嵌套/bin/tool.exe')
  file(p.root,'嵌套/mod.json',JSON.stringify({entry:'bin/tool.exe',args:['a b','--foo']}))
  for (const [i,entry] of ['../x.exe','/x.exe','C:\\outside.exe','x:alternate.exe','..\\outside.exe','cmd.bat','https://host/foo.jar'].entries()) {
    file(p.root,'坏'+i+'/mod.json',JSON.stringify({entry}))
  }
  const rows=p.cat.snapshot()
  assert.equal(rows.find(x=>x.name==='自定义').kind,'jar')
  assert.equal(rows.find(x=>x.name==='多入口').ready,false)
  assert.deepEqual(rows.find(x=>x.name==='嵌套').args,['a b','--foo'])
  assert.equal(rows.filter(x=>x.ready).length,2)
  assert.equal(rows.some(x=>x.enabled),false)
})
test('审批弹窗期间被替换的文件不能启用',async t=>{
  const p=fixture(t),f=file(p.root,'待确认/start.exe')
  const x=catalog(p.root,p.config,async()=>{fs.writeFileSync(f,'new');return true})
  await assert.rejects(x.toggle(x.list().mods[0].id,true),/变化/)
  assert.deepEqual(read(p.config).mods,{})
})
test('不能从外部链接加载程序，畸形配置不阻断其他模组',t=>{
  const p=fixture(t)
  file(p.base,'outside/private.exe')
  fs.symlinkSync(path.join(p.base,'outside'),path.join(p.root,'shortcut'),'junction')
  file(p.root,'bad/mod.json','{')
  file(p.root,'good/example.jar')
  const rows=p.cat.snapshot()
  assert.deepEqual(rows.filter(x=>x.ready).map(x=>x.name),['good'])
})
test('两项四种开关组合，已取得的冷启动快照不受单独配置写入影响，退出先清理后重新加载',async t=>{
  const p=fixture(t)
  file(p.root,'A/closure.exe');file(p.root,'B/scripts/injector.mjs')
  const config=read(p.config)
  const ids=[]
  for(const [dir,builtin] of [['A','closure'],['B','usage']]) {
    const f=path.join(p.root,dir)
    ids.push(key(f));config.mods[key(f)]={builtin,digest:treeHash(f),enabled:true}
  }
  save(p.config,config)
  const events=[]
  const adapters=Object.fromEntries(['closure','usage'].map(kind=>[kind,async({pid,port})=>{
    assert.equal(pid,2001);assert.equal(port,19000); events.push('+'+kind)
    return {stop:async()=>events.push('-'+kind)}
  }]))
  for(const flags of [[true,true],[true,false],[false,true],[false,false]]) {
    const enabled=['closure','usage'].filter((_,i)=>flags[i])
    const cat=catalog(p.root,p.config,async()=>true)
    for(const [i,id] of ids.entries())await cat.toggle(id,flags[i])
    const snapshot=cat.snapshot()
    await cat.toggle(ids[1],!flags[1])
    const stop=await startAll({snapshot,live:cat.live,adapters,session:{pid:2001,port:19000},signal:new AbortController().signal,
      log:()=>{},recheck:r=>cat.snapshot().find(x=>x.id===r.id)})
    assert.deepEqual(cat.list().mods.filter(x=>x.running).map(x=>x.kind),enabled)
    await stop()
    assert.deepEqual(events.splice(0),enabled.map(x=>'+'+x).concat([...enabled].reverse().map(x=>'-'+x)))
  }
  fs.renameSync(path.join(p.root,'B'),path.join(p.root,'重命名'))
  assert.equal(p.cat.snapshot().find(x=>x.kind==='usage').name,'重命名')
  file(p.root,'重命名/scripts/injector.mjs','modified')
  assert.equal(p.cat.snapshot().find(x=>x.kind==='usage').ready,false)
})
test('单个插件失败不妨碍其他项启动，拒绝重复管理进程',async t=>{
  const p=fixture(t)
  assert.equal(claim(p.lock),true);assert.equal(claim(p.lock),false)
  const live=new Map(), snapshot=['closure','usage'].map(kind=>({kind,id:kind,ready:true,enabled:true}))
  const logs=[]
  const stop=await startAll({snapshot,live,adapters:{closure:async()=>{throw Error('模拟异常')},usage:async()=>({})},
    signal:new AbortController().signal,log:msg=>logs.push(msg),session:{},recheck:r=>r})
  assert.equal(live.get('usage').running,true)
  assert.deepEqual(live.get('closure'),{state:'failed',running:false})
  assert.match(logs.join(' '),/模拟异常/)
  await stop()
})
test('状态只按本次结果判定，和目录名、适配器类型、下次选择分别独立',()=>{
  for (const kind of ['exe','jar','usage','closure','other']) {
    const row={kind,ready:true,name:'任意名称',enabled:false}
    assert.equal(describe(row).statusText,'已禁用')
    assert.equal(describe({...row,enabled:true}).statusText,'待下次启动')
    assert.equal(describe({...row,ready:false}).statusText,'配置异常')
    for (const [state,label] of Object.entries({running:'运行中',loading:'加载中',failed:'加载失败',timeout:'加载超时',exited:'已退出'})) {
      const outcome={state,timeoutMs,error:'不要在界面上显示内部文案'}
      const d=describe(row,outcome)
      assert.equal(d.statusText,label)
      assert.equal(d.running,state==='running')
      assert.doesNotMatch(d.error,/内部文案|任意名称/)
      if (state==='timeout') assert.match(d.error,/90 秒/)
      assert.deepEqual(describe({...row,enabled:true},outcome),d)
    }
    const old=describe(row,{running:false,error:'等待 '+kind+' 组件就绪超时。'})
    assert.equal(old.state,'timeout')
    assert.equal(old.error,'未在规定时间内确认就绪')
  }
})
test('多个插件独立并发等待，迟到的服务被回收且不能覆盖超时，区分启动时退出和正常运行后退出',async t=>{
  const live=new Map(),events=[]
  const snapshot=['slow','fast','early','broken'].map(kind=>({kind,id:kind,enabled:true,ready:true}))
  let resolveSlow,fastExit
  t.mock.timers.enable({apis:['setTimeout']})
  const loading=startAll({snapshot,live,session:{},log:()=>{},signal:new AbortController().signal,recheck:r=>r,adapters:{
    slow:({signal,timeoutMs:limit})=>new Promise(resolve=>{
      assert.equal(limit,90000)
      signal.addEventListener('abort',()=>events.push(signal.reason.code))
      resolveSlow=()=>resolve({stop:()=>events.push('late stop')})
    }),
    fast:async({signal})=>({onExit(cb){fastExit=cb},stop(){assert.equal(signal.aborted,false);events.push('fast stop')}}),
    early:async()=>{throw Object.assign(Error('early'),{code:'MOD_EXITED',exitCode:2})},
    broken:async()=>{throw Object.assign(Error('broken'),{code:'ENOENT'})}
  }})
  assert.deepEqual([...live.values()].map(x=>x.state),Array(4).fill('loading'))
  await new Promise(setImmediate)
  assert.equal(live.get('fast').state,'running')
  assert.equal(live.get('early').state,'exited')
  assert.equal(live.get('early').beforeReady,true)
  assert.equal(live.get('broken').state,'failed')
  assert.equal(live.get('broken').reason,'missing')
  t.mock.timers.tick(timeoutMs-1)
  assert.equal(live.get('slow').state,'loading')
  t.mock.timers.tick(1)
  const stop=await loading
  assert.equal(live.get('slow').state,'timeout')
  assert.deepEqual(events,['MOD_TIMEOUT'])
  resolveSlow()
  await new Promise(setImmediate)
  assert.equal(live.get('slow').state,'timeout')
  fastExit(0)
  assert.deepEqual(live.get('fast'),{state:'exited',running:false,exitCode:0})
  await stop()
  assert.deepEqual(events,['MOD_TIMEOUT','late stop','fast stop'])
})
async function simulatedSession(t,{kind='usage',verify=async()=>{},delays=[0,0],reload}={}) {
  const row={id:'local',kind,ready:true,enabled:true,digest:'approved',name:'测试'}
  const live=new Map(), exits=[], stops=[], checks=[]
  let current={...row}
  const signal=new AbortController()
  const stop=await startAll({snapshot:[row],session:{},live,signal:signal.signal,log:()=>{},
    verify:async()=>{checks.push(1);await verify(checks.length)},
    recheck:()=>current,reconnectDelays:delays,adapters:{[kind]:async options=>{
      const id=exits.length
      if (id && reload) return reload(options)
      return {stop:()=>stops.push(id),onExit:cb=>exits.push(cb)}
    }}})
  t.after(stop)
  return {exits,stops,checks,stop,abort:()=>signal.abort(),edit:fields=>Object.assign(current,fields),
    status:()=>describe(current,live.get(row.id)),
    async settle(){
      for (let i=0;i<100 && live.get(row.id).state==='loading';i++) await new Promise(ok=>setTimeout(ok,5))
      return live.get(row.id).state
    }}
}
test('断线后只重新连接原桌面，重检成功才重新加载，最多恢复两次且忽略旧回调',async t=>{
  const s=await simulatedSession(t,{verify:async n=>{if(n===1)throw Error('busy')}})
  s.exits[0](0,null,'endpoint')
  assert.equal(s.status().statusText,'重新连接中')
  assert.equal(s.status().running,false)
  assert.equal(await s.settle(),'running')
  assert.equal(s.checks.length,2)
  s.exits[0](0,null,'endpoint')
  assert.equal(s.status().running,true)
  s.exits[1](0,null,'endpoint')
  assert.equal(await s.settle(),'running')
  s.exits[2](0,null,'endpoint')
  assert.equal(await s.settle(),'exited')
  assert.match(s.status().error,/桌面连接中断/)
  assert.equal(s.exits.length,3)
  await s.stop()
  assert.deepEqual(s.stops,[0,1,2])
})
test('普通退出、崩溃、外部程序和会话标记丢失均不触发重启',async t=>{
  for (const [kind,code,reason] of [['usage',0],['usage',1,'endpoint'],['usage',0,'lease'],
      ['closure',1],['exe',0,'endpoint'],['jar',0,'endpoint']]) {
    const s=await simulatedSession(t,{kind})
    s.exits[0](code,null,reason)
    assert.equal(s.status().state,'exited')
    assert.equal(s.checks.length,0)
    assert.equal(s.exits.length,1)
    if(reason==='lease')assert.match(s.status().error,/会话标记丢失/)
  }
})
test('重连时若握手前再次明确断线，也受同一次会话两次恢复的限制',async t=>{
  let count=0
  const s=await simulatedSession(t,{reload:async()=>{
    count++
    throw Object.assign(Error('不应显示内部文案'),{code:'MOD_EXITED',reason:'endpoint',exitCode:0})
  }})
  s.exits[0](0,null,'endpoint')
  assert.equal(await s.settle(),'exited')
  assert.equal(s.checks.length,2)
  assert.equal(count,2)
  assert.match(s.status().error,/桌面连接中断/)
})
test('连接恢复前已禁用、文件被替换或桌面身份不能确认均不启动',async t=>{
  for(const [changes,code,count,status] of [[{enabled:false},null,1,'exited'],[{digest:'other'},null,1,'failed'],
      [{},'DESKTOP_CHANGED',1,'exited'],[{},'offline',2,'exited']]) {
    const s=await simulatedSession(t,{verify:async()=>{if(code)throw Object.assign(Error(),{code})}})
    s.exits[0](0,null,'endpoint')
    s.edit(changes)
    assert.equal(await s.settle(),status)
    assert.equal(s.checks.length,count)
    assert.equal(s.exits.length,1)
  }
})
test('关闭时取消重连等待，在释放本轮会话前等候重连子进程清理',async t=>{
  const busy=await simulatedSession(t,{delays:[60000]})
  busy.exits[0](0,null,'endpoint')
  busy.abort()
  await busy.stop()
  assert.equal(busy.checks.length,0)
  const events=[]
  let started
  const ready=new Promise(resolve=>{started=resolve})
  const s=await simulatedSession(t,{reload:({signal})=>new Promise((_,reject)=>{
    signal.addEventListener('abort',()=>setImmediate(()=>{events.push('clean');reject(signal.reason)}))
    started()
  })})
  s.exits[0](0,null,'endpoint')
  await ready
  await s.stop()
  assert.deepEqual(events,['clean'])
})
test('客户端提前关闭时等候正在加载的插件清理，且不误报超时',async()=>{
  const live=new Map(),events=[],ac=new AbortController()
  const row={id:'one',kind:'sample',ready:true,enabled:true}
  const loading=startAll({snapshot:[row],live,signal:ac.signal,session:{},log:()=>{},recheck:r=>r,adapters:{
    sample:({signal})=>new Promise((resolve,reject)=>{
      signal.addEventListener('abort',()=>setImmediate(()=>{events.push('clean');reject(signal.reason)}))
    })
  }})
  await new Promise(setImmediate)
  ac.abort()
  const stop=await loading
  await stop()
  assert.deepEqual(events,['clean'])
  assert.notEqual(live.get(row.id)?.state,'timeout')
})
test('设置页仅接受本机目标主窗口，拒绝带远程地址及子窗口的目标',()=>{
  const t={id:'abcd',type:'page',url:'app://-/index.html',webSocketDebuggerUrl:'ws://127.0.0.1:12345/devtools/page/abcd'}
  assert.ok(validTarget(t,12345))
  assert.ok(!validTarget(t,12346))
  assert.ok(!validTarget({...t,webSocketDebuggerUrl:'ws://example.com/devtools/page/abcd'},12345))
  assert.ok(!appPage(t.url+'?initialRoute=/avatar'))
  assert.ok(!appPage(t.url+'?initialRoute=/quick-chat'))
  assert.ok(appPage(t.url+'?initialRoute=%2Fsettings%2Fgeneral-settings'))
  assert.ok(appPage(t.url+'?initialRoute=%2Fpreferences%2Fgeneral'))
  assert.ok(!appPage(t.url+'?initialRoute=%2Fpreferences%2F..%2Fquick-chat'))
  assert.ok(appPage(t.url+'?initialRoute=/local/12345678-1234-1234-1234-123456789abc'))
  assert.ok(!appPage('https://example.com/index.html'))
})
test('已有普通窗口时直接打开管理面板，不重启、不尝试连接程序',async t=>{
  const p=fixture(t),events=[]
  await run(p,{
    desktop:async mode=>{events.push(mode);return {instances:1}},
    openPanel:async()=>events.push('panel')
  })
  assert.deepEqual(events,['Inspect','panel'])
  assert.equal(fs.existsSync(p.lock),false)
  assert.match(fs.readFileSync(path.join(p.state,'manager.log'),'utf8'),/保留当前任务/)
})
test('启动时和另一个入口竞争，不重复启动，也不能静默失败',async t=>{
  const p=fixture(t),events=[]
  await run(p,{
    desktop:async mode=>{events.push(mode);return mode==='Inspect'?{instances:0}:{existing:true}},
    openPanel:async()=>events.push('panel')
  })
  assert.deepEqual(events,['Inspect','Launch','panel'])
  assert.equal(fs.existsSync(p.lock),false)
})
test('独立面板可见已验证的本次运行状态，忽略过期会话',async t=>{
  const p=fixture(t)
  file(p.root,'样例/example.exe')
  const id=p.cat.snapshot()[0].id
  const info={manager:process.pid,desktop:process.pid,verified:true,connected:false,mods:{[id]:{running:true}}}
  save(p.lock,info)
  const live=status(p,p.cat)
  assert.equal(live.managed,true)
  assert.equal(live.connected,false)
  assert.equal(live.mods[0].running,true)
  assert.equal(live.mods[0].enabled,false)
  save(p.lock,{...info,desktop:0})
  assert.equal(status(p,p.cat).managed,false)
  assert.equal(status(p,p.cat).mods[0].running,false)
})
test('两个界面跨窗口同步改名、开关和运行后退出，未变化的轮询不重扫文件',async t=>{
  const p=fixture(t)
  file(p.root,'独立工具/test.exe')
  const [{id}]=p.cat.snapshot()
  await p.cat.toggle(id,true)
  const child=spawn(process.execPath,['-e','process.stdin.resume();setTimeout(()=>process.exit(),10000).unref()'],
    {windowsHide:true,stdio:['pipe','ignore','ignore']})
  t.after(()=>child.stdin.end())
  let api,exit,stops=0
  const identity={version:'1.0.0.0',appId:'fixture!App',executable:'C:\\fixture\\ChatGPT.exe'}
  const task=run(p,{
    desktop:async mode=>{
      if (mode==='Inspect') return {instances:0,version:'fixture'}
      if (mode==='Launch') return {...identity,pid:child.pid}
      if (mode==='Verify') return {...identity,verified:true,pid:child.pid}
      throw Error('unexpected desktop call '+mode)
    },
    observer:async o=>{api=o.api;o.onStatus(true)},
    overrides:{exe:async()=>({onExit:cb=>{exit=cb},stop:()=>{stops++}})}
  })
  try {
    for (let i=0;i<50&&!exit;i++) await new Promise(r=>setTimeout(r,10))
    assert.ok(exit)
    const first=api.list()
    assert.equal(first.mods[0].statusText,'运行中')
    const refresh=since=>dispatch(api,JSON.stringify({action:'list',since,id:3}))
    assert.deepEqual(await refresh(first.stamp),{id:3,value:null})
    p.cat.rename(id,'新工具')
    const {value:renamed}=await refresh(first.stamp)
    assert.equal(renamed.mods[0].name,'新工具')
    const toggled=await api.toggle(id,false)
    assert.deepEqual(status(p,p.cat).mods,toggled.mods)
    assert.equal(toggled.realtime,true)
    assert.equal(toggled.mods[0].running,false)
    assert.equal(toggled.mods[0].enabled,false)
    assert.equal(stops,1)
    const oldExit=exit
    await p.cat.toggle(id,true) // simulate previously confirmed approval
    await api.toggle(id,true)
    await new Promise(setImmediate)
    assert.notEqual(exit,oldExit)
    oldExit(2)
    assert.equal(api.list().mods[0].running,true)
    exit(7)
    const {value:exited}=await refresh(toggled.stamp)
    assert.equal(exited.mods[0].statusText,'已退出')
    assert.match(exited.mods[0].error,/退出码 7/)
    assert.deepEqual(status(p,p.cat).mods,exited.mods)
    assert.equal(api.list(exited.stamp),null)
  } finally {
    child.stdin.end()
    await task
  }
  assert.equal(stops,2)
  assert.equal(fs.existsSync(p.lock),false)
  assert.equal(status(p,p.cat).mods[0].state,'pending')
})
test('隔离环境只支持清单、指定开关、显示名和打开固定目录，响应不拼接为脚本',async t=>{
  const p=fixture(t)
  file(p.root,'例子/widget.jar')
  const dom=new JSDOM('<nav aria-label="设置"><button data-settings-panel-slug="general-settings">常规</button></nav><main data-settings-panel></main>',{runScripts:'outside-only',url:'https://test.invalid'})
  const w=dom.window
  t.after(()=>w.close())
  const api={...p.cat,openFolder:async()=>true}
  assert.equal(await dispatch(api,JSON.stringify({action:'exec',id:1})),undefined)
  assert.equal(await dispatch(api,'{}'),undefined)
  w.modsTest=raw=>dispatch(api,raw).then(r=>w.modsTestReply(r))
  const view=fs.readFileSync(path.join(__dirname,'../ui/settings.js'),'utf8')
  assert.equal(w.eval(renderer('modsTest',view)),true)
  w.document.querySelector('[data-mod-settings-link]').click()
  await new Promise(ok=>setImmediate(ok))
  const root=w.document.querySelector('[data-mod-settings-page]').shadowRoot
  assert.match(root.textContent,/例子/)
  root.querySelector('[role=switch]').click()
  await new Promise(ok=>setImmediate(ok))
  assert.equal(p.cat.list().mods[0].enabled,true)
})
