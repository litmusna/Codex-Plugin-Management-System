'use strict'
const fs=require('node:fs')
const {run,windows,paths,makeCatalog,status,panel,record,desktopHistory,requestToggle}=require('./lib/host.cjs')
const {read,scan}=require('./lib/catalog.cjs')
async function main() {
  if(process.platform!=='win32' || Number(process.versions.node.split('.')[0])<22) throw Error('需要 Windows 和 Node.js 22 以上版本')
  const p=paths()
  const [cmd,id,choice]=process.argv.slice(2)
  if(cmd==='panel' && process.argv.length===3) return panel(p)
  if(cmd==='list' || cmd==='toggle' || cmd==='rename') {
    const cat=makeCatalog(p)
    if(cmd==='toggle') {
      if(process.argv.length!==5 || !/^[a-z0-9-]+$/i.test(id) || !['on','off'].includes(choice))throw Error('开关参数错误')
      await requestToggle(p,cat,id,choice==='on')
    }
    if(cmd==='rename') {
      if(process.argv.length!==5 || !/^[a-z0-9-]+$/i.test(id) || !choice.startsWith('b64:') || choice.length>512)
        throw Error('重命名参数错误')
      const bytes=Buffer.from(choice.slice(4),'base64')
      if(bytes.toString('base64')!==choice.slice(4))throw Error('显示名编码错误')
      cat.rename(id,new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes))
    }
    process.stdout.write(JSON.stringify(status(p,cat))+'\n')
    return
  }
  if(process.argv[2]==='check') {
    const desktop=await windows('Inspect')
    const mods=fs.existsSync(p.config)?scan(p.root,read(p.config)).map(({name,kind,enabled,ready,error})=>({name,kind,enabled,ready,error})):[]
    console.log(JSON.stringify({desktop,history:desktopHistory(p),root:p.root,mods},null,2))
    return
  }
  if(process.argv.length!==2)throw Error('用法：node manager.cjs [check|panel|list|toggle ID on/off|rename ID b64:UTF8_BASE64]')
  await run(p)
}
main().catch(e=>{
  if (process.env.LOCALAPPDATA && (process.argv.length===2||process.argv[2]==='panel')) {
    record(paths())('管理器异常退出。'+e.message)
  }
  console.error(e.message)
  process.exitCode=1
})
