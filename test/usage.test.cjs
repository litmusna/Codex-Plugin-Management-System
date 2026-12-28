'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const os = require('node:os')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { EventEmitter, getEventListeners } = require('node:events')
const { PassThrough } = require('node:stream')
const { spawnSync } = require('node:child_process')
const { prepareUsage, startUsage, createAdapter } = require('../adapters/usage.cjs')

function scratch(t) {
  const temp = fs.realpathSync(os.tmpdir())
  const root = fs.mkdtempSync(path.join(temp, 'codex-usage-test-'))
  t.after(() => {
    assert.equal(path.dirname(fs.realpathSync(root)), temp)
    assert.match(path.basename(root), /^codex-usage-test-[a-zA-Z0-9]+$/)
    fs.rmSync(root, { recursive: true, force: true })
  })
  return root
}

test('usage refuses invalid session input before touching an installation', async () => {
  for (const [pid,port] of [[1,0],[0,5000],[-1,5000],[1,65536],[1,'5000'],[2.5,5000]]) {
    await assert.rejects(startUsage({ pid, port }), /进程号/)
  }
  await assert.rejects(startUsage({ pid: 1, port: 5000, signal: AbortSignal.abort() }), /abort/i)
})

test('usage rejects a copy into its own source tree', t => {
  const root = scratch(t)
  assert.throws(() => prepareUsage({ source: root, dest: path.join(root, 'data') }), /必须与原安装分开/)
  assert.deepEqual(fs.readdirSync(root), [])
})

function inertLauncher(t, failure) {
  const base = scratch(t)
  const dir = path.join(base, '已重命名 [插件] 3.3.8')
  const dataDir = path.join(base, '共享设置')
  for (const d of [dir, dataDir]) fs.mkdirSync(d)
  fs.writeFileSync(path.join(dir, 'managed.json'), JSON.stringify({ version: '3.3.8', dataDir }))
  const child = new EventEmitter()
  child.stdout = new PassThrough()
  const session = { dir, pid: 123, port: 25671 }
  let lease
  const start = createAdapter((command, args, opts) => {
    assert.ok(command.endsWith('powershell.exe'))
    assert.equal(opts.cwd, dir)
    assert.equal(opts.windowsHide, true)
    assert.equal(opts.env.CODEX_MOD_USAGE_DATA, dataDir)
    assert.equal(opts.env.CODEX_MOD_USAGE_MANAGER, String(process.pid))
    assert.equal(args[args.indexOf('-File') + 1], path.join(dir, 'scripts/start-monitor.ps1'))
    assert.deepEqual(args.slice(-4), ['-Port', '25671', '-DesktopPid', '123'])
    assert.ok(!args.includes('-LaunchCodex'))
    lease = opts.env.CODEX_MOD_USAGE_LEASE
    assert.ok(fs.statSync(lease).isDirectory())
    queueMicrotask(() => {
      if (failure === 'pending') return
      if (failure === 'error') child.emit('error', Object.assign(Error('spawn'), { code: 'ENOENT' }))
      else if (failure) child.emit('exit', 1, null)
      else child.stdout.write('MANAGED_USAGE_ATTACHED\r\n')
    })
    return child
  }, os.tmpdir())
  return { start, session, child, lease: () => lease }
}

test('usage handshake and shutdown revoke only the session lease', async t => {
  const { start, session, child, lease } = inertLauncher(t, false)
  const service = await start(session)
  let exits = 0
  service.onExit((code, signal) => { exits++; assert.equal(code, 0); assert.equal(signal, null) })
  const stopping = service.stop()
  assert.equal(fs.existsSync(lease()), false)
  child.emit('close', 0, null)
  await stopping
  await service.stop()
  assert.equal(exits, 1)
})

test('usage reports only confirmed connection loss and preserves a missing lease as a separate stop', async t => {
  for (const [notice, expected] of [['5000','endpoint'],['180000','endpoint'],['1000',undefined],['none',undefined],['revoked','lease']]) {
    const { start, session, child, lease } = inertLauncher(t, false)
    const leaseRoot = scratch(t)
    const logs = []
    const service = await start({ ...session, leaseRoot, log: text => logs.push(text) })
    assert.equal(path.dirname(lease()), leaseRoot)
    const result = new Promise(resolve => service.onExit((...args) => resolve(args)))
    child.stdout.write('private unrelated output\n')
    child.stdout.write('prefix [usage-monitor] Codex endpoint unreachable for 5000 ms; exiting\n')
    if (notice !== 'none') {
      child.stdout.write('[usage-monitor] Codex end')
      child.stdout.write('point unreachable for ' + (notice === 'revoked' ? '5000' : notice) + ' ms; exiting\r\n')
    }
    if (notice === 'revoked') fs.rmdirSync(lease())
    child.emit('exit', 0, null)
    assert.deepEqual(await result, [0,null,expected])
    assert.equal(child.stdout.listenerCount('data'), 0)
    assert.deepEqual(logs, [])
    assert.equal(fs.existsSync(lease()), false)
    await service.stop()
  }
})

test('usage reports early exit without leaving a lease', async t => {
  const { start, session, lease } = inertLauncher(t, true)
  await assert.rejects(start(session), { code: 'MOD_EXITED', exitCode: 1 })
  assert.equal(fs.existsSync(lease()), false)
})

test('exit can precede the last line, or leave a pipe open without blocking shutdown', async t => {
  t.mock.timers.enable({apis:['setTimeout']})
  for (const lateLine of [true,false]) {
    const {start, session, child, lease} = inertLauncher(t, false)
    const service = await start(session)
    const result = new Promise(resolve => service.onExit((...args) => resolve(args)))
    child.emit('exit', 0, null)
    if (lateLine) {
      child.stdout.write('[usage-monitor] Codex endpoint unreachable for 5000 ms; exiting\n')
      child.emit('close', 0, null)
    } else t.mock.timers.tick(250)
    assert.deepEqual(await result, [0,null,lateLine?'endpoint':undefined])
    assert.equal(fs.existsSync(lease()), false)
    child.stdout.emit('error', Error('late pipe error'))
    await service.stop()
  }
})

test('usage preserves launch errors separately from timeout and early exit', async t => {
  const { start, session, lease } = inertLauncher(t, 'error')
  await assert.rejects(start(session), { code: 'ENOENT' })
  assert.equal(fs.existsSync(lease()), false)
})

test('usage accepts a slow handshake within the host deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { start, session, child } = inertLauncher(t, 'pending')
  const waiting = start({ ...session, signal: new AbortController().signal })
  t.mock.timers.tick(53000)
  child.stdout.write('MANAGED_USAGE_ATTACHED\r\n')
  const service = await waiting
  child.emit('close', 0)
  await service.stop()
})

test('usage preserves host cancellation reason and revokes only the owned lease', async t => {
  const { start, session, child, lease } = inertLauncher(t, 'pending')
  const ac = new AbortController()
  const reason = Object.assign(Error('deadline'), { code: 'MOD_TIMEOUT' })
  const waiting = start({ ...session, signal: ac.signal })
  ac.abort(reason)
  await Promise.resolve()
  assert.equal(fs.existsSync(lease()), false)
  child.emit('close', 0)
  await assert.rejects(waiting, err => err === reason)
  assert.equal(getEventListeners(ac.signal, 'abort').length, 0)
  assert.equal(child.stdout.listenerCount('data'), 0)
})

test('usage cancellation gives an unresponsive child a shutdown grace period', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { start, session, child, lease } = inertLauncher(t, 'pending')
  const ac = new AbortController()
  let kills = 0
  Object.assign(child, { pid: 222, kill() { kills++; child.emit('close', null, 'SIGTERM') } })
  const waiting = start({ ...session, signal: ac.signal })
  ac.abort()
  await Promise.resolve()
  assert.equal(fs.existsSync(lease()), false)
  assert.equal(kills, 0)
  t.mock.timers.tick(6000)
  await assert.rejects(waiting, { name: 'AbortError' })
  assert.equal(kills, 1)
})

// Optional local regression test. No monitor code is executed, even when the
// user's customized release is present. Only syntax parsers run on the copies.
const portable = process.env.USAGE_SOURCE
const upstream = path.resolve(__dirname, '../vendor/usage-3.3.8')
test('tampering with bundled usage files is rejected before writing a plugin',t=>{
  const root=scratch(t)
  const source=path.join(root,'vendor')
  for (const file of fs.readdirSync(upstream,{recursive:true})) {
    const original=path.join(upstream,file)
    if (!fs.statSync(original).isFile()) continue
    fs.mkdirSync(path.dirname(path.join(source,file)),{recursive:true})
    fs.copyFileSync(original,path.join(source,file))
  }
  fs.appendFileSync(path.join(source,'assets/usage-inject.js'),'tampered')
  const dest=path.join(root,'mod')
  assert.throws(()=>prepareUsage({source,dest,dataDir:root}),/校验失败/)
  assert.equal(fs.existsSync(dest),false)
})
for (const bundled of [true, false]) test((bundled ? 'bundled' : 'portable') + ' 3.3.8 migration is allowlisted, repeatable, relocatable and attach-only', {
  skip: !bundled && (!portable || !fs.existsSync(path.join(portable, '3.3.8/VERSION'))) && 'Optional USAGE_SOURCE not provided'
}, t => {
  const base = scratch(t)
  const dest = path.join(base, '用量面板')
  const options = bundled ? {source:upstream,dest,dataDir:path.join(base,'state')} : {source:portable,dest}
  if (bundled) fs.mkdirSync(options.dataDir)
  const copy = prepareUsage(options)
  assert.equal(copy.dataDir, bundled ? options.dataDir : path.resolve(portable, 'data'))
  assert.deepEqual(prepareUsage(options), copy)
  assert.deepEqual(fs.readdirSync(dest).sort(), ['LICENSE','NOTICE.md','VERSION','assets','managed.json','scripts'].sort())
  const dir = path.join(base, '重命名后 [用量]')
  fs.renameSync(dest, dir)
  const read = file => fs.readFileSync(path.join(dir, file), 'utf8')
  const watcher = read('scripts/injector.mjs')
  const startup = read('scripts/start-monitor.ps1')
  assert.doesNotMatch(watcher, /autoUpdater|createDesktopRecovery|promotePendingStartup|startMonitorReplacement|start-monitor\.ps1/)
  assert.match(watcher, /while \(!stopping && managedSessionAlive\(\)\)/)
  assert.match(watcher, /MANAGED_USAGE_ATTACHED/)
  // Exercise our teardown only, without executing the downloaded monitor.
  const owned = '__CODEX_USAGE_MONITOR_STATE__'
  assert.ok(read('assets/usage-inject.js').includes('window[STATE_KEY] = {'))
  const cleanup = watcher.match(/const clean = (.*);/)[1]
  const clean = vm.runInNewContext(cleanup, {process:{pid:833}})
  const window = { [owned]:{ managedPid:834, cleanup(){delete window[owned]} },
    __CODEX_USAGE_MONITOR_BACKENDS__:{833:true,834:true},__CODEX_USAGE_MONITOR_CONFIGURATION__:{} }
  vm.runInNewContext(clean, {window})
  assert.equal(window[owned].managedPid,834)
  assert.deepEqual(window.__CODEX_USAGE_MONITOR_BACKENDS__,{834:true})
  assert.ok(window.__CODEX_USAGE_MONITOR_CONFIGURATION__)
  window[owned].managedPid=833
  assert.equal(vm.runInNewContext(clean, {window}),true)
  assert.equal(window[owned],undefined)
  assert.equal(window.__CODEX_USAGE_MONITOR_CONFIGURATION__,undefined)
  for (const name of ['usage-client','injector','auto-resume','ui-settings']) {
    const script = read('scripts/'+name+'.mjs')
    assert.doesNotMatch(script,/LOCALAPPDATA, "CodexUsageMonitor"/)
    assert.match(script,/path\.join\(process\.env\.CODEX_MOD_USAGE_DATA/)
  }
  // Exercise the generated predicate rather than testing only the constant.
  const timeout = watcher.match(/const TARGET_ABSENCE_EXIT_MS = \d+;/)[0]
  const loss = watcher.match(/function nextEndpointLoss\([\s\S]*?^}/m)[0]
  const next = vm.runInNewContext(timeout + '\n' + loss + '\nnextEndpointLoss')
  const first = next(null, false, 1000)
  assert.equal(next(first.missingSince, false, 6000).shouldExit, false)
  assert.equal(next(first.missingSince, false, 180999).shouldExit, false)
  assert.equal(next(first.missingSince, true, 180999).missingSince, null)
  assert.equal(next(first.missingSince, false, 181000).shouldExit, true)
  assert.match(watcher, /process\.env\.CODEX_MOD_USAGE_DATA/)
  // Exercise just the adapter's lease predicate against fake processes. A new
  // desktop on the previous port must never revive an old monitor.
  const predicate = watcher.match(/function managedSessionAlive\(\) \{[\s\S]*?^\}/m)[0]
  const live = new Set([11, 22])
  let held = true
  const check = vm.runInNewContext('(' + predicate + ')', {
    existsSync: marker => held && marker === 'first-launch',
    process: {
      env: { CODEX_MOD_USAGE_LEASE: 'first-launch', CODEX_MOD_USAGE_PID: '11', CODEX_MOD_USAGE_MANAGER: '22' },
      kill(id, signal) {
        assert.equal(signal, 0)
        if (!live.has(id)) throw Error('process ended')
      }
    }
  })
  assert.equal(check(), true)
  live.delete(11)
  live.add(33)
  assert.equal(check(), false)
  live.add(11)
  live.delete(22)
  assert.equal(check(), false)
  live.add(22)
  held = false
  assert.equal(check(), false)
  assert.match(startup, /\$listener\.OwningProcess -ne \$DesktopPid/)
  assert.match(startup, /--watch --port \$Port --monitor-only/)
  assert.doesNotMatch(startup, /LaunchCodex|Resolve-CodexUsageCdpPort|Stop-Process|Start-Process|Write-CodexUsageState/)
  assert.doesNotMatch(read('scripts/monitor-utils.ps1'), /Start-CodexUsagePackagedCodex|Stop-CodexUsagePreviousInjectors/)
  assert.doesNotMatch(read('assets/usage-inject.js'), /\["updateNotifications", t/)
  for (const file of fs.readdirSync(dir, { recursive: true })) {
    if (!/\.(?:m?js|ps1)$/.test(file)) continue
    assert.doesNotMatch(read(file), /[A-Z]:[\\/][^"\r\n]*Codex Desktop Usage Monitor Windows[\\/]data|\.local\.json\b/i)
    if (file.endsWith('.ps1')) continue
    for (const [,specifier] of read(file).matchAll(/from "(\.\/[^"]+\.mjs)"/g)) {
      assert.ok(fs.statSync(path.resolve(dir, path.dirname(file), specifier)).isFile())
    }
    const result = spawnSync(process.execPath, ['--check', path.join(dir, file)], { encoding: 'utf8', windowsHide: true })
    assert.equal(result.status, 0, result.stderr)
  }
  if (process.platform === 'win32') {
    const result = spawnSync(path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile','-NonInteractive','-Command', String.raw`
        Get-ChildItem -LiteralPath $env:USAGE_TEST_SCRIPTS -Filter *.ps1 | ForEach-Object {
          $parseErrors = $null
          [void][System.Management.Automation.Language.Parser]::ParseFile($_.FullName,[ref]$null,[ref]$parseErrors)
          if ($parseErrors) { Write-Error $parseErrors[0].Message; exit 1 }
        }`], { env: { ...process.env, USAGE_TEST_SCRIPTS: path.join(dir, 'scripts') }, encoding: 'utf8', windowsHide: true })
    assert.equal(result.status, 0, result.stderr)
  }
  const changed = path.join(dir, 'scripts/injector.mjs')
  fs.writeFileSync(changed, 'user changes')
  assert.throws(() => prepareUsage({ ...options, dest: dir }), /未覆盖/)
  assert.equal(fs.readFileSync(changed, 'utf8'), 'user changes')
})
