#requires -Version 5.1
param([switch]$Check)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$baseDir = Split-Path -Parent $PSScriptRoot

# Run the CLI in a dedicated runspace. A Windows confirmation dialog may take a while.
# Encoded names stay a single CLI argument, including an empty reset and quotes.
function ConvertTo-PanelNameArgument([string]$name) {
    return 'b64:' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($name))
}
$readCatalog = {
    param($baseDir, $modId, $requested, $nameArgument)
    $ErrorActionPreference = 'Stop'
    $OutputEncoding = [System.Text.UTF8Encoding]::new($false)
    $node = [IO.File]::ReadAllText((Join-Path $baseDir 'node-path.txt'), $OutputEncoding).Trim()
    $manager = Join-Path $baseDir 'manager.cjs'
    if (![IO.Path]::IsPathRooted($node) -or [IO.Path]::GetFileName($node) -ne 'node.exe' -or
        [IO.Path]::GetFullPath($node) -ne $node -or ![IO.File]::Exists($node) -or ![IO.File]::Exists($manager)) {
        throw '找不到 Node.js 或管理器，请检查安装目录。'
    }
    if ($modId -and $nameArgument) {
        $output = & $node $manager 'rename' $modId $nameArgument 2>&1
    } elseif ($modId) {
        $choice = if ($requested) { 'on' } else { 'off' }
        $output = & $node $manager 'toggle' $modId $choice 2>&1
    } else {
        $output = & $node $manager 'list' 2>&1
    }
    if ($LASTEXITCODE -ne 0) { throw ($output -join ' ') }
    $json = ($output -join [Environment]::NewLine) | ConvertFrom-Json
    if (!$json.root -or $null -eq $json.mods -or $json.mods -isnot [array]) { throw '插件列表格式有误。' }
    return $json
}

function Get-PanelColor([string]$hex) { [Drawing.ColorTranslator]::FromHtml($hex) }
$accent = Get-PanelColor '#1367CB'
$muted = Get-PanelColor '#5A6575'
$failed = Get-PanelColor '#AD322F'
$green = Get-PanelColor '#10764C'
$kindLabels = @{exe='独立 EXE'; jar='独立 JAR'; closure='桌宠与主题'; usage='内嵌面板'
    codex='Codex 插件'; skill='技能'; mcp='MCP'; extension='其他扩展'}
$form = [Windows.Forms.Form]::new()
$form.Text = 'Codex 插件管理'
$form.Font = [Drawing.Font]::new('Microsoft YaHei UI', 10)
$form.ForeColor = Get-PanelColor '#1C2533'
$form.BackColor = [Drawing.Color]::White
$form.StartPosition = 'CenterScreen'
$form.ClientSize = [Drawing.Size]::new(920,562)
$form.MinimumSize = [Drawing.Size]::new(790,460)
$form.ShowIcon = $false
$form.KeyPreview = $true

function New-PanelLabel($text, $y, $height) {
    $label = [Windows.Forms.Label]::new()
    $label.SetBounds(22,$y,876,$height)
    $label.Anchor = 'Top, Left, Right'
    $label.Text = $text
    $label.TextAlign = 'MiddleLeft'
    $label.UseMnemonic = $false
    $label.AutoEllipsis = $true
    $label.ForeColor = $muted
    $form.Controls.Add($label)
    return $label
}
function New-PanelButton($text, $x) {
    $btn = [Windows.Forms.Button]::new()
    $btn.SetBounds($x,21,110,34)
    $btn.Anchor = 'Top, Right'
    $btn.Text = $text
    $btn.FlatStyle = 'Flat'
    $btn.FlatAppearance.BorderColor = Get-PanelColor '#D6DCE4'
    $btn.Cursor = [Windows.Forms.Cursors]::Hand
    $form.Controls.Add($btn)
    return $btn
}
$title = New-PanelLabel '插件管理' 16 44
$title.Width = 320
$title.Anchor = 'Top, Left'
$title.ForeColor = $form.ForeColor
$title.Font = [Drawing.Font]::new($form.Font.FontFamily,17,[Drawing.FontStyle]::Bold)
$folder = New-PanelButton '打开 Mods' 666
$folder.Enabled = $false
$rescan = New-PanelButton '重新扫描' 788
$mode = New-PanelLabel '' 64 26
$tip = New-PanelLabel '' 91 25

$grid = [Windows.Forms.DataGridView]::new()
$formatErrors = [Collections.Generic.List[string]]::new()
# A data error is never allowed to open the framework's default modal dialog,
# including during offscreen row measurement. -Check fails on any such error.
$grid.Add_DataError({
    param($sender,$ev)
    $ev.ThrowException = $false
    $ev.Cancel = $true
    $formatErrors.Add(("第 {0} 行，第 {1} 列：{2}" -f ($ev.RowIndex+1),($ev.ColumnIndex+1),$ev.Exception.Message))
})
$grid.SetBounds(24,130,872,310)
$grid.Anchor = 'Top, Bottom, Left, Right'
$grid.AccessibleName = '插件列表'
$grid.AllowUserToAddRows = $false
$grid.AllowUserToDeleteRows = $false
$grid.AllowUserToResizeRows = $false
$grid.ReadOnly = $true
$grid.MultiSelect = $false
$grid.SelectionMode = 'FullRowSelect'
$grid.RowHeadersVisible = $false
$grid.AutoSizeColumnsMode = 'Fill'
$grid.AutoSizeRowsMode = 'AllCellsExceptHeaders'
$grid.RowTemplate.MinimumHeight = 48
$grid.ScrollBars = 'Both'
$grid.BackgroundColor = $form.BackColor
$grid.GridColor = Get-PanelColor '#E4E9F0'
$grid.BorderStyle = 'None'
$grid.CellBorderStyle = 'SingleHorizontal'
$grid.EnableHeadersVisualStyles = $false
$grid.ColumnHeadersBorderStyle = 'None'
$grid.ColumnHeadersHeightSizeMode = 'DisableResizing'
$grid.ColumnHeadersHeight = 38
$grid.ColumnHeadersDefaultCellStyle.BackColor = Get-PanelColor '#F1F4F8'
$grid.ColumnHeadersDefaultCellStyle.ForeColor = $muted
$grid.ColumnHeadersDefaultCellStyle.SelectionBackColor = $grid.ColumnHeadersDefaultCellStyle.BackColor
$grid.ColumnHeadersDefaultCellStyle.Padding = [Windows.Forms.Padding]::new(7,0,7,0)
$grid.DefaultCellStyle.Padding = [Windows.Forms.Padding]::new(7,8,7,8)
$grid.DefaultCellStyle.WrapMode = 'True'
$grid.DefaultCellStyle.ForeColor = $form.ForeColor
$grid.DefaultCellStyle.SelectionForeColor = $form.ForeColor
$grid.DefaultCellStyle.SelectionBackColor = Get-PanelColor '#EEF5FF'
$grid.AlternatingRowsDefaultCellStyle.BackColor = Get-PanelColor '#FAFBFC'
foreach ($spec in @(@('name','插件',23),@('details','说明',33),@('rename','重命名',13),@('status','当前状态',17),@('next','下次启用',14))) {
    $buttonColumn = $spec[0] -in 'rename','next'
    $col = if ($buttonColumn) { [Windows.Forms.DataGridViewButtonColumn]::new() }
           else { [Windows.Forms.DataGridViewTextBoxColumn]::new() }
    $col.ValueType = [string]
    if ($buttonColumn) { $col.FlatStyle = 'Flat'; $col.UseColumnTextForButtonValue = $false }
    $col.Name = $spec[0]
    $col.HeaderText = $spec[1]
    $col.FillWeight = $spec[2]
    $col.MinimumWidth = 104
    $col.SortMode = 'NotSortable'
    if ($buttonColumn -or $col.Name -eq 'status') {
        $col.DefaultCellStyle.Alignment = 'MiddleCenter'
        $col.HeaderCell.Style.Alignment = 'MiddleCenter'
    }
    [void]$grid.Columns.Add($col)
}
$form.Controls.Add($grid)
$hint = New-PanelLabel '默认使用 Mods 中的文件夹名。右键名称或按 F2 可自定义显示名，文件夹保持原名。' 451 26
$pathLabel = New-PanelLabel '' 479 25
$status = New-PanelLabel '' 511 35
foreach ($label in $hint,$pathLabel,$status) { $label.Anchor = 'Bottom, Left, Right' }
$renameLabel = New-PanelLabel '' 450 26
$renameLabel.Anchor = 'Bottom, Left, Right'
$renameInput = [Windows.Forms.TextBox]::new()
$renameInput.AccessibleName = '自定义显示名'
$renameInput.SetBounds(24,481,498,30)
$renameInput.Anchor = 'Bottom, Left, Right'
$form.Controls.Add($renameInput)
$saveName = New-PanelButton '保存' 539
$resetName = New-PanelButton '恢复目录名' 661
$cancelName = New-PanelButton '取消' 783
foreach ($button in $saveName,$resetName,$cancelName) {
    $button.Top = 477
    $button.Anchor = 'Bottom, Right'
}
$editor = @($renameLabel,$renameInput,$saveName,$resetName,$cancelName)
foreach ($control in $editor) { $control.Visible = $false }
$session = @{
    job=$null; handle=$null; id=''; desired=$false; root=''; busy=$false; editing=$null; renaming=$false; summary=''
    observedStamp=''; requestStamp=''; realtime=$false; scannedIds=$null; scanning=$false
}
$timer = [Windows.Forms.Timer]::new()
$timer.Interval = 100
$refresh = [Windows.Forms.Timer]::new()
$refresh.Interval = 5000

function Get-PanelStateStamp {
    try {
        $current = [IO.File]::GetLastWriteTimeUtc([IO.Path]::Combine($baseDir,'state','current.json')).Ticks
        $settings = [IO.File]::GetLastWriteTimeUtc([IO.Path]::Combine($baseDir,'state','settings.json')).Ticks
        return "$current/$settings"
    } catch { return 'unavailable' }
}

function Update-PanelIfChanged {
    if ($Check -or $session.busy -or $session.editing) { return }
    if ($session.observedStamp -ne (Get-PanelStateStamp)) {
        Start-PanelRequest -background
    }
}

function Get-PanelScanSummary($mods) {
    $previous = $session.scannedIds
    $current = [Collections.Generic.HashSet[string]]::new()
    $retained = 0
    foreach ($mod in $mods) {
        if ($mod.detached) { continue }
        if ($current.Add($mod.id) -and $null -ne $previous -and $previous.Contains($mod.id)) { $retained++ }
    }
    $session.scannedIds = $current
    if ($null -eq $previous) { return '' }
    $changes = @()
    if ($current.Count -gt $retained) { $changes += '新增了 ' + ($current.Count - $retained) + ' 个插件' }
    if ($previous.Count -gt $retained) { $changes += '减少了 ' + ($previous.Count - $retained) + ' 个插件' }
    if (!$changes.Count) { $changes += '没有插件增减' }
    return '目录中的插件加载完成，较上次' + ($changes -join '、') + '。'
}

function Test-PanelSwitchOn($mod) {
    return [bool]$mod.enabled -or ($session.realtime -and $mod.state -in 'running','loading')
}

function Test-PanelSwitchAvailable($mod) {
    return $mod.state -ne 'stopping' -and ((!$mod.detached -and $mod.ready) -or ($session.realtime -and (Test-PanelSwitchOn $mod)))
}

function Open-PanelRename([int]$index) {
    if ($session.busy -or $session.editing -or $index -lt 0 -or $index -ge $grid.Rows.Count) { return }
    $mod = $grid.Rows[$index].Tag
    if (!$mod.id -or $mod.detached -or $mod.state -eq 'stopping') { return }
    $session.editing = $mod
    $grid.CurrentCell = $grid.Rows[$index].Cells['rename']
    $grid.Enabled = $false
    $rescan.Enabled = $false
    $hint.Visible = $false
    $pathLabel.Visible = $false
    $renameLabel.Text = '原始名称    ' + $mod.folderName
    $renameInput.Text = $mod.name
    foreach ($control in $editor) {
        $control.Enabled = $true
        $control.Visible = $true
    }
    $resetName.Enabled = [bool]$mod.customName
    $status.Text = '请输入 1 至 64 个字符。按 Enter 保存，按 Esc 取消。「恢复目录名」将重新跟随文件夹名。'
    $status.ForeColor = $muted
    [void]$renameInput.Focus()
    $renameInput.SelectAll()
}

function Close-PanelRename {
    $session.editing = $null
    foreach ($control in $editor) { $control.Visible = $false }
    $hint.Visible = $true
    $pathLabel.Visible = $true
    $grid.Enabled = $true
    $rescan.Enabled = $true
    $status.Text = $session.summary
    $status.ForeColor = $muted
    [void]$grid.Focus()
}

function Save-PanelRename([bool]$reset) {
    if (!$session.editing -or $session.busy -or $Check) { return }
    $newName = if ($reset) { '' } else { $renameInput.Text.Trim() }
    # Count UTF-32 characters so a surrogate pair uses just one slot.
    if (!$reset -and (!$newName -or [Text.Encoding]::UTF32.GetByteCount($newName) -gt 256)) {
        $status.Text = '显示名需要 1 至 64 个字符。'
        $status.ForeColor = $failed
        [void]$renameInput.Focus()
        return
    }
    Start-PanelRequest -modId $session.editing.id -nameArgument (ConvertTo-PanelNameArgument $newName)
}

function Show-PanelData($catalog) {
    $formatErrors.Clear()
    $session.root = [string]$catalog.root
    $session.realtime = $catalog.realtime -eq $true
    $grid.Columns['next'].HeaderText = if ($session.realtime) { '即时启停' } else { '下次启用' }
    $tip.Text = if ($session.realtime) { '点击开关即可启停插件，无需重启 Codex。选择会自动保存。' }
                else { '关闭窗口不等于退出。若 ChatGPT 仍在系统托盘中，请右键单击图标并选择「退出」。' }
    $pathLabel.Text = 'Mods 目录   ' + $session.root
    $folder.Enabled = $true
    $desktopLabel = if ($catalog.version) { 'Codex ' + $catalog.version } else { 'Codex' }
    if ($catalog.standaloneOnly) {
        $mode.Text = $desktopLabel + ' 的内嵌接口不可用。本次仅加载独立程序，原有插件开关已保留。'
        $mode.ForeColor = Get-PanelColor '#925707'
    } elseif ($session.realtime) {
        $mode.Text = '已连接带插件的 ' + $desktopLabel + '。点击最右列，或选中开关后按空格键。'
        $mode.ForeColor = $green
    } elseif ($catalog.managed) {
        $mode.Text = $desktopLabel + ' 已启动，当前仅能更改下次启动的开关。'
        $mode.ForeColor = $accent
    } else {
        $mode.Text = '如更新后自动打开了普通版，请完全退出 ChatGPT，再通过「Codex（带插件）」重新打开。'
        $mode.ForeColor = Get-PanelColor '#925707'
    }
    # A periodic status refresh should not move the current row or scroll the list.
    $previousTop = $grid.FirstDisplayedScrollingRowIndex
    $currentId = $grid.CurrentRow.Tag.id
    $currentColumn = $grid.CurrentCell.ColumnIndex
    $current = $null
    $grid.Rows.Clear()
    $count = 0
    $detached = 0
    $selected = $null
    $loading = $false
    foreach ($mod in $catalog.mods) {
        $row = $grid.Rows[$grid.Rows.Add()]
        $row.Tag = $mod
        $row.Cells['name'].Value = [string]$mod.name
        $row.Cells['name'].ToolTipText = '右键或按 F2 更改显示名'
        $row.Cells['rename'].Value = '重命名'
        $row.Cells['rename'].Style.BackColor = $form.BackColor
        $row.Cells['rename'].Style.ForeColor = $accent
        $row.Cells['rename'].ToolTipText = '更改显示名或恢复目录名'
        $parts = @()
        if ($mod.customName) { $parts += '原始名称  ' + $mod.folderName }
        if ($mod.detached) {
            $parts += '已移出目录'
            $detached++
        } elseif ($mod.isNew) { $parts += '新发现' }
        if ($mod.detached -or $mod.state -eq 'stopping') {
            $row.Cells['rename'].Value = '—'
            $row.Cells['rename'].Style.ForeColor = $muted
            $row.Cells['rename'].ToolTipText = $row.Cells['name'].ToolTipText = ''
        }
        if ($mod.description) { $parts += [string]$mod.description }
        if ($mod.entry) {
            $kind = $kindLabels[[string]$mod.kind]
            $parts += if ($kind) { "$kind · " + $mod.entry } else { [string]$mod.entry }
        }
        if ($mod.error) { $parts += [string]$mod.error }
        $row.Cells['details'].Value = $parts -join [Environment]::NewLine
        $row.Cells['details'].Style.ForeColor = $muted
        $stateCell = $row.Cells['status']
        $stateCell.Value = [string]$mod.statusText
        if ($mod.state -in 'failed','invalid','exited','timeout') {
            $stateCell.Style.ForeColor = $failed
            $row.Cells['details'].Style.ForeColor = $failed
        } elseif ($mod.state -eq 'running') {
            $stateCell.Style.ForeColor = $green
        } elseif ($mod.state -in 'pending','loading','stopping') {
            $stateCell.Style.ForeColor = $accent
            if ($mod.state -in 'loading','stopping') { $loading = $true }
        } else {
            $stateCell.Style.ForeColor = $muted
        }
        if (Test-PanelSwitchAvailable $mod) {
            $on = Test-PanelSwitchOn $mod
            $row.Cells['next'].Value = if ($session.realtime) { if ($on) { '停用' } else { '启用' } }
                                       elseif ($on) { '已开启' } else { '已关闭' }
            $row.Cells['next'].Style.ForeColor = if ($on) { $green } else { $muted }
            $row.Cells['next'].Style.BackColor = if ($on) { Get-PanelColor '#EBF8F1' } else { Get-PanelColor '#F5F7FB' }
            $row.Cells['next'].ToolTipText = if ($session.realtime) { '单击或按空格键即时启停并保存开关' }
                                              else { '单击或按空格键切换，下次启动生效' }
        } else {
            $row.Cells['next'].Value = if ($mod.state -eq 'stopping') { '请稍候' } else { '不可用' }
            $row.Cells['next'].Style.ForeColor = $muted
        }
        if (($session.realtime -and $mod.running) -or (!$session.realtime -and $mod.enabled)) { $count++ }
        foreach ($column in 'details','rename','status','next') {
            $row.Cells[$column].Style.SelectionForeColor = $row.Cells[$column].Style.ForeColor
        }
        if ($session.id -eq $mod.id) { $selected = $row }
        if ($currentId -and $currentId -eq $mod.id) { $current = $row }
    }
    $grid.ClearSelection()
    if ($formatErrors.Count) { throw ($formatErrors -join ' / ') }
    $status.ForeColor = $muted
    $totals = if ($session.realtime) { "$count 个运行中" } else { "下次启用 $count 个" }
    $status.Text = '共 ' + $grid.Rows.Count + ' 个插件    ·    ' + $totals
    if ($detached) { $status.Text += "    ·    $detached 个已移出目录" }
    if (!$grid.Rows.Count) { $status.Text = '尚未发现插件。请将插件文件夹、EXE 或 JAR 放入 Mods，再重新扫描。' }
    $session.summary = $status.Text
    if (!$session.id) {
        if ($session.scanning) {
            $delta = Get-PanelScanSummary $catalog.mods
            if ($delta) { $status.Text = $delta + '    目录内共 ' + $session.scannedIds.Count + ' 个插件' }
        }
        if ($current) { $grid.CurrentCell = $current.Cells[$currentColumn] }
        if ($previousTop -ge 0 -and $previousTop -lt $grid.Rows.Count) {
            $grid.FirstDisplayedScrollingRowIndex = $previousTop
        }
    } else {
        if ($session.renaming) {
            if ($selected) {
                $grid.CurrentCell = $selected.Cells['rename']
                $status.Text = $(if ($selected.Tag.customName) { '已保存显示名。' } else { '已恢复目录名。' }) + '    ' + $status.Text
                $status.ForeColor = $green
            } else { $status.Text = '找不到该插件，请重新扫描。' }
        } elseif (!$selected -and !$session.desired) {
            $status.Text = '已从运行列表移除。    ' + $status.Text
        } elseif ($session.realtime -and !$session.desired -and $selected.Tag.state -eq 'running' -and !$selected.Tag.enabled) {
            $grid.CurrentCell = $selected.Cells['next']
            $status.Text = '插件仍在运行。下次启动时将不再自动启用。'
            $status.ForeColor = $failed
        } elseif ($selected -and $selected.Tag.enabled -eq $session.desired) {
            $grid.CurrentCell = $selected.Cells['next']
            $message = if ($session.realtime) { '开关已保存。' } else { '已保存，下次启动生效。' }
            $status.Text = $message + '    ' + $status.Text
            $status.ForeColor = $green
        } else { $status.Text = '未更改插件开关。    ' + $status.Text }
    }
    $refresh.Interval = if ($loading) { 2000 } else { 5000 }
    $session.observedStamp = $session.requestStamp
    $refresh.Enabled = !$Check
}

function Complete-PanelRequest {
    if (!$session.handle.IsCompleted) { return }
    $timer.Stop()
    try {
        $result = $session.job.EndInvoke($session.handle)
        if ($session.job.HadErrors) { throw $session.job.Streams.Error[0] }
        if ($result.Count -ne 1) { throw '管理器没有返回有效的插件列表。' }
        if ($session.renaming) { Close-PanelRename }
        Show-PanelData $result[0]
    } catch {
        $status.ForeColor = $failed
        $status.Text = '操作失败。' + $_.Exception.GetBaseException().Message
        if ($Check) { throw }
    } finally {
        $session.job.Dispose()
        $session.job = $null
        $session.busy = $false
        $grid.Enabled = !$session.editing
        $rescan.Enabled = !$session.editing
        if ($session.editing) {
            foreach ($control in $editor) { $control.Enabled = $true }
            $resetName.Enabled = [bool]$session.editing.customName
            [void]$renameInput.Focus()
        }
        $form.UseWaitCursor = $false
    }
}

function Start-PanelRequest([string]$modId='', [bool]$requested=$false, [string]$nameArgument='', [switch]$background) {
    if ($session.busy -or ($Check -and $modId)) { return }
    $session.id = $modId
    $session.desired = $requested
    $session.renaming = [bool]$nameArgument
    $session.scanning = !$background -and !$modId
    $session.busy = $true
    # Capture before reading so a concurrent change during the scan triggers another refresh.
    if (!$Check) { $session.requestStamp = Get-PanelStateStamp }
    if (!$background) {
        $status.ForeColor = $muted
        $status.Text = if ($nameArgument) { '正在保存显示名…' }
                       elseif ($modId) { '正在保存… 如有确认窗口，请核对程序路径。' }
                       else { '正在扫描 Mods…' }
        $form.UseWaitCursor = $true
        $grid.Enabled = $false
        $rescan.Enabled = $false
        if ($session.editing) { foreach ($control in $editor) { $control.Enabled = $false } }
    }
    $session.job = [PowerShell]::Create()
    [void]$session.job.AddScript($readCatalog.ToString()).AddArgument($baseDir).AddArgument($modId).AddArgument($requested).AddArgument($nameArgument)
    $session.handle = $session.job.BeginInvoke()
    if ($Check) {
        [void]$session.handle.AsyncWaitHandle.WaitOne()
        Complete-PanelRequest
    } else { $timer.Start() }
}
function Switch-PanelRow([int]$index) {
    if ($index -lt 0 -or $index -ge $grid.Rows.Count -or $Check -or $session.editing) { return }
    $mod = $grid.Rows[$index].Tag
    if ($mod.id -and (Test-PanelSwitchAvailable $mod)) { Start-PanelRequest $mod.id (!(Test-PanelSwitchOn $mod)) }
}

try {
    if ($Check) {
        Start-PanelRequest
        $rows = @(foreach ($row in $grid.Rows) {
            foreach ($cell in $row.Cells) { [void]$cell.FormattedValue }
            $canToggle = Test-PanelSwitchAvailable $row.Tag
            [ordered]@{
                id = $row.Tag.id
                name = $row.Cells['name'].Value
                details = $row.Cells['details'].Value
                rename = [string]$row.Cells['rename'].FormattedValue
                status = $row.Cells['status'].Value
                enabled = $canToggle -and [bool]$row.Tag.enabled
                action = [string]$row.Cells['next'].FormattedValue
                canToggle = $canToggle
            }
        })
        if ($formatErrors.Count) { throw ($formatErrors -join ' / ') }
        [Console]::WriteLine((ConvertTo-Json -Compress -Depth 6 -InputObject ([ordered]@{
            title=$title.Text; root=$session.root; mode=$mode.Text; tip=$tip.Text; hint=$hint.Text
            status=$status.Text; columns=@($grid.Columns | ForEach-Object { $_.HeaderText }); rows=$rows
        })))
    } else {
        $timer.Add_Tick({ Complete-PanelRequest })
        $refresh.Add_Tick({ Update-PanelIfChanged })
        $rescan.Add_Click({ Start-PanelRequest })
        $grid.Add_CellMouseClick({ param($sender,$eventArgs)
            if ($eventArgs.RowIndex -lt 0 -or $eventArgs.ColumnIndex -lt 0) { return }
            $column = $grid.Columns[$eventArgs.ColumnIndex].Name
            if (($eventArgs.Button -eq 'Left' -and $column -eq 'rename') -or
                ($eventArgs.Button -eq 'Right' -and $column -eq 'name')) {
                Open-PanelRename $eventArgs.RowIndex
            } elseif ($eventArgs.Button -eq 'Left' -and $column -eq 'next') {
                Switch-PanelRow $eventArgs.RowIndex
            }
        })
        $grid.Add_KeyDown({ param($sender,$eventArgs)
            if (!$grid.CurrentCell) { return }
            $column = $grid.CurrentCell.OwningColumn.Name
            if ($eventArgs.KeyCode -eq 'F2' -or ($eventArgs.KeyCode -in 'Space','Enter' -and $column -eq 'rename')) {
                $eventArgs.SuppressKeyPress = $true
                Open-PanelRename $grid.CurrentCell.RowIndex
            } elseif ($eventArgs.KeyCode -in 'Space','Enter' -and $column -eq 'next') {
                $eventArgs.SuppressKeyPress = $true
                Switch-PanelRow $grid.CurrentCell.RowIndex
            }
        })
        $saveName.Add_Click({ Save-PanelRename $false })
        $resetName.Add_Click({ Save-PanelRename $true })
        $cancelName.Add_Click({ Close-PanelRename })
        $form.Add_KeyDown({ param($sender,$eventArgs)
            if (!$session.editing -or $session.busy) { return }
            if ($eventArgs.KeyCode -eq 'Escape') {
                $eventArgs.SuppressKeyPress = $true
                Close-PanelRename
            } elseif ($renameInput.Focused -and $eventArgs.KeyCode -eq 'Enter') {
                $eventArgs.SuppressKeyPress = $true
                Save-PanelRename $false
            }
        })
        $folder.Add_Click({
            try {
                if (![IO.Directory]::Exists($session.root)) { throw 'Mods 目录不存在，请重新扫描。' }
                Start-Process -FilePath (Join-Path $env:SystemRoot 'explorer.exe') -ArgumentList ('"' + $session.root + '"')
            } catch { $status.Text = $_.Exception.Message; $status.ForeColor = $failed }
        })
        $form.Add_FormClosing({ param($sender,$eventArgs)
            if ($session.busy -and $session.id) { $eventArgs.Cancel = $true }
        })
        $form.Add_Shown({ Start-PanelRequest })
        [void]$form.ShowDialog()
    }
} finally {
    $refresh.Dispose()
    $timer.Dispose()
    if ($session.job) { $session.job.Dispose() }
    $form.Dispose()
}
