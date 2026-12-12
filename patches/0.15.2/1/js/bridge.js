/* OrbitIt bridge — invisible CEP extension that starts with After Effects.
   Keeps a TCP link to OrbitIt.exe and executes what the radial menu asks for. */
(function () {
  "use strict";
  const net = Orbit.nodeRequire("net");
  const cp = Orbit.nodeRequire("child_process");
  const { fs, path } = Orbit;

  let port = 47321;
  let socket = null, buffer = "", retry = 400, lastSpawn = 0;
  let info = null, catalog = { byRef: {}, byKey: {}, list: [] };
  let stopping = false;
  const timers = [];
  const every = (fn, ms) => { const id = setInterval(fn, ms); timers.push(id); return id; };

  function log(...a) { try { console.log("[OrbitIt]", ...a); } catch (e) { } }

  const I18N = window.OrbitI18n;
  try { I18N.load(path.join(Orbit.extensionPath(), "shared", "locales")); } catch (e) { log("locales", e); }
  /** Language of the texts: Ajustes › Idioma in the panel, else After Effects' own. */
  function uiLang() {
    let manual = "";
    try { const u = (Orbit.readJsonFile(Orbit.configPath).ui || {}).lang; if (u && u !== "auto") manual = u; } catch (e) { }
    return I18N.normalize(manual || (info && info.lang) || "en");
  }
  let hostLang = null;
  /** host.jsx answers in the same language (its messages come translated from shared/locales). */
  async function syncHostLang() {
    const code = uiLang();
    if (code === hostLang) return;
    const table = JSON.stringify(I18N.hostTable(code)).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
    try { await Orbit.host("OrbitIt.setLang(" + JSON.stringify(code) + ", " + table + ")"); hostLang = code; } catch (e) { log("setLang", e); }
  }

  async function loadInfo() {
    try {
      info = await Orbit.host("OrbitIt.info()");
      catalog = Orbit.loadCommands(info.appPackage, info.lang);
      log("AE", info.version, info.lang, catalog.list.length, "commands");
      return true;
    } catch (e) { info = null; log("info failed", e); return false; }
  }
  /** AE can be too busy to answer at startup (crash recovery, licence or font dialogs…). Without its
      version and command list the wheel's search and command items are empty, so keep asking. */
  function retryInfo(delay) {
    const id = setTimeout(async () => {
      if (stopping) return;
      if (!(await enqueue(loadInfo))) { retryInfo(Math.min(delay * 2, 120000)); return; }
      searchCatalog = null;
      if (socket) { send({ t: "hello", ae: info.version, lang: info.lang }); enqueue(sendCatalog); }
    }, delay);
    timers.push(id);
  }

  async function init() {
    try { window.OrbitBoot && window.OrbitBoot.ok(); } catch (e) { }
    try { if (window.OrbitBoot && window.OrbitBoot.skipped) log("hot fix skipped: it broke loading twice", JSON.stringify(window.OrbitBoot.skipped)); } catch (e) { }
    if (!(await loadInfo())) retryInfo(5000);
    try { Orbit.readConfig(); } catch (e) { }   // creates or migrates config.json on first run
    connect();
  }

  function appPath() {
    const exe = process.platform === "win32" ? "OrbitIt.exe" : "OrbitIt";
    return Orbit.resolve("bin/" + exe);
  }

  function spawnApp() {
    if (Date.now() - lastSpawn < 8000) return;
    if (Orbit.updates && Orbit.updates.locked()) { log("update in progress: not starting the app"); return; }
    const marker = path.join(Orbit.dataDir, "uninstalled");
    if (fs.existsSync(marker)) {
      // installed again since (a newer extension folder): the marker is a leftover, e.g. the cleanup
      // after uninstalling never ran because PowerShell is blocked on this PC
      let stale = false;
      try { stale = fs.statSync(Orbit.extensionPath()).birthtimeMs > fs.statSync(marker).mtimeMs + 1000; } catch (e) { }
      if (!stale) { log("uninstalled: not starting the app"); stopping = true; return; }
      try { fs.unlinkSync(marker); log("uninstalled marker older than this install: removed"); } catch (e) { }
    }
    lastSpawn = Date.now();
    const exe = appPath();
    if (!fs.existsSync(exe)) { log("app not found", exe); return; }
    try {
      // --ext: a hot-fixed exe runs from %APPDATA% and still needs to know its extension folder
      const child = cp.spawn(exe, ["--from-ae", "--ext", Orbit.extensionPath()], { detached: true, stdio: "ignore", windowsHide: false });
      child.unref();
      log("spawned", exe);
    } catch (e) { log("spawn failed", e); }
  }

  function connect() {
    // read each time: the exe may have moved to another port, or been restarted with a new token
    const target = Orbit.bridgeTarget();
    port = target.port;
    const s = net.createConnection({ host: "127.0.0.1", port });
    s.setNoDelay(true);
    s.setEncoding("utf8");
    s.on("connect", () => {
      socket = s; buffer = ""; retry = 400;
      // pid: the exe finds which After Effects this is (several can be open) from this process
      send({ t: "hello", ae: info ? info.version : "", lang: info ? info.lang : "", token: target.token, pid: process.pid });
      log("connected");
      checkAppVersion(s);
      sendCatalog();
      sendUpdateState();
    });
    s.on("data", (chunk) => {
      buffer += chunk;
      let i;
      while ((i = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, i).trim();
        buffer = buffer.slice(i + 1);
        if (line) handle(line);
      }
    });
    s.on("error", () => { });
    s.on("close", () => {
      if (socket === s) socket = null;
      if (stopping) return;
      spawnApp();
      setTimeout(connect, retry);
      retry = Math.min(retry * 1.6, 4000);
    });
  }

  // --- stale app guard: an OrbitIt.exe left running from an older install keeps the port, and
  // reconnecting to it would hide the update. Builds since 0.4.1 answer hello with their version;
  // older ones stay silent. Replace it once per AE session (no loops if the exe on disk is old too).
  let appHello = null, staleHandled = false;

  function verNum(v) {
    const p = String(v || "0").split(".").map((x) => parseInt(x, 10) || 0);
    return p[0] * 1e6 + (p[1] || 0) * 1e3 + (p[2] || 0);
  }

  function checkAppVersion(s) {
    appHello = null;
    setTimeout(() => {
      if (socket !== s || staleHandled) return;
      const v = appHello && appHello.app;
      if (v && verNum(v) >= verNum(Orbit.version)) return;
      staleHandled = true;
      log("stale app", v || "(no version)", "expected", Orbit.version);
      if (appHello) { lastSpawn = 0; send({ t: "quit", why: "update " + Orbit.version }); return; }
      killListener();
    }, 3000);
  }

  // Old builds don't know "quit": end the process that owns the port, if it is an OrbitIt.
  function killListener() {
    if (process.platform !== "win32") return;
    cp.exec("netstat -ano -p TCP", { windowsHide: true }, (err, out) => {
      if (err) { log("netstat failed", err); return; }
      const re = new RegExp("127\\.0\\.0\\.1:" + port + "\\s+0\\.0\\.0\\.0:0\\s+\\S+\\s+(\\d+)");
      const m = re.exec(out);
      if (!m) { log("no listener on", port); return; }
      const pid = m[1];
      cp.exec('tasklist /FI "PID eq ' + pid + '" /FO CSV /NH', { windowsHide: true }, (e2, list) => {
        if (e2 || !/^"OrbitIt/i.test(String(list).trim())) {
          // another program has the port: drop it; our exe takes the next free port and says so in bridge.json
          log("listener is not OrbitIt", pid, String(list).trim().split(",")[0]);
          lastSpawn = 0;
          if (socket) socket.destroy();
          return;
        }
        cp.exec("taskkill /PID " + pid + " /F", { windowsHide: true }, (e3) => {
          log(e3 ? "taskkill failed" : "stale app closed", pid);
          lastSpawn = 0;   // the socket closes now; let the close handler start the new exe
        });
      });
    });
  }

  // --- updates: checked every 6 hours, always on. The ring app keeps a small "update available"
  // line under the wheel until the user updates, and shows a notice once per version.
  function sendUpdateState() {
    const U = Orbit.updates;
    if (!U || !socket) return;
    const rel = U.pending(), rv = U.revoked();
    send({ t: "updateState", version: rel ? rel.version : "", revoked: !!rv, current: Orbit.version });
  }
  async function updateCheck() {
    const U = Orbit.updates;
    if (!U || !socket || !U.due()) return;
    try {
      const r = await U.check(false);
      if (r.available && U.readState().notified !== r.release.version) {
        send({ t: "notice", error: !!r.revoked, msg: I18N.t(r.revoked ? "bridge.revokedNotice" : "bridge.updateNotice", uiLang()).replace("%s", r.release.version) });
        U.writeState({ notified: r.release.version });
      }
      log("update check:", r.available ? r.release.version + " available" : "up to date");
    } catch (e) { log("update check failed:", e.code || e); }
    sendUpdateState();
  }
  setTimeout(updateCheck, 90000);
  // automatic error reports (only with permission): the exe's log is read for crashes, then the queue is sent
  if (Orbit.updates) Orbit.updates.watchErrors("bridge");
  async function reportErrors() {
    const U = Orbit.updates;
    if (!U) return;
    try { U.scanAppLog(); const n = await U.flushReports(info ? "After Effects " + info.version : "After Effects", uiLang()); if (n) log("error reports sent:", n); }
    catch (e) { log("error reports failed:", e.code || e); }
  }
  setTimeout(reportErrors, 120000);
  // anonymous usage count (only with permission, at most once a day): which versions are in use and how
  // OrbitIt does on each After Effects version
  async function usageCount() {
    const U = Orbit.updates;
    if (!U) return;
    try { if (await U.usagePing(info ? info.version : "", uiLang())) log("usage count sent"); } catch (e) { log("usage count failed:", e.code || e); }
  }
  setTimeout(usageCount, 180000);
  setInterval(usageCount, 6 * 3600 * 1000);

  // hot fixes for this version (js/boot.js): checked a minute after start and every 2 hours; when one
  // arrives every OrbitIt page reloads with it (and OrbitIt.exe restarts if the fix changes it)
  async function patchCheck() {
    const U = Orbit.updates;
    if (!U || stopping || U.locked()) return;
    try {
      const r = await U.applyPatches();
      if (!r) return;
      log("hot fix applied:", r.entry.id || r.entry.seq);
      if (r.exe) await U.stopApp();
      await U.reloadAll("patch");
      setTimeout(reloadSelf, 1500);
    } catch (e) { log("hot fix failed:", e.code || e); }
  }
  setTimeout(patchCheck, 60000);
  every(patchCheck, 2 * 3600 * 1000);
  /** Once after a fix: a short notice on the wheel. */
  function patchNotice() {
    const U = Orbit.updates;
    const j = U && U.readState().justPatched;
    if (!j || j.appNotified || j.version !== Orbit.version) return;
    send({ t: "notice", msg: I18N.t(j.removed ? "bridge.patchRemoved" : "bridge.patchApplied", uiLang()) });
    U.writeState({ justPatched: Object.assign({}, j, { appNotified: true }) });
  }
  every(reportErrors, 10 * 60 * 1000);
  every(updateCheck, 3 * 3600 * 1000);

  // --- updates asked from the tray icon (OrbitIt.exe › Buscar actualizaciones) -----------------
  // Same updater as the editor (js/updates.js): this page checks, downloads, verifies and installs;
  // the exe only shows the answer and asks the user. trayUpdate in the updater state survives the
  // reload so the new bridge can say "installed" to the new exe.
  let trayInstalling = false, trayError = null;
  function updFailText(e, phase) {
    const U = Orbit.updates, lang = uiLang(), f = U.failure(e, phase);
    const k = "ui.upde_" + f.key, msg = I18N.find(k, lang) || I18N.t("ui.upde_unknown", lang);
    return { text: msg + " " + I18N.t("ui.updCode", lang).replace("%s", f.code), code: f.code };
  }

  async function trayCheck(msg) {
    const U = Orbit.updates;
    if (!U) { send({ t: "update?", id: msg.id, error: I18N.t("ui.upde_unknown", uiLang()) }); return; }
    try {
      const r = await U.check(true);
      send({ t: "update?", id: msg.id, available: !!r.available, version: r.release ? r.release.version : "", current: Orbit.version,
        notes: r.available ? U.notesFor(r.release.notes, uiLang()) : "" });
    } catch (e) {
      log("tray update check failed:", e.code || e);
      send({ t: "update?", id: msg.id, error: updFailText(e, "check").text });
    }
  }

  async function trayInstall(msg) {
    const U = Orbit.updates;
    if (!U || trayInstalling || U.locked() || stopping) return;
    trayInstalling = true;
    const lang = uiLang();
    try {
      let rel = U.pending();
      if (!rel || rel.version !== msg.version) {
        const r = await U.check(true);
        rel = r.available ? r.release : null;
      }
      if (!rel || rel.version !== msg.version) { log("tray update: version changed", msg.version, rel && rel.version); trayInstalling = false; return; }
      U.writeState({ trayUpdate: { version: rel.version, at: Date.now() } });
      log("tray update: installing", rel.version);
      await U.install(rel, (step) => send({ t: "notice", busy: step !== "applying", msg: I18N.t("ui.upd_" + step, lang) }));
      log("tray update: installed", rel.version);
      await U.reloadAll("update");
      // the reload event may not reach the page that sent it: reload this one too
      setTimeout(reloadSelf, 1500);
    } catch (e) {
      log("tray update failed:", e.code || e);
      U.writeState({ trayUpdate: null });
      // the exe may have been closed for the swap: keep the message for the one that connects next
      const notice = { t: "notice", error: true, msg: updFailText(e, "install").text };
      if (socket) send(notice); else trayError = notice;
      trayInstalling = false;
    }
  }

  /** After a tray install the reloaded bridge tells the new exe it went well (once). */
  function trayInstalledNotice(appVersion) {
    if (trayError) { send(trayError); trayError = null; }
    const U = Orbit.updates;
    if (!U || appVersion !== Orbit.version) return;
    const st = U.readState(), tu = st.trayUpdate;
    if (!tu) return;
    const v = typeof tu === "string" ? tu : tu.version;
    if (v === Orbit.version) {
      const lang = uiLang();
      const key = st.installed && st.installed.version === v && st.installed.needsRestart ? "ui.updJustRestart" : "ui.updJust";
      send({ t: "notice", msg: I18N.t(key, lang).replace("%s", v) });
      U.writeState({ trayUpdate: null });
    } else if (!tu.at || Date.now() - tu.at > 10 * 60 * 1000) U.writeState({ trayUpdate: null });
  }

  // --- search catalog: commands, effects, presets and scripts, sent once per connection ---------
  let searchCatalog = null, effectsCache = null, lastSearchCfg = null, ekLive = false;

  // EDITKIT opened after the catalog was built: index its actions once it answers.
  every(async () => {
    if (ekLive || !socket || !Orbit.editkit.installed()) return;
    if (await Orbit.editkit.apiVersion(500) || await Orbit.editkit.ping(500)) { ekLive = true; searchCatalog = null; enqueue(sendCatalog); }
  }, 20000);

  let lastSearch = null;
  const searchDefaults = () => ({ presets: true, scripts: true, userPresets: true, aeScripts: true, folders: [] });
  function searchSettings() {
    let sr = {};
    // a plain read: this runs every 2 s and must not back up, migrate or write anything
    try { sr = Orbit.readJsonFile(Orbit.configPath).search || {}; } catch (e) { return lastSearch || searchDefaults(); }
    return (lastSearch = {
      presets: sr.presets !== false, scripts: sr.scripts !== false,
      userPresets: sr.userPresets !== false, aeScripts: sr.aeScripts !== false,
      folders: Array.isArray(sr.folders) ? sr.folders.filter((f) => typeof f === "string" && f) : [],
    });
  }

  /** Folders to index: AE's own presets, the user's presets, AE script folders, user picks. */
  function indexSources(st) {
    const src = [];
    if (!info) return src;
    if (st.presets) src.push({ id: "ae-presets", path: info.presets, scripts: false });
    if (st.userPresets) src.push({ id: "user-presets", path: info.userPresets, scripts: false });
    if (st.aeScripts) {
      src.push({ id: "ae-scripts", path: info.scripts, presets: false });
      if (info.userScripts) src.push({ id: "ae-user-scripts", path: info.userScripts, presets: false });
    }
    for (const f of st.folders) src.push({ id: "folder", path: f });
    return src;
  }

  async function buildCatalog() {
    const items = [];
    const seen = {};
    // Where each command lives in AE's menu bar ("Capa › Transformar"), plus the panels and
    // keyframe assistants that only exist there.
    const where = {}, named = [];
    (function walk(nodes, trail) {
      for (const n of nodes) {
        if (n.kind === "menu") walk(n.items, trail.concat(n.label));
        else if (n.kind === "section") walk(n.items, trail);
        else if (n.kind === "cmd") {
          if (!(n.ref in where)) where[n.ref] = trail.join(" › ");
          if (n.find) named.push({ k: "command", n: n.label, s: trail.join(" › "), a: n.find.en, i: n.icon, cmd: n.cmd, ref: n.ref, find: n.find });
        }
      }
    })(Orbit.aeMenus(catalog, null, info && info.lang), []);
    for (const c of catalog.list) {
      const name = c.name.replace(/(\.\.\.|…)$/, "").trim();
      if (seen[c.id] || name.length < 2) continue;
      seen[c.id] = 1;
      items.push({ k: "command", n: name, s: where[c.xref] || catalog.groups[c.group] || "", a: c.key.replace(/([a-z0-9])([A-Z])/g, "$1 $2"), i: Orbit.guessIcon(c.key), cmd: c.id, ref: c.xref });
    }
    for (const it of named) if (!seen[it.cmd] || !it.cmd) { if (it.cmd) seen[it.cmd] = 1; items.push(it); }
    try {
      if (!effectsCache) effectsCache = await Orbit.host("OrbitIt.effects()");
      for (const [name, matchName, category] of effectsCache)
        items.push({ k: "effect", n: name, s: category, a: matchName.replace(/^ADBE\s+/i, ""), i: "sparkles", matchName });
    } catch (e) { log("effects failed", e); }

    const st = searchSettings();
    const stats = { at: Date.now(), counts: {}, folders: {}, total: 0 };
    const seenFiles = {};
    for (const src of indexSources(st)) {
      const files = Orbit.scanFiles(src.path, { presets: src.presets !== false, scripts: src.scripts !== false });
      let n = 0;
      for (const f of files) {
        const key = f.path.toLowerCase();
        if (seenFiles[key]) continue;
        seenFiles[key] = 1;
        n++;
        items.push(f.kind === "preset"
          ? { k: "preset", n: f.name, s: f.folder, i: "wand-sparkles", path: f.path }
          : { k: "script", n: f.name, s: f.folder, i: "file-code", path: f.path });
      }
      if (src.id === "folder") stats.folders[src.path] = n; else stats.counts[src.id] = n;
    }
    // EDITKIT actions, when it's installed (live list if its panel is open, else the last copy)
    try {
      if (Orbit.editkit.installed()) {
        ekLive = await Orbit.editkit.ping(600);
        const ek = await Orbit.editkit.catalog(info && info.lang, ekLive);
        for (const a of ek) items.push({ k: "editkit", n: a.label, s: "EDITKIT" + (a.group ? " > " + a.group : ""), a: a.tip || a.id, i: a.icon, entry: a.entry, alt: a.variants && a.variants.ctrl ? String(a.variants.ctrl) : "" });
        searchEk = Orbit.editkit.meta();
      }
    } catch (e) { log("editkit catalog failed", e); }
    for (const it of items) stats.counts[it.k] = (stats.counts[it.k] || 0) + 1;
    stats.total = items.length;
    // the editor shows these numbers next to each indexed folder
    try { fs.writeFileSync(path.join(Orbit.dataDir, "index.json"), JSON.stringify(stats)); } catch (e) { }
    return items;
  }

  let searchEk = null;   // EDITKIT's aliases / retired ids / partial flag, from the same catalog
  async function sendCatalog() {
    try {
      if (!searchCatalog) searchCatalog = await buildCatalog();
      send({ t: "catalog", items: searchCatalog, ek: searchEk });
      log("catalog sent", searchCatalog.length);
    } catch (e) { log("catalog failed", e); }
  }

  // Re-index when the search settings change (folders added/removed, sources toggled).
  every(() => {
    const cur = JSON.stringify(searchSettings());
    if (lastSearchCfg === null) { lastSearchCfg = cur; return; }
    if (cur === lastSearchCfg) return;
    lastSearchCfg = cur;
    searchCatalog = null;
    log("search settings changed: re-indexing");
    enqueue(sendCatalog);
  }, 2000);
  window.OrbitBridge = { catalog: () => searchCatalog };

  function send(msg) {
    if (socket) socket.write(JSON.stringify(msg) + "\n");
  }

  // Serialise ExtendScript work: AE runs one script at a time anyway.
  let queue = Promise.resolve();
  // A call AE never answers must not hold every later one: after 2 minutes the queue moves on.
  const QUEUE_TIMEOUT = 120000;
  function enqueue(fn) {
    const step = () => new Promise((resolve) => {
      const t = setTimeout(() => { log("queue: a call took too long, moving on"); resolve(); }, QUEUE_TIMEOUT);
      Promise.resolve().then(fn).then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); resolve(); });
    });
    queue = queue.then(step, step);
    return queue;
  }

  /** EDITKIT's "Save frame": OrbitIt does it itself, so every way to save a frame asks where and offers the folder. */
  const savesFrame = (it) => !!it && it.type === "editkit" && !!it.entry && it.entry.id === "comp.saveFrame";

  function handle(line) {
    let msg;
    try { msg = JSON.parse(line); } catch (e) { return; }
    if (msg.t === "ctx") {
      enqueue(async () => {
        let data;
        try { data = await Orbit.host("OrbitIt.context()"); }
        catch (e) { data = { chain: ["comp", "default"], error: String(e) }; }
        send({ t: "ctx", id: msg.id, data });
      });
    } else if (msg.t === "run" && msg.item && msg.item.type === "editkit" && !savesFrame(msg.item)) {
      // runs in EDITKIT's panel (not ExtendScript): don't hold the queue while it works
      (async () => {
        let res;
        // progress from EDITKIT's public API updates OrbitIt's "working…" notice
        const onEvent = (ev) => { if (ev && ev.msg) send({ t: "progress", id: msg.id, msg: String(ev.msg), fraction: typeof ev.fraction === "number" ? ev.fraction : -1, error: !!ev.error }); };
        try { res = await Orbit.editkit.run(msg.item.entry || {}, msg.item.mods, onEvent); }
        catch (e) { res = { ok: false, msg: String(e.message || e) }; }
        send({ t: "res", id: msg.id, ok: res.ok, msg: res.msg || "" });
      })();
    } else if (msg.t === "run") {
      enqueue(async () => {
        const item = Object.assign({}, savesFrame(msg.item) ? { type: "command", cmd: 2104, label: msg.item.label } : msg.item);
        if (item.type === "command") item.cmd = Orbit.resolveCommand(catalog, item);
        delete item.items;
        // JSON is a valid ExtendScript object literal; escape the two separators ES3 rejects.
        const lit = JSON.stringify(item).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
        let res;
        await syncHostLang();
        try { res = await Orbit.host("OrbitIt.run(" + lit + ")"); }
        catch (e) { res = { ok: false, msg: String(e.message || e) }; }
        send({ t: "res", id: msg.id, ok: res.ok, msg: res.msg || "" });
      });
    } else if (msg.t === "catalog?") {
      searchCatalog = null;
      enqueue(sendCatalog);
    } else if (msg.t === "hello" && msg.denied) {
      // an OrbitIt that isn't ours (another Windows user's) or that restarted with a new token:
      // reconnect with what bridge.json says now; if none of ours runs, the close handler starts it
      appHello = msg;
      log("app", msg.app, "refused this connection: reconnecting");
      if (socket) socket.destroy();
    } else if (msg.t === "hello") {
      appHello = msg;
      log("app", msg.app, "pid", msg.pid);
      trayInstalledNotice(msg.app);
      patchNotice();
    } else if (msg.t === "update?") {
      trayCheck(msg);
    } else if (msg.t === "update!") {
      trayInstall(msg);
    } else if (msg.t === "ping") {
      send({ t: "pong", id: msg.id });
    }
  }

  // --- updates: reload with the new files instead of asking for an After Effects restart --------
  // The editor swaps the extension folder and then fires com.orbitit.reload. Close everything this
  // page holds in Node (socket, timers) so the reloaded page starts clean, then reload.
  function reloadSelf() {
    if (stopping) return;
    stopping = true;
    log("reloading after update");
    timers.forEach((id) => clearInterval(id));
    try { if (socket) socket.destroy(); } catch (e) { }
    socket = null;
    Orbit.updates.reloadHost().then(() => setTimeout(() => { try { location.reload(); } catch (e) { } }, 200));
  }
  if (Orbit.updates && Orbit.updates.onReload) Orbit.updates.onReload(reloadSelf);

  init();
})();
