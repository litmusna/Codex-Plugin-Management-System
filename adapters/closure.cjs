'use strict'

const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { hash, randomUUID } = require('node:crypto')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const { setTimeout: delay } = require('node:timers/promises')

// Closure 1.0.0, as installed. Check the complete set used by attach.cjs,
// including its page assets. Do not run the general purpose theme-launcher.
const assets = ['closure.exe', 'THIRD-PARTY-NOTICES.md']
const helpers = ['official-runtime.cjs', 'attach.cjs', 'cdp.cjs', 'renderer-payload.cjs',
  'decoration.css', 'decoration.mjs', 'palette.cjs', 'palette/closure-dark.txt']
const release = {
  exe: 'abbfe95cc7fbeae966cceec16c5c36c0b6f20cfcf4d5461bf5b2d037effd2d1a',
  helper: 'b59bfdb4466a5171413931cf8672b782e87527739433cfa869d37bc6883d7812'
}
const digest = file => hash('sha256', fs.readFileSync(file))
const read = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
function readIfPresent(file) {
  try { return read(file) } catch (err) {
    if (err.code !== 'ENOENT') throw err
  }
}
function save(file, value) {
  const tmp = file + '.' + randomUUID() + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(value), { flag: 'wx' })
  try { fs.renameSync(tmp, file) } finally { fs.rmSync(tmp, { force: true }) }
}

function ensureDirectory(dir) {
  fs.mkdirSync(dir, { recursive: true })
  if (!fs.lstatSync(dir).isDirectory()) throw new Error('桌宠运行目录不能是链接。')
}

function localPaths() {
  const root = process.env.LOCALAPPDATA
  if (!root || !path.isAbsolute(root)) throw new Error('缺少 Windows 本地应用目录。')
  const pet = path.join(root, 'ClosureCompanionTauri')
  return {
    helper: path.join(pet, 'themes', 'codex'),
    prefs: path.join(pet, 'profile.json'),
    config: path.join(root, 'ClosureCodexTheme', 'config.json')
  }
}

function getClosureProfile() {
  try {
    const profile = read(localPaths().config).profile
    if (typeof profile !== 'string' || !path.isAbsolute(profile) || /["\0\r\n]/.test(profile)) return null
    if (fs.statSync(profile, { throwIfNoEntry: false })?.isDirectory()) return profile
    // MSIX may keep the actual directory in its LocalCache. Preserve the logical argument.
    for (const [root, kind] of [[process.env.APPDATA, 'Roaming'], [process.env.LOCALAPPDATA, 'Local']]) {
      if (!root) continue
      const rel = path.relative(root, profile)
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue
      const mirror = path.join(process.env.LOCALAPPDATA, 'Packages', 'OpenAI.Codex_2p2nqsd0c76g0', 'LocalCache', kind, rel)
      if (fs.statSync(mirror, { throwIfNoEntry: false })?.isDirectory()) return profile
    }
  } catch { /* an unreadable profile must not trigger a new sign-in */ }
  return null
}

function checkAssets(dir, expected, helper = path.join(dir, 'theme')) {
  if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('可露希尔需要 Node.js 22 或更高版本。')
  for (const file of assets) {
    if (!fs.lstatSync(path.join(dir, file), { throwIfNoEntry: false })?.isFile()) {
      throw new Error('缺少可露希尔安装文件 ' + file)
    }
  }
  const exe = path.join(dir, assets[0])
  if (digest(exe) !== expected.exe) throw new Error('可露希尔程序与适配的 v1.0.0 不一致。')
  const hashes = helpers.map(file => {
    const target = path.join(helper, file)
    if (!fs.lstatSync(target, { throwIfNoEntry: false })?.isFile()) {
      throw new Error('缺少可露希尔本地主题助手文件 ' + file)
    }
    return digest(target)
  })
  if (hash('sha256', hashes.join('')) !== expected.helper) {
    throw new Error('可露希尔主题助手版本已变化，请复核兼容性。')
  }
  const profile = getClosureProfile()
  if (!profile) throw new Error('找不到可露希尔已保存的 Codex 配置目录。')
  return { dir, exe, profile }
}

// The pet updates its own Run entry at startup. Refuse to disturb an existing
// registration or a standalone pet, even when the copied exe has another name.
const checkPet = String.raw`
$run = Get-Item -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -ErrorAction SilentlyContinue
$busy = Get-Process -Name 'closure','closure-companion-tauri' -ErrorAction SilentlyContinue
[bool]($busy -or ($run -and $run.GetValueNames() -contains 'ClosureCompanionTauri'))
`

async function identify({ helper, profile, port, pid, signal }, request) {
  const api = require(path.join(helper, 'official-runtime.cjs'))
  const [pkg, busy] = await Promise.all([api.findPackage(), api.powershellJson(checkPet)])
  signal?.throwIfAborted()
  if (busy) throw new Error('检测到独立桌宠或它的开机启动项。为保留原设置，本次跳过可露希尔。')
  // verifyOwner also compares --user-data-dir and the Store package's executable.
  const owners = await api.verifyOwner(port, pkg.executable, profile)
  signal?.throwIfAborted()
  if (!owners.length || owners.some(o => o.pid !== pid || !['127.0.0.1', '::1'].includes(o.address))) {
    throw new Error('可露希尔端口不属于本次启动的 Codex。')
  }
  const response = await request('http://127.0.0.1:' + port + '/json/version',
    { redirect: 'error', signal })
  if (!response.ok) throw new Error('当前 Codex 未就绪。')
  const browser = (await response.json()).webSocketDebuggerUrl
  const prefix = 'ws://127.0.0.1:' + port + '/devtools/browser/'
  if (typeof browser !== 'string' || !browser.startsWith(prefix) || !/^[\w-]+$/.test(browser.slice(prefix.length))) {
    throw new Error('当前 Codex 的本机连接地址无效。')
  }
  return { browser, executable: pkg.executable }
}

const running = child => child && child.exitCode == null && child.signalCode == null && !child.killed
async function childProcess(launch, exe, args, options, log, signal) {
  signal?.throwIfAborted()
  const child = launch(exe, args, { windowsHide: true, stdio: 'ignore', ...options })
  child.on('error', err => log('可露希尔子进程异常 ' + (err.code || '')))
  try {
    await once(child, 'spawn', { signal })
  } catch (err) {
    // A Windows process handle may already exist before the spawn event.
    if (child.pid && running(child)) child.kill()
    signal?.throwIfAborted()
    throw err
  }
  return child
}

// Separate the launch dependencies so offline tests can supply a fixture
// release and inert process handles without opening a real client.
function createAdapter({ expected = release, launch = spawn, request = fetch, wait = delay } = {}) {
  function prepareClosure({ source, dest }) {
    const src = path.resolve(source)
    const dir = path.resolve(dest)
    const { helper } = localPaths()
    const { profile } = checkAssets(src, expected, helper)
    if (!path.relative(src, dir)) throw new Error('可露希尔复制目录不能是原安装目录。')
    ensureDirectory(dir)
    const bundled = path.join(dir,'theme')
    ensureDirectory(bundled)
    ensureDirectory(path.join(bundled,'palette'))
    for (const name of [...assets, ...helpers]) {
      const from = path.join(assets.includes(name) ? src : helper, name)
      const to = path.join(assets.includes(name) ? dir : bundled, name)
      const existing = fs.lstatSync(to, { throwIfNoEntry: false })
      if (existing) {
        if (existing.isFile() && digest(from) === digest(to)) continue
        throw new Error('可露希尔目标已存在不同文件，未覆盖 ' + name)
      }
      fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL)
    }
    return { dir, exe: path.join(dir, assets[0]), profile }
  }

  async function startClosure({ dir, port, pid, log = () => {}, signal }) {
    signal?.throwIfAborted()
    if (!Number.isSafeInteger(pid) || pid < 1 || !Number.isInteger(port) || port < 1024 || port > 65535) {
      throw new Error('可露希尔需要本次启动的 Codex 进程和本机端口。')
    }
    dir = path.resolve(dir)
    const { exe, profile } = checkAssets(dir, expected)
    const { prefs, config } = localPaths()
    const helper = path.join(dir,'theme')
    const { browser, executable } = await identify({ helper, port, pid, profile, signal }, request)
    signal?.throwIfAborted()
    // Closure 1.0 reads session.json relative to the worker's LOCALAPPDATA.
    // Neither the original session nor the user's WebView2 profile is touched.
    const local = path.join(dir, 'runtime')
    const theme = path.join(local, 'ClosureCodexTheme')
    const petProfile = path.join(local, 'ClosureCompanionTauri', 'profile.json')
    const session = path.join(theme, 'session.json')
    const state = path.join(theme, 'state.json')
    const control = path.join(theme, 'control.json')
    for (const folder of [local, theme, path.dirname(petProfile)]) ensureDirectory(folder)
    const previous = readIfPresent(petProfile) || readIfPresent(prefs)
    const settings = { showOutsideCodex: previous?.settings?.showOutsideCodex !== false,
      codexLinked: true, themeEnabled: true, startAtLogin: false }
    const codexHome = read(config).codexHome || process.env.CODEX_HOME || path.join(os.homedir(), '.codex')
    let pet, assistant, stopping
    // Observe both children before the readiness poll. Only the first exit
    // is diagnostic, since cleanup can terminate the other child itself.
    let reportExit = true
    function monitorExit(child, role) {
      const report = (code, exitSignal) => {
        if (!reportExit || signal?.aborted) return
        reportExit = false
        let reason = '原因未知'
        if (Number.isInteger(code)) reason = '退出码 ' + code
        else if (typeof exitSignal === 'string' && Object.hasOwn(os.constants.signals, exitSignal)) {
          reason = '信号 ' + exitSignal
        }
        log('可露希尔' + role + '先退出，' + reason)
      }
      if (running(child)) child.once('exit', report)
      else report(child.exitCode, child.signalCode)
    }
    async function cleanup() {
      reportExit = false
      // Only use child handles from this launch. Never kill by name, PID file or port.
      if (running(pet)) pet.kill()
      if (running(assistant)) {
        try {
          save(control, { stop: browser })
          for (let i = 0; i < 20 && running(assistant); i++) await wait(200)
        } catch {
          log('主题助手未能正常关闭，将结束本次助手进程。')
        } finally {
          if (running(assistant)) assistant.kill()
        }
      }
      try {
        if (readIfPresent(session)?.browser === browser) {
          save(session, { running: false })
          fs.rmSync(control, { force: true })
        }
      } catch { log('可露希尔会话标记未清理，请检查插件运行目录。') }
      if (running(assistant) || running(pet)) return false
    }
    const stop = () => stopping ??= cleanup().then(done=>{
      if(done===false) stopping=undefined
      return done
    },error=>{stopping=undefined;throw error})
    try {
      save(petProfile, { settings })
      fs.rmSync(control, { force: true })
      fs.rmSync(state, { force: true })
      save(session, { running: true, browser, executable, port, profile, codexHome, startup: 'attached' })
      assistant = await childProcess(launch, process.execPath, [path.join(helper, 'attach.cjs'),
        '--port', String(port), '--browser', browser, '--state', state, '--control', control], { cwd: helper }, log, signal)
      monitorExit(assistant, '主题助手')
      signal?.throwIfAborted()
      // Bypass Closure's restart supervisor so the owned process is the actual pet.
      pet = await childProcess(launch, exe, ['--worker'], { cwd: dir, env: { ...process.env, LOCALAPPDATA: local } }, log, signal)
      monitorExit(pet, '桌宠')
      // The host owns the startup deadline. Poll only for this adapter's
      // readiness handshake and for an early exit of an owned process.
      for (;;) {
        await wait(250, undefined, { signal })
        signal?.throwIfAborted()
        const ended = [pet, assistant].find(child => !running(child))
        if (ended) throw Object.assign(new Error('可露希尔桌宠或主题助手已退出。'),
          { code: 'MOD_EXITED', exitCode: ended.exitCode, signalCode: ended.signalCode })
        const status = readIfPresent(state)
        if (status?.running && status.injectorPid === assistant.pid && status.port === port &&
            status.targets?.some(target => target.installed && target.shellReady)) {
          log('可露希尔主题已载入，桌宠已启动。')
          return {
            stop,
            onExit(callback) {
              const exited = (code, exitSignal) => {
                assistant.off('exit', exited)
                pet.off('exit', exited)
                if (!stopping) {
                  stop().catch(() => log('可露希尔本次运行状态清理失败。'))
                  callback(code, exitSignal)
                }
              }
              assistant.once('exit', exited)
              pet.once('exit', exited)
              const ended = [pet, assistant].find(child => !running(child))
              if (ended) exited(ended.exitCode, ended.signalCode)
            }
          }
        }
      }
    } catch (err) {
      const reason = signal?.aborted ? signal.reason : err
      await stop().catch(() => log('可露希尔本次运行状态清理失败。'))
      throw reason
    }
  }
  return { prepareClosure, startClosure, getClosureProfile }
}

module.exports = { ...createAdapter(), createAdapter }
