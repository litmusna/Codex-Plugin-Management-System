'use strict'
// Build local, inert fixtures that only record receipt of the command arguments.
// No installed plugin, real Mods folder, or desktop profile is used.
const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const assert=require('node:assert/strict')
const {execFileSync}=require('node:child_process')
const {setTimeout:sleep}=require('node:timers/promises')
const {paths,external,startAll}=require('../lib/host.cjs')
const {catalog,save}=require('../lib/catalog.cjs')
async function main() {
  const p=paths(fs.mkdtempSync(path.join(os.tmpdir(),'Codex Mod check-')))
  const exe=path.join(p.root,'测试程序'),jar=path.join(p.root,'测试 Java')
  const run=(cmd,args,cwd)=>execFileSync(cmd,args,{cwd,windowsHide:true,timeout:20000})
  try {
    for (const d of [exe,jar]) {
      fs.mkdirSync(d,{recursive:true})
      save(path.join(d,'mod.json'),{args:['value for test','中文参数']})
    }
    fs.writeFileSync(path.join(exe,'Stamp.cs'),'using System.IO;class Stamp {public static void Main(string[] args){File.WriteAllText("stamp.txt",string.Join("|",args));}}')
    run(path.join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),
      ['/target:winexe','/out:Example.exe','Stamp.cs'],exe)
    fs.writeFileSync(path.join(jar,'Stamp.java'),'import java.nio.file.*; public class Stamp { public static void main(String[] args) throws Exception { Files.write(Paths.get("stamp.txt"),String.join("|",args).getBytes("UTF-8"));}}')
    run('javac.exe',['-Xlint:-options','-source','8','-target','8','Stamp.java'],jar)
    run('jar.exe',['cfe','example.jar','Stamp','Stamp.class'],jar)
    save(p.config,{version:1,mods:{}})
    const cat=catalog(p.root,p.config,async()=>true)
    for (const row of cat.snapshot()) {assert.equal(row.enabled,false);await cat.toggle(row.id,true)}
    const options={live:cat.live,adapters:{exe:external,jar:external},session:{},log:console.log,
      recheck:r=>cat.snapshot().find(m=>m.id===r.id),signal:new AbortController().signal}
    const stop=await startAll({...options,snapshot:cat.snapshot()})
    // Java creates the stamp before writing its bytes, and Windows keeps the
    // working directory locked while the process is still shutting down.
    for(let n=0;n<100 && [...cat.live.values()].some(v=>v.running);n++) await sleep(100)
    assert.equal(cat.live.size,2)
    for (const v of cat.live.values()) {
      assert.equal(v.state,'exited')
      assert.equal(v.exitCode,0)
    }
    for (const dir of [exe,jar]) {
      const stamp=path.join(dir,'stamp.txt')
      assert.equal(fs.readFileSync(stamp,'utf8').replace(/^\uFEFF/,''),'value for test|中文参数')
    }
    for (const row of cat.snapshot()) await cat.toggle(row.id,false)
    await stop()
    for (const dir of [exe,jar]) fs.unlinkSync(path.join(dir,'stamp.txt'))
    const end=await startAll({...options,snapshot:cat.snapshot()})
    await sleep(500)
    await end()
    for (const dir of [exe,jar]) assert.ok(!fs.existsSync(path.join(dir,'stamp.txt')))
    console.log('PASS  EXE and JAR launched in the correct folders; disabled state applied on next run')
  } finally {
    const target=fs.realpathSync(p.base)
    assert.equal(path.dirname(target),fs.realpathSync(os.tmpdir()))
    assert.match(path.basename(target),/^Codex Mod check-[a-zA-Z0-9]+$/)
    fs.rmSync(target,{recursive:true,force:true,maxRetries:6,retryDelay:150})
  }
}
main().catch(e=>{console.error(e);process.exitCode=1})
