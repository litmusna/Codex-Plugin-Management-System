# Codex Plugin Management System

Manage local EXE and JAR mods for Codex in the ChatGPT desktop app on Windows 11. Rename mods and choose which ones run at the next launch.

**[Download v0.4.0 for Windows 11 x64](https://github.com/litmusna/Codex-Plugin-Management-System/releases/download/v0.4.0/Codex-Plugin-Management-System-v0.4.0-win-x64.zip)** · [Release notes and checksum](https://github.com/litmusna/Codex-Plugin-Management-System/releases/tag/v0.4.0) · [中文使用说明](README.zh-CN.md)

## First use

You need Windows 11 x64, the [ChatGPT desktop app with Codex](https://chatgpt.com/download/) installed for your Windows account, and [Node.js 22 or later](https://nodejs.org/en/download). Open ChatGPT once and sign in. The installer uses Windows PowerShell 5.1 and the 64-bit .NET Framework compiler included with standard Windows 11 installations. No npm packages are required to install the manager.

1. **Close ChatGPT completely.** Save your work and quit from the system tray if the app is still running.
2. **Extract the release ZIP** to a local folder. Open it and double-click **Install.cmd**. The installer builds the launcher locally and creates two shortcuts on your desktop and in the Start menu. Use your normal Windows account.
3. **Open Codex（带插件）** (Codex with mods). In the main window, press **Ctrl + Alt + M**, or open **Settings → Application → 插件管理** (Plugin Management) above General. The v0.4.0 interface and shortcut labels are in Chinese.
4. **Add a trusted mod.** Click **打开目录** (Open folder). Create one folder per mod under `%LOCALAPPDATA%\Codex\Mods` and put its EXE or runnable JAR there with its dependencies. The initial folder is empty. JARs require a compatible Java runtime with `javaw.exe` on PATH.
5. **Click 重新扫描** (Rescan). Turn on **下次启动** (Next launch) and check the file and arguments in the confirmation prompt. Fully quit ChatGPT, then reopen **Codex（带插件）**. Check **当前状态** (Current status) in the manager.

The **Codex 插件管理** shortcut opens the standalone manager. The original ChatGPT shortcut still starts the ordinary app. If ChatGPT is already running outside the manager, the managed shortcut opens the standalone panel and leaves your session running. A Windows restart is unnecessary.

![Offline preview with three example mods, rename controls, current status and next-launch switches](ui/preview.png)

*The preview uses sample data. No third-party mods, personal settings, histories or credentials are included.*

## How mods work

A folder with one EXE or JAR at its top level needs no configuration. You can also drop a single EXE or JAR directly into `Mods`. For a nested program, multiple executables, or arguments, add a UTF-8 `mod.json` inside that mod's folder.

```json
{
  "entry": "bin/Helper.exe",
  "args": ["--compact"],
  "description": "Example local helper"
}
```

- The folder name is the default display name. Click **重命名** (Rename) or right-click the name to set an alias. **恢复目录名** restores the folder name. Renaming a mod in the manager leaves the folder intact.
- New programs start disabled. Only enable programs you trust. They run with your Windows account's permissions. Changes to the tracked executable or its arguments require confirmation again.
- Ordinary programs run alongside ChatGPT. Integrating a tool into the desktop UI requires a compatible adapter. The two optional adapters in this source tree target specific third-party builds. Their programs are distributed separately and are not required for installation.

## Compatibility and recovery

This is an independent project. It uses a local debugging connection to the desktop process it launches. That connection can access the app interface. Use it only on a trusted computer. The manager leaves the official Windows app package intact. Changes to the desktop app can affect the in-app menu or individual integrations.

| Symptom | What to check |
| --- | --- |
| The installer cannot find Node.js | Install Node.js 22+ and open a new terminal. Check `node --version`, then run the installer again. |
| Windows blocks a downloaded script | Verify the ZIP against the release checksum. If you trust the download and Windows shows **Properties → Unblock** on the ZIP, unblock it before extracting again. Follow your organization's script policy. |
| The manager is missing after restart | Exit ChatGPT from the tray, then use **Codex（带插件）**. Try **Ctrl + Alt + M** in the main window. |
| A mod fails or exits | Check the standalone panel and `%LOCALAPPDATA%\Codex\ModManager\state\manager.log`. Confirm that the program runs independently. |

To remove the managed shortcuts, quit ChatGPT and run **restore.cmd**. It keeps your mods and settings. To remove the manager files too, back up your settings and remove only `%LOCALAPPDATA%\Codex\ModManager` after it exits. Your `Mods` folder is separate.

## Development

From a source checkout on Windows, run `npm ci --ignore-scripts` and `npm test`. Use `npm run test:browser` for the isolated browser preview and `npm run test:apps` for the EXE and JAR fixtures (requires a JDK). Build the distribution with `npm run package:windows` and run `npm run test:package` against that local build. The package test uses a simulated desktop registration and temporary shortcuts.
