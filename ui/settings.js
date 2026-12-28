function installMods(api) {
  "use strict";
  // Keep the host API in this closure. A renderer reload can install a fresh copy.
  const key = Symbol.for("codex.localMods.uninstall");
  window[key]?.();

  const style = document.createElement("style");
  style.textContent = `
    [data-mod-settings-link] {
      display:flex; align-items:center; gap:var(--spacing-nav-row-content,9px);
      padding:0 var(--padding-row-cell-x,var(--padding-row-x,10px)); border:0; border-radius:8px; width:100%; flex:none;
      height:var(--height-token-nav-row,32px); min-height:28px;
      font:inherit; background:transparent; color:inherit;
      cursor:pointer; text-align:left; -webkit-app-region:no-drag;
    }
    [data-mod-settings-link]:hover { background:var(--color-background-secondary-ghost-hover,color-mix(in srgb,currentColor 6%,transparent)) }
    [data-mod-settings-link][aria-current] { background:var(--color-background-secondary-ghost-active,color-mix(in srgb,currentColor 10%,transparent)) }
    [data-mod-settings-link]:focus-visible { outline:2px solid currentColor; outline-offset:-2px }
    [data-mod-settings-link] span { overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
    [data-mod-settings-container] > :not([data-mod-settings-page]) { display:none !important }
    [data-mod-settings-page] {
      display:flex; flex:1 1 auto; min-width:0; min-height:0; height:100%; align-self:stretch;
      margin:0; padding:0; background:transparent; color:inherit; font:inherit; -webkit-app-region:no-drag;
    }
    dialog[data-mod-settings-page] {
      position:fixed; width:min(760px,94vw); height:min(680px,88vh);
      margin:auto; padding:0; border:0; border-radius:18px;
      background:var(--color-surface,var(--color-token-main-surface-primary,var(--app-color-background-surface,Canvas)));
      color:var(--color-text,var(--color-token-text-primary,CanvasText));
      box-shadow:0 20px 90px #0003; z-index:2147483646;
    }
    dialog[data-mod-settings-page] > div { display:flex; flex:1; min-width:0; min-height:0 }
    dialog[data-mod-settings-page]::backdrop { background:rgba(0,0,0,.38) }
  `;
  (document.head || document.documentElement).append(style);

  const css = `
    :host {
      --line:var(--color-border,var(--color-token-border-light,color-mix(in srgb,currentColor 13%,transparent)));
      --sub:var(--app-color-text-foreground-secondary,var(--color-token-text-secondary,var(--color-text-secondary,color-mix(in srgb,currentColor 67%,transparent))));
      --wash:color-mix(in srgb,currentColor 5%,transparent);
      --bad:var(--color-text-danger,var(--color-token-error-foreground,currentColor));
      --accent:var(--codex-theme-accent-text,var(--app-color-text-accent,var(--color-text-accent,var(--color-accent,currentColor))));
      --small:var(--text-settings-overview-label,.93em);
      text-align:start;
    }
    * { box-sizing:border-box }
    h1,p { margin:0 }
    h1 { font-size:var(--text-xl,1.5em); font-weight:var(--font-weight-semibold,600); line-height:1.3 }
    button,input { color:inherit; background:none; font:inherit; letter-spacing:inherit; border:0; padding:0 }
    button { cursor:pointer;
      display:inline-flex; align-items:center; justify-content:center; gap:6px; flex:none }
    :is(button,input):focus-visible { outline:2px solid var(--accent); outline-offset:2px }
    button:disabled { cursor:default; opacity:.48 }
    .scroll { min-width:0; flex:1; overflow:auto; overscroll-behavior:contain; container-type:inline-size;
      padding:var(--padding-panel,clamp(16px,4vw,32px)); scrollbar-gutter:stable }
    main { margin:auto; max-width:var(--container-3xl,48rem); padding-bottom:2em }
    header,.tools,.actions,.identity,.name,.status { display:flex; align-items:center; gap:8px }
    header,.tools { justify-content:space-between }
    .tools,.name,.actions { flex-wrap:wrap }
    .tools { margin:26px 0 12px }
    .muted,.desc,.path,.hint,.status,.error,.badge,.original { color:var(--sub); font-size:var(--small) }
    .hint { margin-top:6px }
    .path { display:block; overflow-wrap:anywhere; user-select:text; margin-top:12px }
    .action,.close { padding:6px 11px; font-size:var(--small); border:1px solid var(--line); border-radius:var(--radius-lg,9px) }
    .close { padding:6px; border:0 }
    .action:enabled:hover,.close:hover { background:var(--wash) }
    .table { border:1px solid var(--line); border-radius:var(--radius-xl,14px); overflow:hidden }
    .row { display:grid; grid-template-columns:minmax(0,1fr) 4em 6.5em 5em;
      align-items:center; gap:14px; padding:15px 18px }
    .row+.row { border-top:1px solid var(--line) }
    .head { padding-block:10px; background:var(--wash); color:var(--sub) }
    .head span { font-size:var(--small) }
    .end { justify-self:end }
    .identity { min-width:0; gap:12px }
    .copy { min-width:0; overflow-wrap:anywhere }
    .icon { display:grid; place-items:center; border-radius:10px; flex:none; width:36px; height:36px; background:var(--wash) }
    .name { gap:7px; user-select:text }
    .badge { color:var(--accent); font-size:.85em; padding:0 6px; border-radius:5px;
      background:color-mix(in srgb,var(--accent) 10%,transparent) }
    .desc,.error { margin-top:3px; white-space:pre-wrap }
    .error,.status.failed { color:var(--bad) }
    .status { gap:6px; white-space:nowrap }
    .status::before { content:""; display:block; width:6px; height:6px; border-radius:50%; background:currentColor }
    .running { color:var(--color-text-success,var(--accent)) }
    .rename { border:0; justify-self:start; padding:6px; margin-inline-start:-6px }
    .editor { display:flex; align-items:center; flex-wrap:wrap; gap:8px; grid-column:1/-1 }
    .editor input { min-width:0; width:100%; flex:1 1 12em; border:1px solid var(--line); border-radius:8px; padding:6px 10px; user-select:text }
    .editor .original { flex-basis:100%; overflow-wrap:anywhere }
    .save { color:var(--accent) }
    [role=switch] { border-radius:99px; width:var(--switch-track-width,32px); height:var(--switch-track-height,19px);
      padding:var(--switch-thumb-offset,3px); justify-content:start;
      background:var(--switch-track-color,color-mix(in srgb,currentColor 28%,transparent)) }
    [role=switch]::before { content:""; display:block; border-radius:50%; background:var(--switch-thumb-color,Canvas);
      width:var(--switch-thumb-size,13px); aspect-ratio:1; box-shadow:var(--switch-thumb-shadow,0 1px 3px #0003) }
    [role=switch][aria-checked=true] { background:var(--switch-track-color-checked,var(--codex-theme-accent-color,var(--codex-base-accent,var(--color-token-bg-accent,var(--accent))))); justify-content:end }
    [role=switch][aria-checked=true]::before { background:var(--switch-thumb-color-checked,var(--color-token-on-accent,var(--switch-thumb-color,Canvas))) }
    .empty { text-align:center; padding:35px 18px }
    .empty p { margin-top:6px }
    .notice { font-size:var(--small); overflow-wrap:anywhere; color:var(--sub) }
    .notice:not(:empty) { margin-bottom:12px }
    .notice[role=alert] { color:var(--bad) }
    @container (max-width:38em) {
      .row { padding:12px; grid-template-columns:minmax(0,1fr) auto; gap:5px 10px }
      .icon,.head .middle { display:none }
      .rename { grid-column:1; grid-row:2 }
      .status { grid-column:1; grid-row:3 }
      .row [role=switch] { grid-column:2; grid-row:1/4 }
    }
  `;

  function el(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text != null) element.textContent = String(text);
    return element;
  }
  const paths = {
    mods: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M17.5 14v7 M14 17.5h7",
    folder: "M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
    rescan: "M20 5v5h-5 M4 19v-5h5 M20 10a8 8 0 0 0-15-2 M4 14a8 8 0 0 0 15 2",
    close: "M6 6l12 12 M6 18L18 6",
  };
  function icon(name, size = 16) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d", paths[name] || paths.mods);
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.style.cssText = "flex:none;width:" + size + "px;height:" + size + "px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round";
    svg.setAttribute("aria-hidden", "true");
    svg.append(path);
    return svg;
  }
  function button(label, action, symbol) {
    const b = el("button", "action");
    b.type = "button";
    if (symbol) b.append(icon(symbol));
    b.append(el("span", "", label));
    if (action) b.addEventListener("click", action);
    return b;
  }
  function showDialog(dialog) {
    if (dialog.showModal) dialog.showModal();
    else dialog.setAttribute("open", "");
  }

  let link, anchor, nav, page;
  const dialogSelector = 'dialog,[role="dialog"],[role="alertdialog"]';
  const settingsNav = '[data-settings-nav],[data-settings-sidebar],[data-settings-navigation]';
  const navigation = 'nav,aside,[role="navigation"],[role="tablist"],' + settingsNav;
  const controls = 'button,a,[role=button],[role=tab],[role=menuitem]';
  const markers = ["data-settings-panel-slug","data-settings-tab","data-settings-section"];
  const general = markers.flatMap(a => ["general-settings","general"].map(s => '[' + a + '="' + s + '" i]')).join(",");
  const panels = '[data-settings-panel],[role=tabpanel]';
  const menuSelector = [navigation, general, dialogSelector, panels].join(",");
  const settingsLabel = /^(设置|設定|偏好设置|偏好設定|Settings|Preferences)(导航|導覽| navigation| menu)?$/i;
  const generalLabel = /^(常规|常规设置|一般|一般設定|通用|General|General settings)$/i;

  // Some layouts keep an invisible copy of the settings shell for another
  // breakpoint. Inspect ancestors too, and require a usable box in a renderer.
  function visible(node) {
    if (!node?.isConnected || node.closest('[hidden],[inert],[aria-hidden="true"],dialog:not([open])')) return false;
    if (node.checkVisibility) {
      if (!node.checkVisibility({ visibilityProperty:true, checkVisibilityCSS:true })) return false;
    } else {
      for (let p = node; p; p = p.parentElement) {
        const s = getComputedStyle(p);
        if (s.display === "none" || s.visibility === "hidden" || s.visibility === "collapse" || s.contentVisibility === "hidden") return false;
      }
    }
    if (!document.documentElement.getClientRects().length) return true; // no layout engine, e.g. jsdom
    const box = node.getBoundingClientRect();
    return box.width > 0 && box.height > 0;
  }
  function label(node) {
    const id = node.getAttribute("aria-labelledby")?.split(/\s+/)[0];
    return (node.getAttribute("aria-label") || (id && document.getElementById(id)?.textContent) || "").trim();
  }
  function settingsDialog(dialog) {
    if (!dialog || dialog.matches('[role="alertdialog"],[data-mod-settings-page]')) return false;
    if (settingsLabel.test(label(dialog))) return true;
    return [...dialog.querySelectorAll('[data-settings-panel],[data-settings-panel-slug],' + navigation)]
      .some(node => node.closest(dialogSelector) === dialog && visible(node) &&
        (node.matches('[data-settings-panel],[data-settings-panel-slug],' + settingsNav) || settingsLabel.test(label(node))));
  }
  // Only a native settings panel or the active panel explicitly paired with a
  // settings tab is safe to replace. Unknown layouts get the modal instead.
  function findPanel(dialog) {
    const available = node => node && node.closest(dialogSelector) === dialog &&
      !node.matches(controls + ",input,textarea,select,[contenteditable=true]") &&
      !(nav?.matches(navigation) && nav.contains(node)) &&
      !node.contains(link) && !node.contains(anchor) && visible(node);
    const native = [...(dialog || document).querySelectorAll("[data-settings-panel]")].filter(available);
    if (native.length) return native.length === 1 ? native[0] : null;
    if (!anchor || !nav || anchor.closest(dialogSelector) !== dialog) return null;
    const tabs = [...nav.querySelectorAll('[role=tab][aria-selected=true]')]
      .filter(t => t.closest(dialogSelector) === dialog && t.closest(navigation) === anchor.closest(navigation) && visible(t));
    if (tabs.length !== 1) return null;
    const tab = tabs[0], id = tab.getAttribute("aria-controls");
    const panel = id && document.getElementById(id);
    if (!panel || !panel.matches('[role=tabpanel]') || !available(panel)) return null;
    const labelledBy = panel.getAttribute("aria-labelledby");
    if (labelledBy && !labelledBy.split(/\s+/).includes(tab.id)) return null;
    return panel;
  }
  function panelIdentity(panel) {
    if (!panel) return null;
    if (panel.hasAttribute("data-settings-panel")) return "native:" + panel.getAttribute("data-settings-panel");
    if (panel.matches('[role=tabpanel]')) return "tab:" + panel.id;
    return null;
  }

  // The native navigation label can have a different type scale from the button
  // around it. Match the text itself, without copying routes, IDs or event handlers.
  function syncAppearance() {
    function match(source, target, properties) {
      if (!source || !target) return;
      const computed = getComputedStyle(source);
      for (const prop of properties) {
        if (computed[prop] && target.style[prop] !== computed[prop]) target.style[prop] = computed[prop];
      }
    }
    const type = ["fontFamily","fontSize","fontStyle","fontWeight","lineHeight","letterSpacing","fontVariationSettings","color"];
    if (anchor && link) {
      const nativeLabel = anchor.querySelector("[data-tooltip-enablement-target]") ||
        [...anchor.querySelectorAll("span,div")].reverse().find(n => generalLabel.test(n.textContent.trim()));
      match(nativeLabel || anchor, link, type);
      match(anchor, link, ["paddingInlineStart","paddingInlineEnd","borderRadius","height"]);
      match(anchor.querySelector("svg"), link.querySelector("svg"), ["width","height"]);
    }
    if (page?.panel) {
      const {container, host, title} = page;
      const heading = container.querySelector("h1,[role=heading][aria-level='1'],.settings-dialog-panel-header h2");
      const row = container.querySelector("[data-settings-search-entry] label, label, [data-settings-search-entry] .text-default") ||
        container.querySelector(".text-base:not(.text-secondary):not(.text-tertiary)");
      match(row || container, host, type);
      match(heading, title, type);
    }
  }

  function hidePage(restoreFocus = true) {
    if (!page) return;
    const old = page;
    page = null;
    clearTimeout(old.poll);
    old.container?.removeAttribute("data-mod-settings-container");
    old.host.remove();
    link?.removeAttribute("aria-current");
    if (restoreFocus) old.focus?.focus({preventScroll: true});
  }
  function openPage(dialog = null) {
    if (page) return;
    const panel = findPanel(dialog);
    const host = el(panel ? "div" : "dialog");
    host.setAttribute("data-mod-settings-page", "");
    host.setAttribute("aria-label", "插件管理");
    // Keep the actual native settings surface (including custom backgrounds,
    // rounded corners and window insets) in the layout, swapping only its contents.
    const container = panel && ([...panel.querySelectorAll('.settings-dialog-content,[class~="electron:bg-surface"]')]
      .find(node => visible(node) && node.closest(panels) === panel) || panel);
    const current = page = {host, panel, container, slug:panelIdentity(panel), focus:document.activeElement};
    const mount = panel ? host : el("div");
    if (!panel) host.append(mount);
    const shadow = mount.attachShadow({mode:"open"});
    const scroll = el("div", "scroll"), main = el("main"), header = el("header");
    const close = button("", () => hidePage(), "close");
    close.className = "close";
    close.setAttribute("aria-label", "关闭插件管理");
    close.title = "关闭插件管理 (Esc)";
    current.title = el("h1", "", "插件管理");
    header.append(current.title, close);
    const tools = el("div", "tools"), actions = el("div", "actions");
    const summary = el("span", "muted", "正在扫描…");
    const kindLabels = {exe:"独立 EXE", jar:"独立 JAR", closure:"桌宠与主题", usage:"内嵌面板",
      codex:"Codex 插件", skill:"技能", mcp:"MCP", extension:"其他扩展"};
    const refresh = button("重新扫描", () => request(() => api.list(), scanSummary), "rescan");
    const folder = button("打开目录", () => request(() => api.openFolder(), "", false), "folder");
    actions.append(refresh, folder);
    tools.append(summary, actions);
    const table = el("div", "table"), path = el("div", "path"), notice = el("div", "notice");
    const hint = el("p", "hint");
    notice.setAttribute("role", "status");
    main.append(header, hint, tools, notice, table, path);
    scroll.append(main);
    shadow.append(el("style", "", css), scroll);
    if (panel) {
      container.append(host);
      syncAppearance();
      container.setAttribute("data-mod-settings-container", "");
      link?.setAttribute("aria-current", "page");
    } else {
      host.addEventListener("cancel", e => { e.preventDefault(); hidePage(); });
      document.body.append(host);
      showDialog(host);
    }
    close.focus({preventScroll:true});

    let busy = false, editor, loading = false, revision = 0, stamp, realtime, scannedIds;
    // Only an explicit, successful scan advances this page's baseline. Status updates
    // and edits can refresh the list without swallowing additions or removals.
    function scanSummary({mods}) {
      const currentIds = new Set(mods.filter(mod => !mod.detached).map(mod => mod.id));
      const previous = scannedIds;
      scannedIds = currentIds;
      if (!previous) return "目录中的插件加载完成，共 " + currentIds.size + " 个插件。";
      let retained = 0;
      for (const id of currentIds) if (previous.has(id)) retained++;
      const added = currentIds.size - retained, removed = previous.size - retained;
      const changes = [];
      if (added) changes.push("新增了 " + added + " 个插件");
      if (removed) changes.push("减少了 " + removed + " 个插件");
      return "目录中的插件加载完成，较上次" + (changes.join("、") || "没有插件增减") + "。";
    }
    function schedulePoll() {
      clearTimeout(current.poll);
      if ((!loading && !stamp) || busy || editor || page !== current) return;
      current.poll = setTimeout(async () => {
        if (busy || editor || page !== current) return;
        const started = revision;
        try {
          const data = await api.list(stamp);
          if (started !== revision || page !== current) return;
          if (data !== null) {
            const focused = shadow.activeElement?.dataset;
            render(data);
            restore(focused);
          }
        } catch {
          if (started !== revision || page !== current) return;
          notice.setAttribute("role","alert");
          notice.textContent = "暂时无法读取状态，请重新扫描。";
          loading = false;
          stamp = undefined;
        }
        schedulePoll();
      }, loading ? 2000 : 5000);
    }
    function restore(focused) {
      if (!focused?.modId) return;
      [...table.querySelectorAll("button[data-mod-id]")].find(b =>
        b.dataset.modId === focused.modId && b.dataset.action === focused.action)?.focus({preventScroll:true});
    }
    function setBusy(value) {
      busy = value;
      main.setAttribute("aria-busy", String(value));
      for (const b of main.querySelectorAll("button:not(.close),input")) {
        b.disabled = value || b.hasAttribute("data-blocked") || (!!editor && !editor.contains(b));
      }
    }
    async function request(call, message, update = true, focused = shadow.activeElement?.dataset) {
      if (busy || current !== page) return;
      revision++;
      clearTimeout(current.poll);
      setBusy(true);
      notice.textContent = message === scanSummary ? "正在扫描 Mods 目录…" : "";
      try {
        const data = await call();
        if (current !== page) return;
        if (update) render(data);
        notice.setAttribute("role", "status");
        notice.textContent = typeof message === "function" ? message(data) : message;
      } catch (err) {
        if (current !== page) return;
        if (!table.childElementCount) summary.textContent = "无法读取插件目录";
        notice.setAttribute("role", "alert");
        notice.textContent = String(err?.message || err || "操作失败，请重试。");
      } finally {
        if (current === page) {
          setBusy(false);
          if (editor) editor.querySelector("input").focus({preventScroll:true});
          else restore(focused);
          schedulePoll();
        }
      }
    }
    function edit(mod, row, trigger) {
      if (busy || editor || current !== page || mod.detached || mod.state === "stopping") return;
      revision++;
      clearTimeout(current.poll);
      notice.textContent = "";
      editor = el("form","editor");
      const input = el("input");
      input.type = "text";
      input.value = mod.name;
      input.autocomplete = "off";
      input.setAttribute("aria-label","插件显示名");
      const save = button("保存");
      save.classList.add("save");
      save.type = "submit";
      function submit(value) {
        request(() => api.rename(mod.id, value), value ? "已保存显示名，目录名保持不变。" : "已恢复跟随目录名。", true, trigger.dataset);
      }
      function cancel() {
        if (busy || !editor) return;
        editor.remove();
        editor = current.cancelEdit = null;
        setBusy(false);
        notice.textContent = "";
        trigger.focus({preventScroll:true});
        schedulePoll();
      }
      current.cancelEdit = cancel;
      editor.append(el("span","original","目录名为 " + (mod.folderName || mod.name)), input, save, button("取消", cancel));
      if (mod.customName) editor.append(button("恢复目录名", () => submit("")));
      editor.addEventListener("submit", event => {
        event.preventDefault();
        const value = input.value.trim();
        if (!value || [...value].length > 64) {
          notice.setAttribute("role","alert");
          notice.textContent = "请输入 1 到 64 个字符的显示名。";
          input.focus();
          return;
        }
        submit(value);
      });
      row.append(editor);
      setBusy(false);
      input.focus();
      input.select();
    }
    function isOn(mod) {
      return !!mod.enabled || (realtime && (mod.state === "running" || mod.state === "loading"));
    }
    function canToggle(mod) {
      return mod.state !== "stopping" && ((!mod.detached && mod.ready !== false) || (realtime && isOn(mod)));
    }
    function change(mod) {
      if (!canToggle(mod)) return;
      const enabled = !isOn(mod);
      // The host confirms third-party EXE/JAR files outside of the renderer.
      request(() => api.toggle(mod.id, enabled), data => {
        const updated = data.mods.find(m => m.id === mod.id);
        if (!updated) return mod.detached && !enabled ? "已从运行列表移除。" : "找不到该插件，请重新扫描。";
        if (updated.enabled !== enabled) return "未更改插件开关。";
        if (!realtime) return "已保存，下次启动生效。";
        if (!enabled && updated.state === "running") {
          notice.setAttribute("role", "alert");
          return "插件仍在运行。下次启动时将不再自动启用。";
        }
        return "开关已保存。";
      });
    }
    function render({mods, root, stamp: nextStamp, realtime: connected}) {
      if (!Array.isArray(mods)) throw new Error("插件列表格式有误，请重新扫描。");
      stamp = nextStamp;
      realtime = connected === true;
      hint.textContent = realtime
        ? "点击开关即可启停插件，无需重启 Codex。选择会自动保存。"
        : "当前只能保存开关。请完全退出 ChatGPT，再打开「Codex（带插件）」。";
      loading = mods.some(m => m.state === "loading" || m.state === "stopping");
      editor = current.cancelEdit = null;
      const running = mods.filter(m => m.running).length;
      const selected = mods.filter(m => m.enabled).length;
      const detached = mods.filter(m => m.detached).length;
      summary.textContent = realtime
        ? "共 " + mods.length + " 个插件 · " + running + " 个运行中" + (detached ? " · " + detached + " 个已移出目录" : "")
        : running + " 个运行中 · 下次启用 " + selected + " 个";
      path.textContent = root || "";
      table.replaceChildren();
      if (!mods.length) {
        const empty = el("div", "empty");
        empty.append(el("strong", "", "尚未发现插件"), el("p", "muted", "打开目录，放入插件文件夹、EXE 或 JAR 文件，再重新扫描。"));
        table.append(empty);
        return;
      }
      const heading = el("div", "row head");
      heading.append(el("span", "", "插件"), el("span", "middle", "重命名"), el("span", "middle", "当前状态"), el("span", "end", realtime ? "即时启停" : "下次启动"));
      table.append(heading);
      for (const mod of mods) {
        const row = el("div", "row"), identity = el("div", "identity"), copy = el("div", "copy");
        const glyph = el("div", "icon");
        glyph.append(icon("mods", 19));
        const name = el("div", "name");
        name.append(el("bdi", "", mod.name));
        const rename = button("重命名", () => edit(mod, row, rename));
        rename.classList.add("rename");
        rename.dataset.modId = mod.id;
        rename.dataset.action = "rename";
        rename.setAttribute("aria-label","重命名 " + mod.name);
        if (mod.detached || mod.state === "stopping") {
          rename.disabled = true;
          rename.setAttribute("data-blocked", "");
        } else {
          name.title = (mod.customName ? "目录名为 " + mod.folderName + " · " : "") + "右键重命名";
        }
        name.addEventListener("contextmenu", event => {
          event.preventDefault();
          event.stopPropagation();
          edit(mod, row, rename);
        });
        if (mod.detached) name.append(el("span", "badge", "已移出目录"));
        else if (mod.isNew) name.append(el("span", "badge", "新发现"));
        copy.append(name);
        if (mod.description) copy.append(el("div", "desc", mod.description));
        if (mod.entry) copy.append(el("div", "desc", [kindLabels[mod.kind],mod.entry].filter(Boolean).join(" · ")));
        const blocked = !canToggle(mod);
        if (mod.error) copy.append(el("div", "error", mod.error));
        identity.append(glyph, copy);
        const status = el("span", "status", mod.statusText || "状态未知");
        if (mod.state === "running") status.classList.add("running");
        if (["timeout","failed","exited","invalid"].includes(mod.state)) status.classList.add("failed");
        const toggle = el("button", "end");
        toggle.type = "button";
        toggle.dataset.modId = mod.id;
        toggle.setAttribute("role", "switch");
        toggle.setAttribute("aria-label", (realtime ? "即时启停 " : "下次启动启用 ") + mod.name);
        toggle.setAttribute("aria-checked", String(isOn(mod)));
        toggle.disabled = blocked;
        if (blocked) toggle.setAttribute("data-blocked", "");
        toggle.addEventListener("click", () => change(mod));
        row.append(identity, rename, status, toggle);
        table.append(row);
      }
    }
    request(() => api.list(), data => { scanSummary(data); return ""; });
  }

  // Match native settings navigation only. Chat messages can contain identical words.
  function findAnchor() {
    for (const marker of document.querySelectorAll(general)) {
      const item = marker.closest(controls) || (marker.matches("[data-settings-panel-slug]") ? marker : null);
      if (!item || item.closest('[role=alertdialog],article,[data-settings-panel],[data-mod-settings-page]')) continue;
      if (!marker.hasAttribute("data-settings-panel-slug") && !item.closest(navigation) &&
          !settingsDialog(item.closest(dialogSelector))) continue;
      if (visible(item)) return item;
    }
    let firstTab;
    for (const group of document.querySelectorAll(navigation + "," + dialogSelector)) {
      const dialog = group.closest(dialogSelector);
      if (dialog && !settingsDialog(dialog)) continue;
      const items = [...group.querySelectorAll(controls + ',[tabindex]')].filter(n =>
        !n.closest('[data-mod-settings-link],article,[data-settings-panel]') && !group.contains(n.closest("[role=tabpanel]")) &&
        n.closest(dialogSelector) === dialog);
      const route = items.find(n => /^(?:app:\/\/-(?:\/index\.html#)?|#)?\/(?:settings|preferences)\/(?:general-settings|general)\/?(?:[?#].*)?$/i
        .test(n.getAttribute("href")) && visible(n));
      if (route) return route;
      const explicit = group.matches(settingsNav) || settingsLabel.test(label(group));
      if (!dialog && !explicit && ![...group.querySelectorAll('h2,h3,h4,div,span,[role=heading]')]
        .some(n => !n.childElementCount && /^(应用|應用|App|Application)$/.test(n.textContent.trim()))) continue;
      const item = items.find(n => generalLabel.test(label(n) || n.textContent.trim()) && visible(n));
      if (item) return item.closest(controls) || item;
      // Localized tabs may no longer carry the General slug. Use only an
      // explicitly identified settings navigation as a last resort.
      if (!firstTab && explicit && group.matches(navigation)) {
        firstTab = items.find(n => n.matches("[role=tab][aria-controls]") && n.closest(navigation) === group && visible(n));
      }
    }
    return firstTab;
  }
  function sync(records) {
    if (!window.document) return;
    // Streaming chat text must not trigger document-wide sidebar scans.
    const aligned = link?.isConnected && anchor?.isConnected && link.nextElementSibling === anchor;
    if (records && records.every(r => link?.contains(r.target) || page?.host.contains(r.target))) return;
    if (records && (!link || aligned) && (!page || page.host.isConnected) && !records.some(record =>
      (link && record.target.closest?.("head")) ||
      record.target === nav || record.target === page?.panel || record.target.closest?.(menuSelector) ||
      (record.type === "attributes" && record.target.querySelector(menuSelector)) ||
      [...record.addedNodes].some(node => node.matches?.(menuSelector) || node.querySelector?.(menuSelector))
    )) return;
    if (page && (!page.host.isConnected || panelIdentity(page.panel) !== page.slug ||
                 (page.panel && !visible(page.panel)) ||
                 (page.slug?.startsWith("tab:") && findPanel(page.panel.closest(dialogSelector)) !== page.panel))) hidePage(false);
    const next = findAnchor();
    if (aligned && next === anchor) return syncAppearance();
    if (page?.panel && link && next !== anchor) hidePage(false);
    link?.remove();
    link = nav = null;
    anchor = next;
    if (!anchor) return;
    nav = anchor.closest(navigation) || anchor.parentElement;
    link = button("插件管理", event => {
      event.preventDefault();
      event.stopPropagation();
      openPage(anchor.closest(dialogSelector));
    }, "mods");
    link.className = "";
    link.setAttribute("data-mod-settings-link", "");
    if (page?.panel) link.setAttribute("aria-current", "page");
    link.title = "插件管理 (Ctrl+Alt+M)";
    anchor.before(link);
    syncAppearance();
  }
  function onClick(event) {
    if (page && !page.host.contains(event.target) && nav?.contains(event.target) && !link.contains(event.target)) hidePage(false);
  }
  function onKey(event) {
    if (event.defaultPrevented || event.isComposing || event.repeat) return;
    const shortcut = event.ctrlKey && event.altKey && !event.shiftKey && !event.metaKey &&
      (event.code === "KeyM" || event.key?.toLowerCase() === "m");
    if (!shortcut && !(event.key === "Escape" && page)) return;
    const target = event.target?.closest ? event.target : document.activeElement;
    const dialog = target?.closest(dialogSelector) ||
      [...document.querySelectorAll('dialog[open],[aria-modal="true"]')].filter(visible).at(-1);
    if (dialog && dialog !== page?.host && !settingsDialog(dialog)) return;
    event.preventDefault();
    event.stopPropagation();
    if (!shortcut && page?.cancelEdit) page.cancelEdit();
    else if (page) hidePage();
    else openPage(dialog);
  }
  function resize() { sync(); }
  const observer = new MutationObserver(sync);
  observer.observe(document.documentElement, {childList:true, subtree:true, attributes:true,
    attributeFilter:[...markers,"data-settings-panel","data-settings-nav","data-settings-sidebar","data-settings-navigation","hidden","inert","aria-hidden",
      "aria-label","aria-labelledby","aria-selected","aria-controls","id","href","open","role","class","style","data-theme","data-color-scheme","data-density","data-appearance-preset"]});
  const scheme = window.matchMedia?.("(prefers-color-scheme: dark)");
  scheme?.addEventListener("change", syncAppearance);
  document.addEventListener("click", onClick, true);
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("resize", resize);
  sync();
  function cleanup() {
    if (window[key] !== cleanup) return;
    observer.disconnect();
    scheme?.removeEventListener("change", syncAppearance);
    document.removeEventListener("click", onClick, true);
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("resize", resize);
    hidePage(false);
    link?.remove();
    style.remove();
    delete window[key];
  }
  window[key] = cleanup;
  return cleanup;
}
