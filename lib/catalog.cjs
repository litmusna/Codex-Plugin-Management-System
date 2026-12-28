'use strict'
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const {describe} = require('./status.cjs')
const {usageFiles} = require('./usage-identity.cjs')

function read(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
}
function save(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.' + crypto.randomUUID() + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' })
  try { fs.renameSync(tmp, file) } finally { fs.rmSync(tmp, { force: true }) }
}
function regular(file, isDir = false) {
  const s = fs.lstatSync(file, { bigint: true })
  if (s.isSymbolicLink() || !(isDir ? s.isDirectory() : s.isFile())) throw Error('不接受链接或非常规文件')
  return s
}
function key(file) {
  const stat = fs.lstatSync(file, { bigint: true })
  if (!stat.ino) throw Error('当前磁盘未提供稳定的文件编号')
  // A rename on the same NTFS volume keeps the file reference and creation time.
  return [stat.dev, stat.ino, stat.birthtimeNs].map(n => n.toString(36)).join('-')
}
function hashFile(file, hash) {
  const fd = fs.openSync(file, 'r')
  try {
    const b = Buffer.allocUnsafe(128 * 1024)
    let n
    while ((n = fs.readSync(fd, b, 0, b.length, null))) hash.update(b.subarray(0, n))
  } finally { fs.closeSync(fd) }
}
function treeHash(dir) {
  const h = crypto.createHash('sha256')
  function visit(root) {
    for (const f of fs.readdirSync(root, { withFileTypes: true }).sort((a,b) => a.name.localeCompare(b.name,'en'))) {
      const file = path.join(root, f.name)
      if (f.isDirectory()) { regular(file, true); visit(file) }
      else {
        const size = regular(file).size
        h.update(JSON.stringify([path.relative(dir, file), String(size)]))
        hashFile(file, h)
      }
    }
  }
  visit(dir)
  return h.digest('hex')
}
function external(root, item) {
  const loose = item.isFile()
  const dir = loose ? root : path.join(root, item.name)
  const manifestPath = path.join(dir, 'mod.json')
  let m = {}
  if (!loose && fs.existsSync(manifestPath)) {
    if (regular(manifestPath).size > 65536n) throw Error('mod.json 超过 64 KB')
    m = read(manifestPath)
    if (!m || typeof m !== 'object' || Array.isArray(m)) throw Error('mod.json 格式错误')
  }
  let entry = loose ? item.name : m.entry
  if (entry === undefined) {
    const files = fs.readdirSync(dir, { withFileTypes: true }).filter(x => x.isFile() && /\.(exe|jar)$/i.test(x.name))
    if (!files.length) throw Error('未找到 EXE 或 JAR，请在 mod.json 指定入口')
    if (files.length !== 1) throw Error('存在多个程序，请在 mod.json 指定 entry')
    entry = files[0].name
  }
  if (typeof entry !== 'string' || !/\.(exe|jar)$/i.test(entry) || entry.length > 1024) throw Error('入口仅支持 EXE 和 JAR')
  const parts = entry.split(/[\\/]/)
  if (parts.some(p => !p || /[<>:"|?*\x00-\x1f]|[. ]$/.test(p))) throw Error('入口必须是模组目录内的相对路径')
  let file = dir
  for (const [i, part] of parts.entries()) {
    file = path.join(file, part)
    regular(file, i < parts.length - 1)
  }
  // Resolve both before comparing. Windows TEMP can use an 8.3 alias for a profile name.
  const rel = path.relative(fs.realpathSync.native(dir), fs.realpathSync.native(file))
  if (path.isAbsolute(rel) || rel.split(path.sep)[0] === '..') throw Error('入口超出模组目录')
  const args = m.args === undefined ? [] : m.args
  if (!Array.isArray(args) || args.length > 64 || args.some(a => typeof a !== 'string' || /[\0\r\n]/.test(a) || a.length > 2048)) throw Error('args 应当是字符串数组')
  const kind = path.extname(file).slice(1).toLowerCase()
  const h = crypto.createHash('sha256').update(JSON.stringify([kind, loose ? '' : entry, args]))
  hashFile(file, h)
  const description = typeof m.description === 'string' ? m.description.slice(0,150) : ''
  return { dir, file, entry, args, kind, digest: h.digest('hex'), description }
}
function displayName(input) {
  if (input === '') return null
  if (typeof input !== 'string' || !input.trim() || !input.isWellFormed() ||
      /[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(input) || Array.from(input.trim()).length > 64)
    throw Error('显示名须为 1 到 64 个字符，不能包含换行或控制字符')
  return input.trim()
}
function scanError(err) {
  if (err instanceof SyntaxError) return 'mod.json 格式错误'
  if (err.code === 'ENOENT') return '找不到入口文件或目录'
  if (err.code === 'EACCES' || err.code === 'EPERM') return '没有权限读取文件'
  return err.code ? '无法读取插件文件' : String(err.message).slice(0,190)
}
// A bundled helper executable does not make a skill or another host's
// extension a standalone mod. Allow an explicit mod.json to select an EXE.
function otherFormat(dir) {
  if (usageFiles(dir)) return {kind:'usage',entry:'scripts/injector.mjs',error:'发现未登记的用量插件，请用安装包核对已有副本'}
  if (fs.existsSync(path.join(dir,'mod.json'))) return
  for (const [entry,kind,error] of [
    ['.codex-plugin','codex','请从 Codex 插件市场安装这个包'],
    ['SKILL.md','skill','请将技能文件夹安装到 Codex 的 skills 目录'],
    ['.mcp.json','mcp','请在目标客户端配置 MCP 服务'],
    ['codlet.json','extension','此扩展需要 Codlet 或对应的适配器'],
    ['codexpp.json','extension','此扩展需要 Codex++ 或对应的适配器']
  ]) {
    if (fs.existsSync(path.join(dir,entry))) return {kind,entry,error}
  }
}
function scan(root, state) {
  if (!state?.mods || typeof state.mods !== 'object' || Array.isArray(state.mods))
    throw Error('插件管理配置格式有误，请检查 settings.json')
  regular(root, true)
  const rows = []
  const ids = new Set()
  for (const item of fs.readdirSync(root, { withFileTypes: true })) {
    if (item.name.startsWith('.') || (!item.isDirectory() && !item.isSymbolicLink() && !/\.(exe|jar)$/i.test(item.name))) continue
    const dir = path.join(root, item.name)
    const folderName = item.isFile() ? path.parse(item.name).name : item.name
    const row = { name:folderName, folderName, customName:null, dir, kind: 'unknown', ready: false, enabled: false, description: '', error: '' }
    try {
      row.id = key(dir)
      const prev = state.mods[row.id]
      row.isNew = !prev?.digest
      if (prev?.customName) {
        try { row.customName = displayName(prev.customName) } catch {}
        row.name = row.customName || folderName
      }
      regular(dir, item.isDirectory())
      if (prev?.builtin === 'usage' || prev?.builtin === 'closure') {
        row.kind = prev.builtin
        row.entry = row.kind === 'usage' ? 'scripts/injector.mjs' : 'closure.exe'
        if (row.kind === 'usage' && treeHash(dir) !== prev.digest) throw Error('插件文件已变动，请重新核对安装')
        regular(path.join(dir, row.entry))
        row.digest = prev.digest
      } else {
        const format=item.isDirectory() && otherFormat(dir)
        if (format) {
          Object.assign(row,format)
          throw Error(format.error)
        }
        Object.assign(row, external(root, item))
      }
      row.enabled = !!prev?.enabled && prev.digest === row.digest
      if (prev?.enabled && prev.digest !== row.digest) row.error = '入口或参数已更改，重新启用前请确认'
      row.ready = true
    } catch (e) {
      row.id ||= 'invalid-' + crypto.hash('sha256', item.name).slice(0,16)
      row.error = scanError(e)
    }
    if (ids.has(row.id)) {
      const dup = rows.find(r => r.id === row.id)
      dup.ready = dup.enabled = false
      dup.error = '多个目录项共享同一文件，请只保留一份'
      continue
    }
    ids.add(row.id)
    rows.push(row)
  }
  const registered=rows.filter(row=>row.kind==='usage' && row.ready)
  if (registered.length>1) {
    for (const row of registered) {
      row.ready=row.enabled=false
      row.error='存在多份已登记的用量插件，请只保留一份再重新扫描'
    }
  }
  return rows.sort((a,b) => a.name.localeCompare(b.name,'zh-Hans-CN'))
}
function catalog(root, config, confirm) {
  const live = new Map()
  const snapshot = () => scan(root, read(config))
  function list(since,session=live) {
    // While settings are open, detect later exits and edits from other windows
    // without reading every EXE/JAR again on an unchanged polling interval.
    const stat=fs.statSync(config,{bigint:true})
    const stamp=crypto.hash('sha256',[stat.ino,stat.mtimeNs,JSON.stringify([...session])].join('|'))
    if (stamp===since) return null
    const mods=snapshot().map(row => ({
      id:row.id,name:row.name,folderName:row.folderName,customName:row.customName,kind:row.kind,
      description:row.description,ready:row.ready,enabled:row.enabled,isNew:row.isNew,entry:row.entry,
      ...describe(row,session.get(row.id))
    }))
    // The files may disappear while an owned process is still running.
    // Keep a stop-only row until its handle closes.
    const ids=new Set(mods.map(row=>row.id))
    for (const [id,actual] of session) {
      if (ids.has(id) || !['running','loading','stopping'].includes(actual.state)) continue
      const name=actual.name || '已移出的插件'
      mods.push({id,name,folderName:name,kind:actual.kind||'unknown',detached:true,ready:false,
        enabled:false,description:'',...describe({ready:false},actual)})
    }
    return {root,stamp,mods}
  }
  // Both interfaces write the same config. Only lock the read/merge/commit
  // step, never a confirmation prompt. Do not trust a cached directory list.
  function commit(id,change,allowDetached=false) {
    const guard=config+'.writing'
    try { fs.writeFileSync(guard,String(process.pid),{flag:'wx'}) }
    catch(e) {
      if (e.code !== 'EEXIST') throw e
      const pid=Number(fs.readFileSync(guard,'utf8'))
      if (Number.isSafeInteger(pid) && pid > 0) {
        try { process.kill(pid,0) } catch(err) {
          if (err.code === 'ESRCH') {
            fs.unlinkSync(guard)
            return commit(id,change,allowDetached)
          }
        }
      }
      throw Error('另一个窗口正在保存，请稍后重试')
    }
    try {
      const state=read(config)
      const current=scan(root,state).find(x=>x.id===id)
      if ((!current && !(allowDetached && live.has(id) && state.mods[id])) || id.startsWith('invalid-'))
        throw Error('目录已变化，请重新扫描')
      const next={...state.mods[id]}
      change(next,current)
      if (Object.keys(next).length) state.mods[id]=next
      else delete state.mods[id]
      save(config,state)
    } finally { fs.unlinkSync(guard) }
    return list()
  }
  let busy = false
  function rename(id,input) {
    if (busy) throw Error('请等待上一次更改保存完成')
    const name=displayName(input)
    return commit(id, next=>{
      if (name === null) delete next.customName
      else next.customName=name
    })
  }
  async function toggle(id,enabled) {
    if (busy) throw Error('请等待上一次更改保存完成')
    if (typeof enabled !== 'boolean' || typeof id !== 'string') throw Error('无效的开关状态')
    busy = true
    try {
      const row = snapshot().find(x => x.id === id)
      // Never grant trust to a replacement file just to stop the old copy.
      if (!enabled) return commit(id,next=>{next.enabled=false},true)
      if (!row?.ready) throw Error('模组已移动或无法加载，请刷新')
      if (enabled && !row.enabled && ['exe','jar'].includes(row.kind) && !await confirm(row)) return list()
      return commit(id,(next,again)=>{
        if (!again.ready || again.digest !== row.digest || again.file !== row.file) throw Error('文件发生变化，请重新确认')
        Object.assign(next,{enabled,digest:row.digest})
      })
    } finally { busy = false }
  }
  return {list,toggle,rename,snapshot,live}
}
module.exports = { catalog, scan, key, read, save, regular, treeHash }
