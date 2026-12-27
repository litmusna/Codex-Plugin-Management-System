# Codex 插件管理系统

在 Windows 11 上统一管理随 Codex 启动的 EXE 和 JAR 程序。参考《杀戮尖塔》《逃离鸭科夫》的模组管理思路整了一个“插件管理”插件，可以自定义插件名称、查看本次运行状态，并选择下次启动时启用哪些插件。

**[下载 0.4.0 Windows x64 安装包](https://github.com/litmusna/Codex-Plugin-Management-System/releases/download/v0.4.0/Codex-Plugin-Management-System-v0.4.0-win-x64.zip)** · [版本说明与校验值](https://github.com/litmusna/Codex-Plugin-Management-System/releases/tag/v0.4.0) · [English](./README.md)

## 第一次使用

准备一台 Windows 11 x64 电脑，先安装并登录[带 Codex 的 ChatGPT 桌面版](https://chatgpt.com/download/)，需要 [Node.js 22 或更高版本](https://nodejs.org/zh-cn/download)。安装器会使用系统的 Windows PowerShell 5.1 和 64 位 .NET Framework 编译器，无需安装 npm 依赖。

1. 保存工作，从系统托盘彻底退出 ChatGPT。（可能也需要在任务管理器搜索chatgpt，关闭关联的正在运行的程序，直到无法搜索到更多程序）
2. 下载上面的 ZIP 并完整解压。进入解压后的文件夹，运行 **Install.cmd**。安装器会在本机编译启动器，并在桌面和开始菜单各创建两个快捷方式。
3. 打开 **Codex（带插件）**。在主窗口按 **Ctrl + Alt + M**，也可以从「设置 → 应用 → 插件管理」进入，入口位于「常规」上方。
4. 点击「打开目录」。新安装的 `%LOCALAPPDATA%\Codex\Mods` 是空的。每个插件建一个子目录，将要启动的 EXE 或可运行的 JAR 和依赖文件放进去。JAR 需要可通过 PATH 找到的 `javaw.exe`。
5. 点击「重新扫描」，打开对应插件的「下次启动」开关，核对文件和参数再确认。彻底退出 ChatGPT 后重新打开 **Codex（带插件）**，回到管理页查看「当前状态」。无需重启电脑。

**Codex 插件管理** 可以单独打开管理窗口。原版 ChatGPT 入口仍按普通方式启动。如果已打开普通版，管理器会保留当前会话，先打开独立管理窗口。

![离线演示，使用模拟插件](ui/preview.png)

## 添加插件

目录里只有一个 EXE 或 JAR 时会自动识别。多个入口、嵌套目录或自定义参数可用 `mod.json` 指定，示例见[英文说明](./README.md#configuration-example)。右键名称或点击「重命名」即可修改显示名，选择「恢复目录名」可重新跟随文件夹名称。

这里只分发管理器，预览中的插件仅为示例。普通 EXE 和 JAR 作为独立程序运行。要将第三方功能嵌入桌面界面，需要对应的适配器和兼容版本。可露希尔和用量监视器的第三方程序不随包分发。

## 使用与恢复

本项目为独立开发，使用本机调试连接访问它所启动的客户端界面，不修改官方安装包。只在受信任的电脑上使用，插件会以当前用户的权限运行。客户端更新可能影响内嵌入口或个别插件。

* 如果 Windows 阻止已下载的脚本，请先核对发布页的 SHA-256 校验值。确认来源可信后，若 ZIP 的属性页显示「解除锁定」，可在解压前选择它。
* 遇到启动问题，可打开独立管理窗口，并查看 `%LOCALAPPDATA%\Codex\ModManager\state\manager.log`。
* 要撤销快捷方式，请彻底退出客户端后运行 **restore.cmd**。插件和设置会保留。如需删除管理器，请先备份设置，退出后只移除 `%LOCALAPPDATA%\Codex\ModManager`。
