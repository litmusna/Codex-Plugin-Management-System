'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { spawn } = require('node:child_process')
const { createInterface } = require('node:readline')

const version = '3.3.8'
// Fingerprint of this PC's portable edition, including its local data-path edits.
// Only the redistributable files below are ever opened during preparation.
const release = '017cb587c28ff9c4d16275d6e3a9542a27a7e4f2fe14e52440c5148da99057a7'
const files = ['LICENSE','NOTICE.md','VERSION',
  'assets/usage-constants.js','assets/usage-i18n.js','assets/usage-inject.js','assets/usage-placement.js','assets/usage-history.js',
  'scripts/start-monitor.ps1','scripts/monitor-utils.ps1','scripts/configure-from-panel.ps1','scripts/configure-token-baseline.ps1','scripts/resolve-desktop-queue-cli.ps1',
  'scripts/auto-resume.mjs','scripts/current-thread.mjs','scripts/desktop-request.mjs','scripts/injector.mjs','scripts/ui-settings.mjs','scripts/usage-client.mjs',
  'scripts/usage/scheduling.mjs','scripts/usage/history.mjs','scripts/validate-provider.mjs']

function directory(dir) {
  if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error('用量监视器目录缺失或为链接 ' + dir)
  }
}

function ordinaryFile(file) {
  if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
    throw new Error('用量监视器文件缺失或为链接 ' + file)
  }
  return fs.readFileSync(file)
}

function before(source, boundary) {
  const end = source.indexOf(boundary)
  if (end < 0) throw new Error('用量监视器源码结构已改变，无法套用适配。')
  return source.slice(0, end)
}

// Preserve the upstream bootstrap (including CLI selection and DPAPI handling)
// and its foreground watch command. The manager owns launch, exit and retries.
function managedStartup(text) {
  const bootstrap = before(text.slice(text.indexOf('$ErrorActionPreference')), '$mutexName')
  const foreground = text.match(/^  & \$node --optimize-for-size .*--watch --port \$Port --monitor-only$/m)
  if (!foreground) throw new Error('用量监视器前台启动入口不存在。')
  return '\uFEFF' + String.raw`[CmdletBinding()]
param(
  [Parameter(Mandatory=$true)][ValidateRange(1024,65535)][int]$Port,
  [Parameter(Mandatory=$true)][ValidateRange(1,2147483647)][int]$DesktopPid
)
$ErrorActionPreference = 'Stop'
function Confirm-Desktop {
  if (-not (Test-Path -LiteralPath $env:CODEX_MOD_USAGE_LEASE -PathType Container)) { throw 'Session closed' }
  $app = Get-CimInstance Win32_Process -Filter "ProcessId = $DesktopPid AND Name = 'ChatGPT.exe'"
  if (!$app -or !$app.CommandLine -or $app.CommandLine -match '(?:^|\s)--type(?:=|\s)' -or
      $app.CommandLine -notmatch "(?:^|\s)--remote-debugging-port(?:=|\s+)$Port(?:\s|$)") { throw 'Desktop mismatch' }
  $listeners = @(Get-CimInstance -Namespace root/StandardCimv2 -ClassName MSFT_NetTCPConnection -Filter "LocalPort = $Port AND State = 2")
  if (!$listeners.Count) { throw 'No listener' }
  foreach ($listener in $listeners) {
    if ($listener.OwningProcess -ne $DesktopPid -or $listener.LocalAddress -notin @('127.0.0.1','::1')) {
      throw 'Listener mismatch'
    }
  }
}
Confirm-Desktop
${bootstrap}
Confirm-Desktop
$env:CODEX_MOD_USAGE_PID = [string]$DesktopPid
${foreground[0].trim()}
exit $LASTEXITCODE
`
}

// Runs in the copied Node watcher. A session can only continue while both
// processes and its unique lease exist, even if the port is quickly reused.
function managedSessionAlive() {
  try {
    const env = process.env
    if (!existsSync(env.CODEX_MOD_USAGE_LEASE)) return false
    for (const id of [env.CODEX_MOD_USAGE_PID, env.CODEX_MOD_USAGE_MANAGER]) {
      if (!/^[1-9]\d*$/.test(id)) return false
      process.kill(Number(id), 0)
    }
    return true
  } catch { return false }
}

function managedWatcher(text) {
  return 'import { existsSync } from "node:fs";\n' + managedSessionAlive.toString() + '\n' + text
    .replace(/^import \{ create(?:AutoUpdater|DesktopRecovery) \} .*$/gm, '')
    .replace(/^ +const (?:autoUpdater|recovery) = .*$/gm, '')
    .replace(/^ +(?:autoUpdater|recovery)\..*$/gm, '')
    .replace(/function startMonitorReplacement[\s\S]*?(?=async function registerConfigurationBinding)/, '')
    .replace(/^ +if \(result\?\.ok\) setTimeout\(\(\) => startMonitorReplacement.*$/m, '')
    .replace(/  let nextPendingCheckAt[\s\S]*?(?=  const publishUsage)/, '')
    .replace('await promotePendingStartup();', '')
    .replace('const TARGET_ABSENCE_EXIT_MS = 180000;', 'const TARGET_ABSENCE_EXIT_MS = 5000;')
    .replace('async function runWatch(options) {',
      'async function runWatch(options) {\n  if (!managedSessionAlive()) throw new Error("Session closed");')
    .replace('while (!stopping) {', 'while (!stopping && managedSessionAlive()) {')
    .replace('const monitorTargets = targets.filter(isMonitorTarget);',
      'if (!managedSessionAlive()) break;\n      const monitorTargets = targets.filter(isMonitorTarget);')
    .replace('const session = new CdpSession(target, 10000);',
      'if (!managedSessionAlive()) return;\n    const session = new CdpSession(target, 10000);')
    .replace('if (stopping || !activeIds.has(target.id))', 'if (stopping || !managedSessionAlive() || !activeIds.has(target.id))')
    .replace('await syncEntryThread(entry);', 'await syncEntryThread(entry);\n      console.log("MANAGED_USAGE_ATTACHED");')
    .replace('if (mode !== "watch") scheduleOneShotExit', 'scheduleOneShotExit')
}

function adapt(file, text) {
  switch (file) {
    case 'scripts/start-monitor.ps1': return managedStartup(text)
    case 'scripts/monitor-utils.ps1':
      return before(text, 'function Get-CodexUsageState {')
        .replace(/^\$CodexUsageStateRoot = .*$/m, '$CodexUsageStateRoot = $env:CODEX_MOD_USAGE_DATA')
    case 'scripts/configure-token-baseline.ps1':
      return before(text, '$activePort = Resolve-CodexUsageCdpPort')
    case 'assets/usage-inject.js':
      return text.replace('["updateNotifications", t("updateNotifications")],', '')
    case 'assets/usage-i18n.js':
      return text.replace('配置已安全保存，监视器正在重新加载…', '配置已保存，下次启动 Codex 时生效。')
        .replace('Saved securely. Reloading the monitor…', 'Saved. Restart Codex to apply.')
    case 'scripts/injector.mjs': text = managedWatcher(text); break
  }
  // Never embed the install or Mods path into a script.
  return text.replace(/"[A-Za-z]:\/(?:[^"\/\r\n]+\/)*Codex Desktop Usage Monitor Windows\/data"/g,
    'process.env.CODEX_MOD_USAGE_DATA')
}

function prepareUsage({ source, dest }) {
  const src = path.resolve(source)
  const dir = path.resolve(dest)
  const dataDir = path.join(src, 'data')
  const root = path.join(src, version)
  const relative = path.relative(src, dir)
  if (!relative || (!path.isAbsolute(relative) && !relative.startsWith('..' + path.sep))) {
    throw new Error('用量监视器的目标目录必须与原安装分开。')
  }
  for (const sub of [src, dataDir, root, ...['assets', 'scripts', 'scripts/usage'].map(d => path.join(root, d))]) {
    directory(sub)
  }
  const digest = createHash('sha256')
  const contents = new Map()
  for (const file of files) {
    const bytes = ordinaryFile(path.join(root, file))
    digest.update(file + '\0').update(bytes).update('\0')
    contents.set(file, bytes)
  }
  if (digest.digest('hex') !== release) throw new Error('用量监视器与本机已适配的 3.3.8 版本不一致。')
  for (const [file, bytes] of contents) contents.set(file, Buffer.from(adapt(file, bytes.toString('utf8'))))
  contents.set('managed.json', Buffer.from(JSON.stringify({ version, dataDir }, null, 2) + '\n'))
  for (const sub of ['', 'assets', 'scripts', 'scripts/usage']) {
    const folder = path.join(dir, sub)
    if (!fs.existsSync(folder)) fs.mkdirSync(folder, { recursive: true })
    directory(folder)
  }
  const pending = []
  for (const [file, bytes] of contents) {
    const to = path.join(dir, file)
    if (!fs.lstatSync(to, { throwIfNoEntry: false })) pending.push([to, bytes])
    else if (!ordinaryFile(to).equals(bytes)) throw new Error('用量监视器目标已有不同文件，未覆盖 ' + file)
  }
  for (const [to, bytes] of pending) fs.writeFileSync(to, bytes, { flag: 'wx' })
  return { dir, version, dataDir }
}

// Host verifies the complete Mods directory digest before calling this adapter.
// Only the handshake is accepted from stdout. Never copy usage records or child
// diagnostics (which may contain provider data) into the manager's log.
function createAdapter(launch = spawn, systemRoot = process.env.SystemRoot) {
  return async function startUsage({ dir, port, pid, log = () => {}, signal }) {
    if (!Number.isInteger(port) || port < 1024 || port > 65535 ||
        !Number.isInteger(pid) || pid < 1 || pid > 2147483647) {
      throw new Error('用量监视器需要本次启动的 Codex 进程号和本机端口。')
    }
    signal?.throwIfAborted()
    dir = path.resolve(dir)
    const meta = JSON.parse(ordinaryFile(path.join(dir, 'managed.json')).toString('utf8'))
    if (meta.version !== version || !path.isAbsolute(meta.dataDir)) throw new Error('用量监视器安装信息错误。')
    directory(meta.dataDir)
    const ps = path.join(systemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
    const script = path.join(dir, 'scripts/start-monitor.ps1')
    const lease = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-mod-usage-'))
    const releaseLease = () => {
      try { fs.rmdirSync(lease) } catch (error) {
        if (error.code !== 'ENOENT') log('用量监视器临时标记未清理。')
      }
    }
    let child
    try {
      child = launch(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', script,
        '-Port', String(port), '-DesktopPid', String(pid)], {
        cwd: dir, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
        env: { ...process.env, CODEX_USAGE_NODE_PATH: process.execPath, CODEX_MOD_USAGE_DATA: meta.dataDir,
          CODEX_MOD_USAGE_LEASE: lease, CODEX_MOD_USAGE_MANAGER: String(process.pid) }
      })
    } catch (error) {
      releaseLease()
      throw error
    }
    let ended, stopping
    const closed = new Promise(resolve => {
      const finish = result => {
        if (ended) return
        ended = result
        releaseLease()
        resolve(result)
      }
      // An inherited stdout handle can outlive the process. Observe exit
      // immediately and keep close as the fallback when no exit was emitted.
      const exited = (exitCode, signalCode) => finish({ exitCode, signalCode })
      child.once('exit', exited)
      child.once('close', exited)
      child.once('error', error => finish({ error }))
    })
    async function cleanup() {
      releaseLease()
      if (ended) return
      // Give the watcher time to see the revoked lease and save its data.
      // This grace period only runs during teardown.
      let timer
      const timeout = new Promise(resolve => {
        timer = setTimeout(resolve, 5500)
      })
      await Promise.race([closed, timeout])
      clearTimeout(timer)
      if (!ended) {
        log('用量监视器未能按时退出，已撤回本次连接许可。')
        if (child.pid && child.exitCode == null && child.signalCode == null && !child.killed) child.kill()
      }
    }
    const stop = () => stopping ??= cleanup()
    try {
      // The host's abort signal covers the entire startup, including the
      // launch and handshake. A process exit is distinct from a timeout.
      await new Promise((resolve, reject) => {
        const lines = createInterface({ input: child.stdout })
        let settled = false
        const onAbort = () => done(signal.reason)
        const onLine = line => {
          if (line.trim() === 'MANAGED_USAGE_ATTACHED') done()
        }
        function done(error) {
          if (settled) return
          settled = true
          signal?.removeEventListener('abort', onAbort)
          lines.off('line', onLine)
          lines.off('error', done)
          lines.close()
          // Keep draining stdout without retaining or interpreting later output.
          child.stdout.once('error', () => log('用量监视器输出流已断开。'))
          child.stdout.resume()
          if (error) reject(error)
          else resolve()
        }
        closed.then(() => done())
        lines.once('error', done)
        signal?.addEventListener('abort', onAbort, { once: true })
        lines.on('line', onLine)
        if (signal?.aborted) onAbort()
      })
      signal?.throwIfAborted()
      if (ended?.error) throw ended.error
      if (ended) throw Object.assign(new Error('用量监视器未能连接，子进程已退出。'), { code: 'MOD_EXITED', ...ended })
    } catch (error) {
      await stop().catch(() => log('用量监视器本次运行状态清理失败。'))
      throw error
    }
    return { stop, onExit: callback => closed.then(({ exitCode, signalCode }) => callback(exitCode, signalCode)) }
  }
}

module.exports = { prepareUsage, startUsage: createAdapter(), createAdapter }
