'use strict'
const fs = require('node:fs')
const path = require('node:path')
const net = require('node:net')
const {execFile,spawn} = require('node:child_process')
const {promisify} = require('node:util')
const {once} = require('node:events')
const {setTimeout:sleep} = require('node:timers/promises')
const {catalog,read,save,regular} = require('./catalog.cjs')
const {launchPlan,standalone,createRuntime,startAll}=require('./runtime.cjs')
const control=require('./control.cjs')
const {observe} = require('./bridge.cjs')

function paths(base=path.join(process.env.LOCALAPPDATA,'Codex')) {
  const home = path.join(base,'ModManager')
  const state = path.join(home,'state')
  return {base, home, state, root:path.join(base,'Mods'), config:path.join(state,'settings.json'),
    lock:path.join(state,'current.json'),history:path.join(state,'desktop.json')}
}
async function windows(mode, env={}, timeout=30000, signal) {
  const cmd=path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const script=path.join(__dirname,'../windows/desktop.ps1')
  try {
    const res=await promisify(execFile)(cmd,['-NoProfile','-NonInteractive','-File',script,'-Mode',mode],
      {windowsHide:true,timeout,signal,env:{...process.env,CODEX_MOD_PROFILE:'',...env}})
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
async function external({row,log,signal,request=windows}) {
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
    async stop({interactive=false}={}) {
      const ended=()=>child.exitCode!=null || child.signalCode!=null
      if (ended()) return true
      await request('CloseExternal',{CODEX_MOD_CHILD:String(child.pid),CODEX_MOD_EXECUTABLE:command},8000)
      if (interactive && !ended() && !signal?.aborted) {
        for (let i=0;i<12 && !ended();i++) await sleep(100)
        if (!ended() && !signal?.aborted && await request('ConfirmStop',{CODEX_MOD_TEXT:[
          row.name+' 未响应正常关闭。强制停止可能丢失未保存的工作。',
          row.file,'只强制停止本次由管理器启动的这个进程？'
        ].join('\n\n')},90000,signal) && !ended() && !signal?.aborted) {
          child.kill()
          for (let i=0;i<20 && !ended();i++) await sleep(100)
        }
      }
      if (!ended()) log(row.name+' 已请求关闭。独立程序可能需要手动退出。')
      return ended()
    }
  }
}
function makeCatalog(p,signal) {
  return catalog(p.root,p.config,async row=>{
    const approved=await windows('Confirm',{CODEX_MOD_TEXT:[
      (signal?'将立即运行并保存启用选择。':'下次通过管理器打开 Codex 时将运行。')+'本地程序拥有你的 Windows 用户权限。仅启用你信任的程序。',
      row.file,row.args.length?'参数 '+JSON.stringify(row.args):'', '确认启用？'
    ].filter(Boolean).join('\n\n')},110000,signal)
    signal?.throwIfAborted()
    return approved
  })
}
function owner(p) {
  try {
    const info=read(p.lock)
    if ((info?.verified || info?.identityVerified) && alive(info.manager) && alive(info.desktop)) return info
  } catch {}
}
async function requestToggle(p,cat,id,enabled) {
  const info=owner(p)
  if (control.available(info?.control)) return control.send(info.control,id,enabled)
  return cat.toggle(id,enabled)
}
function status(p,cat) {
  const info=owner(p)
  const managed=!!info
  const data=cat.list(undefined,new Map(managed?Object.entries(info.mods || {}):[]))
  return {...data,managed,realtime:control.available(info?.control),connected:managed && !!info.verified && !!info.connected,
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
function uiApi(cat,root,toggle) {
  return {
    list(since) {
      const data=cat.list(since)
      return data && {...data,realtime:true}
    },
    toggle,rename:(...args)=>({...cat.rename(...args),realtime:true}),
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
  let runtime, channel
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
    const cat=makeCatalog(p,ac.signal)
    const snapshot=cat.snapshot()
    const port=await choosePort()
    const params={CODEX_MOD_PORT:String(port)}
    if(snapshot.some(m=>m.kind==='closure' && m.ready)) {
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
          control:channel?.control,mods:Object.fromEntries(cat.live)})
      } catch {log('无法刷新独立面板的运行状态。')}
    }
    publish()
    timer=setInterval(()=>{if (!alive(session.pid)) ac.abort()},750)
    const verify=async(signal=ac.signal)=>{
      const r=await desktop('Verify',{...params,CODEX_MOD_OWNER:String(session.pid)},30000,signal)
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
      mounted=Promise.resolve().then(()=>observer({port,api:uiApi(cat,p.root,toggle),log,signal:ac.signal,verify,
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
      usage:options=>require('../adapters/usage.cjs').startUsage({...options,leaseRoot:p.state}),
      closure:options=>require('../adapters/closure.cjs').startClosure(options),
      exe:external,jar:external
    }
    runtime=createRuntime({live:cat.live,session:()=>session,adapters,log,signal:ac.signal,changed:publish,verify,
      recheck:row=>cat.snapshot().find(m=>m.id===row.id)})
    const changing=new Set()
    async function toggle(id,enabled) {
      if (ac.signal.aborted || !alive(session.pid)) throw Error('本次桌面会话已结束')
      if (changing.has(id) || cat.live.get(id)?.state==='stopping') throw Error('插件正在切换，请稍后重试')
      changing.add(id)
      try {
        const result=await cat.toggle(id,enabled)
        const saved=result.mods.find(row=>row.id===id)
        if (saved && saved.enabled===enabled && !ac.signal.aborted) {
          if (!enabled) await runtime.apply({id},false)
          else {
            const row=cat.snapshot().find(m=>m.id===id)
            if (row?.enabled) await runtime.apply(row,true)
          }
        }
        return {...cat.list(),realtime:true}
      } finally {changing.delete(id)}
    }
    const starting=runtime.load(snapshot)
    try {channel=await control.listen(toggle)}
    catch(e) {log('独立窗口无法连接即时开关。'+e.message)}
    publish()
    if(verified) mountSettings(true)
    else {
      try {await openPanel(p)} catch(e) {log('独立面板不可用。'+e.message)}
    }
    await starting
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
        for (const row of launchPlan(cat.snapshot()).filter(row=>!standalone(row))) await runtime.apply(row,true,true)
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
      channel?.close()
      await runtime?.close()
      await mounted
    } finally {
      if(fs.existsSync(p.lock) && read(p.lock).manager===process.pid) fs.unlinkSync(p.lock)
      log('本次管理器已退出。')
    }
  }
}
module.exports={run,windows,paths,alive,launchPlan,claim,startAll,requestToggle,external,record,panel,status,makeCatalog,desktopHistory}
