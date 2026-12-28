'use strict'
const {setTimeout:sleep}=require('node:timers/promises')
const {timeoutMs:defaultTimeout}=require('./status.cjs')

const launchPlan=rows=>rows.filter(row=>row.ready && row.enabled)
const standalone=row=>row.kind==='exe' || row.kind==='jar'

// Each activation owns its cancellation, retry budget and service handle.
// The handle stays with this process, never reconstructed from a path or PID.
function createRuntime({live,adapters,session,log,signal,recheck,changed=()=>{},timeoutMs=defaultTimeout,
    verify,reconnectDelays=[5000,15000,30000,60000]}) {
  const slots=new Map()
  let closing=false
  function update(id,state,extra={}) {
    if (closing || signal.aborted) return
    if (!state) live.delete(id)
    else live.set(id,{...slots.get(id)?.display,state,running:state==='running',...extra})
    changed()
  }
  function create(row) {
    const id=row.id
    const cancel=new AbortController()
    const recovery=AbortSignal.any([signal,cancel.signal])
    const draining=new Set()
    let service, stopping, exited=false
    const active=()=>!recovery.aborted && slots.get(id)===slot
    const set=(state,extra)=>{if(active() && !stopping) update(id,state,extra)}
    function track(work) {
      draining.add(work)
      work.then(()=>draining.delete(work),()=>draining.delete(work))
    }
    async function cleanup(target,interactive=false) {
      try { return await target?.stop?.({interactive})!==false }
      catch(e) {log('退出失败。'+e.message);return false}
    }
    async function reconnect(attempt,exit) {
      const previous=service
      service=null
      if (!await cleanup(previous)) return set('exited',exit)
      for (const delay of reconnectDelays) {
        await sleep(delay,null,{signal:recovery})
        try {await verify(recovery)} catch(e) {
          if (e.code==='DESKTOP_CHANGED') break
          continue
        }
        recovery.throwIfAborted()
        return startOne(attempt,exit)
      }
      set('exited',exit)
      if (active()) log(row.name+' 未能重新确认原桌面连接，停止重试。')
    }
    function handleExit(attempt,code,exitSignal,reason,beforeReady=false) {
      exited=true
      if (!active() || stopping) return
      const exit=Number.isInteger(code)?{exitCode:code}:{}
      if (beforeReady) exit.beforeReady=true
      if (reason==='endpoint' || reason==='lease') exit.reason=reason
      const detail=exit.reason==='endpoint'?'，桌面连接中断':exit.reason==='lease'?'，会话标记丢失':''
      log(row.name+(beforeReady?' 在就绪前退出':' 已退出')+(Number.isInteger(code)?'，退出码 '+code:'')+detail)
      // Only reconnect after a positive report of lost connectivity.
      if (exit.reason!=='endpoint' || code!==0 || exitSignal || standalone(row) ||
          !verify || attempt>=2 || (beforeReady && !attempt)) return set('exited',exit)
      set('loading',{reconnecting:true})
      log(row.name+' 将重新核验原桌面连接和插件文件，第 '+(attempt+1)+' 次。')
      track(reconnect(attempt+1,exit).catch(()=>set('exited',exit)))
    }
    async function startOne(attempt=0,previousExit,manual=false) {
      if (!active()) return
      const deadline=new AbortController()
      const task=AbortSignal.any([recovery,deadline.signal])
      let timer,onAbort
      try {
        const desktop=typeof session==='function'?session():session
        if (!standalone(row) && desktop.standaloneOnly) {
          set('failed',{reason:'interface'})
          log(row.name+' 未加载。桌面连接不可用。')
          return
        }
        if (manual && !standalone(row) && verify) {
          try { await verify(task) } catch {return set('failed',{reason:'interface'})}
        }
        task.throwIfAborted()
        const m=recheck(row)
        if (!m?.ready || m.digest!==row.digest || m.kind!==row.kind)
          throw Object.assign(Error('启动过程中插件已改变，已跳过'),{code:'MOD_CHANGED'})
        if ((attempt || manual) && !m.enabled) {
          set(previousExit?'exited':null,previousExit)
          log(row.name+' 已禁用，取消加载。')
          return
        }
        timer=setTimeout(()=>deadline.abort(Object.assign(Error('等待就绪超时'),{code:'MOD_TIMEOUT'})),timeoutMs)
        const cancelled=new Promise((_,reject)=>{
          onAbort=()=>reject(task.reason)
          task.addEventListener('abort',onAbort,{once:true})
        })
        const loading=Promise.resolve().then(()=>{
          task.throwIfAborted()
          return adapters[m.kind]({...desktop,dir:m.dir,row:m,log,signal:task,timeoutMs})
        })
        const result=await Promise.race([loading,cancelled]).catch(err=>{
          if (task.aborted) track(loading.then(late=>cleanup(late),()=>{}))
          throw err
        })
        if (task.aborted) {await cleanup(result);task.throwIfAborted()}
        service=result
        exited=false
        set('running')
        log(row.name+' 已启动')
        let reported=false
        result?.onExit?.((code,exitSignal,reason)=>{
          if (reported || result!==service) return
          reported=true
          handleExit(attempt,code,exitSignal,reason)
        })
      } catch(e) {
        if (!active()) return
        if (deadline.signal.aborted || e?.code==='MOD_TIMEOUT') set('timeout',{timeoutMs})
        else if (e?.code==='MOD_EXITED') return handleExit(attempt,e.exitCode,e.signalCode,e.reason,true)
        else {
          const reason=({MOD_CHANGED:'changed',MOD_DEPENDENCY:'dependency',ENOENT:'missing',EPERM:'denied',EACCES:'denied'})[e?.code]
          set('failed',reason?{reason}:{})
        }
        log(row.name+' 未加载。'+(e?.message || '未知错误'))
      } finally {
        clearTimeout(timer)
        if (onAbort) task.removeEventListener('abort',onAbort)
      }
    }
    async function finish(interactive) {
      if (!service) cancel.abort()
      const done=await cleanup(service,interactive)
      if (!done && !exited && interactive && !signal.aborted) {
        stopping=null
        update(id,'running',{stopFailed:true})
        return false
      }
      cancel.abort()
      service=null
      // During a manual stop, never allow a new copy to race a late cleanup.
      // Bound the wait only when the entire desktop session is leaving.
      while (draining.size) await Promise.allSettled([...draining])
      if (slots.get(id)===slot) {
        slots.delete(id)
        update(id,null)
      }
      return true
    }
    const slot={
      kind:row.kind,
      display:typeof session==='function'?{name:row.name,kind:row.kind}:undefined,
      start(manual) {
        const task=startOne(0,undefined,manual)
        track(task)
        return task
      },
      stop(interactive) {
        if (!stopping) {
          if (interactive) update(id,'stopping')
          stopping=Promise.resolve().then(()=>finish(interactive))
        }
        return stopping
      }
    }
    return slot
  }
  function start(row,manual=false) {
    if (closing || signal.aborted || !row.enabled || !row.ready || slots.has(row.id)) return
    // A removed folder can still have an active watcher. Its replacement
    // must wait for that watcher to finish, even if its NTFS ID differs.
    if (row.kind==='usage' && [...slots].some(([id,slot])=>slot.kind==='usage' &&
        ['running','loading','stopping'].includes(live.get(id)?.state))) {
      update(row.id,'failed',{reason:'duplicate'})
      return
    }
    const slot=create(row)
    slots.set(row.id,slot)
    update(row.id,'loading')
    return slot.start(manual)
  }
  async function apply(row,enabled,verified=false) {
    if (closing || signal.aborted) return
    const current=slots.get(row.id)
    if (!enabled) {
      if (current) return current.stop(true)
      update(row.id,null)
      return
    }
    if (current) {
      if (['running','loading','stopping'].includes(live.get(row.id)?.state)) return
      if (!await current.stop(true)) return
    }
    // Hand the loading state to the caller immediately. A second click can
    // cancel the handshake without waiting for the startup deadline.
    start(row,!verified)
  }
  async function load(rows) {
    await Promise.all(launchPlan(rows).map(row=>start(row)))
  }
  async function close() {
    closing=true
    let timer
    const grace=new Promise(resolve=>{timer=setTimeout(()=>resolve(true),8000)})
    const work=Promise.all([...slots.values()].reverse().map(s=>s.stop(false)))
    if (await Promise.race([work.then(()=>false),grace])) log('部分插件未能及时完成清理。')
    clearTimeout(timer)
  }
  return {load,apply,close}
}
async function startAll(options) {
  const runtime=createRuntime(options)
  await runtime.load(options.snapshot)
  return runtime.close
}
module.exports={launchPlan,standalone,createRuntime,startAll}
