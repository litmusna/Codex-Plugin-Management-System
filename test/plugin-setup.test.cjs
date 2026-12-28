'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {spawnSync} = require('node:child_process')
const catalog = require('../lib/catalog.cjs')
const helper = require.resolve('../skills/codex-plugin-setup/scripts/plugin.cjs')
const {inspect,plan,publish} = require(helper)

function fixture(t) {
  const temp = fs.realpathSync.native(os.tmpdir())
  const base = fs.mkdtempSync(path.join(temp,'codex-plugin-setup-'))
  t.after(()=>{
    assert.equal(fs.realpathSync.native(base),base)
    assert.equal(path.dirname(base),temp)
    assert.match(path.basename(base),/^codex-plugin-setup-[a-zA-Z0-9]+$/)
    fs.rmSync(base,{recursive:true,maxRetries:5})
  })
  const root = path.join(base,'Codex/Mods')
  const home = path.join(base,'Codex/ModManager')
  const config = path.join(home,'state/settings.json')
  fs.mkdirSync(root,{recursive:true})
  catalog.save(config,{version:1,mods:{}})
  function write(name,data) {
    const file = path.join(base,name)
    fs.mkdirSync(path.dirname(file),{recursive:true})
    fs.writeFileSync(file,typeof data==='string'?data:JSON.stringify(data))
    return file
  }
  return {base,root,home,config,write,catalog:()=>catalog,list:catalog.catalog(root,config).list}
}

test('Skill 探测优先识别宿主，保留构建线索且不回显命令',t=>{
  const {base,write} = fixture(t)
  write('native/.codex-plugin/plugin.json',{})
  write('native/.mcp.json',{mcpServers:{tool:{command:'private-command'},web:{type:'http'}}})
  write('native/Tool.exe','inert')
  const source = write('src/package.json',{scripts:{build:'private-command'}})
  const native = inspect(path.join(base,'native'))
  const build = inspect(path.dirname(source))
  assert.equal(native.route,'native-plugin')
  assert.ok(native.evidence.includes('mcp-stdio') && native.evidence.includes('mcp-remote'))
  assert.equal(build.probeRoute,'build')
  assert.equal(build.route,'source-review')
  assert.ok(build.evidence.includes('build-script'))
  assert.doesNotMatch(JSON.stringify([native,build]),/private-command/)
})

test('Skill 校验整个暂存目录，发布后保持禁用，拦截改名的重复入口',t=>{
  const h = fixture(t)
  const source = path.join(h.base,'stage/计时 工具')
  h.write('stage/计时 工具/bin/Timer.exe','inert')
  const dll = h.write('stage/计时 工具/bin/support.dll','v1')
  h.write('stage/计时 工具/mod.json',{entry:'bin/Timer.exe',args:['--compact']})
  const preview = plan(h,source)
  assert.equal(preview.canPublish,true)
  assert.deepEqual(fs.readdirSync(h.root),[])
  fs.writeFileSync(dll,'v2')
  assert.throws(()=>publish(h,source,preview.review),/重新生成计划/)
  assert.deepEqual(fs.readdirSync(h.root),[])
  const result = publish(h,source,plan(h,source).review)
  assert.equal(result.mod.entry,'bin/Timer.exe')
  assert.equal(result.mod.state,'disabled')
  assert.equal(result.mod.enabled,false)
  assert.equal(fs.readFileSync(path.join(result.destination,'bin/support.dll'),'utf8'),'v2')
  const copy = h.write('copy/Renamed/Another.exe','inert')
  const duplicate = plan(h,path.dirname(copy))
  assert.equal(duplicate.canPublish,false)
  assert.ok(duplicate.conflicts.some(c=>c.id===result.mod.id && c.reasons.includes('same-binary')))
})

test('Skill configure 预览、备份与复扫失败回滚均保留原有配置', {skip:process.platform!=='win32'},t=>{
  const h = fixture(t)
  const original = {entry:'Timer.exe',vendor:{version:1}}
  h.write('Codex/Mods/Timer/Timer.exe','inert')
  const file = h.write('Codex/Mods/Timer/mod.json',original)
  const settings = fs.readFileSync(h.config)
  const [{id}] = h.list().mods
  fs.mkdirSync(path.join(h.home,'lib'))
  for (const name of ['catalog','status','runtime','control','usage-identity']) {
    fs.copyFileSync(path.join(__dirname,'../lib',name+'.cjs'),path.join(h.home,'lib',name+'.cjs'))
  }
  // This stand-in accepts only list and simulates a failed rescan after a write.
  h.write('Codex/ModManager/manager.cjs',`
    if (process.argv[2]!=='list') process.exit(1)
    const root = require('node:path').resolve('../Mods')
    const info = require('./lib/catalog.cjs').catalog(root,'state/settings.json').list()
    if (info.mods[0].description==='fail-rescan') process.exit(1)
    console.log(JSON.stringify(info))
  `)
  const env = {SystemRoot:process.env.SystemRoot,LOCALAPPDATA:h.base,APPDATA:h.base,
    USERPROFILE:h.base,CODEX_HOME:path.join(h.base,'.codex'),TEMP:h.base,TMP:h.base}
  function run(args,error) {
    const result = spawnSync(process.execPath,[helper,'configure','--id',id,...args],
      {cwd:h.base,env,encoding:'utf8',windowsHide:true,timeout:20000})
    assert.ifError(result.error)
    assert.equal(result.status,error?1:0,result.stderr)
    if (error) return assert.match(result.stderr,error)
    return JSON.parse(result.stdout)
  }
  const args = ['--title','第一组']
  const request = ['--args-json',JSON.stringify(args)]
  const preview = run(request)
  assert.equal(preview.applied,false)
  assert.deepEqual(preview.changes,['args'])
  assert.doesNotMatch(JSON.stringify(preview),/第一组/)
  assert.equal(fs.readFileSync(file,'utf8'),JSON.stringify(original))
  const applied = run([...request,'--review',preview.review,'--apply'])
  assert.equal(applied.mod.id,id)
  assert.equal(fs.readFileSync(applied.backup,'utf8'),JSON.stringify(original))
  const saved = fs.readFileSync(file)
  assert.deepEqual(JSON.parse(saved),{...original,args})
  run(['--description','fail-rescan','--apply'],/已还原原配置/)
  assert.deepEqual(fs.readFileSync(file),saved)
  assert.deepEqual(fs.readFileSync(h.config),settings)
})
