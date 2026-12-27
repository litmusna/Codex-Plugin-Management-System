# Codex Plugin Management System

This plugin manages the programs that start with Codex on Windows 11. It supports Windows executables (EXE files) and Java archives (JAR files).

The mod managers for *Slay the Spire* and *Escape from Duckov* inspired this plugin. You can rename a mod, see its current status, and choose which mods start with Codex.

**[Download v0.4.0 for Windows 11 x64][download]** · [Release notes and checksum][release] · [中文使用说明](./README.zh-CN.md)

## First use

You need Windows 11 x64 and [Node.js 22 or later](https://nodejs.org/en/download). The installer uses Windows PowerShell 5.1 and the 64-bit .NET Framework compiler on your computer. You do not need to install npm packages.

### Before installation

1. Install the [ChatGPT desktop app with Codex](https://chatgpt.com/download/).
2. Sign in to ChatGPT.
3. Save your work.
4. Exit ChatGPT from the Windows system tray.

If ChatGPT does not exit, use Task Manager.

1. In Task Manager, search for `chatgpt`.
2. End only the remaining ChatGPT processes.
3. Make sure the search shows no ChatGPT processes.

### Install the manager

1. Download the ZIP file with the [download link][download].
2. Extract all files from the ZIP file.
3. Open the folder that contains the extracted files.
4. Run **Install.cmd**.

The installer compiles the launcher on your computer. It adds two shortcuts to the desktop and the same two shortcuts to the Start menu.

| Shortcut | Function |
| --- | --- |
| **Codex（带插件）** (Codex with mods) | Starts ChatGPT with the manager and the mods you enabled. |
| **Codex 插件管理** (Codex Plugin Management) | Opens the manager in a separate window. |

The original ChatGPT shortcut starts ChatGPT without the manager. If ChatGPT is already open without the manager, **Codex（带插件）** opens the separate window. Your current session stays open.

### Add your first mod

Use the manager only on a computer you trust. Mods run with the permissions of your Windows account.

1. Open **Codex（带插件）**.
2. In the ChatGPT window, use **Ctrl + Alt + M** to open the manager.
3. Select **打开目录** (Open folder).
4. In `%LOCALAPPDATA%\Codex\Mods`, create a folder for each mod.
5. Copy the EXE file or runnable JAR file and its dependencies into that folder.

You can also open the manager from **Settings → Application → 插件管理** (Plugin Management). This menu item is above **General**.

The `Mods` folder is empty after the first installation. For JAR files, make sure `PATH` includes the folder that contains `javaw.exe`.

### Enable the mod

1. Select **重新扫描** (Rescan).
2. Enable **下次启动** (Next launch) for the mod.
3. Examine the file path and arguments in the confirmation window.
4. If the file and arguments are correct, confirm your selection.

### Start Codex with the mod

1. Exit ChatGPT completely.
2. Open **Codex（带插件）** again.
3. Open the manager.
4. Read **当前状态** (Current status) for the mod.

You do not need to restart Windows.

![Offline preview of the manager with sample mods](ui/preview.png)

## Add mods

If a mod folder contains only one EXE or JAR file, the manager finds it automatically.

If the folder contains several programs, specify the program to start in `mod.json`. You can also use this file to specify a program in a subfolder or supply arguments.

### Configuration example

Create `mod.json` in the mod folder. This example starts `bin/Helper.exe` with the `--compact` argument.

```json
{
  "entry": "bin/Helper.exe",
  "args": ["--compact"],
  "description": "Example local helper"
}
```

### Change a display name

1. Right-click the mod name or select **重命名** (Rename).
2. Enter the new display name.
3. Select **保存** (Save).

To use the folder name again, select **恢复目录名** (Restore folder name).

### Third-party programs

The ZIP file contains the manager only. The mods in the preview are examples. The package does not include Closure (可露希尔) or Codex Desktop Usage Monitor (用量监视器).

EXE and JAR files run as separate programs. To add third-party features to the ChatGPT interface, you need an adapter and a compatible version of the program.

## Use and recovery

This is an independent project. The manager starts ChatGPT and uses a local debugging connection to access its interface. The manager does not change the official installation package. ChatGPT updates can affect the menu item or individual mods.

### If Windows blocks a downloaded script

1. Compare the SHA-256 checksum of the ZIP file with the value on the [release page][release].
2. If the checksums match and you trust the source, open **Properties** for the ZIP file.
3. If **Unblock** is available, select it before you extract the files.

### If the app or a mod does not start

1. Open **Codex 插件管理**.
2. Read the log at `%LOCALAPPDATA%\Codex\ModManager\state\manager.log`.

### Remove the shortcuts

1. Exit ChatGPT completely.
2. Run **restore.cmd**.

The script keeps your mods and settings.

### Remove the manager

1. Save a backup copy of your settings.
2. Exit ChatGPT completely.
3. Close the manager.
4. Delete only `%LOCALAPPDATA%\Codex\ModManager`.

[download]: https://github.com/litmusna/Codex-Plugin-Management-System/releases/download/v0.4.0/Codex-Plugin-Management-System-v0.4.0-win-x64.zip

[release]: https://github.com/litmusna/Codex-Plugin-Management-System/releases/tag/v0.4.0
