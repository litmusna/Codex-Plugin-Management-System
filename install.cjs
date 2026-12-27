'use strict'
// Windows per-user installer. No elevation, WindowsApps writes or login tasks.
const path=require('node:path')
const fs=require('node:fs')
const {execFileSync}=require('node:child_process')
const {randomUUID,hash}=require('node:crypto')
const {save,read,scan,key,treeHash,regular}=require('./lib/catalog.cjs')
const {paths,windows,alive}=require('./lib/host.cjs')
const p=paths()
const ps=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe')
const run=(file,args)=>execFileSync(file,args,{encoding:'utf8',windowsHide:true,timeout:120000})
const files=['lib/status.cjs','lib/catalog.cjs','lib/bridge.cjs','lib/host.cjs','adapters/usage.cjs','adapters/closure.cjs',
  'manager.cjs','windows/desktop.ps1','windows/shortcuts.ps1','ui/settings.js','windows/Panel.ps1','restore.cmd']
// Optional integrations are never bundled or discovered on the user's drives.
const imports=[
  {kind:'closure',name:'可露希尔',source:process.env.CLOSURE_SOURCE},
  {kind:'usage',name:'Codex 详细用量',source:process.env.USAGE_SOURCE}
].filter(item=>item.source)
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
  if (read(p.config).version!==1) throw Error('无法识别安装配置')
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
    const already=Object.keys(config.mods).find(k=>config.mods[k].builtin===item.kind)
    if(already) {
      const row=scan(p.root,config).find(r=>r.id===already)
      if(item.kind==='closure' && row?.ready && !fs.existsSync(path.join(row.dir,'theme'))) {
        await prepareMod({source:item.source,dest:row.dir})
        config.mods[already].digest=treeHash(row.dir)
        save(p.config,config)
      }
      continue
    }
    const dest=path.join(p.root,item.name)
    if(fs.existsSync(dest)) throw Error('Refusing to overwrite an existing directory: '+dest)
    const staging=path.join(p.root,'.prepare-'+randomUUID())
    await prepareMod({source:item.source,dest:staging})
    const stamp=treeHash(staging)
    fs.renameSync(staging,dest)
    const id=key(dest)
    config.mods[id]={builtin:item.kind,enabled:true,digest:stamp}
    save(p.config,config)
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
  const mode=process.argv[2]||'--install'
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
