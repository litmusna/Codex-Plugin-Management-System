"use strict";

// Manual Windows smoke test. Playwright creates and disposes a temporary profile.
// No running browser, Codex process, installed plugin, or real mod directory is used.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require("playwright-core");
const { renderer, dispatch } = require("../lib/bridge.cjs");

const ui = path.join(__dirname, "..", "ui");
const view = fs.readFileSync(path.join(ui, "settings.js"), "utf8");
const browserPath = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA]
  .filter(Boolean).flatMap(root => [
    path.join(root,"Google","Chrome","Application","chrome.exe"),
    path.join(root,"Microsoft","Edge","Application","msedge.exe"),
  ]).find(file => fs.existsSync(file));

async function verifyBridge(page) {
  await page.setContent('<!doctype html><html lang="zh-CN"><meta charset="utf-8">' +
    '<style>html {--color-token-bg-primary:#aaa;--codex-theme-accent-color:rgb(0,88,100)}' +
    'nav .native {font:italic 500 15px/23px Georgia;letter-spacing:1.5px}' +
    '.surface {height:100%;background:white;display:flex;flex-direction:column}' +
    'label {font:400 16px/22px Arial} h1 {font:600 21px/28px Arial}' +
    '[data-appearance-preset=plum] {--codex-base-accent:red;--switch-track-color-checked:rgb(144,32,123)}' +
    '[data-appearance-preset=plum] .native {font:normal 600 18px/24px Corbel;color:#612753}' +
    '[data-appearance-preset=plum] .surface {background:rgb(253,250,248)}' +
    '[data-appearance-preset=plum] label {font:500 17px/23px Verdana;color:#52273d}' +
    '[data-appearance-preset=plum] h1 {font:700 25px/30px Verdana;color:#48143e}</style>' +
    '<nav aria-label="设置"><h3>应用</h3><button data-settings-panel-slug="general-settings"><span class="native">常规</span></button></nav>' +
    '<div data-settings-panel="general-settings" style="position:relative;width:760px;height:510px">' +
    '<div class="surface electron:bg-surface"><div><h1>常规</h1><label>原生设置示例</label></div></div></div></html>');
  const session = await page.context().newCDPSession(page);
  const tree = await session.send("Page.getFrameTree");
  await session.send("Runtime.enable");
  const { executionContextId } = await session.send("Page.createIsolatedWorld", {
    frameId:tree.frameTree.frame.id, worldName:"OfflineModsTest",
  });
  const name = "offlineModBridge";
  await session.send("Runtime.addBinding", {name, executionContextId});
  const row = {id:"sample", folderName:"用量示例", name:"用量示例", running:false, enabled:false, ready:true, state:"disabled", statusText:"已禁用"};
  const calls = [], errors = [];
  const list = () => ({realtime:true, root:"模拟目录", mods:[{...row}]});
  const api = {
    list:async () => { calls.push("list"); return list(); },
    async toggle(id, enabled) {
      assert.equal(id,row.id);
      calls.push("toggle");
      row.running = row.enabled = enabled;
      row.state = enabled ? "running" : "disabled";
      row.statusText = enabled ? "运行中" : "已禁用";
      return list();
    },
    async rename(id, name) {
      assert.equal(id,row.id);
      calls.push("rename");
      row.customName = name || null;
      row.name = name || row.folderName;
      return list();
    },
    async openFolder() { calls.push("openFolder"); },
  };
  session.on("Runtime.bindingCalled", event => {
    if (event.name !== name || event.executionContextId !== executionContextId) return;
    dispatch(api,event.payload).then(async reply => {
      assert.ok(reply);
      const result = await session.send("Runtime.callFunctionOn", {
        executionContextId, functionDeclaration:"function(key,value){globalThis[key](value)}",
        arguments:[{value:name+"Reply"},{value:reply}],
      });
      assert.equal(result.exceptionDetails, undefined);
    }).catch(err => errors.push(err));
  });
  const run = async expression => {
    const result = await session.send("Runtime.evaluate",{expression,contextId:executionContextId,returnByValue:true});
    assert.equal(result.exceptionDetails,undefined,result.exceptionDetails?.exception?.description);
    return result.result.value;
  };
  assert.equal(await run(renderer(name, view)),true);
  assert.equal(await page.evaluate(key => typeof window[key],name),"undefined");
  assert.deepEqual(calls,[]);
  await page.getByRole("button",{name:"插件管理"}).click();
  const toggle = page.getByRole("switch");
  await toggle.waitFor();
  assert.equal(await toggle.getAttribute("aria-checked"),"false");
  await toggle.click();
  await page.getByRole("switch",{checked:true}).waitFor();
  assert.equal(row.enabled,true);
  assert.equal(await page.locator(".status").innerText(),"运行中");
  for (const theme of ["light","plum"]) {
    await page.evaluate(theme => document.documentElement.dataset.appearancePreset = theme, theme);
    const styles = await page.evaluate(() => {
      const surface = document.querySelector(".surface");
      const pane = document.querySelector("[data-mod-settings-page]");
      const root = pane.shadowRoot;
      function font(node) {
        const cs = getComputedStyle(node);
        return [cs.fontFamily,cs.fontSize,cs.fontWeight,cs.fontStyle,cs.lineHeight,cs.letterSpacing,cs.color];
      }
      return {
        nav:font(document.querySelector("[data-mod-settings-link] span")), native:font(document.querySelector(".native")),
        title:font(root.querySelector("h1")), heading:font(document.querySelector("h1")),
        row:font(root.querySelector("bdi")), label:font(document.querySelector("label")),
        top:pane.getBoundingClientRect().top, nativeTop:surface.getBoundingClientRect().top,
        pane:getComputedStyle(pane).backgroundColor, surface:getComputedStyle(surface).backgroundColor,
        accent:getComputedStyle(root.querySelector("[role=switch]")).backgroundColor,
      };
    });
    assert.deepEqual(styles.nav, styles.native);
    assert.deepEqual(styles.title, styles.heading);
    assert.deepEqual(styles.row, styles.label);
    assert.equal(styles.top,styles.nativeTop);
    assert.equal(styles.pane,"rgba(0, 0, 0, 0)");
    assert.equal(styles.surface,theme === "light" ? "rgb(255, 255, 255)" : "rgb(253, 250, 248)");
    assert.equal(styles.accent,theme === "light" ? "rgb(0, 88, 100)" : "rgb(144, 32, 123)");
  }
  await page.locator(".name").click({button:"right"});
  await page.getByRole("textbox").fill("新名称");
  await page.keyboard.press("Enter");
  await page.getByText("新名称",{exact:true}).waitFor();
  assert.equal(row.name,"新名称");
  await page.locator(".rename").click();
  await page.getByRole("button",{name:"恢复目录名"}).click();
  await page.getByText(row.folderName,{exact:true}).waitFor();
  assert.equal(row.customName,null);
  await page.getByRole("button",{name:"重新扫描"}).click();
  await page.getByText(/插件加载完成，较上次没有插件增减/).waitFor();
  await page.getByRole("button",{name:"打开目录"}).click();
  await page.locator('main[aria-busy="false"]').waitFor();
  assert.deepEqual(calls,["list","toggle","rename","rename","list","openFolder"]);
  await page.keyboard.press("Escape");
  await page.getByText("原生设置示例").waitFor();
  // Rebuild the settings shell without the old data-settings-panel attributes.
  // The isolated renderer should reuse its bridge, preserve the new surface and
  // use a modal if the host subsequently drops the tab-panel relationship.
  await page.evaluate(() => {
    document.body.innerHTML =
      '<nav role="tablist" aria-label="Preferences"><button role="tab" id="basic" aria-selected="true" ' +
      'aria-controls="options" data-settings-tab="general">基本</button></nav>' +
      '<section role="tabpanel" id="options" aria-labelledby="basic" style="height:500px">' +
      '<div class="surface settings-dialog-content"><h1>基本</h1><label>新版选项</label></div></section>';
  });
  await page.getByRole("button",{name:"插件管理"}).click();
  await page.locator("#options .surface [data-mod-settings-page]").waitFor();
  await page.getByRole("switch",{checked:true}).waitFor();
  assert.equal(await page.locator("[data-mod-settings-link]").count(),1);
  await page.locator("#basic").evaluate(tab => tab.removeAttribute("aria-controls"));
  await page.getByText("新版选项",{exact:true}).waitFor();
  assert.equal(await page.locator("[data-mod-settings-page]").count(),0);
  await page.keyboard.press("Control+Alt+m");
  await page.getByRole("dialog",{name:"插件管理"}).waitFor();
  await page.getByRole("switch",{checked:true}).waitFor();
  assert.equal(await page.locator("[data-mod-settings-container]").count(),0);
  await page.keyboard.press("Escape");
  await page.getByRole("dialog",{name:"插件管理"}).waitFor({state:"hidden"});
  await page.getByText("新版选项",{exact:true}).waitFor();
  assert.deepEqual(calls.slice(6),["list","list"]);
  await run("globalThis.__codexModsDispose()");
  assert.equal(await page.locator("[data-mod-settings-link]").count(),0);
  assert.deepEqual(errors,[]);
  await session.detach();
  console.log("PASS  Isolated renderer, native fonts, transparent pane, dynamic theme, rename/reset, toggle, rescan, folder, settings layout replacement, modal fallback and cleanup");
}

async function verifyPreview(page) {
  await page.goto(pathToFileURL(path.join(ui,"preview.html")).href);
  await page.getByRole("switch").first().waitFor();
  assert.equal(await page.getByRole("switch").count(),3);
  const summary = page.locator(".muted");
  assert.match(await summary.innerText(),/共 3 个插件 · 1 个运行中/);
  await page.evaluate(() => document.fonts.ready);
  await page.getByRole("heading",{name:"插件管理"}).click();
  const screenshot = path.join(ui,"preview.png");
  await page.screenshot({path:screenshot,animations:"disabled"});
  await page.getByRole("switch").first().click();
  assert.match(await summary.innerText(),/共 3 个插件 · 2 个运行中/);
  await page.getByRole("switch").first().click();
  assert.match(await summary.innerText(),/共 3 个插件 · 1 个运行中/);
  const rescan = page.getByRole("button",{name:"重新扫描"});
  await page.locator("#simulate").click();
  assert.equal(await page.getByRole("switch").count(),3);
  await rescan.click();
  await page.getByText(/插件加载完成，较上次新增了 1 个插件/).waitFor();
  assert.equal(await page.getByRole("switch").count(),4);
  await page.locator("#simulate").click();
  await rescan.click();
  await page.getByText(/插件加载完成，较上次减少了 1 个插件/).waitFor();
  await page.locator("#scheme").selectOption("dark");
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme),"dark");
  await page.getByRole("button",{name:"打开目录"}).click();
  await page.getByRole("dialog").waitFor();
  await page.getByRole("dialog").getByRole("button",{name:"关闭"}).click();
  await page.getByRole("button",{name:"打开目录"}).click();
  await page.getByRole("dialog").waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({state:"hidden"});
  assert.equal(await page.getByRole("switch").count(),3);
  await page.setViewportSize({width:390,height:800});
  await page.locator(".rename").first().click();
  await page.getByRole("textbox").fill("长".repeat(64));
  assert.ok(await page.locator(".scroll").evaluate(node => node.scrollWidth <= node.clientWidth));
  await page.keyboard.press("Escape");
  assert.equal(await page.getByRole("textbox").count(),0);
  assert.equal(await page.getByRole("switch").count(),3);
  console.log("PASS  Offline preview, live switches, scan changes, dark theme, folder dialog, narrow layout");
  console.log(screenshot);
}

async function smoke() {
  assert.ok(browserPath,"需要本机安装的 Chrome 或 Edge");
  const browser = await chromium.launch({executablePath:browserPath, headless:true});
  try {
    const context = await browser.newContext({
      offline:true, serviceWorkers:"block", locale:"zh-CN", colorScheme:"light",
      viewport:{width:1080,height:650}, deviceScaleFactor:1.5,
    });
    context.setDefaultTimeout(6000);
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror",e => errors.push(e));
    await verifyBridge(page);
    await verifyPreview(page);
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
}
smoke().catch(err => { console.error(err); process.exitCode=1; });
