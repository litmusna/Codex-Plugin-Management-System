'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const os=require('node:os')
const {spawnSync}=require('node:child_process')

// Invoke the exact Windows PowerShell 5.1 script against an isolated fake installation.
// By default the fake manager only accepts a read-only list request.
function panel(t,data,checkEditor=false,checkScans=false) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'Codex 面板 fixture-'))
  const windows=path.join(root,'windows')
  const ps1=path.join(windows,'Panel.ps1')
  const nodeFile=path.join(root,'node-path.txt')
  const manager=path.join(root,'manager.cjs')
  fs.mkdirSync(windows)
  t.after(()=>{
    for(const file of [nodeFile,manager,ps1]) fs.rmSync(file,{force:true})
    fs.rmdirSync(windows)
    fs.rmdirSync(root)
  })
  const source=path.join(__dirname,'..','windows','Panel.ps1')
  if(checkScans) {
    const script=fs.readFileSync(source,'utf8')
    const marker='        $rows = @(foreach ($row in $grid.Rows) {'
    assert.ok(script.includes(marker))
    fs.writeFileSync(ps1,script.replace(marker,[
      '        $first = $grid.Rows[0].Tag',
      '        $session.scanning = $false',
      '        Show-PanelData @{mods=@(); root=$session.root; realtime=$true}',
      '        $session.scanning = $true',
      '        Show-PanelData @{mods=@($first); root=$session.root; realtime=$true}',
      '        if ($status.Text -notmatch "减少了 1 个插件") { throw $status.Text }',
      '        $first.id = "replaced"',
      '        Show-PanelData @{mods=@($first); root=$session.root; realtime=$true}',
      '        if ($status.Text -notmatch "新增了 1 个插件、减少了 1 个插件") { throw $status.Text }',
      '        Show-PanelData @{mods=@($first); root=$session.root; realtime=$true}',
      '        if ($status.Text -notmatch "没有插件增减") { throw $status.Text }',
      '        Show-PanelData @{mods=@(); root=$session.root; realtime=$true}',
      '        Start-PanelRequest', marker
    ].join('\n')))
  } else if(checkEditor) {
    // Exercise the editor offscreen. Only the fake manager sees the CLI arguments.
    const script=fs.readFileSync(source,'utf8')
    const marker='        $rows = @(foreach ($row in $grid.Rows) {'
    assert.ok(script.includes(marker))
    fs.writeFileSync(ps1,script.replace(marker,[
      '        Open-PanelRename 0',
      '        if (!$resetName.Enabled -or $renameInput.Text -cne $grid.Rows[0].Tag.name) { throw "editor" }',
      '        foreach ($name in @($renameInput.Text,"")) {',
      '            $reply = & $readCatalog $baseDir $session.editing.id $false (ConvertTo-PanelNameArgument $name)',
      '            if ($reply.echo -cne $name) { throw "name changed" }',
      '        }',
      '        Close-PanelRename',
      '        Open-PanelRename 1',
      '        if ($resetName.Enabled -or !$saveName.Enabled -or !$renameInput.Enabled) { throw "reset" }',
      '        Close-PanelRename', marker
    ].join('\n')))
  } else fs.copyFileSync(source, ps1)
  fs.writeFileSync(nodeFile,process.execPath)
  fs.writeFileSync(manager,[
    'const [command,id,name]=process.argv.slice(2)',
    "if(process.argv.length===3 && command==='list') {",
    '  process.stdout.write('+JSON.stringify(JSON.stringify(data))+')',
    '} else if ('+checkEditor+" && process.argv.length===5 && command==='rename' && id==='a' && name.startsWith('b64:')) {",
    "  process.stdout.write(JSON.stringify({root:'fixture',mods:[],echo:Buffer.from(name.slice(4),'base64').toString('utf8')}))",
    "} else throw Error('unexpected CLI command')"
  ].join('\n'))
  const ps=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
  const run=spawnSync(ps,['-NoProfile','-NonInteractive','-STA','-File',ps1,'-Check'],{
    cwd:os.tmpdir(),encoding:'utf8',windowsHide:true,timeout:20000,
  })
  assert.ifError(run.error)
  assert.equal(run.status,0,run.stderr||run.stdout)
  assert.deepEqual(fs.readdirSync(root).sort(),['manager.cjs','node-path.txt','windows'])
  return JSON.parse(run.stdout.replace(/^\uFEFF/,''))
}
const windowsOnly={skip:process.platform!=='win32'}
const base={id:'a',name:'新显示名',folderName:'原文件夹',customName:'新显示名',kind:'exe',ready:true,enabled:true,running:true,state:'running',statusText:'运行中',description:'工具'}
const root='D:\\本地 模组\\Mods'
test('panel comparisons count additions and removals only on explicit scans',windowsOnly,t=>{
  const view=panel(t,{root,realtime:true,mods:[base,{...base,id:'b'}]},false,true)
  assert.match(view.status,/插件加载完成，较上次新增了 2 个插件/)
})
test('live panel displays actionable switches and waits for a confirmed exit',windowsOnly,t=>{
  const view=panel(t,{root,realtime:true,managed:true,connected:true,mods:[
    base,
    {...base,id:'b',enabled:false,running:false,state:'disabled',statusText:'已禁用'},
    {...base,id:'c',enabled:false,running:false,state:'stopping',statusText:'停用中'},
    {...base,id:'d',enabled:false,error:'仍在运行，请再次关闭'},
    {...base,id:'e',running:false,state:'loading',statusText:'加载中'},
    {...base,id:'f',enabled:false,ready:false,detached:true}
  ]})
  assert.equal(view.columns.at(-1),'即时启停')
  assert.match(view.tip,/无需重启/)
  assert.match(view.status,/3 个运行中.*1 个已移出目录/)
  assert.deepEqual(view.rows.map(m=>m.action),['停用','启用','请稍候','停用','停用','停用'])
  assert.deepEqual(view.rows.map(m=>m.canToggle),[true,true,false,true,true,true])
  assert.equal(view.rows.at(-1).rename,'—')
  assert.match(view.rows.at(-1).details,/已移出目录/)
})
test('independent management panel renders actual cells and separates current and pending states',windowsOnly,t=>{
  const view=panel(t,{root,managed:true,mods:[
    {...base,enabled:false},
    {...base,id:'b',kind:'usage',name:'详细用量',customName:null,running:false,state:'pending',statusText:'待下次启动'},
    {...base,id:'c',kind:'exe',name:'新程序 & 插件',customName:null,isNew:true,entry:'工具.exe',enabled:false,running:false,state:'disabled',statusText:'已禁用'},
    {...base,id:'d',kind:'unknown',name:'损坏',customName:null,enabled:false,running:false,ready:false,error:'缺少入口',state:'invalid',statusText:'配置异常'},
  ]})
  assert.equal(view.title,'插件管理')
  assert.equal(view.root,root)
  assert.deepEqual(view.columns,['插件','说明','重命名','当前状态','下次启用'])
  assert.match(view.hint,/文件夹名/)
  assert.match(view.status,/下次启用 1 个/)
  assert.equal(view.rows[0].name,'新显示名')
  assert.match(view.rows[0].details,/原文件夹/)
  assert.ok(view.rows.every(row=>row.rename==='重命名'))
  assert.equal(view.rows[2].name,'新程序 & 插件')
  assert.match(view.rows[2].details,/新发现[\s\S]*独立 EXE · 工具\.exe/)
  assert.match(view.rows[3].details,/缺少入口/)
  assert.deepEqual(view.rows.map(m=>m.action),['已关闭','已开启','已关闭','不可用'])
  assert.deepEqual(view.rows.map(m=>[m.status,m.enabled,m.canToggle]),[
    ['运行中',false,true],['待下次启动',true,true],['已禁用',false,true],['配置异常',false,false],
  ])
})
test('panel uses the same lifecycle text for every plugin kind and separates failures',windowsOnly,t=>{
  const states=[['loading','加载中'],['timeout','加载超时'],['failed','加载失败'],['exited','已退出']]
  const mods=['exe','jar','usage','closure'].flatMap(kind=>states.map(([state,statusText])=>({
    ...base, id:kind+'-'+state, kind, state, statusText, running:false, enabled:false, error:state==='timeout'?'未在规定时间内就绪':''
  })))
  const view=panel(t,{root,managed:true,connected:true,mods})
  assert.deepEqual(view.rows.map(m=>m.status),mods.map(m=>m.statusText))
  assert.ok(view.rows.filter(m=>m.status==='加载超时').every(m=>m.details.includes('未在规定时间内就绪')))
  assert.ok(view.rows.every(m=>m.action==='已关闭'))
})
test('editor opens and passes exact UTF-8 and reset names as one CLI argument without a modal',windowsOnly,t=>{
  const name='自定义 "测试" & 空格 $ ✨🪄'
  const view=panel(t,{root,managed:true,mods:[
    {...base,name,customName:name},
    {...base,id:'b',name:'默认',folderName:'默认',customName:null}
  ]},true)
  assert.equal(view.rows[0].name,name)
  assert.equal(view.rows[1].name,'默认')
})
test('without a managed session the panel gives explicit relaunch instructions',windowsOnly,t=>{
  const view=panel(t,{root,managed:false,mods:[{...base,running:false,state:'pending',statusText:'待下次启动'}]})
  assert.match(view.mode,/完全退出 ChatGPT.*Codex（带插件）/)
  assert.match(view.tip,/关闭窗口不等于退出/)
  assert.equal(view.rows[0].status,'待下次启动')
  assert.equal(view.rows[0].canToggle,true)
})
test('a process-only session tells the user which version is running and what can load',windowsOnly,t=>{
  const view=panel(t,{root,managed:true,standaloneOnly:true,version:'26.1300.1.0',mods:[base]})
  assert.match(view.mode,/26\.1300\.1\.0.*内嵌接口不可用.*仅加载独立程序.*开关已保留/)
  assert.equal(view.rows[0].canToggle,true)
})
test('empty Mods shows installation and refresh hints without writes',windowsOnly,t=>{
  const view=panel(t,{root,managed:false,mods:[]})
  assert.deepEqual(view.rows,[])
  assert.match(view.status,/尚未发现插件/)
})
