'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

test('隔离快捷方式安装、修复、保护用户入口并恢复旧版备份', { skip: process.platform !== 'win32' }, t => {
  const root = fs.mkdtempSync(path.join(__dirname, 'shortcut-check-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const manager = path.join(root, 'LocalAppData', 'Codex', 'ModManager')
  const exe = path.join(manager, 'CodexMods.exe')
  const backup = path.join(manager, 'backup', 'Desktop.Codex.lnk')
  const legacy = path.join(root, 'Desktop', 'Codex.lnk')
  const otherLegacy = path.join(root, 'Programs', 'Codex.lnk')
  fs.mkdirSync(path.dirname(backup), { recursive: true })
  fs.writeFileSync(exe, 'dummy')
  const ps = (...args) => execFileSync(path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile', '-NonInteractive', ...args], {
      encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, FIXTURE: root, TEST_BACKUP: backup }
    })
  const command = source => ps('-Command', "$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.Encoding]::UTF8;$w=New-Object -ComObject WScript.Shell;" + source).replace(/^\uFEFF/, '')
  const run = mode => JSON.parse(ps('-File', path.join(__dirname, '../windows/shortcuts.ps1'),
    '-TestRoot', root, '-Mode', mode)).items

  command(String.raw`
    $old = $w.CreateShortcut($env:TEST_BACKUP)
    $v = Join-Path $env:FIXTURE 'Codex Desktop Usage Monitor Windows\3.3.8'
    [void][IO.Directory]::CreateDirectory($v)
    $old.TargetPath = Join-Path $env:SystemRoot 'System32\wscript.exe'
    $old.WorkingDirectory = $v
    $old.Arguments = '"' + $v + '\scripts\launch-codex-monitor-hidden.vbs" "' + $env:SystemRoot + '\System32\WindowsPowerShell\v1.0\powershell.exe" 9335'
    $old.IconLocation = "$env:SystemRoot\System32\shell32.dll,3"
    $old.Save()
  `)
  const original = fs.readFileSync(backup)
  assert.deepEqual(run('Plan').map(i => i.status), Array(4).fill('Install'))
  assert.ok(!fs.existsSync(path.dirname(legacy)))
  const installed = run('Install')
  assert.deepEqual(installed.map(i => i.status), Array(4).fill('Installed'))
  for (const i of installed) assert.equal(i.path, path.join(root, i.scope,
    i.kind === 'Launch' ? 'Codex（带插件）.lnk' : 'Codex 插件管理.lnk'))
  assert.ok(!fs.existsSync(legacy) && !fs.existsSync(otherLegacy))
  assert.deepEqual(run('Plan').map(i => i.status), Array(4).fill('Managed'))
  const metadata = JSON.parse(command(String.raw`
    $list = @(Get-ChildItem -LiteralPath (Join-Path $env:FIXTURE 'Desktop') -Filter '*.lnk' |
      ForEach-Object { $w.CreateShortcut($_.FullName) | Select-Object TargetPath,Arguments,IconLocation })
    ConvertTo-Json -InputObject $list -Compress
  `))
  for (const item of metadata) assert.equal(item.TargetPath, exe)
  assert.match(metadata.find(item => item.Arguments === '').IconLocation, /shell32\.dll,3$/i)
  assert.match(metadata.find(item => item.Arguments === '--panel').IconLocation, /shell32\.dll,21$/i)
  const launch = installed[0].path
  fs.unlinkSync(launch)
  assert.deepEqual(run('Install').map(i => i.status), ['Installed', 'Managed', 'Managed', 'Managed'])
  fs.copyFileSync(launch, legacy)
  const unrelated = installed[3].path
  fs.copyFileSync(backup, unrelated)
  assert.equal(run('Plan')[3].status, 'Unrelated')
  assert.throws(() => run('Install'))
  assert.deepEqual(run('Restore').map(i => i.status), ['Removed', 'Removed', 'Removed', 'Unrelated'])
  for (const i of installed.slice(0, 3)) assert.ok(!fs.existsSync(i.path))
  for (const file of [legacy, unrelated, backup]) assert.deepEqual(fs.readFileSync(file), original)
  assert.ok(!fs.existsSync(otherLegacy))
  assert.equal(fs.readFileSync(exe, 'utf8'), 'dummy')
  fs.unlinkSync(unrelated)
  run('Install')
  assert.deepEqual(run('Restore').map(i => i.status), Array(4).fill('Removed'))
  assert.deepEqual(fs.readFileSync(legacy), original)
})
