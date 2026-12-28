#requires -Version 5.1
param([switch]$Check, [int]$Detected=0)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()
$form = New-Object Windows.Forms.Form
try {
    $form.Text = '安装 Codex 插件管理系统 1.0.2'
    $form.Font = New-Object Drawing.Font('Microsoft YaHei UI', 10)
    $form.StartPosition = 'CenterScreen'
    $form.FormBorderStyle = 'FixedDialog'
    $form.MinimizeBox = $false
    $form.MaximizeBox = $false
    $form.AutoSize = $true
    $form.AutoSizeMode = 'GrowAndShrink'
    $layout = New-Object Windows.Forms.FlowLayoutPanel
    $layout.FlowDirection = 'TopDown'
    $layout.WrapContents = $false
    $layout.AutoSize = $true
    $layout.AutoSizeMode = 'GrowAndShrink'
    $layout.Padding = New-Object Windows.Forms.Padding(20)
    $form.Controls.Add($layout)
    $width = [int]($form.Font.Height * 25)
    function Add-InstallExplanation([string]$message) {
        $label = New-Object Windows.Forms.Label
        $label.Text = $message
        $label.AutoSize = $true
        $label.MaximumSize = New-Object Drawing.Size($width, 0)
        $label.Margin = New-Object Windows.Forms.Padding(3, 5, 3, 9)
        $layout.Controls.Add($label)
    }
    Add-InstallExplanation '将为当前 Windows 用户安装管理器，并在桌面和开始菜单创建快捷方式。安装不会关闭正在运行的应用。'
    $usage = New-Object Windows.Forms.CheckBox
    $usage.Text = '同时配置开源用量插件 Codex Desktop Usage Monitor Windows'
    $usage.AutoSize = $true
    $usage.MaximumSize = New-Object Drawing.Size($width, 0)
    $usage.Checked = $false
    $layout.Controls.Add($usage)
    Add-InstallExplanation '可选 · JiaYang-BUAA 发布的 3.3.8 版，已随安装包提供。首次添加时自动启用。打开“Codex（带插件）”并进入对话，在输入框旁查看用量条，即可验证管理器是否成功接入。'
    Add-InstallExplanation '插件运行时会读取本机 Codex 会话和额度数据，在本机保存用量历史，并可联网查询官方额度和社区预测。仅在信任该插件时勾选。'
    if ($Detected -gt 0) {
        Add-InstallExplanation "在 Mods 中检测到 $Detected 份可能的用量插件。勾选后将校验并复用兼容版本，保留原开关和数据。旧版可升级为即时停用。"
        if ($Detected -gt 1) {
            Add-InstallExplanation '勾选后，完全一致且未登记的多余副本将移至 ModManager 的 backup 目录。若内容不同或多份已登记，安装会暂停并列出位置，供你选择保留哪一份。'
        }
    } else {
        Add-InstallExplanation '安装前会核对 Mods 中的已有插件，避免重复添加。重装时保留原开关和数据。'
    }
    $buttons = New-Object Windows.Forms.FlowLayoutPanel
    $buttons.AutoSize = $true
    $buttons.FlowDirection = 'RightToLeft'
    $buttons.Anchor = 'Right'
    $ok = New-Object Windows.Forms.Button
    $ok.Text = '安装'
    $ok.AutoSize = $true
    $ok.DialogResult = 'OK'
    $cancel = New-Object Windows.Forms.Button
    $cancel.Text = '取消'
    $cancel.AutoSize = $true
    $cancel.DialogResult = 'Cancel'
    $buttons.Controls.AddRange(@($ok, $cancel))
    $layout.Controls.Add($buttons)
    $form.AcceptButton = $ok
    $form.CancelButton = $cancel
    if (!$Check -and $form.ShowDialog() -ne [Windows.Forms.DialogResult]::OK) {
        [Console]::WriteLine('cancel')
    } elseif ($usage.Checked) {
        [Console]::WriteLine('usage')
    } else {
        [Console]::WriteLine('manager')
    }
} finally { $form.Dispose() }
