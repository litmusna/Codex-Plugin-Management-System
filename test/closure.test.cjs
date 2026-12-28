'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const path = require('node:path')
const { hash } = require('node:crypto')
const { createAdapter } = require('../adapters/closure.cjs')

// All "programs" are text fixtures. No subprocess or network call is used.
function fixture(t, { busy = false, owner = 73, ready = true, url, wait = async () => {}, onLaunch, onRequest } = {}) {
  const root = fs.mkdtempSync(path.join(__dirname, 'closure-test-'))
  const old = process.env.LOCALAPPDATA
  process.env.LOCALAPPDATA = path.join(root, '测试用户', 'Local')
  t.after(() => {
    if (old === undefined) delete process.env.LOCALAPPDATA
    else process.env.LOCALAPPDATA = old
    fs.rmSync(root, { force: true, recursive: true })
  })
  function write(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
  }
  const source = path.join(root, '原程序')
  const dest = path.join(root, 'Mods', '可露希尔')
  const profile = path.join(root, 'Codex Profile')
  const app = process.env.LOCALAPPDATA
  const helper = path.join(app, 'ClosureCompanionTauri', 'themes', 'codex')
  const config = path.join(app, 'ClosureCodexTheme', 'config.json')
  const runtime = path.join(dest, 'runtime')
  const petPrefs = where => path.join(where, 'ClosureCompanionTauri', 'profile.json')
  const session = where => path.join(where, 'ClosureCodexTheme', 'session.json')
  const asJSON = file => JSON.parse(fs.readFileSync(file, 'utf8'))
  fs.mkdirSync(profile)
  write(config, { profile })
  write(petPrefs(app), { settings: { showOutsideCodex: false, codexLinked: false } })
  write(session(app), { running: false, note: 'keep' })
  write(path.join(source, 'closure.exe'), 'dummy')
  write(path.join(source, 'THIRD-PARTY-NOTICES.md'), 'notices')
  write(path.join(source, 'not-wanted.txt'), 'do not copy')
  const files = {
    'official-runtime.cjs': [
      "exports.findPackage = async () => ({ executable: 'Store-App' })",
      'exports.powershellJson = async () => ' + busy,
      'exports.verifyOwner = async (port,exe,profile) => {',
      "if (port !== 3377 || exe !== 'Store-App' || profile !== " + JSON.stringify(profile) + ") throw Error('incorrect identity')",
      "return [{pid:" + owner + ", address:'127.0.0.1'}]}",
      "exports.terminateOwners = () => { throw Error('should not be called') }"
    ].join('\n'),
    'attach.cjs': '', 'cdp.cjs': '', 'renderer-payload.cjs': '',
    'decoration.css': '', 'decoration.mjs': '', 'palette.cjs': '', 'palette/closure-dark.txt': ''
  }
  for (const [name, data] of Object.entries(files)) write(path.join(helper, name), data)
  const digest = data => hash('sha256', data)
  const expected = { exe: digest('dummy'), helper: digest(Object.values(files).map(digest).join('')) }
  const children = []
  const request = async (address, options) => {
    assert.equal(address, 'http://127.0.0.1:3377/json/version')
    assert.equal(options.redirect, 'error')
    onRequest?.(options.signal)
    return { ok: true, json: () => ({ webSocketDebuggerUrl: url || 'ws://127.0.0.1:3377/devtools/browser/fixture' }) }
  }
  function launch(exe, args, options) {
    const child = Object.assign(new EventEmitter(), {
      pid: 101 + children.length, exe, args, options, killed: false,
      kill() { this.killed = true }
    })
    children.push(child)
    onLaunch?.(child, children.length)
    if (ready && args.includes('--state')) write(args[args.indexOf('--state') + 1], {
      injectorPid: child.pid, running: true, port: 3377, targets: [{ installed: true, shellReady: true }]
    })
    queueMicrotask(() => child.emit('spawn'))
    return child
  }
  const adapter = createAdapter({ expected, request, launch, wait })
  const prepare = () => adapter.prepareClosure({ source, dest })
  const messages = []
  const start = signal => adapter.startClosure({ dir: dest, pid: 73, port: 3377, signal, log: msg => messages.push(msg) })
  return { ...adapter, prepare, start, config, helper, source, dest, app, profile, runtime, children, messages,
    write, asJSON, petPrefs, session }
}

test('只复制程序、声明和主题，重复准备不覆盖，助手变更时拒绝启动', async t => {
  const f = fixture(t)
  assert.equal(f.prepare().profile, f.profile)
  assert.equal(f.prepare().dir, f.dest)
  assert.deepEqual(fs.readdirSync(f.dest).sort(), ['THIRD-PARTY-NOTICES.md', 'closure.exe','theme'])
  f.write(path.join(f.dest,'theme', 'attach.cjs'), 'changed')
  await assert.rejects(f.start, /主题助手版本已变化/)
  assert.equal(f.children.length, 0)
})

test('配置缺失时不生成新的 Codex 用户目录', t => {
  const f = fixture(t)
  f.write(f.config, { profile: path.join(f.profile, 'missing') })
  assert.equal(f.getClosureProfile(), null)
  assert.throws(f.prepare, /配置目录/)
  assert.ok(!fs.existsSync(f.dest))
})

test('只启动接入助手与桌宠，原进程、偏好和会话不受影响', async t => {
  const f = fixture(t)
  f.prepare()
  const managed = await f.start()
  assert.equal(f.children.length, 2)
  const [helper, pet] = f.children
  assert.equal(helper.args[0], path.join(f.dest,'theme','attach.cjs'))
  assert.equal(pet.exe, path.join(f.dest, 'closure.exe'))
  assert.deepEqual(pet.args, ['--worker'])
  assert.equal(pet.options.env.LOCALAPPDATA, f.runtime)
  const prefs = f.asJSON(f.petPrefs(f.runtime)).settings
  assert.equal(prefs.codexLinked, true)
  assert.equal(prefs.showOutsideCodex, false)
  assert.equal(f.asJSON(f.session(f.runtime)).startup, 'attached')
  let exits = 0
  managed.onExit((code, signal) => { exits++; assert.equal(code, 11); assert.equal(signal, null) })
  pet.emit('exit', 11, null)
  helper.emit('exit')
  assert.equal(exits, 1)
  await Promise.all([managed.stop(), managed.stop()])
  assert.deepEqual(f.messages.slice(1), ['可露希尔桌宠先退出，退出码 11'])
  assert.ok(f.children.every(child => child.killed))
  assert.deepEqual(f.asJSON(f.session(f.runtime)), { running: false })
  assert.deepEqual(f.asJSON(f.session(f.app)), { running: false, note: 'keep' })
  assert.equal(f.asJSON(f.petPrefs(f.app)).settings.codexLinked, false)
})

test('主题助手先收到终止信号时只记录该信号，保留退出回调参数', async t => {
  const f = fixture(t)
  f.prepare()
  const service = await f.start()
  const [helper, pet] = f.children
  const exits = []
  service.onExit((...args) => exits.push(args))
  helper.signalCode = 'SIGTERM'
  helper.emit('exit', null, helper.signalCode)
  pet.emit('exit', 1, null)
  await service.stop()
  assert.deepEqual(exits, [[null, 'SIGTERM']])
  assert.deepEqual(f.messages.slice(1), ['可露希尔主题助手先退出，信号 SIGTERM'])
})

test('诊断日志不输出未知的终止信号内容', async t => {
  const f = fixture(t)
  f.prepare()
  const service = await f.start()
  service.onExit(() => {})
  f.children[0].emit('exit', null, 'SIGPRIVATE')
  await service.stop()
  assert.deepEqual(f.messages.slice(1), ['可露希尔主题助手先退出，原因未知'])
})

test('就绪轮询间隔内先后退出时，日志按事件顺序记录首个退出进程', async t => {
  const f = fixture(t, { ready: false, wait: async ms => {
    if (ms !== 250) return
    for (const child of f.children) {
      child.exitCode = 0
      child.emit('exit', 0, null)
    }
  } })
  f.prepare()
  await assert.rejects(f.start, { code: 'MOD_EXITED', exitCode: 0 })
  assert.deepEqual(f.messages, ['可露希尔主题助手先退出，退出码 0'])
})

test('主动关闭时不将清理产生的退出事件记为故障', async t => {
  const f = fixture(t)
  f.prepare()
  const service = await f.start()
  service.onExit(() => assert.fail('主动关闭不应触发退出回调'))
  await service.stop()
  for (const child of f.children) child.emit('exit', 1, null)
  assert.deepEqual(f.messages.slice(1), [])
})

test('会话文件损坏不影响停止自有进程，其他会话保持不变', async t => {
  const f = fixture(t)
  f.prepare()
  const service = await f.start()
  f.write(f.session(f.runtime),'{')
  assert.notEqual(await service.stop(),false)
  assert.ok(f.children.every(child=>child.killed))
  assert.match(f.messages.at(-1),/未清理/)
  assert.equal(f.asJSON(f.session(f.app)).note,'keep')
})

test('桌面已经退出时不再接入', async t => {
  const f = fixture(t)
  f.prepare()
  await assert.rejects(f.startClosure({ dir: f.dest, pid: 73, port: 3377, signal: AbortSignal.abort() }),
    { name: 'AbortError' })
  assert.equal(f.children.length, 0)
})

for (const [name, opts, reason] of [
  ['已有独立桌宠', { busy: true }, /独立桌宠/],
  ['端口属于其他进程', { owner: 72 }, /端口不属于/],
  ['连接地址变更', { url: 'ws://127.0.0.1:3380/devtools/browser/other' }, /地址无效/]
]) {
  test(name + '时不启动任何程序', async t => {
    const f = fixture(t, opts)
    f.prepare()
    await assert.rejects(f.start, reason)
    assert.equal(f.children.length, 0)
  })
}

test('加载超时由管理器判定，只清理本次接入的子进程', async t => {
  const ac = new AbortController()
  const reason = Object.assign(Error('deadline'), { code: 'MOD_TIMEOUT' })
  const f = fixture(t, { ready: false, onRequest: signal => assert.equal(signal, ac.signal),
    wait: async (ms, value, options) => {
      if (ms !== 250) return
      assert.equal(options.signal, ac.signal)
      ac.abort(reason)
      throw new DOMException('aborted', 'AbortError')
    } })
  f.prepare()
  await assert.rejects(f.start(ac.signal), err => err === reason)
  assert.equal(f.children.length, 2)
  assert.ok(f.children.every(child => child.killed))
  assert.deepEqual(f.asJSON(f.session(f.runtime)), { running: false })
})

test('慢加载时超过原等待上限仍可就绪', async t => {
  let polls = 0
  const f = fixture(t, { ready: false, wait: async ms => {
    if (ms !== 250 || ++polls !== 210) return
    const helper = f.children[0]
    f.write(helper.args[helper.args.indexOf('--state') + 1], {
      injectorPid: helper.pid, running: true, port: 3377, targets: [{ installed: true, shellReady: true }]
    })
  } })
  f.prepare()
  const service = await f.start(new AbortController().signal)
  assert.equal(polls, 210)
  await service.stop()
})

test('就绪前子进程退出时保留原因且收回其余进程', async t => {
  const f = fixture(t, { ready: false, onLaunch: (child, n) => {
    if (n === 2) child.exitCode = 12
  } })
  f.prepare()
  await assert.rejects(f.start, { code: 'MOD_EXITED', exitCode: 12 })
  assert.deepEqual(f.messages, ['可露希尔桌宠先退出，退出码 12'])
  assert.equal(f.children[0].killed, true)
  assert.equal(f.children[1].killed, false)
})

test('等待子进程创建期间取消，清理已获得句柄的子进程', async t => {
  const ac = new AbortController()
  const f = fixture(t, { onLaunch: (child, n) => { if (n === 2) ac.abort() } })
  f.prepare()
  await assert.rejects(f.start(ac.signal), { name: 'AbortError' })
  assert.equal(f.children.length, 2)
  assert.ok(f.children.every(child => child.killed))
  assert.deepEqual(f.asJSON(f.session(f.runtime)), { running: false })
})
