const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { JSDOM } = require("jsdom");

const code = readFileSync(join(__dirname, "..", "ui", "settings.js"), "utf8");
const tick = () => new Promise(resolve => setImmediate(resolve));
const menu = '<nav aria-label="设置"><h3>应用</h3><button data-settings-panel-slug="general-settings">常规</button><button>外观</button></nav>';
const panel = '<div data-settings-panel="general-settings"><input value="原生设置"></div>';
const link = "[data-mod-settings-link]";
const layer = "[data-mod-settings-page]";
const status = "button[role=switch]";
const result = (...mods) => ({root: "D:\\Mods", mods});
const mod = {id:"id1", name:"详细用量", folderName:"详细用量", customName:null,
  running:true, ready:true, enabled:true, kind:"usage", state:"running", statusText:"运行中"};

function setup(t, api, html = menu + panel) {
  const { window } = new JSDOM(html, {runScripts:"outside-only"});
  const { document } = window;
  const install = window.eval("(" + code + ")");
  const cleanup = install(api);
  t.after(() => { cleanup(); window.close(); });
  const get = s => document.querySelector(s);
  const shadow = () => get(layer)?.shadowRoot || get(layer)?.firstChild?.shadowRoot;
  const key = (code, shortcut = false, target = document) => target.dispatchEvent(new window.KeyboardEvent("keydown", {
    key:code, code, altKey:shortcut, ctrlKey:shortcut, bubbles:true, cancelable:true,
  }));
  return {document, get, install, cleanup, shadow, key};
}

test("settings link is lazy and survives late mounts, replacement, reinstall and cleanup", async t => {
  let calls = 0;
  const api = {list:async () => { calls++; return result(mod); }};
  const {document:d, get, install, cleanup, shadow} = setup(t, api, "<div>应用<button>常规</button></div>");
  assert.equal(get(link), null);
  d.body.insertAdjacentHTML("beforeend", menu + panel);
  await tick();
  assert.equal(get("h3").nextElementSibling, get(link));
  assert.equal(get(link).nextElementSibling.textContent, "常规");
  assert.equal(get(link).textContent, "插件管理");
  const remove = install(api);
  cleanup(); // A stale cleanup must never remove the replacement.
  assert.equal(d.querySelectorAll(link).length, 1);
  assert.equal(calls, 0);
  get(link).click();
  await tick();
  assert.equal(calls, 1);
  assert.equal(shadow().querySelector("h1").textContent, "插件管理");
  assert.equal(get("input").value, "原生设置");
  get("nav").outerHTML = menu;
  await tick();
  assert.equal(d.querySelectorAll(link).length, 1);
  assert.equal(get(layer), null);
  get(link).click();
  await tick();
  get(link).nextElementSibling.click();
  assert.equal(get(layer), null);
  get(link).click();
  remove();
  await tick();
  assert.equal(get(link), null);
  assert.equal(get(layer), null);
  assert.equal(get("input").value, "原生设置");
  assert.equal(get("style"), null);
});

test("current status and next launch are independent, with serialized writes and blocked entries", async t => {
  const blocked = {id:"no", name:"缺少入口", kind:"unknown", ready:false, error:"找不到程序"};
  let resolveToggle;
  const changes = [];
  const {get, shadow} = setup(t, {
    list:async () => result(mod, blocked),
    toggle:(...args) => new Promise(resolve => { changes.push(args); resolveToggle = resolve; }),
  });
  get(link).click();
  await tick();
  const page = shadow();
  const [on, unavailable] = page.querySelectorAll(status);
  assert.equal(on.getAttribute("aria-checked"), "true");
  assert.equal(unavailable.disabled, true);
  assert.match(page.querySelector(".error").textContent, /找不到程序/);
  unavailable.click();
  on.click();
  on.click();
  assert.deepEqual(changes, [["id1",false]]);
  assert.equal(on.disabled, true);
  resolveToggle(result({...mod, enabled:false}, blocked));
  await tick();
  assert.equal(page.querySelector(status).getAttribute("aria-checked"), "false");
  assert.equal(page.querySelector(".status").textContent, "运行中");
  assert.match(page.querySelector(".notice").textContent, /已保存/);
});

test("an active session can stop immediately, wait for exit and retry a rejected close", async t => {
  const calls = [];
  const live = row => ({...result({...mod, ...row}),realtime:true});
  let current = live({});
  const {get,shadow} = setup(t, {
    list:async () => current,
    toggle:async (id, enabled) => {
      calls.push([id,enabled]);
      if (calls.length === 2) return current;
      return current = enabled ? live({}) : live({enabled:false,running:false,state:"stopping",statusText:"停用中"});
    },
  });
  get(link).click();
  await tick();
  const find = s => shadow().querySelector(s);
  assert.match(find(".hint").textContent,/无需重启/);
  assert.equal(find(".head .end").textContent,"即时启停");
  assert.equal(find(status).getAttribute("aria-label"),"即时启停 详细用量");
  find(status).click();
  await tick();
  assert.equal(find(".status").textContent,"停用中");
  assert.equal(find(status).disabled,true);
  assert.equal(find(status).getAttribute("aria-checked"),"false");
  current = live({enabled:false,error:"仍在运行，请再次关闭"});
  find(".actions button").click();
  await tick();
  assert.equal(find(status).getAttribute("aria-checked"),"true");
  assert.match(find(".error").textContent,/仍在运行/);
  find(status).click();
  await tick();
  assert.match(find("[role=alert]").textContent,/仍在运行/);
  current = live({enabled:false,running:false,state:"disabled",statusText:"已禁用"});
  find(".actions button").click();
  await tick();
  find(status).click();
  await tick();
  assert.equal(find(".status").textContent,"运行中");
  assert.doesNotMatch(find(".notice").textContent,/下次启动/);
  assert.deepEqual(calls,[[mod.id,false],[mod.id,false],[mod.id,true]]);
});

test("manual scans compare stable IDs across edits, state polls and failed attempts", async t => {
  let snapshot = [mod], next;
  const another = {...mod,id:"second",name:"第二项"};
  const {get,shadow,document:d} = setup(t, {
    list:async () => {
      if (!snapshot) throw Error("暂时不可用");
      return {...result(...snapshot),realtime:true,stamp:"test"};
    },
  });
  d.defaultView.setTimeout = fn => { next = fn; return 456; };
  d.defaultView.clearTimeout = () => { next = undefined; };
  get(link).click();
  await tick();
  const scan = async items => {
    snapshot = items;
    shadow().querySelector(".actions button").click();
    await tick();
    return shadow().querySelector(".notice").textContent;
  };
  assert.match(await scan([{...mod,name:"改名",entry:"新入口.exe"}]),/较上次没有插件增减/);
  assert.match(shadow().querySelector(".copy").textContent,/新入口.exe/);
  snapshot = [mod,another];
  await next(); // A status refresh must not consume the manual scan delta.
  assert.match(await scan(null),/暂时不可用/);
  assert.match(await scan([mod,another]),/较上次新增了 1 个插件/);
  assert.match(await scan([mod,{...another,id:"third"}]),/新增了 1 个插件、减少了 1 个插件/);
  assert.match(await scan([]),/较上次减少了 2 个插件/);
  assert.match(await scan([]),/较上次没有插件增减/);
  assert.equal(shadow().querySelectorAll(status).length,0);
});

test("a removed but active plugin counts as removed and can still be stopped", async t => {
  let mods = [{...mod,entry:"scripts/injector.mjs"}];
  const {get,shadow} = setup(t, {
    list:async () => ({...result(...mods),realtime:true}),
    toggle:async (id,enabled) => {
      assert.deepEqual([id,enabled],[mod.id,false]);
      mods = [];
      return {...result(),realtime:true};
    }
  });
  get(link).click();
  await tick();
  const find = s => shadow().querySelector(s);
  assert.match(find(".desc").textContent,/内嵌面板 · scripts/);
  mods = [{...mod,detached:true,ready:false,enabled:false}];
  find(".actions button").click();
  await tick();
  assert.match(find(".notice").textContent,/较上次减少了 1 个插件/);
  assert.equal(find(".badge").textContent,"已移出目录");
  assert.equal(find(".rename").disabled,true);
  assert.equal(find(status).getAttribute("aria-checked"),"true");
  find(status).click();
  await tick();
  assert.ok(find(".empty"));
  assert.match(find(".notice").textContent,/已从运行列表移除/);
  find(".actions button").click();
  await tick();
  assert.match(find(".notice").textContent,/较上次没有插件增减/);
});

test("folder name, program path and errors are text, cancellation is not reported as success", async t => {
  const exe = {id:"x", name:'<img src=x>', description:"<script>bad()</script>", entry:"<b>tool.exe</b>",
    kind:"exe", ready:true, enabled:false, isNew:true};
  let scans = 0, opens = 0, toggles = 0;
  const {get,shadow} = setup(t, {
    list:async () => ++scans === 1 ? result() : result(exe),
    openFolder:async () => { opens++; },
    toggle:async () => {
      if (++toggles === 1) return result(exe);
      throw Error("<img>拒绝访问");
    },
  });
  get(link).click();
  await tick();
  const page = shadow();
  assert.match(page.querySelector(".empty").textContent, /尚未发现/);
  const [rescan, open] = page.querySelectorAll(".actions button");
  open.click();
  await tick();
  assert.equal(opens,1);
  rescan.click();
  await tick();
  assert.equal(scans,2);
  assert.equal(page.querySelector(".badge").textContent,"新发现");
  assert.equal(page.querySelector("bdi").textContent, exe.name);
  assert.ok(page.querySelector(".copy").textContent.includes(exe.entry));
  page.querySelector(status).click();
  await tick();
  assert.equal(page.querySelector(status).getAttribute("aria-checked"), "false");
  assert.match(page.querySelector(".notice").textContent, /未更改/);
  page.querySelector(status).click();
  await tick();
  assert.equal(page.querySelector("[role=alert]").textContent, "<img>拒绝访问");
  assert.equal(page.querySelector("img,script,b"), null);
  assert.equal(page.querySelector(status).disabled,false);
});

test("rename is inline, safely displayed, reversible and independent of startup", async t => {
  const saved = [];
  const {get, shadow, key, document:d} = setup(t, {
    list:async () => result(mod),
    rename:async (id, name) => {
      saved.push([id, name]);
      return result({...mod, name:name || mod.folderName, customName:name || null});
    },
  });
  get(link).click();
  await tick();
  const page = shadow(), find = s => page.querySelector(s);
  assert.deepEqual([...page.querySelectorAll(".head span")].map(s => s.textContent), ["插件","重命名","当前状态","下次启动"]);
  find(".rename").click();
  assert.equal(find("input").value, mod.name);
  assert.equal(find(status).disabled, true);
  assert.equal(find(".actions button").disabled, true);
  key("Escape",false,get(layer));
  assert.ok(get(layer));
  assert.equal(find("input"), null);
  assert.equal(find(status).disabled, false);
  assert.equal(find(".name").dispatchEvent(new d.defaultView.MouseEvent("contextmenu", {bubbles:true,cancelable:true})),false);
  for (const name of ["   ", "桌".repeat(65)]) {
    find("input").value = name;
    find(".save").click();
    await tick();
    assert.match(find("[role=alert]").textContent,/64/);
  }
  assert.deepEqual(saved, []);
  find("input").value = "  <b>桌宠</b>  ";
  find(".save").click();
  await tick();
  assert.deepEqual(saved, [[mod.id,"<b>桌宠</b>"]]);
  assert.equal(find("bdi").textContent, "<b>桌宠</b>");
  assert.equal(find("bdi b"),null);
  assert.equal(find(status).getAttribute("aria-checked"),"true");
  find(".rename").click();
  assert.ok(find(".original").textContent.includes(mod.folderName));
  [...page.querySelectorAll(".editor button")].find(b => b.textContent === "恢复目录名").click();
  await tick();
  assert.deepEqual(saved.at(-1), [mod.id,""]);
  assert.equal(find("bdi").textContent, mod.name);
  assert.equal(find(".rename"),page.activeElement);
});

test("session updates preserve unchanged rows, show later exits and pause during rename", async t => {
  let next, interval;
  const calls = [];
  const {get,shadow,document:d} = setup(t,{
    list:async since => {
      calls.push(since);
      if (!since) return {...result({...mod,state:"running",running:true,statusText:"运行中"}),stamp:"first"};
      if (calls.length === 2) return null;
      return {...result({...mod,state:"exited",running:false,statusText:"已退出"}),stamp:"second"};
    },
  });
  d.defaultView.setTimeout = (fn,ms) => { next = fn; interval = ms; return 456; };
  d.defaultView.clearTimeout = id => { if (id===456) next = undefined; };
  get(link).click();
  await tick();
  const find = s => shadow().querySelector(s);
  const initial = find(".status");
  assert.equal(interval,5000);
  await next();
  assert.equal(find(".status"),initial);
  await next();
  assert.deepEqual(calls,[undefined,"first","first"]);
  assert.equal(find(".status").textContent,"已退出");
  find(".rename").click();
  assert.equal(next,undefined);
});

test("loading poll handles an editing race and stops at a terminal status", async t => {
  let scans = 0, done, scheduled;
  const pending = {...mod, state:"loading", statusText:"加载中",running:false};
  const {get,shadow,key,document:d} = setup(t, {
    list:async () => {
      if (++scans === 1) return result(pending);
      if (scans === 2) return new Promise(resolve => { done = resolve; });
      return result({...pending,state:"timeout",statusText:"加载超时",error:"未在规定时间内确认就绪。"});
    }
  });
  d.defaultView.setTimeout = fn => { scheduled = fn; return 1234; };
  d.defaultView.clearTimeout = id => { if (id === 1234) scheduled = undefined; };
  get(link).click();
  await tick();
  const find = s => shadow().querySelector(s);
  assert.equal(find(".status").textContent, "加载中");
  const poll = scheduled();
  find(".rename").click();
  find("input").value = "输入中";
  done(result(mod));
  await poll;
  assert.equal(find("input").value,"输入中");
  assert.equal(scheduled, undefined);
  key("Escape",false,get(layer));
  await scheduled();
  assert.equal(find(".status").textContent, "加载超时");
  assert.equal(find(".error").textContent, "未在规定时间内确认就绪。");
  assert.equal(scheduled, undefined);
});

test("text fallback handles localized settings and Escape restores the native panel", async t => {
  const {get,shadow,key} = setup(t, {list:async () => result(mod)},
    '<nav aria-label="Settings"><span>App</span><button><span>General</span></button></nav>' + panel);
  get(link).click();
  await tick();
  assert.equal(shadow().querySelector("bdi").textContent,mod.name);
  key("Escape");
  assert.equal(get(layer),null);
  get(link).click();
  get("[data-settings-panel]").setAttribute("data-settings-panel","appearance");
  await tick();
  assert.equal(get(layer),null);
});

test("Ctrl+Alt+M without a settings route opens a dialog; stale responses cannot rewrite it", async t => {
  let first, scans = 0;
  const {get,key,shadow,cleanup} = setup(t, {
    list:() => ++scans === 1 ? new Promise(resolve => { first=resolve; }) : result(mod),
  }, "<main>普通界面</main>");
  key("KeyM");
  assert.equal(scans,0);
  key("KeyM",true);
  assert.ok(get("dialog[open]"));
  key("Escape");
  assert.equal(get(layer),null);
  key("KeyM",true);
  first(result({...mod,name:"旧记录"}));
  await tick();
  assert.equal(shadow().querySelector("bdi").textContent,mod.name);
  cleanup();
  key("KeyM",true);
  assert.equal(get(layer),null);
  assert.equal(scans,2);
});

test("shortcut opens within a native settings dialog but leaves unrelated dialogs alone", async t => {
  const {get,key,shadow,document:d} = setup(t, {list:async () => result(mod)},
    '<dialog open aria-labelledby="settings-title"><h2 id="settings-title">设置</h2>' +
    '<div role="tablist"><button role="tab">常规</button></div>' + panel + '</dialog>');
  const input = get("input");
  input.focus();
  assert.equal(get(link).nextElementSibling, get("[role=tab]"));
  assert.equal(key("KeyM", true, input), false);
  await tick();
  assert.equal(get(layer).parentElement, get("[data-settings-panel]"));
  assert.equal(shadow().querySelector("bdi").textContent, mod.name);
  d.body.insertAdjacentHTML("beforeend", '<dialog open aria-label="确认"><button id="no">取消</button></dialog>');
  assert.equal(key("Escape", false, get("#no")), true);
  assert.equal(key("KeyM", true, get("#no")), true);
  assert.ok(get(layer));
  get("#no").parentElement.remove();
  assert.equal(key("Escape", false, get(layer)), false);
  assert.equal(get(layer), null);
  assert.equal(d.activeElement, input);
  assert.equal(input.value, "原生设置");
  assert.ok(get("dialog[open]"));
  get("dialog").insertAdjacentHTML("beforeend", '<div role="alertdialog"><button id="danger">删除</button></div>');
  assert.equal(key("KeyM", true, get("#danger")), true);
  assert.equal(get(layer), null);
});

test("settings without a nav wrapper keep the page open during a switch click", async t => {
  let toggles = 0;
  const {get,shadow} = setup(t, {
    list:async () => result(mod),
    toggle:async (_,enabled) => { toggles++; return result({...mod, enabled}); },
  }, '<div role="dialog" aria-label="Settings"><button data-settings-panel-slug="general">General</button>' +
    panel + '</div>');
  get(link).click();
  await tick();
  shadow().querySelector(status).click();
  await tick();
  assert.equal(toggles, 1);
  assert.equal(shadow().querySelector(status).getAttribute("aria-checked"), "false");
  get(link).nextElementSibling.click();
  assert.equal(get(layer), null);
});

test("hidden duplicate layouts are skipped and dynamic visibility changes relocate the settings entry", async t => {
  const {get,key,document:d} = setup(t, {list:async () => result(mod)},
    '<style>.off { display:none }</style>' +
    '<section id="first" class="off">' + menu + panel + '</section>' +
    '<section id="second"><aside data-settings-sidebar><button id="item">' +
    '<span data-settings-panel-slug="general">一般</span></button></aside>' + panel + '</section>');
  assert.equal(get(link).nextElementSibling, get("#item"));
  get(link).click();
  await tick();
  assert.ok(get("#second " + layer));
  get("#second").setAttribute("aria-hidden","true");
  get("#first").classList.remove("off");
  await tick();
  assert.equal(get(layer), null);
  assert.equal(d.querySelectorAll(link).length, 1);
  assert.ok(get("#first " + link));
  get("#first").setAttribute("inert","");
  await tick();
  assert.equal(get(link), null);
  key("KeyM", true);
  assert.ok(get("dialog[open]" + layer));
  key("Escape");
  get("#first").removeAttribute("inert");
  await tick();
  assert.ok(get("#first " + link));
});

test("a collapsed panel cannot swallow the shortcut or obscure a visible settings page", t => {
  const {get,key,document:d} = setup(t, {list:async () => result(mod)});
  d.documentElement.getClientRects = () => [{}];
  get("[data-settings-panel]").getBoundingClientRect = () => ({width: 0, height: 250});
  key("KeyM",true);
  assert.ok(get("dialog[open]" + layer));
  key("Escape");
  get("[data-settings-panel]").getBoundingClientRect = () => ({width: 450, height: 250});
  key("KeyM",true);
  assert.equal(get(layer).parentElement, get("[data-settings-panel]"));
});

test("language and route fallbacks stay inside settings navigation", async t => {
  const {get,document:d} = setup(t, {list:async () => result(mod)},
    '<article><a href="/settings/general-settings">General</a></article>' +
    '<nav aria-label="Project"><button>General</button></nav>' +
    '<aside aria-label="Settings navigation"><button id="general" aria-label="General settings"></button></aside>');
  assert.equal(get(link).nextElementSibling, get("#general"));
  get("aside").outerHTML = '<div role="navigation"><a href="/settings/general?tab=1" id="route">Config</a></div>';
  await tick();
  assert.equal(get(link).nextElementSibling, get("#route"));
  get("[role=navigation]").remove();
  await tick();
  assert.equal(d.querySelectorAll(link).length, 0);
});

test("a renamed settings tab and an explicitly linked ARIA panel survive a client layout change", async t => {
  const {get,shadow,key,document:d} = setup(t, {list:async () => result(mod)},
    '<div role="dialog" aria-label="Preferences"><div role="tablist" data-settings-navigation>' +
    '<button role="tab" id="first" aria-controls="one" aria-selected="false">其他</button>' +
    '<button role="tab" id="second" aria-controls="two" aria-selected="true"><span data-settings-section="general">基础</span></button></div>' +
    '<section role="tabpanel" hidden id="one">其他选项</section>' +
    '<section role="tabpanel" id="two" aria-labelledby="second"><input value="保留的选项"></section></div>');
  assert.equal(get(link).nextElementSibling,get("#second"));
  get(link).click();
  await tick();
  assert.equal(get(layer).parentElement,get("#two"));
  assert.equal(shadow().querySelector("bdi").textContent,mod.name);
  assert.equal(get("#two").hasAttribute("data-mod-settings-container"),true);
  get("#second").setAttribute("aria-selected","false");
  get("#first").setAttribute("aria-selected","true");
  get("#one").hidden = false;
  await tick();
  assert.equal(get(layer),null);
  assert.equal(get("#two").hasAttribute("data-mod-settings-container"),false);
  assert.equal(get("input").value,"保留的选项");
  key("KeyM",true,get("#first"));
  assert.equal(get(layer).parentElement,get("#one"));
  key("Escape",false,get(layer));
  get("#second span").removeAttribute("data-settings-section");
  await tick();
  assert.equal(get(link).nextElementSibling,get("#first"));
  get("#second").setAttribute("data-settings-tab","general-settings");
  await tick();
  assert.equal(get(link).nextElementSibling,get("#second"));
  assert.equal(d.querySelectorAll(link).length,1);
});

test("unknown settings content and conflicting tab references use a modal and never hide other panels", async t => {
  const {get,shadow,key} = setup(t, {list:async () => result(mod)},
    '<section role="dialog" aria-label="Settings"><nav role="tablist" aria-label="Settings navigation">' +
    '<button role="tab" aria-selected="true" aria-controls="foreign" id="tab">General</button></nav>' +
    '<div id="foreign" role="tabpanel" aria-labelledby="unrelated">其他内容</div>' +
    '<main><input value="未识别的设置布局"></main></section>');
  get(link).click();
  await tick();
  assert.ok(get("dialog[open]" + layer));
  assert.equal(get("[data-mod-settings-container]"),null);
  assert.ok(shadow().querySelector(status));
  key("Escape",false,get(layer));
  get("nav").remove();
  await tick();
  assert.equal(get(link),null);
  assert.equal(key("KeyM",true,get("input")),false);
  await tick();
  assert.ok(get("dialog[open]" + layer));
  assert.equal(get("[data-mod-settings-container]"),null);
  key("Escape",false,get(layer));
  assert.equal(get("input").value,"未识别的设置布局");
});

test("removing a native panel marker releases the old surface immediately", async t => {
  const {get,key} = setup(t,{list:async () => result(mod)});
  get(link).click();
  await tick();
  const surface = get("[data-settings-panel]");
  assert.equal(get(layer).parentElement,surface);
  surface.removeAttribute("data-settings-panel");
  await tick();
  assert.equal(get(layer),null);
  assert.equal(surface.hasAttribute("data-mod-settings-container"),false);
  get("nav").insertAdjacentHTML("beforeend",'<button data-settings-panel="appearance">外观</button>');
  key("KeyM",true);
  await tick();
  assert.ok(get("dialog[open]" + layer));
  assert.equal(get("[data-mod-settings-container]"),null);
});

test("only local settings routes qualify, even after navigation is replaced", async t => {
  const {get,document:d} = setup(t, {list:async () => result(mod)},
    '<article><button data-settings-panel-slug="general">General</button></article>' +
    '<nav aria-label="Project"><a href="https://example.invalid/settings/general">General</a>' +
    '<button role="tab" aria-controls="demo" aria-selected="true">Other</button></nav>' +
    '<div id="demo" role="tabpanel">Project</div>');
  assert.equal(get(link),null);
  d.body.insertAdjacentHTML("beforeend",'<aside><a id="route" href="#/preferences/general">Options</a></aside>');
  await tick();
  assert.equal(get(link).nextElementSibling,get("#route"));
  get(link).click();
  await tick();
  assert.ok(get("dialog[open]" + layer));
  assert.equal(get("[data-mod-settings-container]"),null);
});

test("offline preview can start and stop a plugin without a restart", async t => {
  const dom = await JSDOM.fromFile(join(__dirname,"..","ui","preview.html"), {
    runScripts:"dangerously", resources:"usable",
  });
  const {window} = dom;
  t.after(() => window.close());
  if (window.document.readyState !== "complete") {
    await new Promise(resolve => window.addEventListener("load",resolve,{once:true}));
  }
  const get = selector => window.document.querySelector(selector);
  const shadow = () => get(layer).shadowRoot;
  assert.equal(shadow().querySelectorAll(status).length, 3);
  shadow().querySelector(status).click();
  await tick();
  assert.match(shadow().querySelector(".muted").textContent,/共 3 个插件 · 2 个运行中/);
  shadow().querySelector(status).click();
  await tick();
  assert.match(shadow().querySelector(".muted").textContent,/共 3 个插件 · 1 个运行中/);
});
