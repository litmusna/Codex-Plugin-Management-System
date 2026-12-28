'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { spawn } = require('node:child_process')
const { createInterface } = require('node:readline')
const { usageId } = require('../lib/usage-identity.cjs')

const version = '3.3.8'
// Fingerprint of this PC's portable edition, including its local data-path edits.
// Only the redistributable files below are ever opened during preparation.
const release = '017cb587c28ff9c4d16275d6e3a9542a27a7e4f2fe14e52440c5148da99057a7'
// JiaYang-BUAA/Codex-Desktop-Usage-Monitor-Windows v3.3.8, MIT.
// https://github.com/JiaYang-BUAA/Codex-Desktop-Usage-Monitor-Windows/tree/e3537fff8479eb1aea39359774b36dfb2d575eeb
const upstream = '71330f6681358ebbf1c79b080201bbf1596ce3bcfd5a51431d004af7008b84e4'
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
    // Keep the upstream 180 s tolerance for a temporarily busy desktop.
    // Revoking the lease still ends the watch independently of this timer.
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

// Evaluated only on the same page sockets used by this watcher. Another
// monitor may have replaced our component in the meantime.
function removeManagedPanel(pid) {
  const state = window.__CODEX_USAGE_MONITOR_STATE__
  if (state?.managedPid === pid) {
    state.cleanup()
    delete window.__CODEX_USAGE_MONITOR_PERSISTED_SETTINGS__
    delete window.__CODEX_USAGE_MONITOR_CONFIGURATION__
  }
  if (window.__CODEX_USAGE_MONITOR_BACKEND__?.pid === pid) delete window.__CODEX_USAGE_MONITOR_BACKEND__
  const backends = window.__CODEX_USAGE_MONITOR_BACKENDS__
  if (backends && Object.hasOwn(backends,pid)) {
    delete backends[pid]
    if (!Object.keys(backends).length) delete window.__CODEX_USAGE_MONITOR_BACKENDS__
  }
  return window.__CODEX_USAGE_MONITOR_STATE__?.managedPid !== pid
}
function withManagedCleanup(watcher) {
  // Stamp ownership in the same evaluation that installs the component.
  // Revoke pending reloads before cleaning up observers and timers, without
  // waiting for the first quota request to finish.
  return watcher
    .replace('const result = await session.evaluate(await readUsagePayload());', [
      'const payload = await readUsagePayload();',
      '  if (session.managedClosing || !managedSessionAlive()) return;',
      '  const result = await session.evaluate(payload.replace("window[STATE_KEY] = {",',
      '    "window[STATE_KEY] = { managedPid: " + process.pid + ","));'
    ].join('\n'))
    .replace('stopping = true;', [
      'stopping = true;',
      '    const clean = ' + JSON.stringify('(' + removeManagedPanel.toString() + ')(') + ' + process.pid + ")";',
      '    const removed = await Promise.all([...sessions.values()].map(({session}) => {',
      '      session.managedClosing = true;',
      '      return session.evaluate(clean, 1600).catch(() => false);',
      '    }));',
      '    if (removed.includes(false)) console.log("MANAGED_USAGE_DETACH_FAILED");'
    ].join('\n'))
}

// v0.4.0 shipped a five-second disconnect timeout. The later hotfix kept
// upstream's 180 seconds. Accept only those two complete, unedited builds.
function upgradeWatcher(bytes) {
  const digest = createHash('sha256').update(bytes).digest('hex')
  if (digest !== '2ab1da645c56699834e81d7ee642bffe18b1356001b5c591a0b25a99489e0b9d' &&
      digest !== '2238123735eb1df950520a8c5831738cf88ddafc2240bafa6139dd3df3f68f08') return null
  return withManagedCleanup(bytes.toString('utf8').replace(
    'const TARGET_ABSENCE_EXIT_MS = 5000;', 'const TARGET_ABSENCE_EXIT_MS = 180000;'))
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
    case 'scripts/injector.mjs': text = withManagedCleanup(managedWatcher(text)); break
  }
  // Never embed the install or Mods path into a script.
  return text.replace(/path\.join\((?:process\.env|environment)\.LOCALAPPDATA, "CodexUsageMonitor"/g,
    'path.join(process.env.CODEX_MOD_USAGE_DATA')
    .replace(/"[A-Za-z]:\/(?:[^"\/\r\n]+\/)*Codex Desktop Usage Monitor Windows\/data"/g,
    'process.env.CODEX_MOD_USAGE_DATA')
}

function usageContents({ source, dest, dataDir: installedData }) {
  const src = path.resolve(source)
  const dir = path.resolve(dest)
  const dataDir = installedData ? path.resolve(installedData) : path.join(src, 'data')
  const root = installedData ? src : path.join(src, version)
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
  if (digest.digest('hex') !== (installedData ? upstream : release)) throw new Error('用量监视器 3.3.8 文件校验失败。请重新获取完整安装包。')
  for (const [file, bytes] of contents) contents.set(file, Buffer.from(adapt(file, bytes.toString('utf8'))))
  contents.set('managed.json', Buffer.from(JSON.stringify({ pluginId:usageId, version, dataDir }, null, 2) + '\n'))
  return { dir, dataDir, contents }
}

// If settings were lost, only an exact match to the complete bundled build
// (including its expected local data path) can be registered again.
function isBundledCopy(options) {
  const { dir, contents } = usageContents(options)
  for (const sub of ['', 'assets', 'scripts', 'scripts/usage']) directory(path.join(dir, sub))
  const entries = fs.readdirSync(dir, { recursive:true, withFileTypes:true })
  if (entries.length !== contents.size + 3) return false
  for (const [file, bytes] of contents) {
    if (!ordinaryFile(path.join(dir,file)).equals(bytes)) return false
  }
  return true
}

function prepareUsage(options) {
  const { dir, dataDir, contents } = usageContents(options)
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
// Accept only the handshake and the exact endpoint-loss notice from stdout.
// Other output may contain provider data and must never enter the manager log.
function createAdapter(launch = spawn, systemRoot = process.env.SystemRoot) {
  return async function startUsage({ dir, port, pid, log = () => {}, signal, leaseRoot = os.tmpdir() }) {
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
    // The host supplies its own state directory. A temporary-file cleaner
    // must not invalidate a live session by deleting an empty TEMP folder.
    directory(leaseRoot)
    const lease = fs.mkdtempSync(path.join(leaseRoot, 'codex-mod-usage-'))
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
    let ended, stopping, endpointLost = false, detachFailed = false
    const closed = new Promise(resolve => {
      let flushTimer
      const finish = result => {
        if (ended) return
        clearTimeout(flushTimer)
        if (!stopping && !signal?.aborted) {
          if (!fs.existsSync(lease)) result.reason = 'lease'
          else if (endpointLost) result.reason = 'endpoint'
        }
        ended = result
        releaseLease()
        resolve(result)
      }
      // Windows may deliver exit before the final line from the pipe. Wait
      // briefly for close, but never depend on an inherited handle closing.
      const exited = (exitCode, signalCode) => finish({ exitCode, signalCode })
      child.once('exit', (code, sig) => {
        if (ended) return
        if (code !== 0 || sig || endpointLost || stopping || signal?.aborted || child.stdout.readableEnded) {
          return exited(code, sig)
        }
        flushTimer = setTimeout(() => exited(code, sig), 200)
      })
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
        return false
      }
      if (detachFailed) log('用量监视器已退出，但未确认页面已清理。')
    }
    const stop = () => stopping ??= cleanup()
    try {
      // The host's abort signal covers the entire startup, including the
      // launch and handshake. A process exit is distinct from a timeout.
      await new Promise((resolve, reject) => {
        const lines = createInterface({ input: child.stdout })
        let settled = false, disposed = false
        const onAbort = () => done(signal.reason)
        const onLine = line => {
          const marker = line.trim()
          if (marker === 'MANAGED_USAGE_ATTACHED') done()
          else if (marker === 'MANAGED_USAGE_DETACH_FAILED') detachFailed = true
          else if (/^\[usage-monitor\] Codex endpoint unreachable for (?:5000|180000) ms; exiting$/.test(marker)) endpointLost = true
        }
        function closeLines() {
          if (disposed) return
          disposed = true
          child.stdout.on('error', () => {}) // The pipe can outlive the reader.
          lines.off('line', onLine)
          lines.close()
          child.stdout.resume()
        }
        function done(error) {
          if (settled) return
          settled = true
          signal?.removeEventListener('abort', onAbort)
          if (error) { closeLines(); reject(error) }
          else resolve()
        }
        closed.then(() => { closeLines(); done() })
        lines.on('error', () => {
          log('用量监视器输出流已断开。')
          done(new Error('用量监视器输出流已断开。'))
        })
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
    return { stop, onExit: callback => closed.then(({ exitCode, signalCode, reason }) => callback(exitCode, signalCode, reason)) }
  }
}

module.exports = { prepareUsage, startUsage: createAdapter(), createAdapter, upgradeWatcher, isBundledCopy }
