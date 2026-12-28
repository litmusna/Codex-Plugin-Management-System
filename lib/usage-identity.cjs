'use strict'
const fs=require('node:fs')
const path=require('node:path')

// This identity survives a rename, a copy to another disk and display aliases.
// It is a discovery hint only. It never authorizes a file to run.
const usageId='github.com/JiaYang-BUAA/Codex-Desktop-Usage-Monitor-Windows'
const slug=usageId.toLowerCase().split('/').pop()

function metadata(dir,file) {
  const target=path.join(dir,file)
  const stat=fs.lstatSync(target,{throwIfNoEntry:false})
  if (!stat?.isFile() || stat.size>65536) return
  try {return JSON.parse(fs.readFileSync(target,'utf8').replace(/^\uFEFF/,''))}
  catch(e) {if (!(e instanceof SyntaxError)) throw e}
}
function identifiesUsage(value) {
  if (typeof value!=='string') return false
  const id=value.trim().toLowerCase().replace(/^(?:git\+)?https?:\/\//,'').replace(/\/$/,'').replace(/\.git$/,'')
  return [usageId.toLowerCase(),usageId.toLowerCase().replace('github.com/',''),slug,'codex-usage-monitor'].includes(id)
}
function usageFiles(dir) {
  for (const name of ['managed.json','mod.json','package.json']) {
    const m=metadata(dir,name)
    if (m && [m.pluginId,m.id,m.source,m.repository?.url,m.repository,name==='package.json' && m.name].some(identifiesUsage)) return true
  }
  // Old managed copies, upstream releases and portable installs have no ID.
  // Look for the monitor's actual entry and client or panel, not a display name.
  const scripts=path.join(dir,'scripts')
  const stat=file=>fs.lstatSync(file,{throwIfNoEntry:false})
  if (!stat(scripts)?.isDirectory() || !stat(path.join(scripts,'injector.mjs'))?.isFile()) return false
  if (stat(path.join(scripts,'usage-client.mjs'))?.isFile()) return true
  const assets=path.join(dir,'assets')
  return !!(stat(assets)?.isDirectory() && stat(path.join(assets,'usage-inject.js'))?.isFile())
}

// Installation only. A portable release may wrap the actual files in a
// version directory. Do not follow junctions or descend into arbitrary trees.
function findUsage(root,config,key) {
  const matches=[]
  for (const item of fs.readdirSync(root,{withFileTypes:true})) {
    if (!item.isDirectory() || item.name.startsWith('.')) continue
    const dir=path.join(root,item.name)
    const id=key(dir)
    const registered=config.mods[id]?.builtin==='usage'
    if (registered || usageFiles(dir)) {
      matches.push({id,dir,registered})
      continue
    }
    for (const sub of fs.readdirSync(dir,{withFileTypes:true})) {
      if (!sub.isDirectory() || sub.name.startsWith('.')) continue
      const nested=path.join(dir,sub.name)
      if (usageFiles(nested)) {
        matches.push({id,dir,registered:false,nested})
        break
      }
    }
  }
  return matches
}
module.exports={usageId,usageFiles,findUsage}
