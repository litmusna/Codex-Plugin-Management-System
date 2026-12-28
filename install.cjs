'use strict'
// Windows per-user installer. No elevation, WindowsApps writes or login tasks.
const path=require('node:path')
const fs=require('node:fs')
const {execFileSync}=require('node:child_process')
const {randomUUID,hash}=require('node:crypto')
const {save,read,scan,key,treeHash,regular}=require('./lib/catalog.cjs')
const {findUsage}=require('./lib/usage-identity.cjs')
const {paths,windows,alive}=require('./lib/host.cjs')
const p=paths()
const ps=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe')
const run=(file,args)=>execFileSync(file,args,{encoding:'utf8',windowsHide:true,timeout:120000})
const files=['lib/status.cjs','lib/catalog.cjs','lib/usage-identity.cjs','lib/bridge.cjs','lib/host.cjs','lib/runtime.cjs','lib/control.cjs','adapters/usage.cjs','adapters/closure.cjs',
  'manager.cjs','windows/desktop.ps1','windows/shortcuts.ps1','ui/settings.js','windows/Panel.ps1','restore.cmd']
// Only explicit source paths or the opt-in, pinned release are considered.
const imports=[
  {kind:'closure',name:'可露希尔',source:process.env.CLOSURE_SOURCE},
  {kind:'usage',name:'Codex 详细用量',source:process.env.USAGE_SOURCE}
].filter(item=>item.source)
function chooseUsage() {
  const script=path.join(__dirname,'windows','InstallOptions.ps1')
  regular(script)
  let count=0
  if (fs.existsSync(p.root)) {
    regular(p.base,true)
    regular(p.root,true)
    for (const dir of [p.home,p.state]) if (fs.existsSync(dir)) regular(dir,true)
    const config=fs.existsSync(p.config)?readConfig():{mods:{}}
    count=findUsage(p.root,config,key).length
  }
  const choice=execFileSync(ps,['-NoProfile','-NonInteractive','-STA','-File',script,'-Detected',String(count)],
    {encoding:'utf8',windowsHide:true}).trim()
  if(!['usage','manager','cancel'].includes(choice)) throw Error('Invalid installer selection.')
  return choice
}
function shortcuts(mode) {
  const result=JSON.parse(run(ps,['-NoProfile','-NonInteractive','-File',path.join(__dirname,'windows/shortcuts.ps1'),'-Mode',mode]))
  console.log(result.items.map(x=>x.scope+' '+x.status).join(' · '))
  return result.items
}
function copyAtomic(from,to) {
  fs.mkdirSync(path.dirname(to),{recursive:true})
  const temp=to+'.'+randomUUID()+'.tmp'
  try {
    fs.copyFileSync(from,temp,fs.constants.COPYFILE_EXCL)
    if(hash('sha256',fs.readFileSync(temp))!==hash('sha256',fs.readFileSync(from)))throw Error('文件复制校验失败')
    fs.renameSync(temp,to)
  } finally { fs.rmSync(temp,{force:true}) }
}
// Upgrade the scripts loaded at the next launch. Leave the current Node process,
// desktop, launcher binary, links, Mods and both state files alone.
function updateScripts() {
  for(const folder of [p.base,p.home,p.state,p.root,...['lib','adapters','windows','ui'].map(d=>path.join(p.home,d))])
    regular(folder,true)
  for(const f of [p.config,path.join(p.home,'CodexMods.exe'),path.join(p.home,'manager.cjs')]) regular(f)
  usagePlan(readConfig())
  const backup=path.join(p.home,'backup')
  fs.mkdirSync(backup,{recursive:true})
  regular(backup,true)
  const previous=path.join(backup,'scripts-'+Date.now()+'-'+randomUUID().slice(0,8))
  const changes=[]
  for(const name of files) {
    const src=path.join(__dirname,name),dst=path.join(p.home,name)
    regular(src)
    const hadFile=!!fs.lstatSync(dst,{throwIfNoEntry:false})
    if (hadFile) {
      regular(dst)
      if (fs.readFileSync(src).equals(fs.readFileSync(dst))) continue
    }
    if (/\.(c?js)$/.test(name)) run(process.execPath,['--check',src])
    changes.push({src,dst,old:hadFile?path.join(previous,name):null})
  }
  for(const {dst,old} of changes) if (old) copyAtomic(dst,old)
  const done=[]
  try {
    for(const change of changes) {
      copyAtomic(change.src,change.dst)
      done.push(change)
    }
    const info=JSON.parse(run(process.execPath,[path.join(p.home,'manager.cjs'),'list']))
    if (info.root!==p.root || !Array.isArray(info.mods) || !info.mods.every(m=>m.state && m.statusText && m.folderName))
      throw Error('更新后的列表校验失败')
    console.log('已核对管理器文件，更新 '+done.length+' 项。当前会话保持不变。')
    if (done.some(x=>x.old)) console.log('原脚本备份',previous)
  } catch(e) {
    for(const {dst,old} of done.reverse()) {
      if(old) copyAtomic(old,dst)
      else fs.unlinkSync(dst)
    }
    throw e
  }
}
function readConfig() {
  regular(p.config)
  const config=read(p.config)
  if(config?.version!==1 || !config.mods || typeof config.mods!=='object' || Array.isArray(config.mods))
    throw Error('Unrecognized settings.json. Existing settings were not overwritten.')
  return config
}
function checkInstallation() {
  for(const d of [p.base,p.home,p.state,p.root]) regular(d,true)
  for(const name of [...files,'CodexMods.exe','node-path.txt']) regular(path.join(p.home,name))
  const node=fs.readFileSync(path.join(p.home,'node-path.txt'),'utf8').trim()
  if(!path.isAbsolute(node) || path.basename(node).toLowerCase()!=='node.exe' || !fs.existsSync(node))
    throw Error('Node.js could not be found. Run the installer again with Node.js 22 or later.')
  readConfig()
  // Inspect only. Never launch the app or connect to the user's active session.
  const check=JSON.parse(run(process.execPath,[path.join(p.home,'manager.cjs'),'check']))
  if(check.root!==p.root || !Array.isArray(check.mods)) throw Error('Unable to verify the installed manager.')
  console.log('Verified manager. Mods folder:',p.root,'('+check.mods.length+' found)')
}
// Discovery and authorization are separate. A package ID or entry pair is
// enough to prevent another install, never enough to run or replace code.
function usagePlan(config,item) {
  const matches=findUsage(p.root,config,key)
  if (matches.length) console.log('已发现用量插件',matches.map(m=>m.nested||m.dir).join('、'))
  if (!item) return
  const records=Object.keys(config.mods).filter(id=>config.mods[id]?.builtin==='usage')
  const conflict=()=>{throw Error('用量插件存在不同副本或登记不明确。请将多余副本移到 Mods 外再重试，未新增或覆盖插件。')}
  if (!matches.length) {
    // The user may have removed the original files. An explicit reinstall
    // restores a single saved preference, never an obsolete file digest.
    return {records,preference:records.length===1?config.mods[records[0]]:null}
  }
  if (matches.filter(m=>m.registered).length>1) conflict()
  const current=matches.find(m=>m.registered) || matches[0]
  if (current.nested || (!current.registered && config.mods[current.id]?.builtin)) conflict()
  const digest=treeHash(current.dir)
  const oldId=current.registered ? current.id : records.find(id=>config.mods[id].digest===digest)
  if (records.length) {
    if (!oldId || config.mods[oldId].digest!==digest) throw Error('现有用量插件与登记的文件校验值不符。未新增或覆盖插件。')
  } else {
    const dataDir=path.join(p.state,'usage')
    const exact=item.bundled && fs.existsSync(dataDir) &&
      require('./adapters/usage.cjs').isBundledCopy({source:item.source,dest:current.dir,dataDir})
    if (!exact) throw Error('已发现未登记的用量插件，无法确认与内置版本一致。请备份并移至 Mods 外再安装，未新增副本。')
  }
  const copies=matches.filter(m=>m!==current)
  for (const copy of copies) {
    if (copy.nested || config.mods[copy.id] || treeHash(copy.dir)!==digest) conflict()
  }
  return {current,copies,oldId,digest,records}
}
function reuseUsage(plan,config) {
  const {current,copies,oldId,digest,records}=plan
  const {id,dir}=current
  if (key(dir)!==id || treeHash(dir)!==digest) throw Error('用量插件在安装期间有变动，请重试。')
  if (copies.length || id!==oldId || records.length>1) {
    const backup=path.join(p.home,'backup')
    fs.mkdirSync(backup,{recursive:true})
    regular(backup,true)
    const previous=path.join(backup,'usage-copies-'+randomUUID())
    fs.mkdirSync(previous)
    if (fs.existsSync(p.config)) copyAtomic(p.config,path.join(previous,'settings.json'))
    const moved=[]
    try {
      for (const copy of copies) {
        if (key(copy.dir)!==copy.id || treeHash(copy.dir)!==digest) throw Error('用量插件副本已变化，请重试。')
        const target=path.join(previous,path.basename(copy.dir))
        fs.renameSync(copy.dir,target)
        moved.push([target,copy.dir])
      }
      if (id!==oldId || records.length>1) {
        const saved=oldId ? config.mods[oldId] : {...config.mods[id],enabled:false,builtin:'usage',digest}
        for (const stale of records) delete config.mods[stale]
        config.mods[id]=saved
        save(p.config,config)
      }
    } catch (e) {
      for (const [target,from] of moved.reverse()) fs.renameSync(target,from)
      throw e
    }
    console.log('已恢复登记或移出完全相同的副本，备份目录',previous)
  }
  console.log('复用已有用量插件',dir)
}
function upgradeUsage(row,config) {
  if (!row?.ready) throw Error('已有用量插件不可用，请先检查原目录。没有覆盖现有文件。')
  const script=path.join(row.dir,'scripts','injector.mjs')
  regular(script)
  const original=fs.readFileSync(script)
  const updated=require('./adapters/usage.cjs').upgradeWatcher(original)
  if(!updated) return
  const backup=path.join(p.home,'backup')
  fs.mkdirSync(backup,{recursive:true})
  regular(backup,true)
  const previous=path.join(backup,'usage-'+randomUUID())
  copyAtomic(script,path.join(previous,'injector.mjs'))
  copyAtomic(p.config,path.join(previous,'settings.json'))
  const replacement=path.join(previous,'updated.mjs')
  fs.writeFileSync(replacement,updated,{flag:'wx'})
  run(process.execPath,['--check',replacement])
  if(treeHash(row.dir)!==row.digest) throw Error('用量插件已变化，请重新核对。')
  copyAtomic(replacement,script)
  try {
    config.mods[row.id].digest=treeHash(row.dir)
    save(p.config,config)
  } catch(e) {
    copyAtomic(path.join(previous,'injector.mjs'),script)
    throw e
  }
  console.log('已升级用量插件的即时停用支持，保留原开关。备份目录', previous)
}
async function prepare() {
  const current=await windows('Inspect')
  console.log('ChatGPT desktop version:',current.version)
  for(const f of [...files,'windows/Start.cs']) regular(path.join(__dirname,f))
  for(const item of imports) {
    if(!path.isAbsolute(item.source)) throw Error('Provide an absolute source directory for '+item.name)
    regular(item.source,true)
  }
  for(const d of [p.base,p.home,p.state,p.root]) {
    if(!fs.existsSync(d)) fs.mkdirSync(d)
    regular(d,true)
  }
  if(fs.existsSync(p.lock) && alive(read(p.lock).manager))throw Error('Completely exit the managed app before reinstalling.')
  const firstInstall=!fs.existsSync(p.config)
  const config=firstInstall ? {version:1,mods:{}} : readConfig()
  const usage=imports.find(item=>item.kind==='usage')
  const existing=usagePlan(config,usage)
  const csc=path.join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/csc.exe')
  if(!fs.existsSync(csc)) throw Error('The 64-bit .NET Framework compiler (csc.exe) is required.')
  const exe=path.join(p.home,'CodexMods.exe')
  const tmp=path.join(p.home,'build-'+randomUUID()+'.exe')
  try {
    run(csc,['/nologo','/target:winexe','/optimize+','/codepage:65001','/reference:System.Windows.Forms.dll','/out:'+tmp,path.join(__dirname,'windows/Start.cs')])
    for(const name of files) copyAtomic(path.join(__dirname,name),path.join(p.home,name))
    fs.renameSync(tmp,exe)
  } finally {fs.rmSync(tmp,{force:true})}
  const nodePath=path.join(p.home,'node-path.txt')
  if(fs.existsSync(nodePath)) regular(nodePath)
  fs.writeFileSync(nodePath,process.execPath)
  if(firstInstall) save(p.config,config)
  for (const item of imports) {
    const prepareMod=item.kind==='closure'?require('./adapters/closure.cjs').prepareClosure:require('./adapters/usage.cjs').prepareUsage
    // Do not re-enable a disabled mod, or recreate it at its former name after a rename.
    if (item.kind==='usage') {
      if (existing.current) reuseUsage(existing,config)
      else for (const stale of existing.records) delete config.mods[stale]
    }
    const already=Object.keys(config.mods).find(k=>config.mods[k].builtin===item.kind)
    if(already) {
      const row=scan(p.root,config).find(r=>r.id===already)
      if(item.kind==='usage' && item.bundled) upgradeUsage(row,config)
      if(item.kind==='closure' && row?.ready && !fs.existsSync(path.join(row.dir,'theme'))) {
        await prepareMod({source:item.source,dest:row.dir})
        config.mods[already].digest=treeHash(row.dir)
        save(p.config,config)
      }
      continue
    }
    let dest=path.join(p.root,item.name)
    if (item.kind==='usage') {
      // An unrelated plugin can legitimately occupy the default name.
      for (let n=2;fs.lstatSync(dest,{throwIfNoEntry:false});n++) dest=path.join(p.root,item.name+' ('+n+')')
    }
    if(fs.existsSync(dest)) throw Error('Refusing to overwrite an existing directory: '+dest)
    const staging=path.join(p.root,'.prepare-'+randomUUID())
    let dataDir
    if (item.bundled) {
      dataDir=path.join(p.state,'usage')
      if(!fs.existsSync(dataDir)) fs.mkdirSync(dataDir)
      regular(dataDir,true)
    }
    await prepareMod({source:item.source,dest:staging,dataDir})
    const stamp=treeHash(staging)
    if (item.kind==='usage' && findUsage(p.root,config,key).length)
      throw Error('安装期间检测到已有用量插件，请重新检查。')
    fs.renameSync(staging,dest)
    const id=key(dest)
    const previous=item.kind==='usage' ? existing.preference : null
    config.mods[id]={...previous,builtin:item.kind,enabled:previous?.enabled??true,digest:stamp}
    try {save(p.config,config)}
    catch(e) {fs.renameSync(dest,staging);throw e}
    console.log('Registered:',dest)
  }
  const rows=imports.length ? scan(p.root,readConfig()) : []
  for(const m of imports) {
    const item=rows.find(r=>r.kind===m.kind)
    if(!item?.ready)throw Error(item?.error||('Missing requested integration: '+m.name))
  }
}
async function install() {
  if(process.platform!=='win32' || Number(process.versions.node.split('.')[0])<22)throw Error('Windows and Node.js 22 or later are required.')
  let mode=process.argv[2]||'--install'
  if(mode==='--interactive' || mode==='--with-usage') {
    const choice=mode==='--with-usage'?'usage':chooseUsage()
    if(choice==='cancel') {process.exitCode=2;return}
    // An unchecked box always wins over environment variables inherited by
    // Explorer. Direct CLI users can still request a portable installation.
    if(mode==='--interactive') {
      const index=imports.findIndex(item=>item.kind==='usage')
      if(index>=0) imports.splice(index,1)
    }
    if(choice==='usage' && !imports.some(item=>item.kind==='usage')) {
      imports.push({kind:'usage',name:'Codex 详细用量',bundled:true,source:path.join(__dirname,'vendor','usage-3.3.8')})
    }
    mode='--install'
  }
  if(mode==='--update') return updateScripts()
  if(!['--plan','--install','--stage','--restore','--link'].includes(mode))throw Error('Unknown installer option.')
  if(mode==='--restore')return shortcuts('Restore')
  const plan=shortcuts('Plan')
  if(mode==='--plan')return
  if(mode!=='--stage' && plan.some(x=>!['Install','Managed'].includes(x.status))) throw Error('A conflicting shortcut already exists. No changes were made.')
  if(mode!=='--link')await prepare()
  checkInstallation()
  if(mode==='--stage')return
  shortcuts('Install')
  if(!shortcuts('Plan').every(item=>item.status==='Managed')) throw Error('Shortcut verification failed.')
  console.log('Installation complete. Fully exit ChatGPT, then use the Codex（带插件） shortcut.')
}
install().catch(err=>{console.error(err.stderr||err.message);process.exitCode=1})
