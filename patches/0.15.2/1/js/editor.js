/* OrbitIt — menu editor panel. Edits %APPDATA%/OrbitIt/config.json; the native app reloads it live. */
(function () {
  "use strict";
  const { ACTIONS, ACTION_GROUPS, CONTEXTS, COLORS, TYPES, STRINGS } = Defs;
  const cp = Orbit.nodeRequire("child_process");
  const { fs, path } = Orbit;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

  // texts come from shared/locales (js/i18n.js); Spanish and English are generated from defs.js and
  // the shared JSON files by tools/i18n-extraer.js, so they read exactly as the definitions
  const I18N = window.OrbitI18n;
  let lang = "es";
  const S = (k) => { const s = I18N.t("ui." + k, lang); return s === "ui." + k ? k : s; };
  const N = (k, n) => S(k).replace("{0}", n);   // a count inside its text: "{0} items", "{0}개 항목"
  const L = (o) => I18N.label(o, lang);
  /** Gives every definition its locale key, so languages other than es/en find its translation. */
  function tagDefs() {
    for (const a of ACTIONS) { a._k = "action." + a.id; if (a.hint) a.hint._k = a._k + ".hint"; for (const g of a.args || []) g._k = a._k + ".arg." + g.key; }
    for (const [k, g] of Object.entries(ACTION_GROUPS)) g._k = "group." + k;
    for (const c of CONTEXTS) { c._k = "context." + c.key; if (c.hint) c.hint._k = c._k + ".hint"; }
    for (const [k, t] of Object.entries(TYPES)) t._k = "type." + k;
    for (const [k, p] of Object.entries(themeParams.params || {})) p._k = "param." + k;
  }
  /** The language picked in Ajustes › Idioma, else After Effects' own. */
  const pickLang = () => I18N.normalize(cfg && cfg.ui && cfg.ui.lang && cfg.ui.lang !== "auto" ? cfg.ui.lang : (info && info.lang) || "en");
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const uid = () => "i" + Math.random().toString(36).slice(2, 9);
  const norm = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

  let icons = {};
  let themeParams = { params: {}, themes: {} };   // shared/theme-params.json
  let cfg = null, info = null, catalog = { list: [], groups: {}, byRef: {}, byKey: {} }, effects = null;
  const state = { ctx: "comp", path: [], sel: -1, target: "ae" };

  // EffectCraft (beta): the native app keeps its wheel menus in effectcraft-config.json, same shape
  // as config.json. The Menus tab edits one or the other; everything else stays After Effects'.
  let ecCfg = null, ecMenus = null, ecMtime = 0;
  const EC_PATH = () => path.join(Orbit.dataDir, "effectcraft-config.json");
  const EC_SKIP = { "layer.adjustment": 1 };   // EffectCraft has no adjustment layers to tell apart
  const isEc = () => state.target === "ec" && !!ecCfg;
  const M = () => (isEc() ? ecCfg : cfg);
  const ctxList = () => (isEc() ? CONTEXTS.filter((c) => !EC_SKIP[c.key]) : CONTEXTS);
  const ecMtimeNow = () => { try { return fs.statSync(EC_PATH()).mtimeMs; } catch (e) { return 0; } };
  function ecShape(c) {
    c.presets = c.presets || {};
    if (!Object.keys(c.presets).length) c.presets.EffectCraft = { contexts: {} };
    if (!c.presets[c.activePreset]) c.activePreset = Object.keys(c.presets)[0];
    const p = c.presets[c.activePreset];
    p.contexts = p.contexts || {};
    return c;
  }
  /** Reads effectcraft-config.json; it only exists once OrbitIt.exe with EffectCraft support has run. */
  function loadEc() {
    ecMtime = ecMtimeNow();
    if (!ecMtime) { ecCfg = null; if (state.target === "ec") state.target = "ae"; return; }
    try { ecCfg = ecShape(Orbit.readJsonFile(EC_PATH())); } catch (e) { ecMtime = -1; /* half-written: next tick */ }
  }
  function writeEc() {
    const p = EC_PATH(), tmp = p + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(ecCfg, null, 2), "utf8");
    fs.renameSync(tmp, p);
    ecMtime = ecMtimeNow();
  }
  /** EffectCraft's own menu bar (shared/effectcraft-menus.json), read on first use. */
  function ecTree() {
    if (!ecMenus) {
      try { ecMenus = Orbit.readJsonFile(Orbit.resolve("shared/effectcraft-menus.json")).menus || []; } catch (e) { ecMenus = []; }
      (function walk(nodes, trail) {
        for (const n of nodes) {
          n.where = trail.join(" › ");
          if (n.items) walk(n.items, trail.concat(n.label));
        }
      })(ecMenus, []);
    }
    return ecMenus;
  }
  function ecNode(p) {
    let n = { items: ecTree() };
    for (const i of p) { n = n.items && n.items[i]; if (!n) return null; }
    return n;
  }
  function ecLeaves() {
    const out = [];
    (function walk(nodes, at) { nodes.forEach((n, i) => { if (n.items) walk(n.items, at.concat(i)); else out.push({ n, p: at.concat(i) }); }); })(ecTree(), []);
    return out;
  }
  /** The menu entry an item runs: same command and, when it has them, the same params. */
  function ecLabel(it) {
    const pk = JSON.stringify(it.params || null), all = ecLeaves().filter((x) => x.n.cmd === it.cmd);
    const l = all.find((x) => JSON.stringify(x.n.params || null) === pk) || all[0];
    return l ? l.n : null;
  }
  function ecIcon(cmd) {
    const c = String(cmd || "");
    const rules = [[/^keys?\.|keyframe|easy/, "spline"], [/^layer\.new|^layer\.add|\.new$/, "plus"], [/text/, "type"], [/camera/, "camera"], [/light/, "lightbulb"],
      [/mask|shape/, "pen-tool"], [/^effect/, "sparkles"], [/^edit\.(copy|dup)/, "copy"], [/^edit\./, "pencil"], [/render/, "clapperboard"], [/^comp/, "film"],
      [/^file|import|export|save/, "file"], [/^view|zoom/, "eye"], [/^window|panel/, "app-window"], [/^layer\./, "layers"]];
    for (const [re, ic] of rules) if (re.test(c) && icons[ic]) return ic;
    return icons.command ? "command" : "circle-dot";
  }
  /** Runs one EffectCraft command through its control port, as the wheel would. */
  function ecCall(method, params) {
    const net = Orbit.nodeRequire("net");
    const port = (ecCfg && ecCfg.effectcraft && ecCfg.effectcraft.port) || 9877;
    return new Promise((resolve) => {
      let buf = "", done = false;
      const end = (r) => { if (done) return; done = true; try { sock.destroy(); } catch (e) { } resolve(r); };
      const sock = net.connect({ host: "127.0.0.1", port }, () => sock.write(JSON.stringify({ id: 1, method, params }) + "\n"));
      sock.setEncoding("utf8");
      sock.on("data", (d) => { buf += d; const i = buf.indexOf("\n"); if (i >= 0) { try { end(JSON.parse(buf.slice(0, i))); } catch (e) { end({ ok: false, error: String(e) }); } } });
      sock.on("error", () => end(null));
      setTimeout(() => end(null), 4000);
    });
  }

  // ------------------------------------------------------------------------------------------
  // boot
  async function boot() {
    try { window.OrbitBoot && window.OrbitBoot.ok(); } catch (e) { }
    try { icons = Orbit.readJsonFile(Orbit.resolve("shared/icons.json")).icons; } catch (e) { console.error(e); }
    try { themeParams = Orbit.readJsonFile(Orbit.resolve("shared/theme-params.json")); } catch (e) { console.error(e); }
    try { I18N.load(path.join(Orbit.extensionPath(), "shared", "locales")); } catch (e) { console.error(e); }
    tagDefs();
    try {
      info = await Orbit.host("OrbitIt.info()");
      catalog = Orbit.loadCommands(info.appPackage, info.lang);
    } catch (e) { console.error(e); }
    // config.json held by another program at this very moment: wait a little rather than start on defaults
    for (let i = 0; ; i++) {
      try { cfg = Orbit.readConfig(); break; }
      catch (e) { if (i >= 10) throw e; await new Promise((r) => setTimeout(r, 300)); }
    }
    loadEc();
    lang = pickLang();
    document.documentElement.lang = lang;
    ensureShape();
    i18n();
    bindStatic();
    setupEggs();
    setupTour();
    paintEk();
    renderAll();
    pollApp();
    setInterval(pollApp, 4000);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) pollApp(); });
    setInterval(pollContext, 1500);
    watchExternalChanges();
  }

  function ensureShape() {
    cfg.hotkey = cfg.hotkey || { key: "Tab" };
    cfg.behavior = cfg.behavior || {};
    cfg.appearance = cfg.appearance || {};
    cfg.presets = cfg.presets || {};
    if (!Object.keys(cfg.presets).length) cfg.presets.Default = { contexts: {} };
    if (!cfg.presets[cfg.activePreset]) cfg.activePreset = Object.keys(cfg.presets)[0];
    const p = cfg.presets[cfg.activePreset];
    p.contexts = p.contexts || {};
    if (ecCfg) ecShape(ecCfg);
  }

  const preset = () => M().presets[M().activePreset];
  const DOCK = "dock", DOCK_MAX = 7;
  const DOCK_DEF = { key: DOCK, icon: "ellipsis", es: "Flotantes", en: "Floating", base: true };
  const ctxDef = (key) => (key === DOCK ? DOCK_DEF : ctxList().find((c) => c.key === key));
  function contextItems(key, create) {
    if (key === DOCK) { const p = preset(); if (!p.dock && create) p.dock = []; return p.dock || []; }
    const c = preset().contexts;
    if (!c[key] && create) c[key] = [];
    return c[key] || [];
  }
  function levelItems() {
    let items = contextItems(state.ctx, true);
    for (const i of state.path) items = (items[i] && items[i].items) || [];
    return items;
  }
  function levelFolders() {
    const out = [];
    let items = contextItems(state.ctx, true);
    for (const i of state.path) { out.push(items[i]); items = items[i].items; }
    return out;
  }
  const selected = () => levelItems()[state.sel] || null;
  const accent = () => (cfg.appearance.accent || "#B9ACFF");
  function inheritedColor() {
    const f = levelFolders().reverse().find((x) => x.color);
    return f ? f.color : null;
  }

  // The config can change behind our back (another panel instance, a script, a manual edit).
  // Reload when that happens so a later save never resurrects stale values.
  let lastMtime = 0;
  function configMtime() { try { return fs.statSync(Orbit.configPath).mtimeMs; } catch (e) { return 0; } }
  function watchExternalChanges() {
    lastMtime = configMtime();
    setInterval(() => {
      watchBook();
      const em = ecMtimeNow();
      if (em !== ecMtime && !saveTimer) {
        const had = !!ecCfg;
        loadEc();
        if (isEc() || had !== !!ecCfg) { if (!isEc()) state.target = "ae"; renderAll(); }
      }
      const m = configMtime();
      if (!m || m === lastMtime || saveTimer) return;
      lastMtime = m;
      try {
        cfg = Orbit.readJsonFile(Orbit.configPath);
        ensureShape(); renderAll();
      } catch (e) { /* half-written by someone else: next tick */ }
    }, 1000);
  }

  let saveTimer = 0;
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = 0;
      try {
        if (isEc()) writeEc();
        else { Orbit.writeConfig(cfg); lastMtime = configMtime(); }
      } catch (e) { toast(String(e.message || e), true); }
    }, 180);
  }

  // ------------------------------------------------------------------------------------------
  // theme / i18n
  function hexA(hex, a) {
    const v = parseInt(String(hex).replace("#", ""), 16);
    return `rgba(${(v >> 16) & 255},${(v >> 8) & 255},${v & 255},${a})`;
  }
  function i18n() {
    $$("[data-i18n]").forEach((el) => { el.textContent = S(el.dataset.i18n); });
    $$("[data-tip]").forEach((el) => { el.title = S(el.dataset.tip); });
    hydrateIcons(document);
  }
  function iconSvg(name, cls = "") {
    const d = icons[name] || icons["circle-dot"] || "";
    return `<svg class="ico ${cls}" viewBox="0 0 24 24"><path d="${d}"/></svg>`;
  }
  function hydrateIcons(root) {
    $$("svg[data-icon]", root).forEach((s) => {
      s.setAttribute("viewBox", "0 0 24 24");
      s.innerHTML = `<path d="${icons[s.dataset.icon] || ""}"/>`;
    });
  }

  // ------------------------------------------------------------------------------------------
  // rendering
  function renderAll() {
    renderPresetSelect();
    renderContexts();
    renderCrumbs();
    renderRing();
    renderToolbar();
    renderInspector();
    renderSettings();
  }
  function renderLevel() { renderCrumbs(); renderRing(); renderToolbar(); renderInspector(); renderContexts(); }

  function renderPresetSelect() {
    $("#preset").innerHTML = Object.keys(M().presets).map((k) => `<option ${k === M().activePreset ? "selected" : ""}>${esc(k)}</option>`).join("");
  }

  function countDeep(items) { return (items || []).reduce((n, it) => n + 1 + (it.type === "folder" ? countDeep(it.items) : 0), 0); }

  // --- what's selected in AE right now (polled while the panel is open) -----------------------
  let live = null, liveKey = "";
  function liveContext() {
    if (isEc() || !live || !live.chain || !preset()) return null;
    const defined = preset().contexts || {};
    const chain = live.chain.filter((k) => k !== "default");
    const specific = chain.find((k) => ctxDef(k)) || chain[0];
    const used = chain.find((k) => (defined[k] || []).length) || specific;
    return specific ? { chain, specific, used } : null;
  }
  let ctxBusy = false;
  async function pollContext() {
    // one call at a time: while AE is busy (render, a dialog) calls would pile up and run in a burst
    if (ctxBusy || document.hidden || $("#tab-menus").hidden) return;
    ctxBusy = true;
    try { live = await Orbit.host("OrbitIt.context()"); } catch (e) { live = null; } finally { ctxBusy = false; }
    const k = live && live.chain ? live.chain.join(",") : "";
    if (k !== liveKey) { liveKey = k; renderContexts(); }
  }

  function renderContexts() {
    const defined = preset().contexts;
    const chips = ctxList().filter((c) => c.base || defined[c.key] || c.key === state.ctx).map((c) => {
      const n = (defined[c.key] || []).length;
      return `<button class="chip ${c.key === state.ctx ? "on" : ""} ${n ? "" : "empty"}" data-ctx="${c.key}" title="${esc(S("contextHint") + " " + L(c))}">
        ${iconSvg(c.icon)}<span>${esc(L(c))}</span>${n ? `<span class="n">${n}</span>` : ""}</button>`;
    });
    const nd = (preset().dock || []).length;
    chips.push(`<button class="chip dock-chip ${state.ctx === DOCK ? "on" : ""} ${nd ? "" : "empty"}" data-ctx="${DOCK}" title="${esc(S("dockHint"))}">
      ${iconSvg(DOCK_DEF.icon)}<span>${esc(L(DOCK_DEF))}</span>${nd ? `<span class="n">${nd}</span>` : ""}</button>`);
    chips.push(`<button class="chip ghost" id="add-ctx" title="${esc(S("addContext"))}">${iconSvg("plus")}<span>${S("addContext")}</span></button>`);
    const now = liveContext();
    if (now) {
      const spec = ctxDef(now.specific), used = ctxDef(now.used);
      const tip = S("nowHint") + "\n" + now.chain.join(" › ");
      chips.unshift(`<button class="chip now ${now.used === state.ctx ? "on" : ""}" data-ctx="${now.used}" title="${esc(tip)}">${iconSvg("locate")}<span>${S("now")}: ${esc(spec ? L(spec) : now.specific)}${now.used !== now.specific && used ? " → " + esc(L(used)) : ""}</span></button>`);
      if (now.used !== now.specific && spec && !defined[now.specific])
        chips.splice(1, 0, `<button class="chip ghost now-add" data-addctx="${now.specific}" title="${esc(S("nowCreate") + " " + L(spec))}">${iconSvg("plus")}<span>${esc(L(spec))}</span></button>`);
    }
    $("#contexts").innerHTML = chips.join("");
    renderTarget();
  }
  /** After Effects | EffectCraft (beta): which app's wheel the Menus tab edits. */
  function renderTarget() {
    const box = $("#target");
    box.hidden = !ecCfg;
    if (!ecCfg) return;
    const ec = isEc();
    box.innerHTML = `<button class="chip ${ec ? "" : "on"}" data-target="ae">${esc(S("aeTarget"))}</button>
      <button class="chip ${ec ? "on" : ""}" data-target="ec" title="${esc(S("ecTargetHint"))}">${esc(S("ecTarget"))}<span class="beta">BETA</span></button>`
      + (ec ? `<span class="hint">${esc(S("ecTargetHint"))}</span>` : "");
  }
  function setTarget(t) {
    if (t === state.target) return;
    if (t === "ec") loadEc();
    state.target = t === "ec" && ecCfg ? "ec" : "ae";
    if (!ctxDef(state.ctx)) state.ctx = "comp";
    state.path = []; state.sel = -1;
    renderAll();
  }

  function renderCrumbs() {
    const ctx = ctxDef(state.ctx);
    const folders = levelFolders();
    let html = "";
    if (folders.length) {
      html += `<button data-crumb="-1">${esc(L(ctx))}</button>`;
      folders.forEach((f, i) => {
        html += `<span class="sep">›</span>`;
        html += i === folders.length - 1 ? `<span class="cur">${esc(L(f.label))}</span>` : `<button data-crumb="${i}">${esc(L(f.label))}</button>`;
      });
    } else {
      html += `<span class="cur">${esc(L(ctx))}</span><span class="sep">·</span><span>${esc(N("items", levelItems().length))}</span>`;
      if (ctx && ctx.hint) html += `<span class="sep">·</span><span>${esc(L(ctx.hint))}</span>`;
      if (ctx && !ctx.base) html += `<span class="grow"></span><button id="rm-ctx" title="${S("removeContext")}">${iconSvg("x")}</button>`;
    }
    $("#crumbs").innerHTML = html;
  }

  // ring geometry mirrors app/RadialView.cs; each style mirrors app/Theme.cs
  const RIN = 60, ROUT = 150, RC = 46;
  const THEMES = {
    minimal: { gap: 3, corner: 4 },
    glass: { gap: 5, corner: 11 },
    gradient: { gap: 3, corner: 7 },
    ae: { gap: 1.5, corner: 2, accent: "#2680EB" },
  };
  const THEME_IDS = ["minimal", "glass", "gradient", "ae"];
  const themeId = () => (THEMES[cfg.appearance.theme] ? cfg.appearance.theme : "minimal");
  const P = (r, a) => [r * Math.cos(a), r * Math.sin(a)];
  const f2 = (v) => Math.round(v * 100) / 100;
  const pt = (p) => `${f2(p[0])} ${f2(p[1])}`;

  /** Ring sector with a constant-width gap and rounded corners (same fillets as the app). */
  function sector(r0, r1, a0, a1, gap = 3, corner = 0) {
    const gi = gap / 2 / r0, go = gap / 2 / r1;
    const ai0 = a0 + gi, ai1 = a1 - gi, ao0 = a0 + go, ao1 = a1 - go;
    const c = Math.min(corner, (r1 - r0) / 2.2, ((ao1 - ao0) * r1) / 2.2, ((ai1 - ai0) * r0) / 2.2);
    const A = P(r0, ai0), B = P(r1, ao0), C = P(r1, ao1), D = P(r0, ai1);
    if (c < 0.5)
      return `M${pt(A)}L${pt(B)}A${r1} ${r1} 0 ${ao1 - ao0 > Math.PI ? 1 : 0} 1 ${pt(C)}L${pt(D)}A${r0} ${r0} 0 ${ai1 - ai0 > Math.PI ? 1 : 0} 0 ${pt(A)}Z`;
    const unit = (p, q) => { const dx = q[0] - p[0], dy = q[1] - p[1], l = Math.hypot(dx, dy); return [dx / l, dy / l]; };
    const add = (p, v, k) => [p[0] + v[0] * k, p[1] + v[1] * k];
    const ab = unit(A, B), dc = unit(D, C), co = c / r1, ci = c / r0;
    return `M${pt(add(A, ab, c))}L${pt(add(B, ab, -c))}Q${pt(B)} ${pt(P(r1, ao0 + co))}` +
      `A${r1} ${r1} 0 ${ao1 - ao0 - 2 * co > Math.PI ? 1 : 0} 1 ${pt(P(r1, ao1 - co))}Q${pt(C)} ${pt(add(C, dc, -c))}` +
      `L${pt(add(D, dc, c))}Q${pt(D)} ${pt(P(r0, ai1 - ci))}` +
      `A${r0} ${r0} 0 ${ai1 - ai0 - 2 * ci > Math.PI ? 1 : 0} 0 ${pt(P(r0, ai0 + ci))}Q${pt(A)} ${pt(add(A, ab, c))}Z`;
  }
  function arc(r, a0, a1) {
    const [x0, y0] = P(r, a0), [x1, y1] = P(r, a1);
    return `M${f2(x0)} ${f2(y0)}A${r} ${r} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${f2(x1)} ${f2(y1)}`;
  }
  const measureCtx = document.createElement("canvas").getContext("2d");
  // the text if it fits, else its shorter version ("key#short") if it has one, else cut with "…"
  function fit(text, px, maxW, weight = 400, alt = null) {
    measureCtx.font = `${weight} ${px}px "Segoe UI Variable Text", "Segoe UI", sans-serif`;
    if (measureCtx.measureText(text).width <= maxW) return text;
    if (alt && alt !== text) return fit(alt, px, maxW, weight);
    let s = text;
    while (s.length > 1 && measureCtx.measureText(s + "…").width > maxW) s = s.slice(0, -1);
    return s.trimEnd() + "…";
  }
  function wrap2(text, px, maxW, weight) {
    measureCtx.font = `${weight} ${px}px "Segoe UI Variable Text", "Segoe UI", sans-serif`;
    if (measureCtx.measureText(text).width <= maxW) return [text];
    const words = text.split(/\s+/);
    let line = "";
    for (let i = 0; i < words.length; i++) {
      const next = line ? line + " " + words[i] : words[i];
      if (measureCtx.measureText(next).width > maxW && line) return [line, fit(words.slice(i).join(" "), px, maxW, weight)];
      line = next;
    }
    return [fit(line, px, maxW, weight)];
  }

  // outer ring + dock geometry mirrors RadialView.cs
  const SUB_IN = ROUT + 12, SUB_OUT = SUB_IN + 72, SUB_MAX_STEP = 0.5;
  const DOCK_Y = ROUT + 46, DOCK_R = 17, DOCK_SPACING = 44;
  const normAngle = (a) => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);

  // --- theme painting (one context per svg being built) -------------------------------------
  function hexRgb(hex) { const v = parseInt(String(hex).replace("#", ""), 16); return [(v >> 16) & 255, (v >> 8) & 255, v & 255]; }
  function rgbHex(r, g, b) { return "#" + [r, g, b].map((x) => Math.round(Math.max(0, Math.min(255, x))).toString(16).padStart(2, "0")).join(""); }
  function hueShift(hex, deg) {
    let [r, g, b] = hexRgb(hex).map((x) => x / 255);
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min, l = (max + min) / 2;
    const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
    let h = 0;
    if (d) h = max === r ? 60 * (((g - b) / d) % 6) : max === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4);
    h = (((h + deg) % 360) + 360) % 360;
    const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = l - c / 2;
    const k = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
    return rgbHex(...k.map((q) => (q + m) * 255));
  }
  function mix(a, b, t) { const x = hexRgb(a), y = hexRgb(b); return rgbHex(...x.map((v, i) => v + (y[i] - v) * t)); }

  /** A theme's tunable values: defaults from theme-params.json, then the user's overrides. */
  function themeValues(id) {
    const own = ((cfg.appearance.themeSettings || {})[id]) || {};
    return Object.assign({}, themeParams.themes[id] || {}, own);
  }
  const aeFixedAccent = () => themeId() === "ae" && !themeValues("ae").useAccent;
  function paintCtx(id, pfx) {
    const v = Object.assign({ gap: 3, corner: 4, shadow: 42 }, themeValues(id));
    const acc = id === "ae" && !v.useAccent ? THEMES.ae.accent : accent();
    return Object.assign(v, { id, pfx, acc, g1: acc, g2: hueShift(acc, v.hue != null ? v.hue : 70), defs: [], clip: [], n: 0 });
  }
  /** Attributes for a surface body: opacity / divider strength where the theme exposes them. */
  const bodyAttrs = (p) => (p.opacity != null ? ` fill-opacity="${p.opacity / 100}"` : "") + (p.separators != null ? ` stroke-opacity="${p.separators / 100}"` : "");
  const gradAt = (p, a) => mix(p.g1, p.g2, (1 - Math.cos(a + Math.PI / 2)) / 2);
  const hl = (p, col) => (p.id === "ae" ? p.acc : col);

  /** Body of one segment/button in the active style. `on`: highlighted, `strong`: open folder. */
  function surface(p, d, col, on, strong, a0, a1, rm) {
    let s = `<path class="body" d="${d}"${bodyAttrs(p)}/>`;
    const np = `pointer-events="none"`;
    if (p.id === "glass") {
      p.clip.push(`<path d="${d}"/>`);
      s += `<path d="${d}" fill="url(#${p.pfx}sheen)" ${np}/>`;
      if (on) s += `<path d="${d}" fill="rgba(255,255,255,.12)" ${np}/><path d="${d}" fill="${hexA(col, strong ? 0.3 : 0.22)}" ${np}/>`;
      s += `<path d="${d}" fill="none" stroke="url(#${p.pfx}rim)" stroke-width="${on ? 1.5 : 1}" ${np}/>`;
    } else if (p.id === "gradient") {
      const id = `${p.pfx}g${p.n++}`, [x0, y0] = P(rm, a0), [x1, y1] = P(rm, a1);
      p.defs.push(`<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${f2(x0)}" y1="${f2(y0)}" x2="${f2(x1)}" y2="${f2(y1)}"><stop offset="0" stop-color="${gradAt(p, a0)}"/><stop offset="1" stop-color="${gradAt(p, a1)}"/></linearGradient>`);
      s += `<path d="${d}" fill="url(#${id})" opacity="${on ? Math.max(0.92, p.intensity / 100) : p.intensity / 100}" ${np}/><path d="${d}" fill="url(#${p.pfx}shade)" ${np}/>`;
      if (on) s += `<path d="${d}" fill="rgba(255,255,255,.1)" ${np}/>`;
    } else if (on) {
      s += `<path d="${d}" fill="${p.id === "ae" ? hexA(p.acc, p.highlight / 100) : hexA(col, Math.min(1, (p.highlight / 100) * (strong ? 1.4 : 1)))}" ${np}/>`;
    }
    return s;
  }
  /** Highlight edge along the outer arc (not in the AE style, which fills instead). */
  function edgeArc(p, col, r1, a0, a1) {
    if (p.id === "ae" || (p.id === "minimal" && !p.edge)) return "";
    const inset = (p.gap / 2 + 1.5 + p.corner * 0.9) / r1;
    const stroke = p.id === "minimal" ? col : "rgba(255,255,255,.85)";
    return `<path d="${arc(r1 - (p.id === "glass" ? 2.5 : 1.5), a0 + inset, a1 - inset)}" fill="none" stroke="${stroke}" stroke-width="${p.id === "glass" ? 2 : p.id === "gradient" ? 2.5 : p.edge}" stroke-linecap="${p.corner > 3 ? "round" : "butt"}" pointer-events="none"/>`;
  }
  function centerSvg(p) {
    if (p.id === "glass") p.clip.push(`<circle r="${RC}"/>`);
    let s = `<circle class="body" r="${RC}"/>`;
    if (p.id === "glass") s += `<circle r="${RC}" fill="rgba(0,0,0,.2)"/><circle r="${RC}" fill="url(#${p.pfx}sheen)"/><circle r="${RC}" fill="none" stroke="url(#${p.pfx}rim)"/>`;
    if (p.id === "gradient") s += `<circle r="${RC - 0.8}" fill="none" stroke="url(#${p.pfx}ring)" stroke-width="1.6"/>`;
    return s;
  }
  function dockSvg(p, x, r, col, on) {
    const ae = p.id === "ae";
    const shape = (attrs) => (ae ? `<rect x="${f2(x - r)}" y="${DOCK_Y - r}" width="${2 * r}" height="${2 * r}" rx="4" ${attrs}/>` : `<circle cx="${f2(x)}" cy="${DOCK_Y}" r="${r}" ${attrs}/>`);
    let s = shape(`class="body"${bodyAttrs(p)}`);
    if (p.id === "glass") {
      p.clip.push(shape(""));
      s += shape(`fill="url(#${p.pfx}sheen)" pointer-events="none"`);
      if (on) s += shape(`fill="${hexA(col, 0.3)}" pointer-events="none"`);
      s += shape(`fill="none" stroke="url(#${p.pfx}rim)" pointer-events="none"`);
    } else if (p.id === "gradient") {
      s += shape(`fill="url(#${p.pfx}dock)" opacity="${on ? Math.max(0.92, p.intensity / 100) : p.intensity / 100}" pointer-events="none"`);
      if (on) s += shape(`fill="none" stroke="rgba(255,255,255,.85)" stroke-width="2" pointer-events="none"`);
    } else if (on) {
      s += shape(ae ? `fill="${hexA(p.acc, p.highlight / 100)}" pointer-events="none"` : `fill="${hexA(col, 0.24)}" stroke="${col}" stroke-width="2" pointer-events="none"`);
    }
    return s;
  }
  /** Comp-viewer artwork behind the glass style so its blur has something to show. */
  function footage(p, x, y, w, h) {
    const cx = x + w / 2;
    return `<linearGradient id="${p.pfx}sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ff8a4c"/><stop offset="1" stop-color="#5b3cc4"/></linearGradient>
      <g id="${p.pfx}art"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" fill="#232323"/>
      <rect x="${f2(cx - w * 0.38)}" y="${f2(y + h * 0.08)}" width="${f2(w * 0.76)}" height="${f2(h * 0.5)}" fill="url(#${p.pfx}sky)"/>
      <circle cx="${f2(cx + w * 0.12)}" cy="${f2(y + h * 0.25)}" r="${f2(w * 0.09)}" fill="#ffe07a"/>
      <rect x="${f2(cx - w * 0.38)}" y="${f2(y + h * 0.42)}" width="${f2(w * 0.76)}" height="${f2(h * 0.16)}" fill="#1b6e8c"/>
      <ellipse cx="${f2(cx - w * 0.2)}" cy="${f2(y + h * 0.45)}" rx="${f2(w * 0.16)}" ry="${f2(h * 0.06)}" fill="#2ec48a"/>
      ${[0, 1, 2, 3].map((i) => `<rect x="${f2(cx - w * 0.3 + i * w * 0.07)}" y="${f2(y + h * (0.68 + i * 0.07))}" width="${f2(w * 0.38)}" height="${f2(h * 0.035)}" rx="2" fill="${i % 2 ? "#c86bd0" : "#5a8fd8"}"/>`).join("")}</g>`;
  }
  /** Wraps the painted body with the style's defs (and the blurred backdrop for glass). */
  function assemble(p, shadow, body, vb) {
    let defs = p.defs.join("");
    if (p.id === "glass") {
      defs += `<linearGradient id="${p.pfx}rim" gradientUnits="userSpaceOnUse" x1="${-SUB_OUT}" y1="${-SUB_OUT}" x2="${SUB_OUT}" y2="${SUB_OUT}"><stop offset=".2" stop-color="#fff" stop-opacity="${0.62 * p.rim / 100}"/><stop offset=".5" stop-color="#fff" stop-opacity="${0.1 * p.rim / 100}"/><stop offset=".8" stop-color="#fff" stop-opacity="${0.3 * p.rim / 100}"/></linearGradient>
        <linearGradient id="${p.pfx}sheen" gradientUnits="userSpaceOnUse" x1="0" y1="${-SUB_OUT}" x2="0" y2="${ROUT * 0.3}"><stop offset="0" stop-color="#fff" stop-opacity="${p.sheen / 100}"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
        <filter id="${p.pfx}blur" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="${(p.blur / 100) * 24}"/>
          <feColorMatrix type="saturate" values="${p.saturation / 100}"/>
          <feComponentTransfer>${["R", "G", "B"].map((c) => `<feFunc${c} type="linear" slope="${p.brightness / 100}"/>`).join("")}</feComponentTransfer></filter>
        <clipPath id="${p.pfx}clip">${p.clip.join("")}</clipPath>${footage(p, ...vb)}`;
      return `<defs>${defs}</defs><use href="#${p.pfx}art"/>${shadow}<g clip-path="url(#${p.pfx}clip)" pointer-events="none"><use href="#${p.pfx}art" filter="url(#${p.pfx}blur)"/>` +
        `<rect x="${vb[0]}" y="${vb[1]}" width="${vb[2]}" height="${vb[3]}" fill="rgba(0,0,0,${Math.min(0.9, p.tint / 100)})"/><rect x="${vb[0]}" y="${vb[1]}" width="${vb[2]}" height="${vb[3]}" fill="rgba(255,255,255,${p.frost / 100})"/></g>${body}`;
    }
    if (p.id === "gradient") {
      defs += `<radialGradient id="${p.pfx}shade" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="${SUB_OUT}"><stop offset="${f2(RIN / SUB_OUT)}" stop-color="#000" stop-opacity="${p.depth / 100}"/><stop offset="${f2(ROUT / SUB_OUT)}" stop-color="#000" stop-opacity="0"/></radialGradient>
        <linearGradient id="${p.pfx}ring" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${p.g1}"/><stop offset="1" stop-color="${p.g2}"/></linearGradient>
        <linearGradient id="${p.pfx}dock" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${p.g1}"/><stop offset="1" stop-color="${p.g2}"/></linearGradient>`;
    }
    return `<defs>${defs}</defs>${shadow}${body}`;
  }
  const shadowSvg = (p, r) => `<radialGradient id="${p.pfx}sh" cx="50%" cy="51%" r="50%"><stop offset="0" stop-color="#000" stop-opacity="${p.shadow / 100}"/><stop offset="${f2((r - 12) / (r + 40))}" stop-color="#000" stop-opacity="${(p.shadow / 100) * 0.7}"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient><circle r="${r + 40}" cy="4" fill="url(#${p.pfx}sh)"/>`;
  const iconAt = (name, x, y, size) => `<g transform="translate(${f2(x - size / 2)} ${f2(y - size / 2)}) scale(${size / 24})" pointer-events="none"><path class="icon" d="${icons[name] || icons["circle-dot"]}"/></g>`;

  function segmentSvg(p, it, cls, data, r0, r1, a0, a1, step, sel, col, active) {
    const mid = (a0 + a1) / 2, rm = (r0 + r1) / 2, d = sector(r0, r1, a0, a1, p.gap, p.corner);
    const [cx, cy] = P(rm, mid);
    const hasLabel = cfg.appearance.labels !== false && L(it.label);
    const small = cls === "subseg";
    const iy = hasLabel ? cy - 7 : cy, isz = small ? 20 : 22;
    let g = `<g class="seg ${cls} ${sel ? "sel" : ""} ${active ? "active" : ""}" ${data}>`;
    g += surface(p, d, hl(p, col), sel || active, active && !sel, a0, a1, rm);
    if (sel || active) g += edgeArc(p, col, r1, a0, a1);
    g += iconAt(it.icon, cx, iy, isz);
    if (hasLabel) {
      const thick = r1 - r0, arcLen = 2 * rm * Math.sin(Math.min(step, Math.PI) / 2);
      const maxW = Math.max(30, (Math.abs(Math.cos(mid)) * thick + Math.abs(Math.sin(mid)) * arcLen) * 0.9);
      const size = small ? 10 : 10.5;
      g += `<text x="${f2(cx)}" y="${f2(iy + (small ? 23 : 24))}" font-size="${size}" pointer-events="none">${esc(fit(L(it.label), size, maxW, sel ? 600 : 400, I18N.shortLabel(it.label, lang)))}</text>`;
    }
    const [dx, dy] = P(r1 - 9, mid);
    const mark = (r, fill) => (p.id === "ae"
      ? `<rect x="${f2(dx - r * 1.15)}" y="${f2(dy - r * 1.15)}" width="${f2(r * 2.3)}" height="${f2(r * 2.3)}" rx="1" fill="${fill}" pointer-events="none"/>`
      : `<circle cx="${f2(dx)}" cy="${f2(dy)}" r="${r}" fill="${fill}" pointer-events="none"/>`);
    if (it.type === "folder") g += mark(active ? 2.6 : 2, p.id === "ae" && (sel || active) ? "#fff" : it.color || active ? (it.color || col) : "rgba(255,255,255,.4)");
    else if (it.color && !sel) g += mark(1.5, hexA(it.color, p.id === "ae" ? 0.9 : 0.5));
    return g + "</g>";
  }

  /** Small static ring in a given style, for the style picker. */
  function themeThumb(id, pfx = `t-${id}-`) {
    const p = paintCtx(id, pfx);
    const n = 6, step = (2 * Math.PI) / n, names = ["layers", "sparkles", "mouse-pointer", "box", "crop", "film"];
    let body = id === "ae" ? `<circle r="${ROUT + 1}" class="plate"/>` : "";
    for (let i = 0; i < n; i++) {
      const sel = i === 1, mid = -Math.PI / 2 + i * step, a0 = mid - step / 2, a1 = mid + step / 2;
      const r0 = RIN + (sel ? 2 : 0), r1 = ROUT + (sel ? 8 : 0), rm = (r0 + r1) / 2, [cx, cy] = P(rm, mid);
      body += `<g class="seg ${sel ? "sel" : ""}">${surface(p, sector(r0, r1, a0, a1, p.gap, p.corner), p.acc, sel, false, a0, a1, rm)}${sel ? edgeArc(p, p.acc, r1, a0, a1) : ""}${iconAt(names[i], cx, cy, 36)}</g>`;
    }
    body += `<g class="center">${centerSvg(p)}</g>`;
    const vb = [-178, -178, 356, 356];
    return `<svg class="thumb" data-theme="${id}" viewBox="${vb.join(" ")}" aria-hidden="true">${assemble(p, shadowSvg(p, ROUT), body, vb)}</svg>`;
  }

  function renderRing() {
    const p = paintCtx(themeId(), "r-");
    const dockMode = state.ctx === DOCK;
    const items = dockMode ? contextItems(state.lastCtx || "comp") : levelItems();
    const n = items.length;
    const step = n ? (2 * Math.PI) / n : 0;
    const inh = dockMode ? null : inheritedColor();
    // In dock mode the ring is only a dimmed backdrop; the selection lives in the dock row.
    const ringSel = dockMode ? -1 : state.sel;
    const open = !dockMode && items[ringSel] && items[ringSel].type === "folder" ? ringSel : -1;
    const dock = preset().dock || [];

    let html = `<g class="${dockMode ? "dimmed" : ""}">`;
    if (p.id === "ae") html += `<circle r="${ROUT + 1}" class="plate"/>`;
    items.forEach((it, i) => {
      const sel = i === ringSel, h = sel ? 1 : 0;
      const mid = -Math.PI / 2 + i * step;
      html += segmentSvg(p, it, "", `data-i="${i}"`, RIN + 2 * h, ROUT + 8 * h, mid - step / 2, mid + step / 2, step,
        sel && open < 0, it.color || inh || p.acc, sel && open >= 0);
    });
    if (!n && !dockMode) html += `<g class="add-seg" id="ring-add"><path d="${sector(RIN, ROUT, -Math.PI / 2 - 0.5, -Math.PI / 2 + 0.5, p.gap, p.corner)}"/></g>`;

    // outer ring: contents of the selected folder, exactly where the app unfolds them
    let subA0 = 0, subStep = 0, subN = 0;
    if (open >= 0) {
      const parent = items[open], kids = parent.items || [];
      subN = kids.length;
      const m = Math.max(1, subN);
      subStep = Math.min((2 * Math.PI) / m, SUB_MAX_STEP);
      subA0 = -Math.PI / 2 + open * step - (subStep * m) / 2;
      const pcol = parent.color || inh || p.acc;
      if (p.id === "ae" && subN) html += `<path class="plate" d="${sector(SUB_IN - 1, SUB_OUT + 1, subA0, Math.min(subA0 + subStep * subN, subA0 + 2 * Math.PI - 1e-4), 0, 0)}"/>`;
      kids.forEach((k, j) => {
        const a0 = subA0 + j * subStep;
        html += segmentSvg(p, k, "subseg", `data-sub="${j}"`, SUB_IN, SUB_OUT, a0, a0 + subStep, subStep, false, k.color || pcol, false);
      });
      if (!subN) {
        const mid = -Math.PI / 2 + open * step;
        html += `<g class="add-seg" id="sub-add"><path d="${sector(SUB_IN, SUB_OUT, mid - 0.25, mid + 0.25, p.gap, p.corner)}"/></g>`;
      }
    }
    html += `</g>`;

    // dock row (the app hides it while an outer ring covers it — mirrored here)
    let dockBlocked = false;
    if (open >= 0 && dock.length) {
      const halfW = ((dock.length - 1) * DOCK_SPACING) / 2 + DOCK_R + 6, halfSpan = Math.atan2(halfW, DOCK_Y);
      const total = subStep * Math.max(1, subN), rel = normAngle(Math.PI / 2 - subA0);
      dockBlocked = total >= 2 * Math.PI - 1e-6 || rel <= total + halfSpan || rel >= 2 * Math.PI - halfSpan;
    }
    const showDock = (dock.length || dockMode) && !dockBlocked;
    if (showDock) {
      html += `<g class="dock ${dockMode ? "editing" : ""}">`;
      const cnt = dock.length + (dockMode && dock.length < DOCK_MAX ? 1 : 0);
      dock.forEach((it, i) => {
        const x = (i - (cnt - 1) / 2) * DOCK_SPACING, sel = dockMode && i === state.sel;
        html += `<g class="dock-btn ${sel ? "sel" : ""}" data-dock="${i}">${dockSvg(p, x, sel ? DOCK_R + 2 : DOCK_R, it.color || p.acc, sel)}${iconAt(it.icon, x, DOCK_Y, 16)}</g>`;
      });
      if (dockMode && dock.length < DOCK_MAX) {
        const x = (dock.length - (cnt - 1) / 2) * DOCK_SPACING;
        html += `<g class="dock-add" id="dock-add"><circle cx="${f2(x)}" cy="${DOCK_Y}" r="${DOCK_R}"/>
          <g transform="translate(${f2(x - 7)} ${DOCK_Y - 7}) scale(${14 / 24})" pointer-events="none"><path d="${icons.plus}"/></g></g>`;
      }
      html += `</g>`;
    }

    // centre
    const folders = levelFolders();
    const inFolder = !dockMode && folders.length > 0;
    html += `<g class="center ${inFolder ? "back" : ""}" id="ring-center">${centerSvg(p)}`;
    const centerText = (lines) => {
      const base = lines.length > 1 ? -6 : 0;
      lines.forEach((line, k) => { html += `<text y="${base + k * 14}">${esc(line)}</text>`; });
      return base + lines.length * 14;
    };
    if (dockMode) {
      const it = dock[state.sel];
      const y = centerText(wrap2(it ? L(it.label) : L(DOCK_DEF), 12, RC * 1.7, 600));
      html += `<text class="sub" y="${y}">${esc(S("floating"))}</text>`;
    } else if (open >= 0) {
      const y = centerText(wrap2(L(items[open].label), 12, RC * 1.7, 600));
      html += `<text class="sub" y="${y}">${esc(S("dblToEdit"))}</text>`;
    } else if (inFolder) {
      html += `<g transform="translate(-9 -17) scale(.75)"><path class="back-icon" d="${icons["arrow-left"]}"/></g>`;
      const t = wrap2(L(folders[folders.length - 1].label), 11, RC * 1.6, 600);
      t.forEach((line, k) => { html += `<text y="${12 + k * 13}">${esc(line)}</text>`; });
    } else {
      const y = centerText(wrap2(L(ctxDef(state.ctx)), 12, RC * 1.7, 600));
      html += `<text class="sub" y="${y}">OrbitIt</text>`;
    }
    html += `</g>`;

    // fit the viewBox to what is shown so the ring stays as large as possible
    const W = open >= 0 ? SUB_OUT + 10 : ROUT + 34;
    const bottom = Math.max(W, showDock ? DOCK_Y + DOCK_R + 10 : W);
    const vb = [-W, -W, 2 * W, W + bottom];
    const svg = $("#ring");
    svg.setAttribute("viewBox", vb.join(" "));
    svg.setAttribute("data-theme", p.id);
    svg.parentElement.style.aspectRatio = `${2 * W} / ${W + bottom}`;
    svg.innerHTML = assemble(p, shadowSvg(p, open >= 0 ? SUB_OUT : ROUT), html, vb);
    $("#stage-empty").hidden = n > 0 || dockMode;
  }

  function renderToolbar() {
    const n = levelItems().length, has = state.sel >= 0 && state.sel < n;
    $("#move-prev").disabled = !has || n < 2;
    $("#move-next").disabled = !has || n < 2;
    $("#dup").disabled = !has;
    $("#del").disabled = !has;
  }

  function actionDef(id) { return ACTIONS.find((a) => a.id === id); }
  function commandEntry(it) {
    const id = Orbit.resolveCommand(catalog, it);
    return catalog.list.find((c) => c.xref === it.ref) || catalog.list.find((c) => c.ref === it.ref) || catalog.list.find((c) => c.id === id) || null;
  }

  function renderInspector() {
    const it = selected();
    const box = $("#inspector");
    if (!it) { box.innerHTML = `<div class="empty">${S("selectItem")}</div>`; return; }
    const t = TYPES[it.type] || TYPES.action;
    let html = `<div class="insp-head">
      <button class="icon-pick" id="pick-icon" title="${esc(S("icon"))}">${iconSvg(it.icon)}</button>
      <input type="text" id="label" value="${esc(L(it.label))}" placeholder="${S("label")}" spellcheck="false">
      <span class="type-badge">${esc(L(t))}</span></div>`;

    html += `<div class="field"><span>${S("color")}</span><div class="swatches">
      <button class="swatch none ${it.color ? "" : "on"}" data-color=""></button>
      ${COLORS.map((c) => `<button class="swatch ${String(it.color).toUpperCase() === c ? "on" : ""}" data-color="${c}" style="background:${c}"></button>`).join("")}
      <label class="swatch custom ${it.color && !COLORS.includes(String(it.color).toUpperCase()) ? "on" : ""}"><input type="color" id="custom-color" value="${it.color || accent()}"></label>
    </div><span></span></div>`;

    if (it.type === "folder" && it.view === "align") html += `<div class="row"><span class="hint">${iconSvg("align-c")}${esc(S("alignFolderHint"))}</span></div>`;
    if (it.type === "align") {
      const dirs = ["tl", "t", "tr", "l", "c", "r", "bl", "b", "br", "h", "v", "target", "repeat", "margin"];
      html += `<div class="field"><span>${S("alignDir")}</span><select id="align-dir">${dirs.map((d) => `<option value="${d}" ${it.dir === d ? "selected" : ""}>${esc(I18N.t("app.align." + d, lang))}</option>`).join("")}</select><span></span></div>`;
      html += `<div class="row"><span class="hint">${iconSvg("keyboard")}${esc(S("alignKeys"))}</span></div>`;
    }
    if (it.type === "folder") {
      html += `<div class="row"><span class="hint">${esc(N("items", (it.items || []).length))}</span><span class="grow"></span>
        <button class="btn small" id="open-folder">${iconSvg("folder-open")}${S("openFolder")}</button></div>`;
    } else if (it.type === "action") {
      const a = actionDef(it.action);
      html += `<div class="field"><span>${S("action")}</span><button class="pick" id="pick-target">${iconSvg(a ? a.icon : "zap")}<span class="t">${esc(a ? L(a) : it.action)}</span></button><span></span></div>`;
      if (a && a.args) html += a.args.map((arg) => argField(it, arg)).join("");
      if (a && a.hint) html += `<div class="row"><span class="hint">${iconSvg("keyboard")}${esc(L(a.hint))}</span></div>`;
    } else if (it.type === "command") {
      const c = it.find ? null : commandEntry(it);
      const name = it.find ? L(it.find) : c ? c.name : it.ref || it.cmd;
      const where = menuWhere()[c ? c.xref : it.ref];
      html += `<div class="field"><span>${S("command")}</span><button class="pick" id="pick-target">${iconSvg("command")}<span class="t">${esc(name)}</span><span class="s">${esc(where || "#" + (Orbit.resolveCommand(catalog, it) || "auto"))}</span></button><span></span></div>`;
    } else if (it.type === "effect") {
      const e = effects && effects.find((x) => x[1] === it.matchName);
      html += `<div class="field"><span>${S("effect")}</span><button class="pick" id="pick-target">${iconSvg("sparkles")}<span class="t">${esc(e ? e[0] : it.matchName)}</span><span class="s">${esc(it.matchName)}</span></button><span></span></div>`;
    } else if (it.type === "preset" || it.type === "script") {
      html += `<div class="field col"><span>${S("file")}</span><div class="row"><input type="text" id="path" value="${esc(it.path || "")}" spellcheck="false"><button class="btn small" id="browse">${S("browse")}</button></div></div>`;
    } else if (it.type === "editkit") {
      const e = it.entry || {}, a = (ekList || []).find((x) => JSON.stringify(x.entry) === JSON.stringify(e));
      const sub = e.open ? "open" : e.kind ? e.kind + (e.value ? ":" + e.value : "") : e.id || "";
      html += `<div class="field"><span>${S("ekAction")}</span><button class="pick" id="pick-target">${iconSvg(a ? a.icon : "package")}<span class="t">${esc(a ? a.label : L(it.label))}</span><span class="s">${esc(sub)}</span></button><span></span></div>`;
    } else if (it.type === "effectcraft") {
      const n = ecLabel(it);
      html += `<div class="field"><span>${S("ecCommand")}</span><button class="pick" id="pick-target">${iconSvg(it.icon || ecIcon(it.cmd))}<span class="t">${esc(n ? n.label : it.cmd)}</span><span class="s">${esc((n && n.where ? n.where + " · " : "") + it.cmd)}</span></button><span></span></div>`;
    } else if (it.type === "jsx") {
      html += `<div class="field col"><span>${S("code")}</span><textarea id="code" rows="7" spellcheck="false">${esc(it.code || "")}</textarea></div>`;
    }
    if (it.type !== "folder") html += `<div class="insp-foot"><button class="btn" id="test">${iconSvg("play")}${S(isEc() ? "testEc" : "test")}</button></div>`;
    box.innerHTML = html;
  }

  function argField(it, arg) {
    it.args = it.args || {};
    const v = it.args[arg.key];
    if (arg.type === "range") {
      const on = v != null;
      return `<div class="field"><span>${esc(L(arg))}</span>
        <input type="range" data-arg="${arg.key}" data-unit="${esc(arg.unit || "%")}" min="${arg.min}" max="${arg.max}" step="${arg.step || 0.01}" value="${on ? v : arg.def}" ${on || !arg.optional ? "" : "disabled"}>
        <output>${on || !arg.optional ? Math.round(on ? v : arg.def) + (arg.unit || "%") : `<input type="checkbox" data-argon="${arg.key}">`}</output></div>`;
    }
    if (arg.type === "select") {
      return `<div class="field"><span>${esc(L(arg))}</span><select data-arg="${arg.key}">${arg.options.map((o) =>
        `<option ${String(v != null ? v : arg.def) === o ? "selected" : ""}>${esc(o)}</option>`).join("")}</select><span></span></div>`;
    }
    if (arg.type === "code") {
      return `<div class="field col"><span>${esc(L(arg))}</span><textarea data-arg="${arg.key}" rows="3" spellcheck="false">${esc(v != null ? v : arg.def)}</textarea></div>`;
    }
    return "";
  }

  function renderSettings() {
    $("#hotkey").textContent = hotkeyLabel(cfg.hotkey);
    $("#hotmouse").value = cfg.hotkey.mouse || "";
    const sc = cfg.appearance.scale || 1;
    $("#scale").value = sc; $("#scale-out").textContent = Math.round(sc * 100) + "%";
    $("#labels").checked = cfg.appearance.labels !== false;
    const dw = cfg.behavior.folderDwellMs || 250, tp = cfg.behavior.tapMs || 250;
    const sr = cfg.search = Object.assign({ enabled: true, commands: true, effects: true, presets: true, scripts: true, userPresets: true, aeScripts: true, folders: [] }, cfg.search || {});
    $("#search-enabled").checked = sr.enabled;
    $("#search-layout").value = sr.layout === "radial" ? "radial" : "list";
    const fm = sr.flipMs != null ? sr.flipMs : 260, isList = sr.layout !== "radial";
    $("#flip-ms").value = fm; $("#flip-out").textContent = fm ? fm + " ms" : S("instant");
    $("#flip-ms").disabled = !isList;
    $("#flip-ms").closest(".field").style.opacity = isList ? "" : ".45";
    $("#search-userPresets").checked = sr.userPresets;
    $("#search-aeScripts").checked = sr.aeScripts;
    $("#wheel-pages").checked = cfg.behavior.wheelPages !== false;
    $("#recent-page").checked = cfg.behavior.recentPage !== false;
    $("#digits-favorites").checked = cfg.behavior.digitsFavorites !== false;
    $("#digits-dock").checked = cfg.behavior.digitsDock !== false;
    renderFolders();
    for (const k of ["commands", "effects", "presets", "scripts"]) {
      const el = $("#search-" + k);
      el.checked = sr[k]; el.disabled = !sr.enabled;
      el.closest(".field").style.opacity = sr.enabled ? "" : ".45";
    }
    $("#hover-open").checked = !!cfg.behavior.hoverOpen;
    $("#release-runs").checked = !!cfg.behavior.releaseRuns;
    $("#dwell").disabled = !cfg.behavior.hoverOpen;
    $("#dwell").closest(".field").style.opacity = cfg.behavior.hoverOpen ? "" : ".45";
    $("#dwell").value = dw; $("#dwell-out").textContent = dw + " ms";
    $("#tap").value = tp; $("#tap-out").textContent = tp + " ms";
    $("#accent").innerHTML = COLORS.slice(0, 6).map((c) => `<button class="swatch ${accent().toUpperCase() === c ? "on" : ""}" data-accent="${c}" style="background:${c}"></button>`).join("");
    const fixedAccent = aeFixedAccent();
    $("#accent").classList.toggle("off", fixedAccent);
    $("#accent-hint").hidden = !fixedAccent;
    $("#themes").innerHTML = THEME_IDS.map((id) => `<button class="theme ${id === themeId() ? "on" : ""}" data-theme-pick="${id}">
      ${themeThumb(id)}<span class="name">${S("theme_" + id)}</span><span class="desc">${S("theme_" + id + "_d")}</span></button>`).join("");
    renderAdvanced();
    renderPresetList();
    renderBackups();
    renderEggLog();
    paintEk();
    $("#about").innerHTML = `OrbitIt ${Orbit.version} · ${info ? "AE " + esc(info.version) + " · " : ""}${catalog.list.length} ${S("commands").toLowerCase()}<br>Icons: Lucide (ISC)`;
  }

  // --- advanced theme settings ------------------------------------------------------------
  let advanced = false;
  try { advanced = localStorage.getItem("orbitit.advanced") === "1"; } catch (e) { }
  const fmtParam = (def, v) => (def.step < 1 ? (+v).toFixed(1) : Math.round(v)) + (def.unit === "%" ? "%" : def.unit === "°" ? "°" : " " + def.unit);

  function renderAdvanced() {
    const id = themeId();
    $("#advanced").checked = advanced;
    $("#adv-theme").textContent = S("theme_" + id);
    $("#adv-body").hidden = !advanced;
    if (!advanced) return;
    const vals = themeValues(id), own = (cfg.appearance.themeSettings || {})[id] || {};
    $("#adv-preview").innerHTML = themeThumb(id, "adv-");
    $("#adv-list").innerHTML = Object.keys(themeParams.themes[id] || {}).map((k) => {
      const def = themeParams.params[k] || {}, v = vals[k], changed = k in own;
      const name = `<span class="lbl"><b>${esc(L(def))}${changed ? ' <i class="dot" title="' + esc(S("changed")) + '"></i>' : ""}</b></span>`;
      if (def.type === "bool")
        return `<label class="field switch">${name}<input type="checkbox" data-tparam="${k}" ${v ? "checked" : ""}><i></i></label>`;
      return `<label class="field range">${name}<input type="range" data-tparam="${k}" min="${def.min}" max="${def.max}" step="${def.step}" value="${v}"><output>${fmtParam(def, v)}</output></label>`;
    }).join("");
    $("#adv-reset").disabled = !Object.keys(own).length;
  }

  /** Stores one tweak for the active theme; a value equal to the default removes the override. */
  function setThemeParam(key, value) {
    const id = themeId();
    const all = cfg.appearance.themeSettings = cfg.appearance.themeSettings || {};
    const own = all[id] = all[id] || {};
    if (value === (themeParams.themes[id] || {})[key]) delete own[key]; else own[key] = value;
    if (!Object.keys(own).length) delete all[id];
    save();
  }

  // --- indexed folders --------------------------------------------------------------------
  let reindexAt = 0;
  function markReindex() { reindexAt = Date.now(); }
  function readIndexStats() {
    try { return Orbit.readJsonFile(path.join(Orbit.dataDir, "index.json")); } catch (e) { return null; }
  }
  function renderFolders() {
    const st = readIndexStats() || { folders: {} };
    const pending = reindexAt && (!st.at || st.at < reindexAt);
    const rows = (cfg.search.folders || []).map((f, i) => {
      const n = st.folders && st.folders[f];
      return `<div class="folder-row" title="${esc(f)}">${iconSvg("folder")}
        <span class="t">${esc(f)}</span>
        <span class="n">${pending || n == null ? "…" : n}</span>
        <button class="icon-btn" data-rm="${i}" title="${esc(S("removeFolder"))}">${iconSvg("x")}</button></div>`;
    });
    $("#folders").innerHTML = rows.length ? rows.join("") : `<p class="hint">${esc(S("folderHint"))}</p>`;
    renderIndexStats();
  }
  function renderIndexStats() {
    const st = readIndexStats();
    const el = $("#index-stats");
    if (!el) return;
    if (reindexAt && (!st || st.at < reindexAt)) { el.textContent = S("reindexing"); return; }
    if (!st) { el.textContent = ""; return; }
    const c = st.counts || {};
    el.textContent = `${N("indexed", (st.total || 0).toLocaleString())} · ${N("presetsCount", c.preset || 0)} · ${N("scriptsCount", c.script || 0)}`;
    if (reindexAt && st.at >= reindexAt) { reindexAt = 0; renderFolders(); }
  }
  function browseFolder() {
    try {
      const fsx = window.cep.fs;
      const r = fsx.showOpenDialogEx ? fsx.showOpenDialogEx(false, true, "OrbitIt", "", []) : fsx.showOpenDialog(false, true, "OrbitIt", "", []);
      return r && r.data && r.data[0] ? path.normalize(r.data[0]) : null;
    } catch (e) { toast(String(e), true); return null; }
  }

  function hotkeyLabel(h) {
    const parts = [];
    if (h.ctrl) parts.push("Ctrl");
    if (h.alt) parts.push("Alt");
    if (h.shift) parts.push("Shift");
    let k = h.key || "Tab";
    if (/^VK_/i.test(k)) k = h.keyLabel || k;
    parts.push(k);
    return parts.join(" + ");
  }

  // ------------------------------------------------------------------------------------------
  // events
  /** The language pickers (App › Idioma and the header button): automatic (After Effects) or one of
      shared/locales, beta ones marked. Both hold the same cfg.ui.lang. */
  function renderLangPick() {
    const langs = I18N.available();
    const cur = (cfg.ui && cfg.ui.lang) || "auto", val = langs.some((l) => l.code === cur) ? cur : "auto";
    const html = `<option value="auto">${esc(S("langAuto"))}</option>` + langs.map((l) =>
      `<option value="${esc(l.code)}">${esc(l.name)}${l.status === "beta" ? " (" + esc(S("langBeta")) + ")" : ""}</option>`).join("");
    ["#ui-lang", "#top-lang"].forEach((id) => { const sel = $(id); if (sel) { sel.innerHTML = html; sel.value = val; } });
    // the button shows the language in use ("ES", "PT", "ZH"); its tooltip names it and says when it is automatic
    const pick = $("#lang-pick");
    if (pick) {
      const now = langs.find((l) => l.code === lang);
      $("#lang-code").textContent = String(lang).split("-")[0].toUpperCase();
      pick.classList.toggle("auto", val === "auto");
      pick.title = fmtS("langNow", (now ? now.name : lang) + (val === "auto" ? " (" + S("langAuto") + ")" : ""));
      $("#top-lang").setAttribute("aria-label", S("langTitle"));
    }
  }
  function applyLang() {
    lang = pickLang();
    document.documentElement.lang = lang;
    i18n(); renderLangPick(); renderAll();
  }

  function bindStatic() {
    renderLangPick();
    ["#ui-lang", "#top-lang"].forEach((id) => $(id).addEventListener("change", (e) => {
      cfg.ui = Object.assign({}, cfg.ui, { lang: e.target.value });
      save(); applyLang();
    }));
    $$(".rail [data-tab]").forEach((b) => b.addEventListener("click", () => showPage(b.dataset.tab)));
    let last = "menus";
    try { last = localStorage.getItem("orbitit.page") || "menus"; } catch (e) { }
    showPage($("#tab-" + last) ? last : "menus");

    $("#preset").addEventListener("change", (e) => {
      M().activePreset = e.target.value; ensureShape(); state.path = []; state.sel = -1; save(); renderAll();
    });

    $("#contexts").addEventListener("click", (e) => {
      const b = e.target.closest("[data-ctx]");
      if (b) {
        if (state.ctx !== DOCK) state.lastCtx = state.ctx;
        state.ctx = b.dataset.ctx; state.path = []; state.sel = -1; renderLevel(); return;
      }
      const add = e.target.closest("[data-addctx]");
      if (add) {
        const key = add.dataset.addctx;
        if (!preset().contexts[key]) preset().contexts[key] = [];
        state.ctx = key; state.path = []; state.sel = -1; save(); renderLevel(); return;
      }
      if (e.target.closest("#add-ctx")) openSheet("contexts");
    });

    $("#crumbs").addEventListener("click", (e) => {
      const b = e.target.closest("[data-crumb]");
      if (b) {
        const i = +b.dataset.crumb;
        const prev = state.path[i + 1];
        state.path = state.path.slice(0, i + 1);
        state.sel = prev != null ? prev : -1;
        renderLevel();
      }
      if (e.target.closest("#rm-ctx")) {
        delete preset().contexts[state.ctx];
        state.ctx = "comp"; state.path = []; state.sel = -1; save(); renderLevel();
      }
    });

    $("#ring").addEventListener("click", (e) => {
      const dockBtn = e.target.closest("[data-dock]");
      if (dockBtn) {
        if (state.ctx !== DOCK) { state.lastCtx = state.ctx; state.ctx = DOCK; state.path = []; }
        state.sel = +dockBtn.dataset.dock; renderLevel(); return;
      }
      if (e.target.closest("#dock-add")) { openSheet("add"); return; }
      // Clicking a child in the outer ring drills into the folder with that child selected.
      const sub = e.target.closest("[data-sub]");
      if (sub) { state.path.push(state.sel); state.sel = +sub.dataset.sub; renderLevel(); return; }
      if (e.target.closest("#sub-add")) { enterFolder(state.sel); openSheet("add"); return; }
      const seg = e.target.closest(".seg");
      if (seg) {
        if (state.ctx === DOCK) { state.ctx = state.lastCtx || "comp"; state.path = []; }
        state.sel = +seg.dataset.i; renderLevel(); return;
      }
      if (e.target.closest("#ring-center.back")) { goBack(); return; }
      if (e.target.closest("#ring-add")) openSheet("add");
    });
    $("#ring").addEventListener("dblclick", (e) => {
      const seg = e.target.closest(".seg:not(.subseg)");
      if (seg && state.ctx !== DOCK && levelItems()[+seg.dataset.i].type === "folder") enterFolder(+seg.dataset.i);
    });

    $("#move-prev").addEventListener("click", () => move(-1));
    $("#move-next").addEventListener("click", () => move(1));
    $("#dup").addEventListener("click", () => {
      const items = levelItems(), it = items[state.sel];
      if (!it) return;
      items.splice(state.sel + 1, 0, cloneItem(it));
      state.sel++; save(); renderLevel();
    });
    $("#del").addEventListener("click", () => {
      const items = levelItems();
      if (!items[state.sel]) return;
      items.splice(state.sel, 1);
      state.sel = Math.min(state.sel, items.length - 1);
      save(); renderLevel();
    });
    $("#add").addEventListener("click", () => openSheet("add"));

    // inspector (delegated)
    const insp = $("#inspector");
    insp.addEventListener("input", (e) => {
      const it = selected();
      if (!it) return;
      const t = e.target;
      if (t.id === "label") { it.label = t.value; renderRing(); save(); }
      else if (t.id === "path") { it.path = t.value; save(); }
      else if (t.id === "code") { it.code = t.value; save(); }
      else if (t.id === "custom-color") { it.color = t.value.toUpperCase(); renderRing(); save(); }
      else if (t.dataset.arg) {
        it.args = it.args || {};
        it.args[t.dataset.arg] = t.type === "range" ? Math.round(+t.value * 100) / 100 : t.value;
        if (t.type === "range") t.nextElementSibling.textContent = Math.round(+t.value) + (t.dataset.unit || "%");
        save();
      }
    });
    insp.addEventListener("change", (e) => {
      const it = selected();
      if (!it) return;
      if (e.target.id === "custom-color") renderInspector();
      if (e.target.id === "align-dir") {
        const d = e.target.value, was = I18N.t("app.align." + it.dir, lang);
        if (!it.label || L(it.label) === was) it.label = I18N.t("app.align." + d, lang);   // a label the user wrote stays
        if (["tl", "t", "tr", "l", "c", "r", "bl", "b", "br"].includes(d)) it.icon = "align-" + d;
        it.dir = d; save(); renderRing(); renderInspector();
      }
      if (e.target.dataset.argon) {
        it.args = it.args || {};
        const def = actionDef(it.action).args.find((a) => a.key === e.target.dataset.argon);
        it.args[def.key] = def.def;
        save(); renderInspector();
      }
    });
    insp.addEventListener("click", async (e) => {
      const it = selected();
      if (!it) return;
      const sw = e.target.closest("[data-color]");
      if (sw) { if (sw.dataset.color) it.color = sw.dataset.color; else delete it.color; save(); renderRing(); renderInspector(); return; }
      if (e.target.closest("#pick-icon")) openSheet("icons");
      else if (e.target.closest("#pick-target")) openSheet("replace");
      else if (e.target.closest("#open-folder")) enterFolder(state.sel);
      else if (e.target.closest("#browse")) {
        const p = await browseFile(it.type);
        if (p) { it.path = p; save(); renderInspector(); }
      } else if (e.target.closest("#test")) testRun(it);
    });

    // settings
    const hk = $("#hotkey");
    hk.addEventListener("click", () => startKeyCapture(hk));
    $("#hotmouse").addEventListener("change", (e) => { cfg.hotkey.mouse = e.target.value; save(); });
    $("#scale").addEventListener("input", (e) => { cfg.appearance.scale = +e.target.value; $("#scale-out").textContent = Math.round(+e.target.value * 100) + "%"; save(); });
    $("#labels").addEventListener("change", (e) => { cfg.appearance.labels = e.target.checked; save(); renderRing(); });
    for (const k of ["enabled", "commands", "effects", "presets", "scripts", "userPresets", "aeScripts"])
      $("#search-" + k).addEventListener("change", (e) => { cfg.search[k] = e.target.checked; markReindex(); save(); renderSettings(); });
    $("#search-layout").addEventListener("change", (e) => { cfg.search.layout = e.target.value; save(); renderSettings(); });
    $("#flip-ms").addEventListener("input", (e) => { cfg.search.flipMs = +e.target.value; $("#flip-out").textContent = +e.target.value ? e.target.value + " ms" : S("instant"); save(); });
    $("#wheel-pages").addEventListener("change", (e) => { cfg.behavior.wheelPages = e.target.checked; save(); });
    $("#recent-page").addEventListener("change", (e) => { cfg.behavior.recentPage = e.target.checked; save(); });
    $("#digits-favorites").addEventListener("change", (e) => { cfg.behavior.digitsFavorites = e.target.checked; save(); });
    $("#digits-dock").addEventListener("change", (e) => { cfg.behavior.digitsDock = e.target.checked; save(); });
    $("#add-folder").addEventListener("click", () => {
      const dir = browseFolder();
      if (!dir) return;
      const list = cfg.search.folders = cfg.search.folders || [];
      if (!list.some((f) => f.toLowerCase() === dir.toLowerCase())) list.push(dir);
      markReindex(); save(); renderSettings();
    });
    $("#folders").addEventListener("click", (e) => {
      const b = e.target.closest("[data-rm]");
      if (!b) return;
      cfg.search.folders.splice(+b.dataset.rm, 1);
      markReindex(); save(); renderSettings();
    });
    setInterval(() => { if (!$("#tab-search").hidden) renderIndexStats(); }, 2500);
    $("#release-runs").addEventListener("change", (e) => { cfg.behavior.releaseRuns = e.target.checked; save(); });
    $("#hover-open").addEventListener("change", (e) => { cfg.behavior.hoverOpen = e.target.checked; save(); renderSettings(); });
    $("#dwell").addEventListener("input", (e) => { cfg.behavior.folderDwellMs = +e.target.value; $("#dwell-out").textContent = e.target.value + " ms"; save(); });
    $("#tap").addEventListener("input", (e) => { cfg.behavior.tapMs = +e.target.value; $("#tap-out").textContent = e.target.value + " ms"; save(); });
    $("#advanced").addEventListener("change", (e) => {
      advanced = e.target.checked;
      try { localStorage.setItem("orbitit.advanced", advanced ? "1" : "0"); } catch (x) { }
      renderAdvanced();
    });
    $("#adv-list").addEventListener("input", (e) => {
      const k = e.target.dataset.tparam;
      if (!k || e.target.type !== "range") return;
      const def = themeParams.params[k];
      setThemeParam(k, +e.target.value);
      e.target.nextElementSibling.textContent = fmtParam(def, e.target.value);
      $("#adv-preview").innerHTML = themeThumb(themeId(), "adv-");   // cheap: one small svg
    });
    $("#adv-list").addEventListener("change", (e) => {
      const k = e.target.dataset.tparam;
      if (!k) return;
      if (e.target.type === "checkbox") setThemeParam(k, e.target.checked);
      renderSettings(); renderRing();                                     // thumbnails, dots, accent row
    });
    $("#adv-reset").addEventListener("click", () => {
      const all = cfg.appearance.themeSettings || {};
      delete all[themeId()];
      save(); renderSettings(); renderRing();
    });
    $("#themes").addEventListener("click", (e) => {
      const b = e.target.closest("[data-theme-pick]");
      if (!b) return;
      cfg.appearance.theme = b.dataset.themePick; save(); renderSettings(); renderRing();
    });
    $("#accent").addEventListener("click", (e) => {
      const b = e.target.closest("[data-accent]");
      if (!b) return;
      cfg.appearance.accent = b.dataset.accent; save(); renderSettings(); renderRing();
    });

    $("#preset-new").addEventListener("click", () => {
      const name = uniquePresetName(S("presetNew"));
      // A new profile starts from the same wheels as a fresh install, not empty.
      let start = null;
      try { start = JSON.parse(JSON.stringify(Orbit.defaultConfig().presets.Default)); } catch (e) { }
      M().presets[name] = start && start.contexts ? start : { contexts: { comp: [], layer: [], keys: [], project: [] } };
      M().activePreset = name; state.path = []; state.sel = -1; save(); renderAll();
    });
    // every preset in a list: click a row to use it; rename, duplicate and delete on each row
    $("#preset-list").addEventListener("click", async (e) => {
      const row = e.target.closest("[data-preset]");
      if (!row) return;
      const name = row.dataset.preset, presets = M().presets;
      if (!presets[name]) return;
      const act = e.target.closest("[data-pact]");
      const use = (n) => { M().activePreset = n; state.path = []; state.sel = -1; };
      if (!act) { if (name !== M().activePreset) { use(name); save(); renderAll(); } return; }
      const what = act.dataset.pact;
      if (what === "dup") {
        const copy = uniquePresetName(name);
        M().presets = insertPreset(presets, name, copy, JSON.parse(JSON.stringify(presets[name])));
        use(copy); save(); renderAll();
      } else if (what === "rename") {
        const to = ((await promptText(S("presetName"), name)) || "").trim();
        if (!to || to === name || M().presets[to] || !M().presets[name]) return;
        M().presets = renamePreset(M().presets, name, to);
        if (M().activePreset === name) M().activePreset = to;
        save(); renderAll();
      } else if (what === "del") {
        if (Object.keys(presets).length < 2) return;
        // two clicks; the "armed" state lives here, not in the button, because the list redraws often
        if (!(presetDelArmed && presetDelArmed.name === name && Date.now() < presetDelArmed.until)) {
          presetDelArmed = { name, until: Date.now() + 3000 };
          renderPresetList();
          setTimeout(() => { if (presetDelArmed && Date.now() >= presetDelArmed.until) { presetDelArmed = null; renderPresetList(); } }, 3050);
          return;
        }
        presetDelArmed = null;
        delete M().presets[name];
        if (M().activePreset === name) use(Object.keys(M().presets)[0]);
        save(); renderAll();
      }
    });
    $("#reset").addEventListener("click", (e) => {
      armConfirm(e.currentTarget, S("confirmReset"), () => {
        Orbit.backupConfig("reset");
        cfg = Orbit.defaultConfig(); ensureShape(); state.path = []; state.sel = -1; save(); renderAll();
      });
    });
    $("#export").addEventListener("click", exportConfig);
    wireBackups();
    $("#import").addEventListener("click", importConfig);
    $("#app-start").addEventListener("click", startApp);
    $("#status").addEventListener("click", () => { if ($("#status").classList.contains("off")) startApp(); });
    $("#open-data").addEventListener("click", () => cp.spawn("explorer.exe", [Orbit.dataDir], { detached: true }));
    wireUpdates();
    wireDonate();
    wireFeedback();

    // sheet
    $("#sheet-close").addEventListener("click", closeSheet);
    $("#sheet-search").addEventListener("input", renderSheet);
    $("#sheet-search").addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeSheet();
      if (e.key === "Enter" && sheet.mode === "prompt") { finishPrompt(e.target.value.trim()); return; }
      if (e.key === "Enter") { const first = $("#sheet-body [data-opt]"); if (first) first.click(); }
    });
    $("#sheet-tabs").addEventListener("click", (e) => {
      const b = e.target.closest("[data-tab]");
      if (!b) return;
      sheet.tab = b.dataset.tab; renderSheet();
    });
    document.addEventListener("click", (e) => { if (e.target.closest("[data-ek-install]")) ekInstall(); });
    $("#sheet-body").addEventListener("click", (e) => {
      const b = e.target.closest("[data-opt]");
      if (b) pickOption(b.dataset.opt);
    });

    $("#target").addEventListener("click", (e) => {
      const b = e.target.closest("[data-target]");
      if (b) setTarget(b.dataset.target);
    });

    document.addEventListener("keydown", (e) => {
      if (!$("#sheet").hidden || /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
      if (e.key === "Delete") $("#del").click();
      if (e.key === "Backspace" && state.path.length) goBack();
    });
  }

  function showPage(name) {
    $$(".rail [data-tab]").forEach((x) => x.classList.toggle("on", x.dataset.tab === name));
    $$("main > .page").forEach((s) => { s.hidden = s.id !== "tab-" + name; });
    $("main").scrollTop = 0;
    try { localStorage.setItem("orbitit.page", name); } catch (e) { }
    if (name === "app") renderEggLog();   // the wheel may have counted more since the last look
  }

  function enterFolder(i) {
    const it = levelItems()[i];
    if (!it || it.type !== "folder") return;
    it.items = it.items || [];
    state.path.push(i); state.sel = -1; renderLevel();
  }
  function goBack() {
    if (!state.path.length) return;
    state.sel = state.path.pop(); renderLevel();
  }
  function move(dir) {
    const items = levelItems(), n = items.length, i = state.sel;
    if (i < 0 || n < 2) return;
    const j = (i + dir + n) % n;
    [items[i], items[j]] = [items[j], items[i]];
    state.sel = j; save(); renderLevel();
  }
  function cloneItem(it) {
    const c = JSON.parse(JSON.stringify(it));
    (function re(x) { x.id = uid(); (x.items || []).forEach(re); })(c);
    return c;
  }
  /** Same presets, same order, with one renamed (a plain delete + add would move it to the end). */
  function renamePreset(presets, from, to) {
    const out = {};
    for (const k of Object.keys(presets)) out[k === from ? to : k] = presets[k];
    return out;
  }
  /** Same presets with `name` added right after `after`. */
  function insertPreset(presets, after, name, value) {
    const out = {};
    for (const k of Object.keys(presets)) { out[k] = presets[k]; if (k === after) out[name] = value; }
    if (!(name in out)) out[name] = value;
    return out;
  }
  let presetDelArmed = null;   // { name, until }: the delete button waiting for its second click
  function renderPresetList() {
    const el = $("#preset-list");
    if (!el) return;
    const names = Object.keys(M().presets), solo = names.length < 2;
    if (names.length >= 5 && !isEc()) eggFound("p8");   // secret: a collection of five presets
    el.innerHTML = names.map((n) => {
      const p = M().presets[n] || {}, on = n === M().activePreset;
      const menus = Object.keys(p.contexts || {}).filter((k) => (p.contexts[k] || []).length).length;
      const info = (on ? S("presetInUse") + " · " : "") + N("presetMenus", menus);
      return `<div class="field preset-row${on ? " on" : ""}" data-preset="${esc(n)}" ${on ? "" : `title="${esc(S("presetUse"))}"`}>
        <span class="lbl"><b>${on ? '<svg data-icon="check"></svg>' : ""}${esc(n)}</b><small>${esc(info)}</small></span>
        <div class="row">
          <button class="icon-btn" data-pact="rename" title="${esc(S("presetRename"))}"><svg data-icon="pencil"></svg></button>
          <button class="icon-btn" data-pact="dup" title="${esc(S("presetDup"))}"><svg data-icon="copy"></svg></button>
          ${presetDelArmed && presetDelArmed.name === n && Date.now() < presetDelArmed.until
            ? `<button class="icon-btn danger armed" data-pact="del">${esc(S("confirmDelPreset"))}</button>`
            : `<button class="icon-btn danger" data-pact="del" title="${esc(S("presetDel"))}"${solo ? " disabled" : ""}><svg data-icon="trash-2"></svg></button>`}
        </div></div>`;
    }).join("");
    hydrateIcons(el);
  }
  // Automatic copies of the configuration (Presets › Automatic copies): restore with two clicks.
  let bkArmed = null;
  function renderBackups() {
    const el = $("#bk-list");
    if (!el || !Orbit.listBackups) return;
    const list = Orbit.listBackups();
    el.innerHTML = list.length ? list.map((b) => {
      const when = new Date(b.at).toLocaleString(lang, { dateStyle: "medium", timeStyle: "short" });
      const armed = bkArmed && bkArmed.file === b.file && Date.now() < bkArmed.until;
      return `<div class="field" data-bk="${esc(b.name)}"><span class="lbl"><b>${esc(when)}</b><small>${esc(S("bkWhy_" + b.reason) + " · " + N("bkPresets", b.presets.length))}</small></span>`
        + `<button class="btn small${armed ? " danger armed" : ""}" data-bkact="restore">${esc(S(armed ? "bkConfirm" : "bkRestore"))}</button></div>`;
    }).join("") : `<div class="field"><span class="lbl"><small>${esc(S("bkNone"))}</small></span></div>`;
  }
  function wireBackups() {
    const el = $("#bk-list");
    if (!el) return;
    el.addEventListener("click", (e) => {
      const b = e.target.closest("[data-bkact]"), row = e.target.closest("[data-bk]");
      if (!b || !row) return;
      const file = path.join(Orbit.backupDir, row.dataset.bk);
      if (!bkArmed || bkArmed.file !== file || Date.now() >= bkArmed.until) {
        bkArmed = { file, until: Date.now() + 3000 }; renderBackups();
        setTimeout(() => { if (bkArmed && bkArmed.until <= Date.now()) { bkArmed = null; renderBackups(); } }, 3050);
        return;
      }
      bkArmed = null;
      try {
        clearTimeout(saveTimer); saveTimer = 0;
        cfg = Orbit.restoreBackup(file); lastMtime = configMtime();
        ensureShape(); state.path = []; state.sel = -1; renderAll();
        toast(S("bkRestored"));
      } catch (err) { toast(String(err.message || err), true); }
      renderBackups();
    });
    $("#bk-now").addEventListener("click", () => {
      if (saveTimer) { clearTimeout(saveTimer); saveTimer = 0; Orbit.writeConfig(cfg); lastMtime = configMtime(); }
      Orbit.backupConfig("manual"); renderBackups(); toast(S("bkDone"));
    });
  }

  function uniquePresetName(base) {
    let n = 2, name = base;
    while (M().presets[name]) name = base + " " + n++;
    return name;
  }

  // ------------------------------------------------------------------------------------------
  // sheet: universal search (add / replace target), icons, contexts
  const sheet = { mode: "add", tab: "all", options: [], menuPath: [] };

  // Presets (.ffx) and scripts the user has: User Presets, the folders indexed for search,
  // AE's Scripts folders and AE's own presets — the same places type-to-search looks in.
  let filesCache = null;
  function indexedFiles() {
    if (filesCache) return filesCache;
    const list = [], seen = {};
    const add = (key, title, dir, opts) => {
      if (!dir) return;
      let files = [];
      try { files = Orbit.scanFiles(dir, opts); } catch (e) { console.warn("scan", dir, e); }
      files = files.filter((f) => { const k = f.path.toLowerCase(); return seen[k] ? false : (seen[k] = true); });
      if (files.length) list.push({ key, title, files });
    };
    if (info) {
      add("user", S("srcUserPresets"), info.userPresets, { scripts: false });
      for (const f of (cfg.search && cfg.search.folders) || []) add("folder", path.basename(f) || f, f, {});
      add("scripts", S("srcUserScripts"), info.userScripts, { presets: false });
      add("scripts", S("srcAeScripts"), info.scripts, { presets: false });
      add("ae", S("srcAePresets"), info.presets, { scripts: false });
    }
    return (filesCache = list);
  }

  // AE's menu bar (shared/ae-menus.json), rebuilt once the effects list arrives.
  let menuCache = null;
  function aeTree() {
    const key = catalog.list.length + ":" + !!effects;
    if (menuCache && menuCache.key === key) return menuCache.tree;
    const tree = Orbit.aeMenus(catalog, effects, info && info.lang), where = {}, named = [];
    (function walk(nodes, trail, at) {
      nodes.forEach((n, i) => {
        const p = at.concat(i);
        if (n.kind === "menu") walk(n.items, trail.concat(n.label), p);
        else if (n.kind === "section") walk(n.items, trail, p);
        else if (n.kind === "cmd") {
          if (!(n.ref in where)) where[n.ref] = trail.join(" › ");
          if (n.find) named.push({ n, p, where: trail.join(" › ") });
        }
      });
    })(tree, [], []);
    menuCache = { key, tree, where, named };
    return tree;
  }
  const menuWhere = () => (aeTree(), menuCache.where);
  function menuNode(path) {
    let n = { items: aeTree() };
    for (const i of path) { n = n.items && n.items[i]; if (!n) return null; }
    return n;
  }
  /** Menu node → OrbitIt item: submenus become folders with everything inside. */
  function menuItem(n) {
    if (n.kind === "menu" || n.kind === "section") return { id: uid(), type: "folder", label: n.label, icon: n.icon, items: fitRing(n.items) };
    if (n.kind === "fx") return { id: uid(), type: "effect", matchName: n.matchName, label: n.label, icon: "sparkles" };
    const it = { id: uid(), type: "command", cmd: n.cmd, ref: n.ref, label: n.label, icon: n.icon };
    if (n.find) it.find = n.find;
    return it;
  }

  // A ring stays usable up to about a dozen segments. Bigger menus are split along their
  // sections; menus without sections (effect lists, alphabetical) into runs like "A – F".
  const RING_MAX = 12;
  const leafCount = (nodes) => nodes.reduce((s, n) => s + (n.kind === "section" ? n.items.length : 1), 0);
  function fitRing(nodes) {
    if (leafCount(nodes) <= RING_MAX) return nodes.flatMap((n) => (n.kind === "section" ? n.items : [n])).map(menuItem);
    if (nodes.length <= RING_MAX) return nodes.map(menuItem);
    const parts = Math.ceil(nodes.length / RING_MAX), per = Math.ceil(nodes.length / parts), runs = [];
    const initial = (n) => (n.label.match(/[\p{L}\p{N}]/u) || [n.label[0]])[0].toUpperCase();
    for (let i = 0; i < nodes.length; i += per) {
      const run = nodes.slice(i, i + per), a = initial(run[0]), z = initial(run[run.length - 1]);
      runs.push({ kind: "menu", label: a === z ? a : a + " – " + z, icon: "folder", items: run });
    }
    return fitRing(runs);
  }

  function renderMenus(q, body) {
    const tree = aeTree();
    const row = (id, icon, t, s, cls, tail) => `<button class="opt ${cls || ""}" data-opt="${esc(id)}">${iconSvg(icon)}<span class="t">${esc(t)}</span><span class="s">${esc(s)}</span>${tail || ""}</button>`;
    const chev = `<span class="chev">${iconSvg("chevron-right")}</span>`;
    const line = (n, p, s) => n.kind === "menu"
      ? row("mnav:" + p.join("."), n.icon, n.label, s != null ? s : String(leafCount(n.items)), "sub", chev)
      : row("mitem:" + p.join("."), n.icon, n.label, s || "");
    if (!tree.length) { body.innerHTML = `<div class="more">${S("noResults")}</div>`; return; }

    if (q) {
      const hits = [];
      (function walk(nodes, trail, at) {
        nodes.forEach((n, i) => {
          const p = at.concat(i);
          if (n.kind === "section") { walk(n.items, trail, p); return; }
          const sc = score(q, n.label);
          if (sc) hits.push({ n, p, where: trail.join(" › "), sc });
          if (n.kind === "menu") walk(n.items, trail.concat(n.label), p);
        });
      })(tree, [], []);
      hits.sort((a, b) => b.sc - a.sc || a.p.length - b.p.length);
      body.innerHTML = hits.length ? hits.slice(0, 80).map((h) => line(h.n, h.p, h.where)).join("") + (hits.length > 80 ? `<div class="more">${S("showMore")}</div>` : "")
        : `<div class="more">${S("noResults")}</div>`;
      return;
    }

    let path = sheet.menuPath, node = path.length ? menuNode(path) : null;
    if (path.length && (!node || node.kind !== "menu")) { path = sheet.menuPath = []; node = null; }
    let html = "";
    if (node) {
      // sections are headings inside a menu, not stops: skip them in the trail and going up
      const menus = path.map((_, k) => path.slice(0, k + 1)).filter((p) => menuNode(p).kind === "menu");
      const trail = menus.map((p) => menuNode(p).label).join(" › "), up = menus.length > 1 ? menus[menus.length - 2] : [];
      html += row("mnav:" + up.join("."), "chevron-left", trail, "", "crumb");
      if (sheet.mode === "add" && state.ctx !== DOCK)
        html += row("mitem:" + path.join("."), "folder-plus", S("addAsFolder").replace("{0}", node.label), N("items", leafCount(node.items)), "add-all");
    } else html += `<div class="menus-hint">${S("aeMenusHint")}</div>`;
    html += (node ? node.items : tree).map((n, i) => n.kind === "section"
      ? `<div class="group-title">${esc(n.label)}</div>` + n.items.map((m, j) => line(m, path.concat(i, j))).join("")
      : line(n, path.concat(i))).join("");
    body.innerHTML = html;
  }

  async function openSheet(mode) {
    sheet.mode = mode;
    sheet.tab = mode === "replace" ? ({ action: "actions", command: "commands", effect: "effects", preset: "presets", script: "scripts", editkit: "editkit", effectcraft: "ecmenus" }[selected().type] || "all") : "all";
    if (isEc() && !/^(all|ecmenus|other)$/.test(sheet.tab)) sheet.tab = "all";
    filesCache = null;   // pick up presets saved since the last time
    $("#sheet").hidden = false;
    const input = $("#sheet-search");
    input.value = "";
    input.placeholder = mode === "icons" ? S("searchIcons") : S("searchAll");
    $("#sheet-tabs").hidden = mode === "icons" || mode === "contexts";
    renderSheet();
    setTimeout(() => input.focus(), 30);
    if (isEc()) return;
    if ((mode === "add" || mode === "replace") && Orbit.editkit.installed()) loadEditkit();
    if ((mode === "add" || mode === "replace") && !effects) {
      try { effects = await Orbit.host("OrbitIt.effects()"); } catch (e) { effects = []; }
      if (!$("#sheet").hidden) renderSheet();
    }
  }
  function closeSheet() {
    $("#sheet").hidden = true;
    if (sheet.prompt) { const p = sheet.prompt; sheet.prompt = null; p.resolve(null); }
  }

  function score(q, ...fields) {
    if (!q) return 1;
    let best = 0;
    for (const f of fields) {
      const s = norm(f);
      if (!s) continue;
      if (s === q) best = Math.max(best, 100);
      else if (s.startsWith(q)) best = Math.max(best, 60);
      else if (s.includes(" " + q)) best = Math.max(best, 40);
      else if (s.includes(q)) best = Math.max(best, 20);
    }
    if (!best) {
      const words = q.split(/\s+/).filter(Boolean);
      if (words.length > 1 && words.every((w) => fields.some((f) => norm(f).includes(w)))) best = 10;
    }
    return best;
  }

  // EDITKIT actions: the cached list right away, then the live one when its panel answers
  let ekList = null, ekLoading = false;
  async function loadEditkit() {
    if (ekLoading) return;
    ekLoading = true;
    try {
      if (!ekList) { ekList = await Orbit.editkit.catalog(lang, false); if (!$("#sheet").hidden) renderSheet(); }
      const live = await Orbit.editkit.catalog(lang, true);
      if (live.length >= ekList.length) { ekList = live; if (!$("#sheet").hidden) renderSheet(); }
    } catch (e) { } finally { ekLoading = false; }
  }
  const ekEntry = (id) => (ekList || []).find((x) => x.id === id);

  function renderSheet() {
    const q = norm($("#sheet-search").value.trim());
    const body = $("#sheet-body");
    sheet.options = [];

    if (sheet.mode === "prompt") {
      body.innerHTML = `<div class="more">${esc(sheet.prompt ? sheet.prompt.title : "")} · Enter ↵</div>`;
      return;
    }
    if (sheet.mode === "icons") {
      const cur = selected() && selected().icon;
      const names = Object.keys(icons).filter((n) => !q || n.includes(q));
      body.innerHTML = `<div class="icon-grid">${names.map((n) => `<button data-opt="${n}" title="${n}" class="${n === cur ? "on" : ""}">${iconSvg(n)}</button>`).join("")}</div>`;
      return;
    }
    if (sheet.mode === "contexts") {
      const defined = preset().contexts;
      const list = ctxList().filter((c) => !c.base && !defined[c.key]).filter((c) => score(q, L(c), c.key));
      body.innerHTML = list.length ? list.map((c) => `<button class="opt" data-opt="ctx:${c.key}">${iconSvg(c.icon)}<span class="t">${esc(L(c))}</span><span class="s">${c.key}</span></button>`).join("")
        : `<div class="more">${S("noResults")}</div>`;
      return;
    }

    if (isEc()) { renderEcSheet(q, body); return; }
    const tabs = [["all", S("all")], ["menus", S("aeMenus")], ["actions", S("actions")], ["commands", S("commands")], ["effects", S("effects")], ["presets", S("presetsTab")], ["scripts", S("scriptsTab")]];
    tabs.push(["editkit", S("editkitTab")]);
    tabs.push(["other", S("other")]);
    $("#sheet-tabs").innerHTML = tabs.map(([k, t]) => `<button class="chip ${sheet.tab === k ? "on" : ""}" data-tab="${k}">${t}</button>`).join("");
    if (sheet.tab === "menus") { renderMenus(q, body); return; }
    if (sheet.tab === "editkit" && !ekInstalled()) { body.innerHTML = ekSheetCta(); return; }

    const groups = [];
    const want = (t) => sheet.tab === "all" || sheet.tab === t;
    const LIMIT = q ? 80 : 40;

    if (want("other") && sheet.mode === "add") {
      const other = [
        ["new:folder", "folder", S("newFolder")], ["new:alignFolder", "align-c", S("newAlignFolder")], ["new:align", "align-tr", S("newAlign")],
        ["new:preset", "wand-sparkles", S("newPreset")],
        ["new:script", "file-code", S("newScript")], ["new:jsx", "code", S("newJsx")],
      ].filter(([id]) => !(state.ctx === DOCK && (id === "new:folder" || id === "new:alignFolder")))
        .map(([id, icon, t]) => ({ id, icon, t, s: "", sc: score(q, t) })).filter((o) => o.sc);
      if (other.length) groups.push([S("other"), other]);
    }
    if (want("actions")) {
      const acts = ACTIONS.map((a) => ({ id: "action:" + a.id, icon: a.icon, t: L(a), s: L(ACTION_GROUPS[a.group]), sc: score(q, L(a), a.en, a.id) }))
        .filter((o) => o.sc).sort((a, b) => b.sc - a.sc);
      if (acts.length) groups.push([S("actions"), acts]);
    }
    if (want("commands")) {
      const seen = {};
      aeTree();
      const cmds = [];
      for (const c of catalog.list) {
        if (seen[c.id]) continue;
        const sc = score(q, c.name, catalog.groups[c.group], c.key);
        if (!sc) continue;
        seen[c.id] = 1;
        cmds.push({ id: "cmd:" + c.xref, icon: guessIcon(c.key), t: c.name, s: menuWhere()[c.xref] || catalog.groups[c.group] || "", sc });
      }
      for (const m of menuCache.named) {
        const sc = score(q, m.n.label, m.where, m.n.find.en);
        if (sc && !(m.n.cmd && seen[m.n.cmd])) cmds.push({ id: "mitem:" + m.p.join("."), icon: m.n.icon, t: m.n.label, s: m.where, sc });
      }
      cmds.sort((a, b) => b.sc - a.sc);
      if (cmds.length) groups.push([S("commands"), cmds]);
    }
    if (want("editkit") && Orbit.editkit.installed()) {
      const ek = (ekList || []).map((a) => ({ id: "ek:" + a.id, icon: a.icon, t: a.label, s: a.group ? "EDITKIT › " + a.group : "EDITKIT", sc: score(q, a.label, a.group, a.tip, "editkit") }))
        .filter((o) => o.sc).sort((a, b) => b.sc - a.sc);
      if (ek.length) groups.push(["EDITKIT", ek]);
      else if (sheet.tab === "editkit") groups.push(["EDITKIT", []]);
    }
    if (want("effects") && effects) {
      const fx = effects.map((e) => ({ id: "fx:" + e[1], icon: "sparkles", t: e[0], s: e[2], sc: score(q, e[0], e[1], e[2]) }))
        .filter((o) => o.sc).sort((a, b) => b.sc - a.sc || a.t.localeCompare(b.t));
      if (fx.length) groups.push([S("effects"), fx]);
    }
    if (want("presets") || want("scripts")) {
      for (const src of indexedFiles()) {
        // "All" without a query stays short: only the user's own presets
        if (sheet.tab === "all" && !q && src.key !== "user") continue;
        const list = src.files.filter((f) => want(f.kind === "preset" ? "presets" : "scripts"))
          .map((f) => ({ id: "file:" + f.kind + ":" + f.path, icon: f.kind === "preset" ? "wand-sparkles" : "file-code", t: f.name, s: f.folder, sc: score(q, f.name, f.folder) }))
          .filter((o) => o.sc).sort((a, b) => b.sc - a.sc || a.t.localeCompare(b.t));
        if (list.length) groups.push([src.title, list]);
      }
    }

    let html = "";
    let truncated = false;
    for (const [title, list] of groups) {
      const shown = sheet.tab === "all" ? list.slice(0, q ? 12 : 8) : list.slice(0, LIMIT);
      if (shown.length < list.length) truncated = true;
      html += `<div class="group-title">${esc(title)}</div>`;
      html += shown.map((o) => `<button class="opt" data-opt="${esc(o.id)}">${iconSvg(o.icon)}<span class="t">${esc(o.t)}</span><span class="s">${esc(o.s)}</span></button>`).join("");
    }
    if (sheet.tab === "editkit") html += `<div class="more">${ekList ? S("ekHint") : S("ekLoading")}</div>`;
    if (!html) html = `<div class="more">${S("noResults")}</div>`;
    else if (truncated) html += `<div class="more">${S("showMore")}</div>`;
    body.innerHTML = html;
  }

  /** The add sheet while editing EffectCraft's wheel: its menu bar, browsed or searched, and folders. */
  function renderEcSheet(q, body) {
    const tabs = [["all", S("all")], ["ecmenus", S("ecMenusTab")], ["other", S("other")]];
    $("#sheet-tabs").innerHTML = tabs.map(([k, t]) => `<button class="chip ${sheet.tab === k ? "on" : ""}" data-tab="${k}">${t}</button>`).join("");
    const row = (id, icon, t, s, cls, tail) => `<button class="opt ${cls || ""}" data-opt="${esc(id)}">${iconSvg(icon)}<span class="t">${esc(t)}</span><span class="s">${esc(s)}</span>${tail || ""}</button>`;
    const chev = `<span class="chev">${iconSvg("chevron-right")}</span>`;
    let html = "";
    if (sheet.tab !== "ecmenus" && sheet.mode === "add" && state.ctx !== DOCK && score(q, S("newFolder")))
      html += `<div class="group-title">${esc(S("other"))}</div>` + row("new:folder", "folder", S("newFolder"), "");
    if (sheet.tab === "other") { body.innerHTML = html || `<div class="more">${S("noResults")}</div>`; return; }
    if (!ecTree().length) { body.innerHTML = html + `<div class="more">${S("noResults")}</div>`; return; }
    if (q || sheet.tab === "all") {
      const hits = ecLeaves().map((l) => ({ l, sc: score(q, l.n.label.replace(/\.\.\.$/, ""), l.n.cmd, l.n.where) })).filter((h) => h.sc)
        .sort((a, b) => b.sc - a.sc || a.l.n.label.localeCompare(b.l.n.label));
      const max = sheet.tab === "all" && !q ? 0 : 80;
      if (max) {
        html += `<div class="group-title">EffectCraft</div>` + hits.slice(0, max).map((h) => row("ec:" + h.l.p.join("."), ecIcon(h.l.n.cmd), h.l.n.label.replace(/\.\.\.$/, ""), h.l.n.where)).join("");
        if (hits.length > max) html += `<div class="more">${S("showMore")}</div>`;
      }
      if (sheet.tab === "all" && !q) html += `<div class="menus-hint">${esc(S("ecTargetHint"))}</div>` + ecTree().map((n, i) => row("ecnav:" + i, "folder", n.label, String(n.items.length), "sub", chev)).join("");
      body.innerHTML = html || `<div class="more">${S("noResults")}</div>`;
      return;
    }
    let p = sheet.ecPath || [], node = p.length ? ecNode(p) : null;
    if (p.length && (!node || !node.items)) { p = sheet.ecPath = []; node = null; }
    if (node) {
      html += row("ecnav:" + p.slice(0, -1).join("."), "chevron-left", [node.where, node.label].filter(Boolean).join(" › "), "", "crumb");
      if (sheet.mode === "add" && state.ctx !== DOCK) html += row("ec:" + p.join("."), "folder-plus", S("addAsFolder").replace("{0}", node.label), N("items", node.items.length), "add-all");
    }
    html += (node ? node.items : ecTree()).map((n, i) => n.items
      ? row("ecnav:" + p.concat(i).join("."), "folder", n.label, String(n.items.length), "sub", chev)
      : row("ec:" + p.concat(i).join("."), ecIcon(n.cmd), n.label.replace(/\.\.\.$/, ""), n.cmd)).join("");
    body.innerHTML = html;
  }
  /** EffectCraft menu node → wheel item; a submenu becomes a folder (split like AE's when big). */
  function ecItem(n) {
    if (n.items) {
      const kids = n.items.map(ecItem);
      const items = kids.length <= RING_MAX ? kids : Array.from({ length: Math.ceil(kids.length / RING_MAX) }, (_, k) => kids.slice(k * RING_MAX, (k + 1) * RING_MAX))
        .map((run, k) => ({ id: uid(), type: "folder", label: n.label + " " + (k + 1), icon: "folder", items: run }));
      return { id: uid(), type: "folder", label: n.label, icon: "folder", items };
    }
    const it = { id: uid(), type: "effectcraft", cmd: n.cmd, label: n.label.replace(/(\.\.\.|…)$/, ""), icon: ecIcon(n.cmd) };
    if (n.params) it.params = n.params;
    return it;
  }

  const guessIcon = (key) => Orbit.guessIcon(key);

  async function pickOption(id) {
    if (id.startsWith("ecnav:")) {
      const v = id.slice(6);
      sheet.ecPath = v ? v.split(".").map(Number) : [];
      if (sheet.tab === "all") sheet.tab = "ecmenus";
      $("#sheet-search").value = "";
      renderSheet();
      $("#sheet-body").scrollTop = 0;
      $("#sheet-search").focus();
      return;
    }
    if (id.startsWith("mnav:")) {
      const v = id.slice(5);
      sheet.menuPath = v ? v.split(".").map(Number) : [];
      $("#sheet-search").value = "";
      renderSheet();
      $("#sheet-body").scrollTop = 0;
      $("#sheet-search").focus();
      return;
    }
    if (sheet.mode === "icons") {
      selected().icon = id; save(); closeSheet(); renderRing(); renderInspector(); return;
    }
    if (sheet.mode === "contexts") {
      const key = id.slice(4);
      preset().contexts[key] = [];
      state.ctx = key; state.path = []; state.sel = -1; save(); closeSheet(); renderLevel(); return;
    }
    if (state.ctx === DOCK && sheet.mode === "add" && levelItems().length >= DOCK_MAX) { toast(S("dockFull"), true); closeSheet(); return; }
    const item = await makeItem(id);
    if (!item) return;
    const items = levelItems();
    if (sheet.mode === "replace" && selected()) {
      const cur = selected();
      Object.assign(item, { id: cur.id, color: cur.color });
      if (!item.color) delete item.color;
      items[state.sel] = item;
    } else {
      const at = state.sel >= 0 ? state.sel + 1 : items.length;
      items.splice(at, 0, item);
      state.sel = at;
    }
    save(); closeSheet(); renderLevel();
  }

  async function makeItem(id) {
    const [kind, ...rest] = id.split(":");
    const val = rest.join(":");
    if (kind === "action") {
      const a = actionDef(val), it = { id: uid(), type: "action", action: a.id, label: L(a), icon: a.icon };
      if (a.args) { it.args = {}; a.args.forEach((x) => { if (!x.optional) it.args[x.key] = x.def; else it.args[x.key] = x.def; }); }
      return it;
    }
    if (kind === "file") {
      const i = val.indexOf(":"), type = val.slice(0, i), p = val.slice(i + 1);
      return { id: uid(), type, path: p, label: path.basename(p).replace(/\.(ffx|jsx|jsxbin)$/i, ""), icon: type === "preset" ? "wand-sparkles" : "file-code" };
    }
    if (kind === "ec") {
      const n = ecNode(val.split(".").map(Number));
      return n ? ecItem(n) : null;
    }
    if (kind === "mitem") {
      const n = menuNode(val.split(".").map(Number));
      return n ? menuItem(n) : null;
    }
    if (kind === "cmd") {
      const c = catalog.list.find((x) => x.xref === val) || catalog.list.find((x) => x.ref === val);
      return { id: uid(), type: "command", cmd: c.id, ref: c.ref, label: c.name.replace(/(\.\.\.|…)$/, ""), icon: guessIcon(c.key) };
    }
    if (kind === "fx") {
      const e = effects.find((x) => x[1] === val);
      return { id: uid(), type: "effect", matchName: val, label: e ? e[0] : val, icon: "sparkles" };
    }
    if (kind === "ek") {
      const a = ekEntry(val);
      return a ? { id: uid(), type: "editkit", entry: a.entry, label: a.label, icon: a.icon } : null;
    }
    if (kind === "new") {
      if (val === "folder") return { id: uid(), type: "folder", label: S("newFolder"), icon: "folder", items: [] };
      if (val === "alignFolder") {
        // the same folder "Layer in viewer" has by default, with fresh ids
        let f = null;
        try { f = (Orbit.defaultConfig().presets.Default.contexts["viewer.layer"] || []).find((x) => x && x.view === "align"); } catch (e) { }
        if (!f) return { id: uid(), type: "folder", view: "align", label: S("newAlignFolder"), icon: "align-c", items: [] };
        const copy = JSON.parse(JSON.stringify(f));
        copy.id = uid(); (copy.items || []).forEach((x) => { x.id = uid(); });
        return copy;
      }
      if (val === "align") return { id: uid(), type: "align", dir: "c", label: I18N.t("app.align.c", lang), icon: "align-c" };
      if (val === "jsx") return { id: uid(), type: "jsx", label: S("newJsx"), icon: "code", code: "// ExtendScript\nvar comp = app.project.activeItem;\n" };
      const p = await browseFile(val);
      if (!p) return null;
      return { id: uid(), type: val, path: p, label: path.basename(p).replace(/\.(ffx|jsx|jsxbin)$/i, ""), icon: val === "preset" ? "wand-sparkles" : "file-code" };
    }
    return null;
  }

  // ------------------------------------------------------------------------------------------
  // files, app, misc
  function browseFile(kind) {
    const types = kind === "preset" ? ["ffx"] : ["jsx", "jsxbin"];
    const start = info ? (kind === "preset" ? info.userPresets : info.scripts) : "";
    try {
      const fsx = window.cep.fs;
      const r = fsx.showOpenDialogEx ? fsx.showOpenDialogEx(false, false, "OrbitIt", start, types) : fsx.showOpenDialog(false, false, "OrbitIt", start, types);
      return r && r.data && r.data[0] ? path.normalize(r.data[0]) : null;
    } catch (e) { toast(String(e), true); return null; }
  }

  /** Version of the exported file's layout: a newer OrbitIt can read older files, an older one refuses newer ones. */
  const CONFIG_FORMAT = 1;
  function exportConfig() {
    try {
      const r = window.cep.fs.showSaveDialogEx("OrbitIt", "", ["json"], "orbitit-" + cfg.activePreset.replace(/\W+/g, "-") + ".json");
      if (r && r.data) {
        const p = /\.json$/i.test(r.data) ? r.data : r.data + ".json";
        const out = Object.assign({ format: "orbitit-config", formatVersion: CONFIG_FORMAT, exportedBy: Orbit.version }, cfg);
        fs.writeFileSync(p, JSON.stringify(out, null, 2), "utf8");
        toast(S("exported"));
      }
    } catch (e) { toast(String(e), true); }
  }
  // A "jsx" button runs eval(code) in After Effects and a "script" button runs a file: that is the
  // point of those buttons, but in a config someone else made it is arbitrary code. On import we find
  // them anywhere in the file and let the user keep them only after an explicit warning; "Cancel"
  // removes them and imports the rest.
  function findCodeItems(obj, out) {
    out = out || [];
    if (Array.isArray(obj)) { for (const x of obj) findCodeItems(x, out); }
    else if (obj && typeof obj === "object") {
      if ((obj.type === "jsx" && typeof obj.code === "string") || (obj.type === "script" && typeof obj.path === "string")) out.push(obj);
      for (const k of Object.keys(obj)) findCodeItems(obj[k], out);
    }
    return out;
  }
  function stripCodeItems(obj) {
    if (Array.isArray(obj)) {
      for (let i = obj.length - 1; i >= 0; i--) {
        const n = obj[i];
        if (n && typeof n === "object" && ((n.type === "jsx" && typeof n.code === "string") || (n.type === "script" && typeof n.path === "string"))) obj.splice(i, 1);
        else stripCodeItems(n);
      }
    } else if (obj && typeof obj === "object") { for (const k of Object.keys(obj)) stripCodeItems(obj[k]); }
  }
  function itemLabel(it) {
    const l = it.label;
    return (typeof l === "string" ? l : l && (l[lang] || l.en || l.es)) || (it.type === "jsx" ? "JSX" : it.path || "script");
  }
  function importConfig() {
    try {
      const r = window.cep.fs.showOpenDialogEx(false, false, "OrbitIt", "", ["json"]);
      if (!r || !r.data || !r.data[0]) return;
      const data = Orbit.readJsonFile(r.data[0]);
      if (!data.presets) throw new Error(S("notOrbitFile"));
      if ((+data.formatVersion || 0) > CONFIG_FORMAT) throw new Error(fmtS("importNewer", data.exportedBy || "?"));
      const code = findCodeItems(data.presets);
      let stripped = 0;
      if (code.length) {
        const list = code.slice(0, 6).map((it) => "• " + itemLabel(it) + (it.type === "jsx" ? " (JSX)" : " — " + it.path)).join("\n");
        const keep = window.confirm(fmtS("importCodeWarn", code.length) + "\n\n" + list + (code.length > 6 ? "\n…" : ""));
        if (!keep) { stripCodeItems(data.presets); stripped = code.length; }
      }
      delete data.format; delete data.formatVersion; delete data.exportedBy;
      clearTimeout(saveTimer); saveTimer = 0; Orbit.backupConfig("import");
      cfg = data; ensureShape(); state.path = []; state.sel = -1; save(); renderAll();
      toast(stripped ? fmtS("importStripped", stripped) : S("imported"));
    } catch (e) { toast(String(e.message || e), true); }
  }

  function appExe() { return Orbit.resolve("bin/OrbitIt.exe"); }
  function startApp() {
    const exe = appExe();
    if (!fs.existsSync(exe)) { toast(S("exeMissing"), true); return; }
    cp.spawn(exe, ["--from-ae", "--ext", Orbit.extensionPath()], { detached: true, stdio: "ignore" }).unref();
    setTimeout(pollApp, 1200);
  }
  let appBusy = false;
  function pollApp() {
    if (appBusy || document.hidden) return;     // tasklist starts a process: not while nobody sees the panel
    appBusy = true;
    cp.exec('tasklist /FI "IMAGENAME eq OrbitIt.exe" /NH', { windowsHide: true }, (err, out) => {
      appBusy = false;
      const on = !err && /OrbitIt\.exe/i.test(out || "");
      const st = $("#status");
      st.classList.toggle("on", on);
      st.classList.toggle("off", !on);
      st.querySelector("span").textContent = on ? S("connected") : S("disconnected");
      st.title = on ? S("connected") : S("disconnected") + " — " + S("startApp");
    });
  }

  function startKeyCapture(btn) {
    btn.classList.add("listening");
    btn.textContent = S("pressKey");
    const codes = [];
    for (let k = 8; k < 256; k++) codes.push({ keyCode: k });
    try { __adobe_cep__.registerKeyEventsInterest(JSON.stringify(codes)); } catch (e) { }
    const onKey = (e) => {
      e.preventDefault(); e.stopPropagation();
      if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return;
      document.removeEventListener("keydown", onKey, true);
      btn.classList.remove("listening");
      try { __adobe_cep__.registerKeyEventsInterest("[]"); } catch (er) { }
      if (e.key !== "Escape") {
        const h = cfg.hotkey;
        h.ctrl = e.ctrlKey; h.alt = e.altKey; h.shift = e.shiftKey;
        const k = e.keyCode;
        if (/^[a-z0-9]$/i.test(e.key) && ((k >= 48 && k <= 57) || (k >= 65 && k <= 90))) { h.key = e.key.toUpperCase(); delete h.keyLabel; }
        else if (k >= 112 && k <= 135) { h.key = "F" + (k - 111); delete h.keyLabel; }
        else if (k === 9) { h.key = "Tab"; delete h.keyLabel; }
        else if (k === 32) { h.key = "Space"; delete h.keyLabel; }
        else { h.key = "VK_" + k.toString(16).toUpperCase(); h.keyLabel = e.key.length === 1 ? e.key.toUpperCase() : e.key; }
        save();
      }
      renderSettings();
    };
    document.addEventListener("keydown", onKey, true);
  }

  function promptText(title, value) {
    return new Promise((resolve) => {
      sheet.mode = "prompt";
      sheet.prompt = { title, resolve };
      $("#sheet").hidden = false;
      $("#sheet-tabs").hidden = true;
      const input = $("#sheet-search");
      input.placeholder = title;
      input.value = value;
      renderSheet();
      setTimeout(() => { input.focus(); input.select(); }, 30);
    });
  }
  function finishPrompt(v) {
    const p = sheet.prompt;
    sheet.prompt = null;
    closeSheet();
    if (p) p.resolve(v);
  }

  /** Two-step confirmation on the button itself: first click arms, second click runs. */
  function armConfirm(btn, question, fn) {
    // keeps the original markup (icon buttons) and restores it after 3 s
    const restore = () => { delete btn.dataset.armed; btn.classList.remove("armed"); btn.innerHTML = btn.dataset.orig; };
    if (btn.dataset.armed) { restore(); fn(); return; }
    btn.dataset.orig = btn.innerHTML;
    btn.dataset.armed = "1";
    btn.classList.add("armed");
    btn.textContent = question;
    setTimeout(() => { if (btn.dataset.armed) restore(); }, 3000);
  }

  async function testRun(item) {
    const it = Object.assign({}, item);
    delete it.items;
    if (it.type === "command") it.cmd = Orbit.resolveCommand(catalog, it);
    if (it.type === "effectcraft") {
      const res = await ecCall(it.direct ? "engine.execute" : "ui.menu.invoke", it.direct ? { command: it.cmd, params: it.params || {} } : { id: it.cmd, params: it.params || {} });
      if (!res) toast(S("ecNotConnected"), true);
      else toast(res.ok ? S("ran") : String((res.error && (res.error.message || res.error)) || res.error), !res.ok);
      return;
    }
    if (it.type === "editkit") {
      toast("EDITKIT: " + L(it.label) + "…");
      const res = await Orbit.editkit.run(it.entry, {});
      toast(res.ok ? res.msg || S("ran") : res.msg, !res.ok);
      return;
    }
    try {
      const res = await Orbit.host("OrbitIt.run(" + JSON.stringify(it).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029") + ")");
      toast(res.ok ? S("ran") : res.msg, !res.ok);
    } catch (e) { toast(S("notConnected"), true); }
  }

  // ------------------------------------------------------------------------------------------
  // App › updates
  const U = Orbit.updates;
  let updBusy = false, updRelease = null;
  const fmtS = (k, v) => S(k).replace("%s", v).replace("%n", v);
  // the heart in the bar: the ways to support the project (links in shared/services.json → donate)
  function wireDonate() {
    const btn = $("#donate"), pop = $("#donate-pop");
    if (!btn || !pop) return;
    const links = (U && U.services().donate) || {};
    const place = () => { const b = btn.getBoundingClientRect(), w = pop.offsetWidth || 220; pop.style.left = Math.round(Math.max(6, Math.min(b.right - w, window.innerWidth - w - 6))) + "px"; pop.style.top = Math.round(b.bottom + 6) + "px"; };
    const close = () => { pop.hidden = true; btn.classList.remove("on"); };
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const open = pop.hidden;
      pop.hidden = !open; btn.classList.toggle("on", open);
      if (open) { place(); btn.classList.remove("beat"); void btn.offsetWidth; btn.classList.add("beat"); }
    });
    pop.addEventListener("click", (e) => {
      const a = e.target.closest("[data-donate]");
      if (!a) return;
      e.preventDefault();
      const url = links[a.dataset.donate];
      if (url && /^https:\/\//.test(url)) openUrl(url);
      close();
    });
    document.addEventListener("click", (e) => { if (!pop.hidden && !e.target.closest("#donate-pop")) close(); });
    window.addEventListener("resize", () => { if (!pop.hidden) place(); });
  }

  function openUrl(url) {
    try { if (window.cep && cep.util && cep.util.openURLInDefaultBrowser) { cep.util.openURLInDefaultBrowser(url); return; } } catch (e) { }
    try { cp.spawn("explorer.exe", [url], { detached: true }); } catch (e) { }
  }
  function updStatus(text, kind) {
    for (const id of ["#upd-status", "#updo-status"]) {
      const el = $(id);
      if (!el) continue;
      el.hidden = !text; el.textContent = text || "";
      el.className = "hint upd-status" + (kind ? " " + kind : "");
    }
  }
  let updFail = null;
  function updErr(e, phase) {
    const f = U.failure(e, phase);
    updFail = f;
    const k = "upde_" + f.key;
    return (STRINGS[k] ? S(k) : S("upde_unknown")) + " " + fmtS("updCode", f.code);
  }
  const NOTES_LANG = () => lang;

  // EDITKIT invitation (banner, App › EDITKIT and the EDITKIT tab when adding): one click downloads,
  // checks and installs it (Orbit.updates.installEditkit); its folders then join every preset's wheels
  // (the editkit-* steps of migrate) and only an After Effects restart is left to the user.
  let ekBusy = false, ekStep = "", ekDone = false, ekError = "";
  const ekInstalled = () => !!Orbit.editkit.installed();
  function ekOfferVisible() {
    return !!U && !ekInstalled() && !U.editkitOfferHidden() && !!panelBook && (panelBook.sessions || 0) >= 2;
  }
  async function ekInstall() {
    if (!U || ekBusy) return;
    ekBusy = true; ekError = ""; ekStep = "checking"; paintEk();
    try {
      const r = await U.installEditkit((k) => { ekStep = k; paintEk(); });
      ekDone = !r.already;
      ekApplySteps();
      toast(S(r.already ? "ekInstalledTitle" : "ekDoneTitle"));
    } catch (e) {
      ekError = S("ekFail") + " " + fmtS("updCode", U.failure(e, "install").code);
    }
    ekBusy = false; paintEk();
  }
  /** EDITKIT is there now: the skipped editkit-* steps run (readConfig migrates) and the editor shows them. */
  function ekApplySteps() {
    if (saveTimer) { setTimeout(ekApplySteps, 600); return; }
    try { cfg = Orbit.readConfig(); lastMtime = configMtime(); ensureShape(); renderAll(); } catch (e) { }
  }
  function paintEk() {
    const g = $("#ek-group");
    if (g) {
      const inst = ekInstalled() && !ekBusy;
      $("#ek-title").textContent = S(inst ? (ekDone ? "ekDoneTitle" : "ekInstalledTitle") : "ekOfferTitle");
      $("#ek-body").textContent = S(inst ? (ekDone ? "ekDoneBody" : "ekInstalledBody") : "ekOfferBody");
      const b = $("#ek-install");
      b.hidden = inst || !U;
      b.disabled = ekBusy;
      b.textContent = S("ekOfferGo");
      const st = $("#ek-status"), text = ekBusy ? S("ek_" + ekStep) : ekError;
      st.hidden = !text; st.textContent = text || "";
      st.className = "hint upd-status" + (ekError && !ekBusy ? " err" : "");
    }
    paintAlerts();
    if (tourAt >= 0 && tour[tourAt].editkit) paintTour();
    if (!$("#sheet").hidden && sheet.tab === "editkit") renderSheet();
  }
  /** What the EDITKIT tab of the add sheet shows while EDITKIT isn't installed. */
  function ekSheetCta() {
    const text = ekBusy ? S("ek_" + ekStep) : ekError || S("ekOfferBody");
    return `<div class="ek-cta"><b>${esc(S("ekOfferTitle"))}</b><small>${esc(text)}</small>`
      + `<button class="btn small primary" data-ek-install ${ekBusy || !U ? "disabled" : ""}>${esc(S("ekOfferGo"))}</button></div>`;
  }

  // the dot on App, the banner on top and the "just updated" message ---------------------------
  let bannerKind = "", bannerKey = "";
  function showBanner(kind, title, body, goLabel, key, warn) {
    bannerKind = kind; bannerKey = key || "";
    $("#banner").hidden = false;
    $("#banner").classList.toggle("warn", !!warn);
    $("#banner-title").textContent = title;
    $("#banner-body").textContent = body || "";
    $("#banner-body").hidden = !body;
    $("#banner-go").hidden = !goLabel;
    if (goLabel) $("#banner-go").textContent = goLabel;
  }
  function hideBanner() { bannerKind = ""; bannerKey = ""; $("#banner").hidden = true; }
  let justUpdated = null, justPatched = null;
  const bannerHidden = new Set();   // update banners closed in this session (the dot on App stays)
  // the update window: covers the whole panel while a version is waiting, until it is installed or
  // put off ("Later", only for this time the panel is open). A withdrawn version says why.
  let updLaterFor = "";
  let uninstalled = false;
  function paintUpdateWindow() {
    if (uninstalled) return;
    const ov = $("#upd-overlay");
    if (!ov || !U) return;
    const rel = updRelease || U.pending(), rv = U.revoked();
    const show = !!rel && (updBusy || updLaterFor !== rel.version);
    ov.hidden = !show;
    if (!show) return;
    $("#updo-title").textContent = rv ? S("updRevokedTitle") : S("updNew") + " " + rel.version + (rel.channel === "beta" ? " (" + S("updBetaTag") + ")" : "");
    $("#updo-sub").textContent = fmtS("updFromTo", Orbit.version, rel.version);
    $("#updo-why").hidden = !rv;
    if (rv) $("#updo-why").textContent = U.notesFor(rv.reason, NOTES_LANG()) || fmtS("updRevokedWhy", Orbit.version);
    $("#updo-notes").textContent = U.notesFor(rel.notes, NOTES_LANG());
    $("#updo-install").disabled = updBusy;
    $("#updo-later").disabled = updBusy;
  }
  function paintAlerts() {
    if (!U) return;
    paintUpdateWindow();
    const rel = U.pending();
    const alerts = true;
    const appBtn = document.querySelector('.rail [data-tab="app"]');
    if (appBtn) appBtn.classList.toggle("has-update", !!rel && alerts);
    if (justUpdated) {
      const j = justUpdated, notes = U.notesFor(j.notes, NOTES_LANG());
      showBanner("just", fmtS(j.restored ? "updJustRestored" : j.needsRestart ? "updJustRestart" : "updJust", j.version),
        notes ? S("updJustNotes") + ": " + notes : "", "", "", j.needsRestart);
      return;
    }
    if (justPatched) {
      const notes = U.notesFor(justPatched.notes, NOTES_LANG());
      showBanner("patched", S(justPatched.removed ? "patchRemovedTitle" : "patchTitle"), notes, "", "");
      return;
    }
    if (rel && alerts && !bannerHidden.has(rel.version) && updLaterFor === rel.version) {
      showBanner("update", fmtS("updBanner", rel.version), U.notesFor(rel.notes, NOTES_LANG()), S("updBannerGo"), rel.version);
      return;
    }
    const n = U.currentNews();
    if (n) {
      showBanner("news", U.notesFor(n.title, NOTES_LANG()), n.body ? U.notesFor(n.body, NOTES_LANG()) : "", n.action ? U.notesFor(n.action.label, NOTES_LANG()) : "", n.key);
      return;
    }
    // error reports and the anonymous count are on by default: say so once (from the second session,
    // after the welcome tour), with a way to turn them off
    if (!U.readState().privacyNotice && panelBook && (panelBook.sessions || 0) >= 2 && tourAt < 0 && (panelBook.tour || wheelOpens() >= 30)) {
      showBanner("privacy", S("privNoticeTitle"), S("privNoticeBody"), S("privNoticeGo"), "");
      return;
    }
    if (ekDone || (bannerKind === "editkit" && (ekBusy || ekError)) || ekOfferVisible()) {
      if (ekDone) showBanner("editkit", S("ekDoneTitle"), S("ekDoneBody"), "", "", true);
      else showBanner("editkit", S("ekOfferTitle"), ekBusy ? S("ek_" + ekStep) : ekError || S("ekOfferBody"), ekBusy ? "" : S("ekOfferGo"), "", !!ekError);
      return;
    }
    hideBanner();
  }
  function bannerGo() {
    if (bannerKind === "update") { showPage("app"); try { $("#upd").scrollIntoView({ block: "start" }); } catch (e) { } }
    else if (bannerKind === "news") { const n = U.currentNews(); if (n && n.action) openUrl(n.action.url); }
    else if (bannerKind === "editkit") ekInstall();
    else if (bannerKind === "privacy") { U.writeState({ privacyNotice: Date.now() }); hideBanner(); showPage("app"); try { $("#fb").scrollIntoView({ block: "start" }); } catch (e) { } paintAlerts(); }
  }
  function bannerClose() {
    if (bannerKind === "just") justUpdated = null;
    else if (bannerKind === "patched") justPatched = null;
    else if (bannerKind === "update") bannerHidden.add(bannerKey);
    else if (bannerKind === "news" && bannerKey) U.dismissNews(bannerKey);
    else if (bannerKind === "editkit") { if (ekDone) ekDone = false; else if (!ekBusy) { ekError = ""; U.closeEditkitOffer(); } }
    else if (bannerKind === "privacy") U.writeState({ privacyNotice: Date.now() });
    hideBanner();
    paintAlerts();
  }

  function renderUpdates() {
    if (!U) { $("#upd").hidden = true; return; }
    const st = U.readState();
    $("#upd-version").textContent = "OrbitIt " + Orbit.version;
    $("#upd-last").textContent = st.lastCheck ? fmtS("updLast", new Date(st.lastCheck).toLocaleString(lang)) : S("updNever");
    $("#upd-beta").checked = U.betaEnabled();
    $("#rep-on").checked = U.reportConsent();
    $("#usage-on").checked = U.usageConsent();
    { const p = U.usagePayload(info ? info.version : "", lang); $("#usage-what").textContent = fmtS("usageWhat", [p.version, "AE " + (p.ae || "?"), p.os, p.language].join(" · ")); }
    const pa = U.activePatch();
    $("#patch-row").hidden = !pa;
    if (pa) $("#patch-info").textContent = (pa.id || "#" + pa.seq) + (U.notesFor(pa.notes, NOTES_LANG()) ? " · " + U.notesFor(pa.notes, NOTES_LANG()) : "");
    const rel = updRelease || U.pending();
    updRelease = rel;
    $("#upd-box").hidden = !rel;
    if (rel) {
      $("#upd-new").textContent = fmtS("updAvailable", rel.version);
      $("#upd-notes").textContent = U.notesFor(rel.notes, NOTES_LANG());
      $("#upd-page").hidden = !rel.page;
    }
    const bv = U.backupVersion();
    $("#upd-restore-row").hidden = !bv;
    if (bv) $("#upd-restore-hint").textContent = fmtS("updRestoreHint", "OrbitIt " + bv);
    $("#upd-check").disabled = $("#upd-install").disabled = $("#upd-restore").disabled = updBusy;
    $("#upd-manual").hidden = !updFail || !/DOWNLOAD|PERMISSION|LOCKED|SWAP|PACKAGE|CHECKSUM|TIMEOUT|UNKNOWN/.test(updFail.code);
    paintAlerts();
  }
  async function updCheck(manual) {
    if (updBusy) return;
    updBusy = true; updFail = null; renderUpdates(); if (manual) updStatus(S("updChecking"));
    try {
      const r = await U.check(manual);
      updRelease = r.available ? r.release : null;
      updStatus(r.available || !manual ? "" : S("updUpToDate"), r.available ? "" : "ok");
    } catch (e) { const t = updErr(e, "check"); if (manual) updStatus(t, "err"); else { updStatus(""); updFail = null; } }
    updBusy = false; renderUpdates();
  }
  /** Install or restore, then reload OrbitIt (bridge, editor, host.jsx) instead of restarting AE. */
  async function updRun(fn, doneText) {
    updBusy = true; updFail = null; renderUpdates();
    try {
      const r = await fn((k) => updStatus(S("upd_" + k)));
      updRelease = null;
      updStatus(doneText(r), "ok");
      await U.reloadAll("update");
      setTimeout(() => { try { location.reload(); } catch (e) { } }, 700);
      return;
    } catch (e) { updStatus(updErr(e, "install"), "err"); }
    updBusy = false; renderUpdates();
  }
  function wireUpdates() {
    if (!U) return;
    justUpdated = U.takeJustUpdated();
    justPatched = U.takeJustPatched();
    $("#upd-check").addEventListener("click", () => updCheck(true));
    $("#upd-beta").addEventListener("change", (e) => { U.setBeta(e.target.checked); updCheck(true); });
    $("#rep-on").addEventListener("change", (e) => { U.setReportConsent(e.target.checked); paintAlerts(); });
    $("#usage-on").addEventListener("change", (e) => { U.setUsageConsent(e.target.checked); paintAlerts(); });
    $("#legal-privacy").addEventListener("click", () => openUrl((U.services().legal || {}).privacy));
    $("#legal-license").addEventListener("click", () => openUrl((U.services().legal || {}).license));
    U.watchErrors("panel");
    $("#patch-remove").addEventListener("click", (e) => {
      armConfirm(e.currentTarget, S("patchRemoveConfirm"), async () => {
        const exe = U.removePatch();
        if (exe) await U.stopApp();
        await U.reloadAll("patch");
        setTimeout(() => { try { location.reload(); } catch (x) { } }, 500);
      });
    });
    $("#updo-later").addEventListener("click", () => { const rel = updRelease || U.pending(); if (rel) updLaterFor = rel.version; updStatus(""); paintAlerts(); });
    $("#updo-install").addEventListener("click", () => {
      const rel = updRelease || U.pending();
      if (!rel || updBusy) return;
      updRun((step) => U.install(rel, step), (r) => fmtS("updDone", r.version));
    });
    $("#upd-page").addEventListener("click", () => { if (updRelease && updRelease.page) openUrl(updRelease.page); });
    $("#upd-manual").addEventListener("click", () => openUrl((updRelease && updRelease.page) || U.releasesPage()));
    $("#banner-go").addEventListener("click", bannerGo);
    $("#banner-x").addEventListener("click", bannerClose);
    $("#upd-install").addEventListener("click", (e) => {
      if (!updRelease || updBusy) return;
      const rel = updRelease;
      armConfirm(e.currentTarget, S("updConfirm"), () => updRun((step) => U.install(rel, step), (r) => fmtS("updDone", r.version)));
    });
    $("#upd-restore").addEventListener("click", (e) => {
      if (updBusy) return;
      armConfirm(e.currentTarget, S("updConfirmRestore"), () => updRun((step) => U.restore(step), () => S("updRestored")));
    });
    // another OrbitIt panel installed an update: reload with it
    U.onReload(() => { if (!updBusy) setTimeout(() => { try { location.reload(); } catch (e) { } }, 500); });
    renderUpdates();
    if (U.due()) updCheck(false);
    else if (!U.readState().newsAt || Date.now() - U.readState().newsAt > 24 * 3600 * 1000) U.fetchNews().then(paintAlerts, () => { });
  }

  // ------------------------------------------------------------------------------------------
  // App › suggestions
  let fbBusy = false;
  function fbLimits() { const f = (U && U.services().feedback) || {}; return { min: Number(f.minChars) || 10, max: Number(f.maxChars) || 1200 }; }
  function fbStatus(text, kind) {
    const el = $("#fb-status");
    el.dataset.why = "";
    el.hidden = !text; el.textContent = text || "";
    el.className = "hint fb-status" + (kind ? " " + kind : "");
  }
  const fmtN = (k, ...v) => v.reduce((s, x, i) => s.split("{" + i + "}").join(String(x)), S(k));
  // every limit of the form is visible: the counter says what is missing, the send button looks off
  // (but still answers, explaining why), and text cut by a maximum says so
  function fbSync() {
    const { min, max } = fbLimits(), n = $("#fb-message").value.trim().length, short = n < min;
    const count = $("#fb-count");
    count.textContent = short ? fmtN("fbNeed", n, min) : fmtN("fbCount", n, max);
    count.classList.toggle("warn", short || n >= max);
    $("#fb-diag-row").hidden = $("#fb-type").value !== "bug";
    const send = $("#fb-send");
    send.disabled = fbBusy;
    send.classList.toggle("off", short);
    send.title = short ? fmtS("fbe_tooShort", min) : "";
    send.textContent = S(fbBusy ? "fbSending" : "fbSend");
    const st = $("#fb-status");
    if (!fbBusy && st.dataset.why === "short" && !short) fbStatus("");
    if (!fbBusy && n >= max) { fbStatus(fmtN("fbe_tooLong", max), "err"); st.dataset.why = "long"; }
    else if (st.dataset.why === "long") fbStatus("");
    else if ($("#fb-contact").value.length >= FB_CONTACT_MAX) { fbStatus(fmtN("fbe_contactLong", FB_CONTACT_MAX), "err"); st.dataset.why = "contact"; }
    else if (st.dataset.why === "contact") fbStatus("");
  }
  const FB_CONTACT_MAX = 120;
  function wireFeedback() {
    if (!U) { $("#fb").hidden = true; return; }
    const { min, max } = fbLimits(), links = U.services().community || {};
    $("#fb-message").maxLength = max;
    $("#fb-message").placeholder = fmtS("fbPlaceholder", min);
    $("#fb-contact").placeholder = S("fbContact");
    $("#fb-discord").hidden = !links.discord; $("#fb-telegram").hidden = !links.telegram;
    $("#fb-discord").addEventListener("click", () => openUrl(links.discord));
    $("#fb-telegram").addEventListener("click", () => openUrl(links.telegram));
    $("#fb-contact").maxLength = FB_CONTACT_MAX;
    ["input", "change"].forEach((ev) => ["#fb-message", "#fb-type", "#fb-contact"].forEach((id) => $(id).addEventListener(ev, fbSync)));
    // the recent log goes with bug reports unless the user unticks it once (remembered)
    $("#fb-diag").checked = !(cfg.ui && cfg.ui.fbDiag === false);
    $("#fb-diag").addEventListener("change", (e) => { cfg.ui = Object.assign({}, cfg.ui, { fbDiag: e.target.checked }); save(); });
    $("#fb-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (fbBusy) return;
      const message = $("#fb-message").value.trim();
      if (message.length < min) { fbStatus(fmtS("fbe_tooShort", min), "err"); $("#fb-status").dataset.why = "short"; $("#fb-message").focus(); return; }
      fbBusy = true; fbSync(); fbStatus("");
      const type = $("#fb-type").value;
      const res = await U.sendFeedback({
        type, message, contact: $("#fb-contact").value.trim(), website: $("#fb-website").value,
        host: info ? "After Effects " + info.version : "After Effects", language: lang,
        diagnostics: type === "bug" && $("#fb-diag").checked ? U.diagnostics(30) : undefined,
      });
      fbBusy = false;
      if (res.ok) { $("#fb-message").value = ""; fbStatus(S("fbOk") + (res.id ? " (" + res.id + ")" : ""), "ok"); }
      else fbStatus(S("fbe_" + res.code), "err");
      fbSync();
    });
    fbSync();
  }

  // ------------------------------------------------------------------------------------------
  // Bitácora y secretos (App › Bitácora), como en EDITKIT: siempre a la vista, cada secreto que
  // falta dice "Por encontrar" con una pista al pasar el cursor. Son de adorno: breves, se deshacen
  // solos y nunca tocan el proyecto de After Effects. Los de la rueda (w*) los anota OrbitIt.exe en
  // bitacora.json; los del panel (p*) se guardan en bitacora-panel.json.
  // Los nombres y las pistas viajan sellados (JSON → XOR → base64) para que buscar texto en el
  // plugin instalado no dé la lista con las soluciones. No es una protección, solo quita el atajo.
  const EGG_ORDER = ["p1", "p4", "p5", "p10", "p2", "p6", "p7", "p9", "p8", "p3", "p11",
                     "w1", "w2", "w11", "w3", "w10", "w8", "w7", "w12", "w9", "w6", "w4", "w5"];
  const EGG_KEY = "orbitit-1.0";
  const EGG_SEALED = {"es":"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","en":"SkUgTEZbBBwUHAJKQSNMQStRHwN8VRwGDgwHGlEfAWJfCB1HW0ZMRm4UHAI7GgdMRlkETF9LXEgBR1tEBRtKXgsCXxsRTEZZAERSRVwGAQpHUVtGCARqFV0xR1tGGUAIAxwVXDNHXDZMRh9iS0YKHEdbRD0VXUILAl1XUCpRW0ZmVEtASkBSCABMRh1FRlVKQFIfERsHRF5AFV1CDBwZCxFfHwsCXVdXLVFbNwgDHEBaV1BbUVo1CARsFV1AIRsRDR1ZQgsCXVdQKlFbRnlZSxVdQgEbEQ0dWUILAl8aCw0RTEYdQkFdCgYKABoOWggDHmQHAAcMUVtEWVBeQ0FXUFtRXDAIA20VXUASW1FbRggCbxVaMEdbRj0cSBQcACwdBgxRW0YIA20VXUAjTEZZF0FQXUMGEUdbRB8dSVRBFV1CBQgZDFEfAU1fCxdHWzdMRh1GR0QHV1BZAAERCAMeQA4cBwVRW0REXwsCXxQQBhodWggDHBVaNkdbN0xGH0EdFV1AR1o1TEFvFBwCIRsFAQBMRh1+WVxKQFBMRipRHwN5Xx0ZR1tEHhxEXUsVXUIHHxEbDUJfSxVdQhEFEQwEXh8LAl1XVy1RWzcIAxxHXldQW1FaNQgEbBVdQDYBFQcfXhQcAkpAIUxGWyBFUEBbSkBSHRwMUR8BWVgKFw5MRipRHwFXXxoAR1tEHhVUHwsCXVdXLVFbNwgDHEddV1BbUVo1CARsFV1AJBwYBVEfAXpFHRxHW0ZMRm4UHAI8FwMbFwFRHwFIXx1XUFkdHQcIAx5eDh8HTEZZG0MUHAAbGgdMRlkDRVRLXEFXUFtRXDAIA20VXUAVWlFbRggCbxVaMEdbRj0cX1RLFV1CLRsWAABeFBwCSkAhTEZbM0IUHAAdHRcHEExGHVBAVEpAUhsbHBpJFBwAGBsWARscAAgDHlQKEQsNHQcTAxQcAkpHJkxGKlEfA1kESkBQTEcoURhzCwJdMQcHAAwaQ1hPXEpAUExGKlEfA2FAChxHW0QdHEgUHAAYGgcMGExGHVxPXhZXUCpRW0RAUEBJSkBSHR0EEV4fCwJdV1ctUVs3CAMcQF5CR1tGTEdsFBtySkBQIwEEBFQUHAAhEw8MUVtGCANtFV1ANgERTEYdQU9eCh5FGlFbRENQQ1VKQFIbERoEQl9KQ0pAUh0bBloIAx5kBwAHDFFbRFlQXkNBV1BbUVwwCANtFV1AEl9RW0YIAm8VWjBHW0Y7FURfTF8YV1BbUVs3CAMccwcTDA4RTEYdRUZVSkBSCBcKEUNFCwJfEQ0FGxwGCAMeXQ4cG0xGWQBEXEtDSkBSABpMRh1QCwJfAA0eWkxGHxQbdEpAIUxGWwQaFBwCSkEjTEErUR8DfUQWHgdMRlkgSEJaVR1XUFtRWzcIAxxkHQtHW0QMAkhDVxVdQhUBEQwYCAMeQxsLDgxaTEYfFBt0SkAhTEZbBBQUHAJKQSNMQStRHwN+XwMLBQUbHVEfAwsCLFdQWzcBFUNWSxVdQhYBEUxGHUFPXgoeRRpRW0RBUEBXGhMFDFFbREwUHAAJFxVMRlkARFxLQ0FXUFtRXDAIA20VXUASUVFbRggCbxVaMEdbRiobQV1LUxsdEExGW1EfcgsCXToDHxFMRh1XR0YKV1BZBBsRXlRaQ0FXUFtRXDAIA20VXUASWEVMRh8UHXFKRyBMRls1CAMefQAcFgFRW0REXwsCXz0QCx0dUR8DCwIsV1BbPwwRXRQcABoBCwcTTEYdflxSBgYrHVFbREteXBVdQgNMRlkZQl9aWEFXUFtRXDAIA20VXUAVWEVMRh8UHXFKRyBMRlszX1RLRAYcBUxGW1EfcgsCXSEDEFFbREVUQlwAV1BZAAZRHwFaWApXUFkDARFIXQAVXUBHXDBMRm4UHAIYQ1JMRltRHnALBS1XUFs1DhVEXwsCXVdQKlFbRnlZSxVdQlJMRlkfSEgLAl8ABxkRCABeHwsCXycRDFFbRERFCwJfHQQdEQdaCAMcFVo2R1s3TEYfRhYVXUBHWjVMQW8UHAI6HAYMFwAQSFULAl1XUCpRW0ZiQUteSkBSCBoNUR8BTVwAAQdMRlkARVQLAl8FCgwRBVEfAV1VGRcQCBhMRh1FR10KAUdbRAAaCAMeUUpAUhsbHlEfAVlZGxoNHABMRh1BR1MEGwwOUVtETF9XRAcbDA5aTEYfFBt0SkAhTEZbAxoUHAJKQSNMQStRHwNrUR0eG0xGWTZEQ0oVXUBHWzdMRh9+XlUBV1BZAAERCAMeRwcXBwVRW0RMRQsCXxYDHhpHUR8DCwUrV1AqUVtGWgAcFV1AR1o1TEFvFBwCKQALDRUQUR8BYFkIGhZMRltRH3ILAl0lDRsfTEYdXkAVXUIDTEZZMl9YSlEWV1BZGgATRUUAFV1AR1wwTEZuFBwCGEtHW0ZMR2wUG3JKQFAsDBkYQkNLQkpAUExGKlEfA31VDgABAVFbREwUHAADHRZMRlkSX15DFV1CFgERTEYdRkZVCh5MTEZbURh1CwIsV1BbA19RHwMLAy5XVytRW0Z+RVxVDhlHW0ZMRm4UHAI6AQdMRlkARVQLAl8FCgwRBVEfAU8VXUIVARsFEQgDHkcKFwlMRipRHwFKURZXUFkVDwBIQwsCXxYDEFpMRh8UG3RKQCFMRlsDGBQcAkpBI0xBK1EfA2JVCBcMDVFbRggDbRVdQC0ZEQdRHwFaWApXUFkDARFIXQsCXxNHW0QdHEJEXVEBFkdbRB0dQFRdHkpAUExBLVEadQ==","fr":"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","de":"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","it":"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","pt-BR":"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","ja":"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","ko":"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","zh-CN":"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"};
  const eggOpened = {};
  function eggTable(l) {
    if (eggOpened[l]) return eggOpened[l];
    let out = {};
    try {
      const raw = atob(EGG_SEALED[l] || EGG_SEALED.en);
      let s = "";
      for (let i = 0; i < raw.length; i++) s += String.fromCharCode(raw.charCodeAt(i) ^ EGG_KEY.charCodeAt(i % EGG_KEY.length));
      out = JSON.parse(decodeURIComponent(s)) || {};
    } catch (e) { out = {}; }
    return (eggOpened[l] = out);
  }
  const eggText = (id, which) => ((eggTable(lang)[id] || eggTable("en")[id] || [])[which] || "");
  const bookPath = () => path.join(Orbit.dataDir, "bitacora.json");
  const panelBookPath = () => path.join(Orbit.dataDir, "bitacora-panel.json");
  const today = () => { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
  function readBook(p) { try { return JSON.parse(fs.readFileSync(p, "utf8")) || {}; } catch (e) { return {}; } }
  let panelBook = null, eggWipeArmed = 0;
  function loadPanelBook() {
    panelBook = readBook(panelBookPath());
    panelBook.first = panelBook.first || today();
    panelBook.sessions = (panelBook.sessions || 0) + 1;     // one per panel load
    panelBook.eggs = panelBook.eggs || {};
    writePanelBook();
  }
  function writePanelBook() {
    try { fs.mkdirSync(Orbit.dataDir, { recursive: true }); fs.writeFileSync(panelBookPath(), JSON.stringify(panelBook, null, 2)); } catch (e) { }
  }
  /** Marks a panel secret found (once) and refreshes the logbook. */
  function eggFound(id) {
    if (!panelBook || panelBook.eggs[id]) return;
    panelBook.eggs[id] = today();
    writePanelBook();
    renderEggLog();
  }
  const daysBetween = (a, b) => Math.max(0, Math.round((new Date(b) - new Date(a)) / 86400000));
  function renderEggLog() {
    const box = $("#egg-log");
    if (!box || !panelBook) return;
    const wheel = readBook(bookPath()), found = Object.assign({}, wheel.eggs || {}, panelBook.eggs);
    const first = [panelBook.first, wheel.first].filter(Boolean).sort()[0] || today();
    if (daysBetween(first, today()) >= 29 && !panelBook.eggs.p11) { panelBook.eggs.p11 = today(); writePanelBook(); found.p11 = panelBook.eggs.p11; }
    const n = EGG_ORDER.filter((id) => found[id]).length;
    // the golden secret: every other one found. Marked here (or by the wheel) and celebrated once.
    if (n === EGG_ORDER.length && !found.g1) { panelBook.eggs.g1 = today(); found.g1 = panelBook.eggs.g1; writePanelBook(); }
    if (found.g1 && !panelBook.goldenSeen) { panelBook.goldenSeen = today(); writePanelBook(); setTimeout(celebrateGolden, 300); }
    const golden = found.g1
      ? `<div class="egg-golden on"><b>★ ${esc(S("logGolden"))}</b><small>${esc(S("logGoldenGot"))} · ${esc(found.g1)}</small></div>`
      : `<div class="egg-golden"><b>★ ${esc(S("logGolden"))}</b><small>${esc(S("logGoldenHint"))} (${n}/${EGG_ORDER.length})</small></div>`;
    const row = (k, v) => `<div class="egg-row"><span>${esc(S(k))}</span><b>${esc(String(v))}</b></div>`;
    box.innerHTML =
      row("logDays", daysBetween(first, today()) + 1) +
      row("logOpens", wheel.opens || 0) +
      row("logRuns", wheel.runs || 0) +
      row("logSearches", wheel.searches || 0) +
      row("logSessions", panelBook.sessions || 0) +
      `<div class="egg-sub">${esc(S("logSecrets"))} · ${n}/${EGG_ORDER.length} ${esc(S("logFound"))}</div>
      <div class="egg-bar"><i style="width:${Math.round(100 * n / EGG_ORDER.length)}%"></i></div>${golden}
      <div class="egg-list">${EGG_ORDER.map((id) => found[id]
        ? `<span class="egg-found" title="${esc(eggText(id, 1))}">${esc(eggText(id, 0))}</span>`
        : `<span class="egg-locked" title="${esc(S("logHintTip") + ": " + eggText(id, 1))}">${esc(S("logUnknown"))}</span>`).join("")}</div>
      <div class="egg-foot"><small>${esc(S("logNoRush"))}</small><button class="btn small ghost${eggWipeArmed > Date.now() ? " danger" : ""}" id="egg-wipe">${esc(S(eggWipeArmed > Date.now() ? "confirmDelPreset" : "logWipe"))}</button></div>`;
  }
  /** The golden secret, announced: a gold toast, the logo and the logbook light up in gold. */
  function celebrateGolden() {
    toast("★ " + S("logGoldenGot"));
    eggPlay($(".brand .logo"), "egg-gold", 3200);
    eggPlay($("#ring"), "egg-gold", 3200);
    const g = $("#bitacora");
    if (g) eggPlay(g, "egg-gold", 3200);
  }
  /** A short CSS animation on an element; the class goes away by itself. */
  function eggPlay(el, cls, ms) {
    if (!el) return;
    el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls);
    setTimeout(() => el.classList.remove(cls), ms);
  }
  /** Counts quick clicks on an element; fn runs on the n-th within the window. Never blocks the click. */
  function tapCounter(el, n, within, fn) {
    if (!el) return;
    let taps = [];
    el.addEventListener("click", () => {
      const t = Date.now();
      taps = taps.filter((x) => t - x < within).concat(t);
      if (taps.length >= n) { taps = []; fn(); }
    });
  }
  // The wheel writes bitacora.json while the panel is open: redraw the logbook when it changes
  // (an mtime check on the config watcher's 1 s tick — no extra timer, no reading the file otherwise).
  let bookMtime = -1;
  function watchBook() {
    let m = 0;
    try { m = fs.statSync(bookPath()).mtimeMs; } catch (e) { m = 0; }
    if (m === bookMtime) return;
    bookMtime = m;
    if (!$("#tab-app") || !$("#tab-app").hidden) renderEggLog();
  }
  /** Counts events of one kind inside a time window; true on the n-th. */
  const eggBursts = {};
  function burst(kind, n, within) {
    const t = Date.now();
    eggBursts[kind] = (eggBursts[kind] || []).filter((x) => t - x < within).concat(t);
    if (eggBursts[kind].length >= n) { eggBursts[kind] = []; return true; }
    return false;
  }
  function setupEggs() {
    loadPanelBook();
    // p10: tres toques sobre el nombre «OrbitIt» de la cabecera: las letras saltan
    const brandName = $(".brand > span:last-child");
    tapCounter(brandName, 3, 1200, () => { eggPlay(brandName, "egg-wave", 1400); eggFound("p10"); });
    // p6: cinco colores de acento en diez segundos: barrido de color
    document.addEventListener("click", (e) => {
      if (e.target.closest("[data-accent]") && burst("accent", 5, 10000)) { eggPlay($("#ring"), "egg-sweep", 2600); eggFound("p6"); }
      // p7: probar todos los estilos de la rueda (alguna vez, no hace falta seguido)
      const th = e.target.closest("[data-theme-pick]");
      if (th) {
        panelBook.themes = Object.assign({}, panelBook.themes, { [th.dataset.themePick]: 1 });
        writePanelBook();
        if (THEME_IDS.every((id) => panelBook.themes[id])) { eggPlay($("#ring"), "egg-glow", 2400); eggFound("p7"); }
      }
    }, true);
    // p9: cambiar el idioma del panel tres veces (en total)
    ["#ui-lang", "#top-lang"].forEach((id) => { const el = $(id); if (el) el.addEventListener("change", () => {
      panelBook.langs = (panelBook.langs || 0) + 1; writePanelBook();
      if (panelBook.langs >= 3) eggFound("p9");
    }); });
    // p1: cinco toques rápidos sobre el logo
    tapCounter($(".brand .logo"), 5, 1600, () => { eggPlay($(".brand .logo svg"), "egg-spin", 1200); eggFound("p1"); });
    // p4: siete toques sobre la versión (App › Actualizaciones): lleva a la bitácora y la ilumina
    tapCounter($("#upd-version"), 7, 3000, () => {
      eggFound("p4");
      const g = $("#bitacora");
      if (g) { g.scrollIntoView({ behavior: "smooth", block: "center" }); eggPlay(g, "egg-flash", 1400); }
    });
    // p5: tres toques sobre los créditos
    tapCounter($("#about"), 3, 1200, () => { eggPlay($("#about"), "egg-wave", 1400); eggPlay($(".brand .logo svg"), "egg-spin", 1200); eggFound("p5"); });
    // p2: ↑ ↑ ↓ ↓ ← → ← → B A con el panel delante: un barrido de color por la rueda de vista previa
    const seq = ["ArrowUp", "ArrowUp", "ArrowDown", "ArrowDown", "ArrowLeft", "ArrowRight", "ArrowLeft", "ArrowRight", "b", "a"];
    let at = 0;
    document.addEventListener("keydown", (e) => {
      const k = e.key && e.key.length === 1 ? e.key.toLowerCase() : e.key;
      at = k === seq[at] ? at + 1 : (k === seq[0] ? 1 : 0);
      if (at === seq.length) { at = 0; eggPlay($("#ring"), "egg-sweep", 2600); eggPlay($(".brand .logo"), "egg-sweep", 2600); eggFound("p2"); }
    });
    // p3: abrir el panel de madrugada (00:00–04:59)
    if (new Date().getHours() < 5) setTimeout(() => { eggPlay($(".brand .logo"), "egg-glow", 2400); eggFound("p3"); }, 1200);
    // borrar: las dos bitácoras (OrbitIt.exe empieza de cero al ver que su archivo ya no está)
    document.addEventListener("click", (e) => {
      const b = e.target.closest("#egg-wipe");
      if (!b) return;
      // two clicks; the state lives here because the page redraws the logbook often
      if (!(eggWipeArmed > Date.now())) {
        eggWipeArmed = Date.now() + 3000; renderEggLog();
        setTimeout(() => { if (eggWipeArmed && eggWipeArmed <= Date.now()) { eggWipeArmed = 0; renderEggLog(); } }, 3050);
        return;
      }
      eggWipeArmed = 0;
      try { fs.unlinkSync(bookPath()); } catch (er) { }
      panelBook = { first: today(), sessions: 1, eggs: {} };
      writePanelBook(); renderEggLog(); toast(S("logWiped"));
    });
    renderEggLog();
  }

  // ------------------------------------------------------------------------------------------
  // Welcome tour: the first time (for people who have barely used the wheel) and from App › Tutorial.
  // A spotlight over one part of the panel and a card with the step; step "try" waits until the
  // wheel is really opened (OrbitIt.exe counts opens in bitacora.json).
  const TOUR = [
    { id: "welcome" },
    { id: "try", wait: true },
    { id: "contexts", page: "menus", el: "#contexts" },
    { id: "ring", page: "menus", el: "#ring" },
    { id: "add", page: "menus", el: "#add" },
    { id: "search", el: '.rail [data-tab="search"]' },
    { id: "keys", el: '.rail [data-tab="usage"]' },
    { id: "presets", el: '.rail [data-tab="presets"]' },
    { id: "app", el: '.rail [data-tab="app"]' },
    { id: "editkit", editkit: true },     // only while EDITKIT isn't installed (see startTour)
    { id: "done" },
  ];
  let tour = TOUR;
  let tourAt = -1, tourOpens = 0, tourOpened = false, tourTimer = 0, tourPage = "";
  const wheelOpens = () => readBook(bookPath()).opens || 0;
  function startTour() {
    if (!$("#tour")) return;
    try { tourPage = localStorage.getItem("orbitit.page") || "menus"; } catch (e) { tourPage = "menus"; }
    if (!$("#sheet").hidden) closeSheet();
    tour = TOUR.filter((st) => !st.editkit || (!!U && !ekInstalled()));
    tourAt = 0; $("#tour").hidden = false; paintTour();
  }
  function endTour(how) {
    if (tourAt < 0) return;
    tourAt = -1; clearInterval(tourTimer); tourTimer = 0;
    $("#tour").hidden = true;
    if (panelBook) { panelBook.tour = how; writePanelBook(); }
    showPage(tourPage || "menus");
    if (how === "done") toast(fmtS("tourDoneToast", hotkeyLabel(cfg.hotkey)));
  }
  function tourGo(d) {
    const n = tourAt + d;
    if (n < 0) return;
    if (n >= tour.length) return endTour("done");
    tourAt = n; paintTour();
  }
  function paintTour() {
    const st = tour[tourAt], key = hotkeyLabel(cfg.hotkey);
    clearInterval(tourTimer); tourTimer = 0;
    if (st.page || st.el && st.el.indexOf(".rail") === 0) showPage(st.page || "menus");
    $("#tour-title").textContent = S(st.editkit ? (ekDone ? "ekDoneTitle" : "ekOfferTitle") : "tour_" + st.id + "_t");
    $("#tour-body").textContent = st.editkit ? S(ekDone ? "ekDoneBody" : "ekOfferBody") : fmtS("tour_" + st.id + "_b", key);
    $("#tour-dots").innerHTML = tour.map((x, i) => `<i class="${i === tourAt ? "on" : i < tourAt ? "past" : ""}"></i>`).join("");
    $("#tour-back").hidden = tourAt === 0;
    $("#tour-next").textContent = S(tourAt === 0 ? "tourGo" : tourAt === tour.length - 1 ? "tourEnd" : "tourNext");
    $("#tour-skip").hidden = tourAt === tour.length - 1 || !!st.editkit;
    const wait = $("#tour-wait"), act = $("#tour-act");
    wait.hidden = act.hidden = true;
    act.disabled = false; act.textContent = S(st.editkit ? "ekOfferGo" : "appStart");
    if (st.editkit && !ekDone) {
      // optional: "Next" goes on without it, and an install already running carries on
      act.hidden = false; act.disabled = ekBusy;
      const text = ekBusy ? S("ek_" + ekStep) : ekError;
      wait.hidden = !text; wait.textContent = text || "";
      wait.className = "tour-wait" + (ekError && !ekBusy ? " off" : "");
    }
    if (st.wait) {
      tourOpens = wheelOpens(); tourOpened = false;
      const tick = () => {
        const off = $("#status").classList.contains("off");
        if (!tourOpened && wheelOpens() > tourOpens) tourOpened = true;
        wait.hidden = false;
        wait.className = "tour-wait" + (tourOpened ? " ok" : off ? " off" : "");
        wait.textContent = tourOpened ? S("tourTryOk") : off ? S("tourTryOff") : S("tourTryWait");
        act.hidden = tourOpened || !off;
        $("#tour-next").textContent = S(tourOpened ? "tourNext" : "tourLater");
      };
      tick(); tourTimer = setInterval(tick, 700);
    }
    placeTour(st);
  }
  function placeTour(st) {
    const spot = $("#tour-spot"), card = $("#tour-card"), el = st.el && $(st.el);
    const W = window.innerWidth, H = window.innerHeight;
    if (!el || !el.getClientRects().length) {
      spot.hidden = true; card.classList.add("center"); $("#tour").classList.add("dim");
      card.style.left = card.style.top = ""; return;
    }
    // short panels: bring the part into view first, and light only what is on screen
    try { el.scrollIntoView({ block: "nearest", inline: "nearest" }); } catch (e) { }
    const b = el.getBoundingClientRect(), pad = 6;
    const r = { left: Math.max(b.left, 0), top: Math.max(b.top, 0), right: Math.min(b.right, W), bottom: Math.min(b.bottom, H) };
    r.width = r.right - r.left; r.height = r.bottom - r.top;
    if (r.width < 8 || r.height < 8) { spot.hidden = true; card.classList.add("center"); $("#tour").classList.add("dim"); card.style.left = card.style.top = ""; return; }
    spot.hidden = false; $("#tour").classList.remove("dim");
    Object.assign(spot.style, { left: r.left - pad + "px", top: r.top - pad + "px", width: r.width + pad * 2 + "px", height: r.height + pad * 2 + "px" });
    card.classList.remove("center");
    const cw = Math.min(320, W - 24), ch = card.offsetHeight || 170;
    let left, top;
    if (r.right + 14 + cw <= W && r.width < 90) { left = r.right + 14; top = Math.min(Math.max(12, r.top + r.height / 2 - ch / 2), H - ch - 12); }   // rail buttons: beside
    else {
      left = Math.min(Math.max(12, r.left + r.width / 2 - cw / 2), W - cw - 12);
      top = r.bottom + 14 + ch <= H ? r.bottom + 14 : r.top - ch - 14 >= 12 ? r.top - ch - 14 : H - ch - 12;   // no room: over its lower part
    }
    Object.assign(card.style, { left: left + "px", top: top + "px", width: cw + "px" });
  }
  function setupTour() {
    if (!$("#tour")) return;
    $("#tour-next").addEventListener("click", () => tourGo(1));
    $("#tour-back").addEventListener("click", () => tourGo(-1));
    $("#tour-skip").addEventListener("click", () => endTour("skipped"));
    $("#tour-act").addEventListener("click", () => { if (tourAt >= 0 && tour[tourAt].editkit) ekInstall(); else startApp(); });
    $("#tour-start").addEventListener("click", startTour);
    // App › Desinstalar: two clicks, then OrbitIt.exe --uninstall (the one that shipped, not a hot-fixed copy)
    let uninstArmed = 0;
    $("#uninst").addEventListener("click", (e) => {
      const btn = e.currentTarget;
      if (!(uninstArmed > Date.now())) {
        uninstArmed = Date.now() + 4000; btn.textContent = S("uninstSure"); btn.classList.add("armed");
        setTimeout(() => { if (uninstArmed <= Date.now()) { uninstArmed = 0; btn.textContent = S("uninstBtn"); btn.classList.remove("armed"); } }, 4050);
        return;
      }
      uninstArmed = 0;
      const exe = path.join(Orbit.extensionPath(), "bin", "OrbitIt.exe");
      if (!fs.existsSync(exe)) { toast(S("exeMissing"), true); return; }
      const argv = ["--uninstall", "--yes"].concat($("#uninst-wipe").checked ? [] : ["--keep-data"]);
      try { cp.spawn(exe, argv, { detached: true, stdio: "ignore" }).unref(); } catch (er) { toast(String(er), true); return; }
      // the panel stays open until After Effects closes: cover it with what happens next
      $("#updo-title").textContent = S("uninstDoneTitle");
      $("#updo-sub").textContent = S("uninstDoneBody");
      $("#updo-why").hidden = true; $("#updo-notes").textContent = ""; $("#updo-status").hidden = true;
      $(".upd-buttons").hidden = true;
      $("#upd-overlay").hidden = false;
      uninstalled = true;
    });
    window.addEventListener("resize", () => { if (tourAt >= 0) placeTour(tour[tourAt]); });
    document.addEventListener("keydown", (e) => {
      if (tourAt < 0) return;
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); endTour("skipped"); }
      else if (e.key === "Enter" || e.key === "ArrowRight") { e.preventDefault(); e.stopPropagation(); tourGo(1); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); e.stopPropagation(); tourGo(-1); }
    }, true);
    // first time only, and only for someone new to the wheel; never on top of the update window
    if (!panelBook || panelBook.tour || wheelOpens() >= 30) return;
    let tries = 0;
    const later = () => {
      if (tourAt >= 0 || panelBook.tour) return;
      if ($("#upd-overlay").hidden) startTour();
      else if (++tries < 300) setTimeout(later, 2000);
    };
    setTimeout(later, 900);
  }

  let toastTimer = 0;
  function toast(msg, err) {
    const t = $("#toast");
    t.textContent = msg;
    t.classList.toggle("err", !!err);
    t.classList.add("on");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("on"), 1700 + String(msg).length * 18);
  }

  boot();
})();
