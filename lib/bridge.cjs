'use strict'
// Only mount the packaged settings view in the local desktop shell we launched.
// The isolated world exposes four operations, no file, command or script API.
const {randomUUID} = require('node:crypto')
const {setTimeout: sleep} = require('node:timers/promises')
const fs = require('node:fs')
const path = require('node:path')
function appPage(address) {
  try {
    const u = new URL(address)
    const route = u.searchParams.get('initialRoute')
    const main = !route || route === '/' ||
      /^\/local\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/?$/i.test(route) ||
      /^\/(?:settings|preferences)(?:\/[a-z0-9_-]+)*\/?$/i.test(route)
    return u.protocol === 'app:' && u.host === '-' && u.pathname === '/index.html' &&
           !u.username && !u.password && main
  } catch { return false }
}
function validTarget(t, port) {
  return t?.type === 'page' && appPage(t.url) && typeof t.id === 'string' && /^[\w-]+$/.test(t.id) &&
    t.webSocketDebuggerUrl === 'ws://127.0.0.1:' + port + '/devtools/page/' + t.id
}
async function dispatch(api, raw) {
  if (typeof raw !== 'string' || raw.length > 512) return
  let req
  try { req = JSON.parse(raw) } catch { return }
  if (!Number.isSafeInteger(req?.id) || req.id < 1) return
  try {
    let value
    switch (req.action) {
      case 'list':
        if (req.since !== undefined && (typeof req.since!=='string' || !/^[0-9a-f]{64}$/.test(req.since))) throw Error('无效请求')
        value = await api.list(req.since); break
      case 'toggle':
        if (typeof req.mod !== 'string' || typeof req.enabled !== 'boolean') throw Error('无效请求')
        value = await api.toggle(req.mod, req.enabled); break
      case 'rename':
        if (typeof req.mod !== 'string' || typeof req.name !== 'string') throw Error('无效请求')
        value = await api.rename(req.mod, req.name); break
      case 'openFolder': await api.openFolder(); value = true; break
      default: return
    }
    return {id:req.id, value}
  } catch (err) { return {id:req.id, error:String(err.message).slice(0,240)} }
}
function renderer(binding, view) {
  return '(() => {const key='+JSON.stringify(binding)+';const mount='+view.trim().replace(/;$/,'')+';\n'+clientSource()+ '\n})()'
}
function clientSource() {
  return [
    'const send=globalThis[key], pending=new Map();let id=0;',
    'const request=(action,params={})=>new Promise((resolve,reject)=>{',
    '  const n=++id; const timer=setTimeout(()=>{pending.delete(n);reject(Error("管理器响应超时，请重试"))},120000);',
    '  pending.set(n,{resolve,reject,timer}); send(JSON.stringify({id:n,action,...params}));',
    '});',
    'globalThis[key+"Reply"]=r=>{const p=pending.get(r.id); if(!p)return;',
    '  pending.delete(r.id);clearTimeout(p.timer); r.error?p.reject(Error(r.error)):p.resolve(r.value) };',
    'globalThis.__codexModsDispose?.();',
    'globalThis.__codexModsDispose=mount(Object.freeze({list:since=>request("list",{since}),toggle:(mod,enabled)=>request("toggle",{mod,enabled}),rename:(mod,name)=>request("rename",{mod,name}),openFolder:()=>request("openFolder")}));',
    'return true'
  ].join('\n')
}
async function mount(target, api, view, log, Socket=WebSocket) {
  const connection = new Socket(target.webSocketDebuggerUrl)
  const calls = new Map()
  const binding = 'mods_' + randomUUID().replaceAll('-','')
  let counter=0, context=0, dead=false
  function close() {
    if (dead) return
    dead=true
    for (const cb of calls.values()) cb({error:{}})
    calls.clear()
    try {connection.close()} catch {}
  }
  function call(method, params={}) {
    if (dead || connection.readyState !== 1) return Promise.reject(Error('窗口已断开'))
    return new Promise((ok,fail)=>{
      const id=++counter
      const timer=setTimeout(()=>{calls.delete(id);fail(Error(method+' 超时'))},8000)
      calls.set(id, msg=>{
        clearTimeout(timer)
        if (msg.error || msg.result?.exceptionDetails) fail(Error(method+' 未完成'))
        else ok(msg.result)
      })
      connection.send(JSON.stringify({id,method,params}))
    })
  }
  connection.addEventListener('close',close)
  connection.addEventListener('error',close)
  connection.addEventListener('message',event=>{
    let msg
    try {msg=JSON.parse(event.data)}catch{return}
    if (msg.id) {calls.get(msg.id)?.(msg);calls.delete(msg.id);return}
    if (!context) return
    const p=msg.params
    if (msg.method==='Runtime.executionContextsCleared' ||
      (msg.method==='Runtime.executionContextDestroyed' && p.executionContextId===context)) return close()
    if (msg.method!=='Runtime.bindingCalled' || p.name!==binding || p.executionContextId!==context) return
    dispatch(api,p.payload).then(reply=>{
      if (!reply || dead) return
      return call('Runtime.callFunctionOn',{executionContextId:context,
        functionDeclaration:'function(name,result){globalThis[name](result)}',
        arguments:[{value:binding+'Reply'},{value:reply}]})
    }).catch(()=>log('设置窗口已变化，将重新连接'))
  })
  try {
    await new Promise((ok,fail)=>{
      const timer=setTimeout(()=>fail(Error('连接窗口超时')),6000)
      connection.addEventListener('open',()=>{clearTimeout(timer);ok()},{once:true})
      connection.addEventListener('close',()=>{clearTimeout(timer);fail(Error('窗口已关闭'))},{once:true})
    })
    const tree = await call('Page.getFrameTree')
    if (!appPage(tree.frameTree.frame.url)) throw Error('忽略非主界面')
    await call('Runtime.enable')
    const world=await call('Page.createIsolatedWorld',{frameId:tree.frameTree.frame.id,worldName:'CodexLocalMods'})
    context=world.executionContextId
    await call('Runtime.addBinding',{name:binding,executionContextId:context})
    const result=await call('Runtime.evaluate',{contextId:context,expression:renderer(binding,view),returnByValue:true})
    if (result?.result?.value!==true) throw Error('设置页暂未就绪')
    return {close,alive:()=>!dead}
  } catch(e) {close();throw e}
}
// Polling the window list also handles reloads and extra windows. Never accept a
// remote target, bind a server, or search unverified ports.
async function observe({port,api,log,signal,verify,onStatus=()=>{},view=fs.readFileSync(path.join(__dirname,'../ui/settings.js'),'utf8')}) {
  const sessions = new Map()
  let last='', first=true,connected=false
  try {
    while (!signal.aborted) {
      try {
        const res=await fetch('http://127.0.0.1:'+port+'/json/list',{redirect:'error',signal:AbortSignal.timeout(2500)})
        if (!res.ok) throw Error('主界面尚未就绪')
        const all=await res.json()
        const targets=all.filter(t=>validTarget(t,port))
        for (const [id,s] of sessions) {
          if (!s.alive() || !targets.some(t=>t.id===id)) {s.close();sessions.delete(id)}
        }
        if (!targets.length) throw Error('未识别主窗口。页面数 '+all.filter(t=>t?.type==='page').length)
        for (const t of targets) {
          if (sessions.has(t.id) || signal.aborted) continue
          if (!first) await verify()
          if (signal.aborted) break
          sessions.set(t.id,await mount(t,api,view,log))
          first=false
          log('已载入设置脚本，等待用户打开设置。')
        }
        last=''
      } catch (e) {
        if (last!==e.message && !signal.aborted) log('等待设置窗口。'+e.message)
        last=e.message
      }
      const ready=Array.from(sessions.values()).some(s=>s.alive())
      if (connected!==ready) {connected=ready;onStatus(ready)}
      await sleep(sessions.size?2400:1100,null,{signal}).catch(()=>{})
    }
  } finally { for (const s of sessions.values()) s.close() }
}
module.exports={appPage,validTarget,dispatch,renderer,mount,observe}
