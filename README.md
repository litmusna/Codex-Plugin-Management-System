# Codex Plugin Management System

Start and stop local Windows programs from the Codex settings page. Launch Codex through the manager once, then switch individual mods on or off without restarting the desktop app. The manager saves your choices and shows which mods are running.

**[Download v1.0.2 for Windows 11 x64][download]** · [Release notes and SHA-256 checksum][release] · [中文使用说明](./README.zh-CN.md)

## Install or upgrade

You need Windows 11 x64, the [ChatGPT desktop app with Codex](https://chatgpt.com/download/) signed in, and [Node.js 22 or later](https://nodejs.org/en/download). Setup uses Windows PowerShell 5.1 and the 64-bit .NET Framework compiler on your PC. You don't need to install npm packages.

1. Save your work, exit ChatGPT from the system tray, and close the standalone manager. Upgrades require this one exit. Leave your existing mods and settings in place.
2. Check the [SHA-256 checksum][release], extract the entire ZIP and run **Install.cmd** as your usual Windows user. If Windows blocks a script, verify the source and checksum first. If available, select **Unblock** in the ZIP's properties and extract again.
3. Choose whether to configure the **open-source usage monitor**. The box is unchecked by default, leaving `Mods` empty on a fresh install. If you use the monitor from 0.4.0, check the box once to upgrade compatible copies for live shutdown. Your existing switch setting and data are preserved.
4. Open **Codex（带插件）** (Codex with mods) from the desktop or Start menu. Press **Ctrl + Alt + M** or go to **Settings → Application → 插件管理** (Plugin Management).

The second shortcut, **Codex 插件管理**, opens a standalone window. The original ChatGPT shortcut still works. If a regular ChatGPT session is already open, the manager leaves it running and opens the standalone window. Changes then apply at the next managed launch. Exit ChatGPT normally and use **Codex（带插件）** to switch mods live.

![Offline preview of the manager with sample mods](ui/preview.png)

## Add and control mods

1. Select **打开目录** (Open folder). Give each mod a folder containing its EXE or runnable JAR and dependencies. Single EXE and JAR files also work directly in `Mods`. JAR files require `javaw.exe` on `PATH`.
2. Select **重新扫描** (Rescan). This reloads entries and settings, then compares the list with the last successful scan in this window. Additions and removals are counted separately, even if the total stays the same. Configuration edits still refresh when there are no additions or removals. The manager does not periodically scan `Mods`.
3. Newly added standalone programs start disabled. Under **即时启停** (Live controls), turn on a trusted mod and review its path and arguments before confirming. Changes to the executable or arguments require another confirmation. Check **当前状态** (Current status) for the result.
4. Turning a mod off requests shutdown immediately. If a standalone program fails to close, the manager asks before forcibly stopping the process it launched. Forcing a stop can lose unsaved work. You can also stop a running mod after moving it out of the folder.

The manager detects a single EXE or JAR at the top level of a mod folder. For multiple programs, nested entries or custom arguments, create a UTF-8 `mod.json` in that folder. Use a relative path inside the folder and one string per argument.

```json
{
  "entry": "bin/Helper.exe",
  "args": ["--compact"],
  "description": "Example local helper"
}
```

Right-click a mod name or select **重命名** (Rename) to change its display name. The folder stays in place. Select **恢复目录名** to use the folder name again.

## Optional usage monitor and other formats

The ZIP includes [JiaYang-BUAA's Codex Desktop Usage Monitor Windows 3.3.8][monitor] under the [MIT license](vendor/usage-3.3.8/LICENSE) with [third-party notices](vendor/usage-3.3.8/NOTICE.md). A newly installed monitor starts enabled. Open a conversation and look for the usage bar near the composer. Switch it off and back on to verify the integration.

Setup checks `Mods` using the plugin ID, repository metadata and entry files, then verifies the actual contents. Renaming a folder or display label does not cause a second installation. Leave the box unchecked to keep existing copies untouched. With the box checked, setup applies these rules.

- Reuse a verified registration and keep its switch, label and data. If registration was lost, an exact match to the bundled build and expected data path can be registered again, initially disabled.
- Move byte-identical, unregistered extra copies to `ModManager\backup` for recovery.
- Stop and show the paths if copies differ, multiple copies are registered or verification fails. Back up the extra copies outside `Mods` and retry, or leave the option unchecked to update just the manager.

The monitor reads local Codex session and quota data, stores usage history locally, and may contact the official quota service and a community forecast service. A fresh bundled installation stores data in `ModManager\state\usage`. Existing portable installations keep their data location.

EXE and JAR mods run as separate programs. Embedded features require a compatible adapter and program version. The ZIP includes a Closure (可露希尔) adapter. Supply the compatible program separately. Use the appropriate host to install marketplace plugins, Skills, MCP services, Codlet packages and Codex++ extensions.

## Configure mods with Codex

Copy the entire [`skills/codex-plugin-setup`](skills/codex-plugin-setup/SKILL.md) folder from the manager ZIP or extract the [standalone Skill ZIP](https://github.com/litmusna/codex-mod-installer/releases/download/v1.0.2/codex-plugin-setup-v1.0.2.zip) into `%USERPROFILE%\.codex\skills\`. If you set `CODEX_HOME`, use its `skills` directory. If you used `codex-mod-installer` before, move that folder outside the skills directory to avoid duplicate prompts. Try this request in a new session.

> Use $codex-plugin-setup to inspect this package. Set bin/Helper.exe as the entry with --compact and leave it disabled.

## Location and recovery

Run the agent on the same Windows PC and under the same Windows user as the desktop app. These folders share a parent and stay in place when you change projects, ChatGPT accounts or `CODEX_HOME`.

| Location | Contents |
| --- | --- |
| `%LOCALAPPDATA%\Codex\ModManager` | Launcher, manager, settings and logs |
| `%LOCALAPPDATA%\Codex\Mods` | Local mods and their `mod.json` files |

This independent project verifies the current user's registered `OpenAI.Codex` desktop app and uses a local debugging connection to access the interface it launches. The official installation stays intact. Mods run with your Windows user permissions. App updates may affect embedded features. If only the desktop process can be verified, the manager opens the standalone window and runs only standalone programs.

- For startup issues, check `%LOCALAPPDATA%\Codex\ModManager\state\manager.log`. Redact personal paths and sensitive information before sharing logs.
- To remove the shortcuts, exit the app and manager and run **restore.cmd**. This keeps your settings and mods. To remove the manager as well, back up `state\settings.json` and usage data first, then remove only `%LOCALAPPDATA%\Codex\ModManager`.

## Test from source

On Windows, run `npm ci` and `npm test`. Run `npm run test:browser` for the offline UI (Chrome or Edge required) and `npm run test:apps` for sample programs (JDK required). Run `npm run package:windows` to build the manager and Skill ZIPs, then `npm run test:package` to verify installation in isolation.

[download]: https://github.com/litmusna/Codex-Plugin-Management-System/releases/download/v1.0.2/Codex-Plugin-Management-System-v1.0.2-win-x64.zip
[release]: https://github.com/litmusna/Codex-Plugin-Management-System/releases/tag/v1.0.2
[monitor]: https://github.com/JiaYang-BUAA/Codex-Desktop-Usage-Monitor-Windows/tree/v3.3.8
