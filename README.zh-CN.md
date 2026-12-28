# Codex 插件管理系统

在 Windows 11 的 Codex 设置页里启停本地插件。通过管理器启动后，可以一边使用 Codex，一边打开或关闭某个插件，无需重启客户端。管理器会保存开关，并显示插件当前是否正在运行。

**[下载 1.0.2 Windows x64 安装包][download]** · [版本说明与 SHA-256 校验值][release] · [English](./README.md)

## 安装或升级

准备 Windows 11 x64、已登录的[带 Codex 的 ChatGPT 桌面版](https://chatgpt.com/download/)和 [Node.js 22 或更高版本](https://nodejs.org/zh-cn/download)。安装器使用系统的 Windows PowerShell 5.1 和 64 位 .NET Framework 编译器，无需安装 npm 依赖。

1. 保存工作，从系统托盘正常退出 ChatGPT，关闭独立管理窗口。升级时也需要退出这一次。请保留原来的插件和设置。
2. 核对 [ZIP 的 SHA-256][release]，完整解压，在当前 Windows 用户下运行 **Install.cmd**。若 Windows 拦截脚本，确认来源可信、校验值一致后，可在 ZIP 属性中选择「解除锁定」并重新解压。
3. 按需勾选**同时配置开源用量插件**，默认不勾选。首次安装不勾选时，`Mods` 为空。已有 0.4.0 用量插件的用户请勾选一次，安装器会为兼容的旧版升级即时停用支持，保留原开关和数据。
4. 从桌面或开始菜单打开 **Codex（带插件）**。按 **Ctrl + Alt + M**，或进入「设置 → 应用 → 插件管理」。

另一个快捷方式 **Codex 插件管理** 可单独打开管理窗口。原版 ChatGPT 快捷方式仍可正常使用。如果普通版已经打开，管理器会保留当前会话并打开独立窗口。此时开关只保存到下次启动。要即时启停，请正常退出后从 **Codex（带插件）** 进入。

![插件管理页离线预览，使用示例数据](ui/preview.png)

## 添加和控制插件

1. 点击「打开目录」。建议每个插件单独建一个文件夹，放入 EXE 或可运行的 JAR 及其依赖。也可直接放入单个 EXE 或 JAR。运行 JAR 需要能从 `PATH` 找到 `javaw.exe`。
2. 点击「重新扫描」。管理器重新读取入口和配置，并与当前窗口上次成功扫描的结果比较。新增和减少分别计数，即使总数相同也能看出替换。提示「没有插件增减」时，配置修改仍会刷新。管理器不会定时遍历 `Mods`。
3. 新导入的独立程序默认关闭。打开「即时启停」前请核对程序路径和参数，只运行可信程序。更换入口文件或参数后需重新确认。查看「当前状态」确认实际运行结果。
4. 关闭开关会立即请求插件退出。如果独立程序未响应，管理器会先征求同意，再强制停止本次由它启动的进程。强停可能丢失未保存的工作。移出目录但仍在运行的插件也可以停用。

每个插件目录顶层只有一个 EXE 或 JAR 时会自动识别。有多个程序、嵌套入口或启动参数时，可在该目录创建 UTF-8 的 `mod.json`。入口使用目录内的相对路径，每个参数单独写成一个字符串。

```json
{
  "entry": "bin/Helper.exe",
  "args": ["--compact"],
  "description": "独立辅助窗口"
}
```

右键名称或点击「重命名」可修改显示名，磁盘目录保持原样。选择「恢复目录名」可重新跟随目录名称。

## 可选用量插件与其他格式

安装包随附 [JiaYang-BUAA 的 Codex Desktop Usage Monitor Windows 3.3.8][monitor]（[MIT 许可](vendor/usage-3.3.8/LICENSE) · [第三方声明](vendor/usage-3.3.8/NOTICE.md)）。首次添加时自动启用。打开对话，在输入框旁查看用量条，再试着关闭和打开插件，便可验证接入效果。

安装器会先检查 `Mods`。它用插件标识、上游来源、入口与配套文件识别已有副本，再校验文件内容。改目录名或显示名不会触发重复安装。不勾选时保留文件原状。勾选后按以下规则处理。

- 复用已登记的兼容版本，保留开关、别名和数据。登记丢失时，如果与随包版本及预期数据路径完全匹配，可恢复登记，默认关闭。
- 已核对的主副本之外，内容完全一致且未登记的多余副本会移到 `ModManager\backup`，可以找回。
- 内容不同、多份已登记或无法验证时，安装器列出位置并停止。请保留要用的版本，将其他副本备份到 `Mods` 外，再重新运行安装器。若当前只是要升级管理器，可以取消勾选。

运行时，用量插件会读取本机 Codex 会话和额度数据、在本地保存用量历史，并可联网查询官方额度和社区预测。首次使用随包版本时，数据保存在 `ModManager\state\usage`。升级已有便携版会沿用原数据目录。

EXE 和 JAR 作为独立程序运行。嵌入桌面界面需要专用适配器和兼容版本。安装包提供可露希尔的适配器，需另备兼容程序。官方市场插件、Skill、MCP 服务以及 Codlet、Codex++ 扩展请按各自宿主的说明安装。

## 让 Codex 帮忙配置

将安装包里的 [`skills/codex-plugin-setup`](skills/codex-plugin-setup/SKILL.md) 整个文件夹复制到 `%USERPROFILE%\.codex\skills\`，或将[独立 Skill 压缩包](https://github.com/litmusna/codex-mod-installer/releases/download/v1.0.2/codex-plugin-setup-v1.0.2.zip)解压到同一位置。若自定义了 `CODEX_HOME`，请放进该目录下的 `skills`。如果之前装过 `codex-mod-installer`，可将旧目录移到技能目录外备份，避免两个 Skill 重复响应。新建会话后试试这条指令。

> 使用 $codex-plugin-setup 检查这个插件包，把 bin/Helper.exe 作为入口，参数为 --compact，导入后保持关闭。

## 安装位置与恢复

请让代理在运行桌面版的同一台电脑、同一个 Windows 用户下操作。下列两个目录同级，切换项目、ChatGPT 账号或 `CODEX_HOME` 不会改变它们。

| 位置 | 内容 |
| --- | --- |
| `%LOCALAPPDATA%\Codex\ModManager` | 启动器、管理器、设置和日志 |
| `%LOCALAPPDATA%\Codex\Mods` | 本地插件及各自的 `mod.json` |

本项目为独立开发。管理器核验当前 Windows 用户注册的 `OpenAI.Codex` 桌面程序，通过本机调试连接访问它启动的客户端界面，不修改官方安装包。插件以当前用户权限运行。桌面版更新可能影响内嵌入口。若只能核验主进程，管理器会打开独立窗口，本次仅运行独立程序。

- 排查启动问题时，查看 `%LOCALAPPDATA%\Codex\ModManager\state\manager.log`。分享日志前请隐去个人路径和敏感信息。
- 要移除快捷方式，请退出客户端和管理器，再运行 **restore.cmd**。插件和设置会保留。要删除管理器，请先备份 `state\settings.json` 和用量数据，再只移除 `%LOCALAPPDATA%\Codex\ModManager`。

## 从源码验证

在 Windows 上运行 `npm ci` 和 `npm test`。用 `npm run test:browser` 检查离线界面（需 Chrome 或 Edge），用 `npm run test:apps` 检查示例程序（需 JDK）。运行 `npm run package:windows` 生成管理器和 Skill 两个 ZIP，再运行 `npm run test:package` 验证隔离安装。

[download]: https://github.com/litmusna/Codex-Plugin-Management-System/releases/download/v1.0.2/Codex-Plugin-Management-System-v1.0.2-win-x64.zip
[release]: https://github.com/litmusna/Codex-Plugin-Management-System/releases/tag/v1.0.2
[monitor]: https://github.com/JiaYang-BUAA/Codex-Desktop-Usage-Monitor-Windows/tree/v3.3.8
