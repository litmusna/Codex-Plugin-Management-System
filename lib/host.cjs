'use strict'
const fs = require('node:fs')
const path = require('node:path')
const net = require('node:net')
const {execFile,spawn} = require('node:child_process')
const {promisify} = require('node:util')
const {once} = require('node:events')
const {setTimeout:sleep} = require('node:timers/promises')
const {catalog,read,save,regular} = require('./catalog.cjs')
const {timeoutMs:defaultTimeout} = require('./status.cjs')
const {observe} = require('./bridge.cjs')

function paths(base=path.join(process.env.LOCALAPPDATA,'Codex')) {
  const home = path.join(base,'ModManager')
  const state = path.join(home,'state')
  return {base, home, state, root:path.join(base,'Mods'), config:path.join(state,'settings.json'),
    lock:path.join(state,'current.json'),history:path.join(state,'desktop.json')}
}
async function windows(mode, env={}, timeout=30000) {
  const cmd=path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const script=path.join(__dirname,'../windows/desktop.ps1')
  try {
    const res=await promisify(execFile)(cmd,['-NoProfile','-NonInteractive','-File',script,'-Mode',mode],
      {windowsHide:true,timeout,env:{...process.env,CODEX_MOD_PROFILE:'',...env}})
    return JSON.parse(res.stdout.replace(/^\uFEFF/,'').trim())
  } catch(e) {
    throw Error((e.stderr?.split(/\r?\n/)[0] || 'Windows 操作失败：'+mode).slice(0,220))
  }
}
function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid<=0) return false
  try {process.kill(pid,0);return true} catch(e){return e.code==='EPERM'}
}
function record(paths) {
  return message=>{
    try {
      const file=path.join(paths.state,'manager.log')
      if (fs.statSync(file,{throwIfNoEntry:false})?.size>512000) fs.renameSync(file,file+'.old')
      fs.appendFileSync(file,new Date().toISOString()+' '+String(message).replace(/[\r\n]/g,' ').replace(/wss?:\/\/\S+/gi,'[local]').slice(0,300)+'\n')
    } catch {}
  }
}
async function choosePort() {
  const s=net.createServer()
  s.listen(0,'127.0.0.1')
  await once(s,'listening')
  const n=s.address().port
  await new Promise(resolve=>s.close(resolve))
  return n
}
function claim(file) {
  for (let i=0;i<2;i++) {
    try { fs.writeFileSync(file,JSON.stringify({manager:process.pid}),{flag:'wx'}); return true }
    catch (e) {
      if(e.code!=='EEXIST') throw e
      let info
      try {info=read(file)} catch {if(Date.now()-fs.statSync(file).mtimeMs<6000)return false}
      if(alive(info?.manager)) return false
      fs.unlinkSync(file)
    }
  }
  return false
}
function launchPlan(rows) {
  return rows.filter(r=>r.ready && r.enabled)
}
const standalone=row=>row.kind==='exe' || row.kind==='jar'
// Store registration can disappear briefly while a package is being switched.
// Only repeat a read, never repeat an activation whose result may be ambiguous.
async function inspectDesktop(desktop,log,delays=[600,1400,3000]) {
  for(let i=0;;i++) {
    try {return await desktop('Inspect')}
    catch(e) {
      if (i>=delays.length) throw e
      if (!i) log('暂时无法读取商店版注册信息，稍后重查。')
      await sleep(delays[i])
    }
  }
}
function checkIdentity(launch,reply) {
  if (reply?.pid!==launch.pid || !launch.appId || reply.appId!==launch.appId ||
      !launch.version || reply.version!==launch.version || !launch.executable ||
      reply.executable?.toLowerCase()!==launch.executable.toLowerCase())
    throw Object.assign(Error('本次启动的程序与当前商店版不一致，请等待更新完成后重新启动'),{code:'DESKTOP_CHANGED'})
}
function desktopHistory(p) {
  try {
    const {lastVersion,lastConnected}=read(p.history)
    const version=x=>typeof x==='string' && /^\d+(?:\.\d+){1,3}$/.test(x)?x:undefined
    return {lastVersion:version(lastVersion),lastConnected:version(lastConnected)}
  } catch {return {}}
}
function noteDesktop(p,version,connected,log) {
  const previous=desktopHistory(p)
  if (previous.lastVersion && previous.lastVersion!==version)
    log('检测到桌面版变化 '+previous.lastVersion+' → '+version+'，已重新核验本次启动。')
  if (previous.lastVersion===version && (!connected || previous.lastConnected===version)) return
  try {save(p.history,{lastVersion:version,lastConnected:connected?version:previous.lastConnected})}
  catch {log('无法记录桌面版本，不影响本次启动。')}
}
async function startAll({snapshot,live,adapters,session,log,signal,recheck,changed=()=>{},timeoutMs=defaultTimeout}) {
  const plan=launchPlan(snapshot)
  const stops=new Map()
  const draining=new Set()
  const set=(row,state,extra={})=>{
    if (signal.aborted) return
    live.set(row.id,{state,running:state==='running',...extra})
    changed()
  }
  async function cleanup(stop) {
    try { await stop?.() } catch(e) {log('退出失败。'+e.message)}
  }
  async function startOne(row) {
    if (signal.aborted) return
    const deadline=new AbortController()
    const active=AbortSignal.any([signal,deadline.signal])
    let timer, onAbort
    try {
      if (session.standaloneOnly && !standalone(row)) {
        set(row,'failed',{reason:'interface'})
        log(row.name+' 未加载。桌面连接不可用。')
        return
      }
      const m=recheck(row)
      if (!m?.ready || m.digest!==row.digest || m.kind!==row.kind)
        throw Object.assign(Error('启动过程中模组已改变，已跳过'),{code:'MOD_CHANGED'})
      active.throwIfAborted()
      timer=setTimeout(()=>deadline.abort(Object.assign(Error('等待就绪超时'),{code:'MOD_TIMEOUT'})),timeoutMs)
      const cancelled=new Promise((_,reject)=>{
        onAbort=()=>reject(active.reason)
        active.addEventListener('abort',onAbort,{once:true})
      })
      // A late response can never replace a timeout or reattach a stopped mod.
      const loading=Promise.resolve().then(()=>{
        active.throwIfAborted()
        return adapters[m.kind]({...session,dir:m.dir,row:m,log,signal:active,timeoutMs})
      })
      const service=await Promise.race([loading,cancelled]).catch(err=>{
        if (active.aborted) {
          const drained=loading.then(late=>cleanup(late?.stop),()=>{})
          draining.add(drained)
          drained.finally(()=>draining.delete(drained))
        }
        throw err
      })
      if (active.aborted) {await cleanup(service?.stop);active.throwIfAborted()}
      if (service?.stop) stops.set(row.id,service.stop)
      set(row,'running')
      log(row.name+' 已启动')
      service?.onExit?.(code=>{
        if (live.get(row.id)?.state!=='running' || signal.aborted) return
        set(row,'exited',Number.isInteger(code)?{exitCode:code}:{})
        log(row.name+' 已退出'+(Number.isInteger(code)?'，退出码 '+code:''))
      })
    } catch(e) {
      if (signal.aborted) return
      if (deadline.signal.aborted || e?.code==='MOD_TIMEOUT') set(row,'timeout',{timeoutMs})
      else if (e?.code==='MOD_EXITED') set(row,'exited',{beforeReady:true,exitCode:e.exitCode})
      else {
        const reason=({MOD_CHANGED:'changed',MOD_DEPENDENCY:'dependency',ENOENT:'missing',EPERM:'denied',EACCES:'denied'})[e?.code]
        set(row,'failed',reason?{reason}:{})
      }
      log(row.name+' 未加载。'+(e?.message || '未知错误'))
    } finally {
      clearTimeout(timer)
      if (onAbort) active.removeEventListener('abort',onAbort)
    }
  }
  if (plan.length && !signal.aborted) {
    for (const row of plan) live.set(row.id,{state:'loading',running:false})
    changed()
    await Promise.all(plan.map(startOne))
  }
  return async()=>{
    for (const row of [...plan].reverse()) {
      const stop=stops.get(row.id)
      stops.delete(row.id)
      if (stop) await cleanup(stop)
    }
    // Keep the session lock through cooperative teardown, even if an adapter
    // timed out before it could return a service. Bound unresponsive adapters.
    if (draining.size) {
      let timer
      const grace=new Promise(resolve=>{timer=setTimeout(resolve,6000)})
      await Promise.race([Promise.all(draining),grace])
      clearTimeout(timer)
      if (draining.size) log('部分插件未能及时完成清理。')
    }
  }
}
async function external({row,log,signal}) {
  let command=row.file,args=row.args
  if (row.kind==='jar') {
    const where=path.join(process.env.SystemRoot,'System32/where.exe')
    // Resolve Java outside Mods; never search for an executable in a downloaded folder.
    const java=await promisify(execFile)(where,['$PATH:javaw.exe'],{cwd:process.env.SystemRoot,windowsHide:true,signal}).catch(()=>null)
    signal?.throwIfAborted()
    command=java?.stdout?.split(/\r?\n/).map(x=>x.trim()).find(x=>path.isAbsolute(x) && fs.existsSync(x))
    if (!command) throw Object.assign(Error('没有找到 Java，请安装或配置 javaw.exe 后重启'),{code:'MOD_DEPENDENCY'})
    args=['-jar',row.file,...args]
  }
  signal?.throwIfAborted()
  const child=spawn(command,args,{shell:false,cwd:row.dir,windowsHide:true,stdio:'ignore'})
  await once(child,'spawn')
  child.unref()
  return {
    onExit(cb) {if(child.exitCode != null || child.signalCode) cb(child.exitCode); else child.once('exit',cb)},
    async stop() {
      if (child.exitCode != null || child.signalCode) return
      await windows('CloseExternal',{CODEX_MOD_CHILD:String(child.pid),CODEX_MOD_EXECUTABLE:command})
      if(child.exitCode==null) log(row.name+' 已请求关闭。独立程序可能需要手动退出。')
    }
  }
}
function makeCatalog(p) {
  return catalog(p.root,p.config,row=>windows('Confirm',{CODEX_MOD_TEXT:[
    '下次打开 Codex 时将运行以下本地程序，拥有你的 Windows 用户权限。仅启用你信任的程序。',
    row.file,row.args.length?'参数 '+JSON.stringify(row.args):'', '确认启用？'
  ].filter(Boolean).join('\n\n')},110000))
}
function status(p,cat) {
  let info
  try { info=read(p.lock) } catch {}
  const managed=!!(info?.verified || info?.identityVerified) && alive(info.manager) && alive(info.desktop)
  const data=cat.list(undefined,new Map(managed?Object.entries(info.mods || {}):[]))
  return {...data,managed,connected:managed && !!info.verified && !!info.connected,
    standaloneOnly:managed && !!info.standaloneOnly,version:managed?info.version:undefined}
}
async function panel(p) {
  const ps=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe')
  const script=path.join(p.home,'windows','Panel.ps1')
  regular(script)
  const child=spawn(ps,['-NoProfile','-NonInteractive','-STA','-File',script],{
    cwd:p.home,stdio:'ignore',windowsHide:true,detached:false
  })
  await once(child,'spawn')
  record(p)('已请求打开独立插件管理，PID '+child.pid)
  child.unref()
}
function uiApi(cat,root) {
  return {
    list:cat.list,toggle:cat.toggle,rename:cat.rename,
    async openFolder() {
      regular(root,true)
      const p=spawn(path.join(process.env.SystemRoot,'explorer.exe'),[root],{windowsHide:true,stdio:'ignore'})
      await once(p,'spawn')
      p.unref()
    }
  }
}
async function run(p,{desktop=windows,openPanel=panel,observer=observe,overrides,
    retryDelays,connectionWaitMs=75000,panelWaitMs=45000,lateChecks=[5000,15000,30000,60000]}={}) {
  fs.mkdirSync(p.state,{recursive:true})
  const log=record(p)
  log('带插件入口已启动，管理器 PID '+process.pid)
  // A quick relaunch may overlap the old session's final teardown.
  if (fs.existsSync(p.lock)) {
    let info
    try {info=read(p.lock)} catch {}
    if (info?.desktop && !alive(info.desktop) && alive(info.manager)) {
      for(let n=0;n<80 && fs.existsSync(p.lock);n++) await sleep(150)
    }
  }
  if (!claim(p.lock)) {
    log('已有启动任务，本次不重复创建客户端。')
    const current=await inspectDesktop(desktop,log,retryDelays)
    if (current.instances) await desktop('Focus')
    return
  }
  const ac=new AbortController()
  const stops=[]
  let timer, session, mounted, warning
  let verified=false, connected=false, everConnected=false
  async function original() {
    log('当前桌面程序未通过本管理器启动。保留当前任务，改为打开独立管理窗口。')
    await openPanel(p)
  }
  try {
    const before=await inspectDesktop(desktop,log,retryDelays)
    if(before.instances) {
      await original()
      return
    }
    const cat=makeCatalog(p)
    const snapshot=cat.snapshot()
    const port=await choosePort()
    const params={CODEX_MOD_PORT:String(port)}
    if(launchPlan(snapshot).some(m=>m.kind==='closure')) {
      const profile=require('../adapters/closure.cjs').getClosureProfile()
      if(profile && path.resolve(profile).toLowerCase()===path.join(process.env.APPDATA,'Codex/web/Codex').toLowerCase()) params.CODEX_MOD_PROFILE=profile
      else log('可露希尔配置目录不匹配。当前按默认桌面配置打开。')
    }
    const launched=await desktop('Launch',params)
    if (launched.existing) {await original();return}
    if(!Number.isSafeInteger(launched.pid) || launched.pid<1) throw Error('未返回有效的桌面进程')
    session={pid:launched.pid,port,version:launched.version,executable:launched.executable}
    log('商店主入口返回 PID '+session.pid)
    function publish() {
      if(ac.signal.aborted) return
      try {
        save(p.lock,{manager:process.pid,desktop:session.pid,version:session.version,verified,connected,
          identityVerified:verified || !!session.standaloneOnly,standaloneOnly:!!session.standaloneOnly,
          mods:Object.fromEntries(cat.live)})
      } catch {log('无法刷新独立面板的运行状态。')}
    }
    publish()
    timer=setInterval(()=>{if (!alive(session.pid)) ac.abort()},750)
    const verify=async()=>{
      const r=await desktop('Verify',{...params,CODEX_MOD_OWNER:String(session.pid)})
      checkIdentity(launched,r)
      if (r.verified!==true) throw Error('未确认桌面连接')
    }
    const start=Date.now()
    while(!ac.signal.aborted) {
      try {await verify();verified=true;break}
      catch(e) {
        if (e.code==='DESKTOP_CHANGED') throw e
        if (ac.signal.aborted) break
        if(Date.now()-start>=connectionWaitMs) {
          // Never grant an embedded adapter the weaker process-only check.
          // Plain executable sidecars have no dependency on the web interface.
          const identity=await desktop('VerifyDesktop',{CODEX_MOD_OWNER:String(session.pid)})
          checkIdentity(launched,identity)
          if(identity.identityVerified!==true) throw Error('无法确认桌面程序身份')
          session.standaloneOnly=true
          delete session.port
          log('已核验官方主进程，连接不可用，仅运行独立程序。'+e.message)
          break
        }
        await sleep(650)
      }
    }
    if(ac.signal.aborted || !alive(session.pid)) {
      log('桌面进程在加载之前退出，已取消本次加载。')
      return
    }
    noteDesktop(p,session.version,false,log)
    publish()
    log('本次启动已核验，桌面版 '+session.version)
    function mountSettings(needsFallback) {
      mounted=Promise.resolve().then(()=>observer({port,api:uiApi(cat,p.root),log,signal:ac.signal,verify,
        onStatus:ready=>{
          connected=ready
          if (ready && !everConnected) {
            everConnected=true
            clearTimeout(warning)
            noteDesktop(p,session.version,true,log)
          }
          publish()
        }
      })).catch(err=>log('设置脚本启动失败。'+err.message))
      if (needsFallback) warning=setTimeout(()=>{
        if(!everConnected && !ac.signal.aborted && alive(session.pid)) {
          log('设置脚本等待超时，显示独立管理窗口。')
          Promise.resolve().then(()=>openPanel(p)).catch(e=>log(e.message))
        }
      },panelWaitMs)
    }
    const adapters=overrides || {
      usage:options=>require('../adapters/usage.cjs').startUsage(options),
      closure:options=>require('../adapters/closure.cjs').startClosure(options),
      exe:external,jar:external
    }
    async function load(rows) {
      stops.push(await startAll({snapshot:rows,live:cat.live,session,adapters,log,signal:ac.signal,changed:publish,
        recheck:row=>cat.snapshot().find(m=>m.id===row.id)}))
    }
    if(verified) mountSettings(true)
    else {
      try {await openPanel(p)} catch(e) {log('独立面板不可用。'+e.message)}
    }
    await load(snapshot)
    if(session.standaloneOnly) {
      // First launch after an update can be unusually slow. Only retry the
      // connection to this launch, not the app, sidecars or failed adapters.
      for (const delay of lateChecks) {
        await sleep(delay,null,{signal:ac.signal}).catch(()=>{})
        if(ac.signal.aborted || !alive(session.pid)) break
        try { await verify() } catch(e) {
          if (e.code==='DESKTOP_CHANGED') break
          continue
        }
        if(ac.signal.aborted || !alive(session.pid)) break
        verified=true
        session={...session,port,standaloneOnly:false}
        publish()
        log('本次桌面连接已恢复，继续加载原启动清单中的内嵌插件。')
        mountSettings(false)
        await load(snapshot.filter(row=>!standalone(row)))
        break
      }
    }
    if(!ac.signal.aborted) await once(ac.signal,'abort')
  } catch(e) {
    log('启动失败。'+e.message)
    await desktop('Notice',{CODEX_MOD_TEXT:'未能接入 Codex。可以先用桌面上的「Codex 插件管理」修改设置。\n'+e.message}).catch(()=>{})
  } finally {
    clearInterval(timer)
    clearTimeout(warning)
    ac.abort()
    try {
      for (const stop of stops.reverse()) await stop()
      await mounted
    } finally {
      if(fs.existsSync(p.lock) && read(p.lock).manager===process.pid) fs.unlinkSync(p.lock)
      log('本次管理器已退出。')
    }
  }
}
module.exports={run,windows,paths,alive,launchPlan,claim,startAll,external,record,panel,status,makeCatalog,desktopHistory}
