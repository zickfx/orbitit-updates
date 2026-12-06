/* OrbitIt — updates and suggestions.

   Updates (same rules as EDITKIT's updater):
   - The manifest lives in a public channel (shared/services.json → updates.manifest), a
     version.json with { schema, product, version, package: { url, bytes, sha256 }, releaseNotes }.
   - Automatic checks run at most once a day; nothing is downloaded or installed unless the
     user presses "Install".
   - HTTPS only, from GitHub or zickfx.com; exact size and SHA-256; every path in the ZIP is
     checked, and the package must be OrbitIt (bundle id) of the announced version.
   - OrbitIt.exe is closed first (Windows can't replace a running exe), the current folder is
     kept as a backup next to the extension and can be restored, and the new exe is started.
   - No After Effects restart: after the files are swapped the bridge and the editor reload
     themselves and host.jsx is evaluated again (reloadAll). Only a change in CSXS/manifest.xml
     (other than its version numbers) needs a restart, and the editor says so.
   - News: an optional messages.json in the same channel (services.json → updates.messages).

   Suggestions go to OrbitIt's own feedback endpoint (services.json → feedback.endpoint). */
(function (global) {
  "use strict";
  const Orbit = global.Orbit;
  const { fs, path } = Orbit;
  let httpsOverride = null;
  const req = (n) => (n === "https" && httpsOverride) ? httpsOverride : Orbit.nodeRequire(n);

  const ALLOWED_PACKAGE_HOSTS = (h) => h === "github.com" || h === "zickfx.com" || h.endsWith(".zickfx.com") || h.endsWith(".githubusercontent.com");
  const ALLOWED_MANIFEST_HOSTS = (h) => h === "raw.githubusercontent.com" || h === "updates.zickfx.com";
  const MAX_MANIFEST = 64 * 1024, MAX_PACKAGE = 64 * 1024 * 1024, MAX_UNZIPPED = 256 * 1024 * 1024, MAX_FILES = 5000;
  const MAX_FEED = 128 * 1024;
  const RELEASES_PAGE = "https://github.com/zickfx/orbitit-updates/releases/latest";
  const DAY = 24 * 3600 * 1000;

  function services() {
    try { return Orbit.readJsonFile(Orbit.resolve("shared/services.json")); } catch (e) { return {}; }
  }

  const stateFile = () => path.join(Orbit.dataDir, "update-state.json");
  function readState() { try { return Orbit.readJsonFile(stateFile()); } catch (e) { return {}; } }
  function writeState(patch) {
    const st = Object.assign(readState(), patch);
    try { fs.mkdirSync(Orbit.dataDir, { recursive: true }); fs.writeFileSync(stateFile(), JSON.stringify(st, null, 2)); } catch (e) { }
    return st;
  }

  function err(code, detail) { const e = new Error(detail || code); e.code = code; return e; }

  function cmpVersion(a, b) {
    const pa = String(a || "0").split(/[.-]/).map((x) => parseInt(x, 10) || 0), pb = String(b || "0").split(/[.-]/).map((x) => parseInt(x, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length, 3); i++) { const d = (pa[i] || 0) - (pb[i] || 0); if (d) return d > 0 ? 1 : -1; }
    return 0;
  }

  // --- download ----------------------------------------------------------------------------
  function checkUrl(raw, purpose) {
    let u;
    try { u = new URL(raw); } catch (e) { throw err("badUrl"); }
    if (u.protocol !== "https:") throw err("badUrl");
    const h = u.hostname.toLowerCase();
    if (!(purpose === "manifest" ? ALLOWED_MANIFEST_HOSTS(h) : ALLOWED_PACKAGE_HOSTS(h))) throw err("badUrl", h);
    return u.href;
  }

  function httpsGet(rawUrl, purpose, maxBytes, redirects) {
    const https = req("https");
    return new Promise((resolve, reject) => {
      let url;
      try { url = checkUrl(rawUrl, purpose); } catch (e) { reject(e); return; }
      const r = https.get(url, { headers: { "User-Agent": "OrbitIt-Updater", "Cache-Control": "no-cache" } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          if (redirects <= 0) { reject(err("network", "too many redirects")); return; }
          httpsGet(new URL(res.headers.location, url).href, purpose, maxBytes, redirects - 1).then(resolve, reject);
          return;
        }
        if (res.statusCode === 404) { res.resume(); reject(err("notFound")); return; }
        if (res.statusCode !== 200) { res.resume(); reject(err("network", "HTTP " + res.statusCode)); return; }
        const chunks = []; let size = 0;
        res.on("data", (c) => { size += c.length; if (size > maxBytes) { r.destroy(); reject(err("tooBig")); } else chunks.push(c); });
        res.on("end", () => resolve(Buffer.concat(chunks)));
        res.on("error", (e) => reject(err("network", String(e))));
      });
      r.setTimeout(purpose === "package" ? 120000 : 20000, () => { r.destroy(); reject(err("timeout")); });
      r.on("error", (e) => reject(err("network", String(e && (e.code || e.message) || e))));
    });
  }
  let fetcher = httpsGet;   // tests replace it

  // --- manifest ------------------------------------------------------------------------------
  function parseManifest(buf) {
    let m;
    try { m = JSON.parse(String(buf).replace(/^\uFEFF/, "")); } catch (e) { throw err("badManifest"); }
    const pkg = m && (m.package || { url: m.url, bytes: m.bytes, sha256: m.sha256 });
    if (!m || m.schema !== 1 || m.product !== "com.orbitit" || !/^\d+\.\d+\.\d+$/.test(String(m.version || ""))) throw err("badManifest");
    if (!pkg || typeof pkg.url !== "string" || !(pkg.bytes > 0 && pkg.bytes <= MAX_PACKAGE) || !/^[0-9a-f]{64}$/i.test(String(pkg.sha256 || ""))) throw err("badManifest");
    checkUrl(pkg.url, "package");
    return {
      version: m.version, url: pkg.url, bytes: Math.floor(pkg.bytes), sha256: String(pkg.sha256).toLowerCase(),
      notes: typeof m.releaseNotes === "string" ? { en: m.releaseNotes } : (m.releaseNotes && typeof m.releaseNotes === "object" ? m.releaseNotes : {}),
      page: typeof m.releasePage === "string" && /^https:\/\//.test(m.releasePage) ? m.releasePage : RELEASES_PAGE,
      draft: !!m.draft,
      revoked: parseRevoked(m.revoked),
    };
  }

  /** Emergency brake: version.json can list broken versions ("revoked": ["0.12.1"] or
      [{version, reason:{es,en}}]). An install on a revoked version is offered the channel's version
      even when it is not newer (going back to the last good one) and is told why. */
  function parseRevoked(v) {
    if (!Array.isArray(v)) return [];
    return v.map((x) => typeof x === "string" ? { version: x, reason: {} }
      : x && typeof x === "object" ? { version: String(x.version || ""), reason: typeof x.reason === "string" ? { en: x.reason } : (x.reason && typeof x.reason === "object" ? x.reason : {}) } : null)
      .filter((x) => x && /^\d+\.\d+\.\d+$/.test(x.version)).slice(0, 50);
  }
  /** The entry that revokes this version, or null. */
  function revokedHere(release) { return release && (release.revoked || []).find((x) => x.version === Orbit.version) || null; }
  /** Worth installing: newer, or a different version when this one was revoked. */
  function offered(release) {
    if (!release || release.draft) return false;
    const d = cmpVersion(release.version, Orbit.version);
    return d > 0 || (d !== 0 && !!revokedHere(release));
  }

  /** {current, release|null, available, revoked, checkedAt}. Throws with .code on failure.
      With the beta channel on, the newer of stable and beta is offered (a missing beta.json is ignored). */
  async function check(manual) {
    const sv = services().updates || {}, url = sv.manifest;
    if (!url) throw err("noChannel");
    let release;
    try { release = parseManifest(await fetcher(url, "manifest", MAX_MANIFEST, 3)); }
    catch (e) { writeState({ lastCheck: Date.now(), lastError: e.code || "network" }); throw e.code === "notFound" ? err("noChannel") : e; }
    if (betaEnabled() && sv.beta) {
      try {
        const beta = parseManifest(await fetcher(sv.beta, "manifest", MAX_MANIFEST, 3));
        beta.revoked = beta.revoked.concat(release.revoked);
        beta.channel = "beta";
        if (!beta.draft && cmpVersion(beta.version, release.version) > 0) release = beta;
      } catch (e) { }
    }
    const available = offered(release), revoked = revokedHere(release);
    writeState({ lastCheck: Date.now(), lastError: "", latest: available ? release : null, revoked: revoked || null, manual: !!manual });
    try { await fetchNews(); } catch (e) { }
    return { current: Orbit.version, release, available, revoked, checkedAt: Date.now() };
  }

  // Checks are always on (the notice stays until the user updates); beta builds only if asked for.
  function betaEnabled() { return readState().beta === true; }
  function setBeta(on) { writeState({ beta: !!on, lastCheck: 0 }); }
  /** A pending release from the last check, if it still applies to this install. */
  function pending() { const st = readState(); return st.latest && offered(st.latest) ? st.latest : null; }
  /** The revocation of this version seen by the last check ({version, reason}) or null. */
  function revoked() { const st = readState(); return st.revoked && st.revoked.version === Orbit.version ? st.revoked : null; }
  /** "Later" in the update window: hidden for that version for 12 hours. */
  function snoozed(version) { const z = readState().snooze; return !!z && z.version === version && Date.now() - z.at < 12 * 3600 * 1000; }
  function snooze(version) { writeState({ snooze: { version, at: Date.now() } }); }

  /** Release notes in the user's language: exact, base language, English, Spanish, any. */
  function notesFor(notes, lang) {
    if (!notes) return "";
    if (typeof notes === "string") return notes;
    const key = (k) => String(k || "").toLowerCase().replace(/_/g, "-");
    const want = key(lang), base = want.split("-")[0], keys = Object.keys(notes).filter((k) => typeof notes[k] === "string" && notes[k].trim());
    for (const w of [want, base, "en", "es"]) { const k = keys.find((x) => key(x) === w); if (k) return notes[k]; }
    return keys.length ? notes[keys[0]] : "";
  }
  /** An automatic check is due every 6 hours (a pending release is remembered in between). */
  function due() { const st = readState(); return !st.lastCheck || Date.now() - st.lastCheck > 6 * 3600 * 1000; }

  // --- unzip (stored + deflate; enough for packages made by tools/make-update.js or any zipper) --
  function safeName(name) {
    const n = String(name).replace(/\\/g, "/");
    if (!n || n.startsWith("/") || /^[a-zA-Z]:/.test(n) || /[\u0000-\u001f<>:"|?*]/.test(n)) throw err("badArchive", "path " + n);
    const parts = n.replace(/\/$/, "").split("/");
    for (const p of parts) {
      if (!p || p === ".." || p === "." || /[. ]$/.test(p) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(p)) throw err("badArchive", "path " + n);
    }
    return n;
  }

  function unzip(buf) {
    const zlib = req("zlib");
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw err("badArchive", "no end record");
    const count = buf.readUInt16LE(eocd + 10), cdOffset = buf.readUInt32LE(eocd + 16);
    if (count > MAX_FILES) throw err("badArchive", "too many files");
    const files = {}; let p = cdOffset, total = 0;
    for (let k = 0; k < count; k++) {
      if (buf.readUInt32LE(p) !== 0x02014b50) throw err("badArchive", "central directory");
      const flags = buf.readUInt16LE(p + 8), method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24);
      const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
      const ext = buf.readUInt32LE(p + 38), off = buf.readUInt32LE(p + 42);
      const name = safeName(buf.slice(p + 46, p + 46 + nlen).toString(flags & 0x800 ? "utf8" : "latin1"));
      p += 46 + nlen + xlen + clen;
      if (((ext >>> 16) & 0xF000) === 0xA000) throw err("badArchive", "symlink " + name);
      if (flags & 1) throw err("badArchive", "encrypted");
      if (name.endsWith("/")) continue;
      total += usize; if (total > MAX_UNZIPPED) throw err("badArchive", "too big");
      if (buf.readUInt32LE(off) !== 0x04034b50) throw err("badArchive", "local header");
      const start = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
      const raw = buf.slice(start, start + csize);
      const data = method === 0 ? Buffer.from(raw) : method === 8 ? zlib.inflateRawSync(raw) : null;
      if (!data) throw err("badArchive", "method " + method);
      if (data.length !== usize) throw err("badArchive", "size " + name);
      if (files[name.toLowerCase()]) throw err("badArchive", "duplicate " + name);
      files[name] = data;
    }
    // a single top folder (e.g. "com.orbitit/") is stripped
    const names = Object.keys(files);
    const top = names.length && names.every((n) => n.includes("/") && n.split("/")[0] === names[0].split("/")[0]) ? names[0].split("/")[0] + "/" : "";
    if (top && !files[top + "CSXS/manifest.xml"]) return files;
    if (!top) return files;
    const out = {};
    for (const n of names) out[n.slice(top.length)] = files[n];
    return out;
  }

  /** A signed package (a ZXP or a zip made from one) carries META-INF/signatures.xml. Entries the
      signature does not cover, such as the ZXP's "mimetype", must not reach the extension folder. */
  function signedLayout(files) {
    const sig = files["META-INF/signatures.xml"];
    if (!sig) return files;
    const xml = sig.toString("utf8");
    for (const n of Object.keys(files)) {
      if (n.startsWith("META-INF/")) continue;
      if (n === "mimetype" && xml.indexOf('URI="mimetype"') < 0) delete files[n];
    }
    return files;
  }

  function validatePackage(files, version) {
    const manifest = files["CSXS/manifest.xml"], common = files["js/common.js"];
    if (!manifest || !/ExtensionBundleId="com\.orbitit"/.test(manifest.toString("utf8"))) throw err("badArchive", "not OrbitIt");
    const m = common && /version:\s*"([\d.]+)"/.exec(common.toString("utf8"));
    if (!m || m[1] !== version) throw err("badArchive", "version " + (m ? m[1] : "?"));
    if (!files["bin/OrbitIt.exe"]) throw err("badArchive", "no OrbitIt.exe");
    const bv = /ExtensionBundleVersion="([^"]+)"/.exec(manifest.toString("utf8"));
    if (bv && /^\d+\.\d+\.\d+$/.test(bv[1]) && bv[1] !== "0.1.0" && bv[1] !== version) throw err("badArchive", "bundle version " + bv[1]);
    if (fs.existsSync(path.join(Orbit.extensionPath(), "META-INF", "signatures.xml")) && !files["META-INF/signatures.xml"]) throw err("badArchive", "signature missing");
  }

  /** The parts of CSXS/manifest.xml that CEP reads at startup, without version numbers. */
  function manifestKey(xml) {
    return String(xml || "").replace(/^\uFEFF/, "").replace(/<!--[\s\S]*?-->/g, "")
      .replace(/\sExtensionBundleVersion="[^"]*"/g, "")
      .replace(/(<Extension\s+Id="[^"]*")\s+Version="[^"]*"/g, "$1")
      .replace(/\s+/g, " ").trim();
  }
  function needsRestart(oldXml, newXml) { return manifestKey(oldXml) !== manifestKey(newXml); }

  // --- the running app ---------------------------------------------------------------------
  function port() { try { return (Orbit.readConfig().bridge || {}).port || 47321; } catch (e) { return 47321; } }

  function portOpen(p) {
    const net = req("net");
    return new Promise((resolve) => {
      const s = net.createConnection({ host: "127.0.0.1", port: p });
      const done = (v) => { try { s.destroy(); } catch (e) { } resolve(v); };
      s.setTimeout(800, () => done(false));
      s.on("connect", () => done(true));
      s.on("error", () => done(false));
    });
  }

  /** Ends the OrbitIt.exe that owns the bridge port, if it is OrbitIt (old builds don't know "quit"). */
  function killListener(p) {
    const cp = req("child_process");
    return new Promise((resolve) => {
      if (process.platform !== "win32") { resolve(false); return; }
      cp.exec("netstat -ano -p TCP", { windowsHide: true }, (e, out) => {
        const m = !e && new RegExp("127\\.0\\.0\\.1:" + p + "\\s+0\\.0\\.0\\.0:0\\s+\\S+\\s+(\\d+)").exec(out);
        if (!m) { resolve(false); return; }
        cp.exec('tasklist /FI "PID eq ' + m[1] + '" /FO CSV /NH', { windowsHide: true }, (e2, list) => {
          if (e2 || !/^"OrbitIt/i.test(String(list).trim())) { resolve(false); return; }
          cp.exec("taskkill /PID " + m[1] + " /F", { windowsHide: true }, (e3) => resolve(!e3));
        });
      });
    });
  }

  async function stopApp() {
    const p = port(), net = req("net");
    if (!(await portOpen(p))) return true;
    await new Promise((resolve) => {
      const s = net.createConnection({ host: "127.0.0.1", port: p }, () => { s.end(JSON.stringify({ t: "quit", why: "update" }) + "\n"); });
      s.on("close", resolve); s.on("error", resolve); setTimeout(resolve, 1500);
    });
    for (let i = 0; i < 10; i++) { await new Promise((r) => setTimeout(r, 300)); if (!(await portOpen(p))) return true; }
    await killListener(p);
    for (let i = 0; i < 10; i++) { await new Promise((r) => setTimeout(r, 300)); if (!(await portOpen(p))) return true; }
    return false;
  }

  function startApp(root) {
    const name = process.platform === "win32" ? "OrbitIt.exe" : "OrbitIt";
    const exe = root ? path.join(root, "bin", name) : Orbit.resolve("bin/" + name);
    if (!fs.existsSync(exe)) return false;
    try {
      const child = req("child_process").spawn(exe, ["--from-ae"], { detached: true, stdio: "ignore" });
      child.on("error", () => { });
      child.unref();
      return true;
    } catch (e) { return false; }
  }

  // While files are swapped the bridge must not start the exe again.
  const lockFile = () => path.join(Orbit.dataDir, "updating.lock");
  function locked() { try { return Date.now() - fs.statSync(lockFile()).mtimeMs < 3 * 60 * 1000; } catch (e) { return false; } }
  function lock(on) {
    try { if (on) { fs.mkdirSync(Orbit.dataDir, { recursive: true }); fs.writeFileSync(lockFile(), String(Date.now())); } else fs.unlinkSync(lockFile()); } catch (e) { }
  }

  // --- install / restore ---------------------------------------------------------------------
  const updaterDir = (root) => path.join(path.dirname(root), ".orbitit-updater");
  // The backup's version is kept next to it, never inside: a signed extension folder must hold
  // exactly the signed files, so nothing extra may end up in it after a restore.
  const backupMarker = (base) => path.join(base, "backup-version");
  function folderVersion(dir) {
    try { return /version:\s*"([\d.]+)"/.exec(fs.readFileSync(path.join(dir, "js", "common.js"), "utf8"))[1]; } catch (e) { return Orbit.version; }
  }

  function rmTree(target, base) {
    if (!fs.existsSync(target)) return;
    if (path.relative(base, target).startsWith("..")) throw err("swapFailed", "outside updater folder");
    fs.rmSync ? fs.rmSync(target, { recursive: true, force: true }) : fs.rmdirSync(target, { recursive: true });
  }

  function writeFiles(files, dir) {
    for (const [name, data] of Object.entries(files)) {
      const dest = path.join(dir, ...name.split("/"));
      if (path.relative(dir, dest).startsWith("..")) throw err("badArchive", name);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, data);
    }
  }

  function assertWritable(root) {
    const probe = path.join(path.dirname(root), ".orbitit-write-test-" + Date.now());
    try { fs.writeFileSync(probe, ""); fs.unlinkSync(probe); }
    catch (e) { try { fs.unlinkSync(probe); } catch (e2) { } throw err(e && e.code === "ENOSPC" ? "storage" : "noWrite", String(e && e.code || e)); }
  }

  function listFiles(dir, rel, out) {
    out = out || [];
    for (const n of fs.readdirSync(dir)) {
      const full = path.join(dir, n), r = rel ? rel + "/" + n : n;
      if (fs.statSync(full).isDirectory()) listFiles(full, r, out); else out.push(r);
    }
    return out;
  }
  function copyTree(from, to) {
    for (const r of listFiles(from)) {
      const dest = path.join(to, ...r.split("/"));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(path.join(from, ...r.split("/")), dest);
    }
  }

  /** Used when Windows won't rename the extension folder (a file in it is open): the current
      files are copied to keepAs, then every file is overwritten in place and old extras removed.
      On failure the copy is put back. incoming is left empty afterwards. */
  function swapInPlace(root, incoming, keepAs) {
    fs.mkdirSync(keepAs, { recursive: true });
    copyTree(root, keepAs);
    try {
      copyTree(incoming, root);
      const keep = new Set(listFiles(incoming).map((r) => r.toLowerCase()));
      for (const r of listFiles(root)) if (!keep.has(r.toLowerCase())) { try { fs.unlinkSync(path.join(root, ...r.split("/"))); } catch (e) { } }
    } catch (e) {
      try { copyTree(keepAs, root); } catch (e2) { }
      throw err(/EBUSY|EPERM|EACCES/.test(String(e.code)) ? "filesLocked" : e.code === "ENOSPC" ? "storage" : "swapFailed", String(e.code || e));
    }
    rmTree(incoming, path.dirname(incoming));
  }

  function swapOrCopy(root, incoming, keepAs) {
    try { swap(root, incoming, keepAs); return "rename"; }
    catch (e) { if (e.code !== "filesLocked") throw e; }
    if (fs.existsSync(keepAs)) rmTree(keepAs, path.dirname(keepAs));
    swapInPlace(root, incoming, keepAs);
    return "copy";
  }

  function swap(root, incoming, keepAs) {
    try { fs.renameSync(root, keepAs); }
    catch (e) { throw err(/EBUSY|EPERM|EACCES|ENOTEMPTY/.test(String(e.code)) ? "filesLocked" : "swapFailed", String(e.code || e)); }
    try { fs.renameSync(incoming, root); }
    catch (e) {
      try { fs.renameSync(keepAs, root); } catch (e2) { }
      throw err(/EBUSY|EPERM|EACCES|ENOTEMPTY/.test(String(e.code)) ? "filesLocked" : "swapFailed", String(e.code || e));
    }
  }

  /** Downloads, verifies and installs a release. step(key) reports progress. Resolves {version, restarted}. */
  async function install(release, step) {
    step = step || (() => { });
    const crypto = req("crypto"), root = Orbit.extensionPath(), base = updaterDir(root);
    step("downloading");
    const buf = await fetcher(release.url, "package", MAX_PACKAGE, 5);
    step("verifying");
    if (buf.length !== release.bytes) throw err("badSize", buf.length + " != " + release.bytes);
    if (crypto.createHash("sha256").update(buf).digest("hex") !== release.sha256) throw err("checksum");
    const files = unzip(buf);
    signedLayout(files);
    validatePackage(files, release.version);
    assertWritable(root);
    let oldManifest = "";
    try { oldManifest = fs.readFileSync(path.join(root, "CSXS", "manifest.xml"), "utf8"); } catch (e) { }
    const restartNeeded = needsRestart(oldManifest, files["CSXS/manifest.xml"].toString("utf8"));
    try { Orbit.backupConfig("update"); } catch (e) { }   // the new version may migrate the config
    step("extracting");
    const staging = path.join(base, "staging"), backup = path.join(base, "backup");
    fs.mkdirSync(base, { recursive: true });
    rmTree(staging, base);
    writeFiles(files, staging);
    step("closing");
    lock(true);
    try {
      if (!(await stopApp())) throw err("appBusy");
      step("applying");
      rmTree(backup, base);
      swapOrCopy(root, staging, backup);
      try { fs.writeFileSync(backupMarker(base), folderVersion(backup)); } catch (e) { }
    } finally { lock(false); }
    const installed = { version: release.version, from: Orbit.version, at: Date.now(), needsRestart: restartNeeded, notes: release.notes || {}, page: release.page || "" };
    writeState({ latest: null, revoked: null, snooze: null, installed, justUpdated: installed });
    return { version: release.version, restarted: startApp(root), needsRestart: restartNeeded };
  }

  /** The version kept as backup by the last install, or "". */
  function backupVersion() {
    const b = path.join(updaterDir(Orbit.extensionPath()), "backup");
    if (!fs.existsSync(path.join(b, "CSXS", "manifest.xml"))) return "";
    for (const f of [backupMarker(path.dirname(b)), path.join(b, ".orbitit-version")]) {
      try { const v = fs.readFileSync(f, "utf8").trim(); if (v) return v; } catch (e) { }
    }
    return "?";
  }

  async function restore(step) {
    step = step || (() => { });
    const root = Orbit.extensionPath(), base = updaterDir(root);
    const backup = path.join(base, "backup"), staging = path.join(base, "staging");
    const target = backupVersion();
    if (!target) throw err("noBackup");
    let restartNeeded = false;
    try { restartNeeded = needsRestart(fs.readFileSync(path.join(root, "CSXS", "manifest.xml"), "utf8"), fs.readFileSync(path.join(backup, "CSXS", "manifest.xml"), "utf8")); } catch (e) { }
    assertWritable(root);
    step("closing");
    lock(true);
    try {
      if (!(await stopApp())) throw err("appBusy");
      step("applying");
      rmTree(staging, base);
      fs.renameSync(backup, staging);
      try { fs.unlinkSync(path.join(staging, ".orbitit-version")); } catch (e) { }   // left by 0.7.x
      swapOrCopy(root, staging, backup);     // the version being replaced becomes the backup
      try { fs.writeFileSync(backupMarker(base), folderVersion(backup)); } catch (e) { }
    } finally { lock(false); }
    const restored = { version: target, from: Orbit.version, at: Date.now(), needsRestart: restartNeeded, restored: true };
    writeState({ latest: null, justUpdated: restored });
    return { version: target, restarted: startApp(root), needsRestart: restartNeeded };
  }

  // --- installing EDITKIT (free, by the same author) ---------------------------------------------
  // Same rules as an OrbitIt update: EDITKIT's public channel, HTTPS from GitHub, exact size and
  // SHA-256, safe paths, and the package must be EDITKIT (its bundle id) and signed. It goes to the
  // folder EDITKIT's own installer uses (%APPDATA%\Adobe\CEP\extensions\EditKit). After Effects
  // lists a new extension only after a restart, so that is the one step left to the user.
  const EK_MANIFEST = "https://raw.githubusercontent.com/zickfx/editkit-updates/main/version.json";
  const EK_BUNDLE = "zickfx.com.editkit", EK_FOLDER = "EditKit";

  function parseEditkitManifest(buf) {
    let m;
    try { m = JSON.parse(String(buf).replace(/^﻿/, "")); } catch (e) { throw err("badManifest"); }
    const pkg = m && (m.package || { url: m.url, bytes: m.bytes, sha256: m.sha256 });
    if (!m || m.schema !== 1 || m.product !== "com.zick.editkit.panel" || !/^\d+\.\d+\.\d+$/.test(String(m.version || ""))) throw err("badManifest");
    if (!pkg || typeof pkg.url !== "string" || !(pkg.bytes > 0 && pkg.bytes <= MAX_PACKAGE) || !/^[0-9a-f]{64}$/i.test(String(pkg.sha256 || ""))) throw err("badManifest");
    checkUrl(pkg.url, "package");
    return { version: m.version, url: pkg.url, bytes: Math.floor(pkg.bytes), sha256: String(pkg.sha256).toLowerCase() };
  }

  function validateEditkit(files) {
    const manifest = files["CSXS/manifest.xml"];
    if (!manifest || manifest.toString("utf8").indexOf('ExtensionBundleId="' + EK_BUNDLE + '"') < 0) throw err("badArchive", "not EDITKIT");
    if (!files["META-INF/signatures.xml"]) throw err("badArchive", "EDITKIT not signed");
  }

  /** Downloads and installs EDITKIT. step(key) reports progress. Resolves {version, already}. */
  async function installEditkit(step) {
    step = step || (() => { });
    const ek = Orbit.editkit;
    if (ek.refresh) ek.refresh();
    if (ek.installed()) return { version: "", already: true };
    const crypto = req("crypto"), root = Orbit.extensionPath(), base = updaterDir(root);
    const extDir = path.dirname(root), dest = path.join(extDir, EK_FOLDER);
    step("checking");
    const release = parseEditkitManifest(await fetcher(EK_MANIFEST, "manifest", MAX_MANIFEST, 3));
    step("downloading");
    const buf = await fetcher(release.url, "package", MAX_PACKAGE, 5);
    step("verifying");
    if (buf.length !== release.bytes) throw err("badSize", buf.length + " != " + release.bytes);
    if (crypto.createHash("sha256").update(buf).digest("hex") !== release.sha256) throw err("checksum");
    const files = signedLayout(unzip(buf));
    validateEditkit(files);
    assertWritable(root);
    step("extracting");
    const staging = path.join(base, "editkit-staging");
    fs.mkdirSync(base, { recursive: true });
    rmTree(staging, base);
    writeFiles(files, staging);
    step("applying");
    // a folder with that name that is not a working EDITKIT (installed() found none) is kept aside, never deleted
    if (fs.existsSync(dest)) {
      const aside = path.join(base, "editkit-previous-" + Date.now());
      try { fs.renameSync(dest, aside); } catch (e) { rmTree(staging, base); throw err(/EBUSY|EPERM|EACCES|ENOTEMPTY/.test(String(e.code)) ? "filesLocked" : "swapFailed", String(e.code || e)); }
    }
    try { fs.renameSync(staging, dest); }
    catch (e) {
      try { copyTree(staging, dest); rmTree(staging, base); }
      catch (e2) { throw err(e2 && e2.code === "ENOSPC" ? "storage" : "swapFailed", String(e2.code || e2)); }
    }
    if (ek.refresh) ek.refresh();
    writeState({ editkitInstalled: { version: release.version, at: Date.now() } });
    return { version: release.version, already: false };
  }
  /** The EDITKIT invitation: closed by the user (for 30 days), or EDITKIT installed by OrbitIt and waiting for an AE restart. */
  function editkitOfferHidden() { const t = readState().editkitOfferClosed; return !!t && Date.now() - t < 30 * DAY; }
  function closeEditkitOffer() { writeState({ editkitOfferClosed: Date.now() }); }

  // --- hot fixes ("arreglos en caliente", see js/boot.js) -----------------------------------------
  // patches.json in the update channel: { schema: 1, patches: [{ entry: "<JSON text>", sig: "<base64>" }] }.
  // entry = { product: "com.orbitit", version, seq, id, at, notes: {es, en},
  //           files: { "js/editor.js": { url, bytes, sha256 }, … } }   (files {} = go back to no fix)
  // Only the highest seq for this exact version counts. Files are checked like a package (HTTPS from
  // GitHub, exact size and SHA-256), saved in %APPDATA%\OrbitIt\patches\<version>\<seq>\ and turned on
  // by writing patches\active.json, which boot.js checks again on every load.
  const MAX_PATCH = 16 * 1024 * 1024;
  const Boot = () => global.OrbitBoot || null;
  function activePatchOnDisk() {
    const B = Boot();
    if (!B) return null;
    try { const a = Orbit.readJsonFile(path.join(B.patchDir, "active.json")); const e = B.verifyEntry(a.entry, a.sig); return e && e.version === Orbit.version ? e : null; } catch (e) { return null; }
  }
  /** The hot fix in use (as loaded by this page) or null. */
  function activePatch() { const B = Boot(); return B && B.active && B.active.version === Orbit.version ? B.active : null; }
  function writeActive(obj) {
    const B = Boot(), file = path.join(B.patchDir, "active.json");
    fs.mkdirSync(B.patchDir, { recursive: true });
    if (!obj) { try { fs.unlinkSync(file); } catch (e) { } return; }
    fs.writeFileSync(file + ".tmp", JSON.stringify(obj));
    fs.renameSync(file + ".tmp", file);
  }
  /** Removes the folders of hot fixes that are not in use any more. */
  function cleanPatches(keepVersion, keepSeq) {
    const B = Boot();
    let dirs = [];
    try { dirs = fs.readdirSync(B.patchDir); } catch (e) { return; }
    for (const v of dirs) {
      const vd = path.join(B.patchDir, v);
      if (!/^\d+\.\d+\.\d+$/.test(v)) continue;
      for (const s of (v === keepVersion ? fs.readdirSync(vd) : [null])) {
        if (s !== null && s === String(keepSeq)) continue;
        try { rmTree(s === null ? vd : path.join(vd, s), B.patchDir); } catch (e) { }
      }
    }
  }
  /** Looks for a newer hot fix for this version and applies it. Resolves null (nothing to do) or
      { entry, exe } (exe: OrbitIt.exe changed, restart it). The caller reloads the pages. */
  async function applyPatches() {
    const B = Boot(), url = (services().updates || {}).patches;
    if (!B || !url) return null;
    let list;
    try { list = JSON.parse(String(await fetcher(url, "manifest", 256 * 1024, 3)).replace(/^\uFEFF/, "")); }
    catch (e) { if (e.code === "notFound") return null; throw e.code ? e : err("badManifest"); }
    if (!list || list.schema !== 1 || !Array.isArray(list.patches)) throw err("badManifest");
    let best = null;
    for (const p of list.patches.slice(0, 200)) {
      const e = p && B.verifyEntry(p.entry, p.sig);
      if (e && e.version === Orbit.version && (!best || e.seq > best.e.seq)) best = { e, p };
    }
    const cur = activePatchOnDisk(), curSeq = cur ? cur.seq : (readState().patchSeq || 0);
    if (!best || best.e.seq <= curSeq) return null;
    const e = best.e, rels = Object.keys(e.files), crypto = req("crypto");
    const dir = path.join(B.patchDir, e.version, String(e.seq));
    let total = 0;
    for (const rel of rels) {
      const f = e.files[rel];
      if (!B.safeRel(rel) || !f || typeof f.url !== "string" || !(f.bytes > 0) || !/^[0-9a-f]{64}$/.test(f.sha256 || "")) throw err("badManifest", rel);
      checkUrl(f.url, "package");
      total += f.bytes;
      if (total > MAX_PATCH) throw err("tooBig");
    }
    for (const rel of rels) {
      const f = e.files[rel], abs = path.join(dir, ...rel.split("/"));
      try { if (crypto.createHash("sha256").update(fs.readFileSync(abs)).digest("hex") === f.sha256) continue; } catch (x) { }
      const buf = await fetcher(f.url, "package", f.bytes + 1, 5);
      if (buf.length !== f.bytes) throw err("badSize", rel);
      if (crypto.createHash("sha256").update(buf).digest("hex") !== f.sha256) throw err("checksum", rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, buf);
    }
    const exe = rels.some((r) => r.startsWith("bin/")) || !!(cur && Object.keys(cur.files).some((r) => r.startsWith("bin/")));
    writeActive(rels.length ? { entry: best.p.entry, sig: best.p.sig } : null);
    writeState({ patchSeq: e.seq, justPatched: { seq: e.seq, id: e.id || "", version: e.version, removed: !rels.length, notes: e.notes || {}, at: Date.now() } });
    cleanPatches(e.version, rels.length ? e.seq : -1);
    return { entry: e, exe };
  }
  /** "Remove the fix" in App: back to the files of this version (until a newer fix arrives). */
  function removePatch() {
    const cur = activePatchOnDisk();
    if (!cur) return false;
    writeActive(null);
    writeState({ patchSeq: cur.seq });
    return Object.keys(cur.files).some((r) => r.startsWith("bin/"));
  }
  /** What to tell the user after a fix was applied, once. */
  function takeJustPatched() {
    const j = readState().justPatched;
    if (!j || j.version !== Orbit.version) return null;
    writeState({ justPatched: null });
    return j;
  }

  // --- reload without restarting After Effects ------------------------------------------------
  const RELOAD_EVENT = "com.orbitit.reload";

  /** Evaluates host.jsx again so ExtendScript runs the new code. */
  function reloadHost() {
    const file = Orbit.resolve("jsx/host.jsx").replace(/\\/g, "/");
    return new Promise((resolve) => {
      try { global.__adobe_cep__.evalScript("try{$.evalFile(new File(" + JSON.stringify(file) + "));'ok'}catch(e){String(e)}", (r) => resolve(r)); }
      catch (e) { resolve(String(e)); }
    });
  }

  /** Tells every OrbitIt page (the invisible bridge too) to reload with the new files. */
  async function reloadAll(why) {
    try {
      const CSEvent = global.CSEvent;
      const data = JSON.stringify({ why: why || "update", at: Date.now() });
      // some CEP builds only deliver events that name the host app (the bridge has no CSInterface):
      // send both shapes; onReload ignores the second copy
      let appId = "AEFT", extId = "";
      try { appId = JSON.parse(global.__adobe_cep__.getHostEnvironment()).appId || appId; } catch (e) { }
      try { extId = global.__adobe_cep__.getExtensionId(); } catch (e) { }
      if (CSEvent) { const ev = new CSEvent(RELOAD_EVENT, "APPLICATION"); ev.data = data; global.__adobe_cep__.dispatchEvent(ev); }
      else global.__adobe_cep__.dispatchEvent({ type: RELOAD_EVENT, scope: "APPLICATION", appId: "", extensionId: "", data });
      try { global.__adobe_cep__.dispatchEvent({ type: RELOAD_EVENT, scope: "APPLICATION", appId, extensionId: extId, data }); } catch (e) { }
    } catch (e) { }
    await reloadHost();
    return true;
  }

  /** Called by a page: runs fn (its own cleanup + location.reload) when an update asks for it. */
  function onReload(fn) {
    let last = "";
    try { global.__adobe_cep__.addEventListener(RELOAD_EVENT, (ev) => { const d = String((ev && ev.data) || ""); if (d && d === last) return; last = d; try { fn(ev); } catch (e) { } }); } catch (e) { }
  }

  /** What to tell the user after an install/restore, once. */
  function takeJustUpdated() {
    const st = readState(), j = st.justUpdated;
    if (!j || j.version !== Orbit.version) { if (j && Date.now() - (j.at || 0) > 600000) writeState({ justUpdated: null }); return null; }
    writeState({ justUpdated: null });
    return j;
  }

  // --- errors shown with a support code (same idea as EDITKIT's EK-UPD-*) ------------------------
  function failure(e, phase) {
    const c = String(e && e.code || "");
    if (c === "timeout" || c === "ETIMEDOUT") return { key: "timeout", code: "OI-UPD-TIMEOUT" };
    if (c === "network" || c === "notFound") return { key: phase === "check" ? "network" : "download", code: "OI-UPD-DOWNLOAD" };
    if (c === "noChannel") return { key: "noChannel", code: "OI-UPD-CHANNEL" };
    if (c === "badManifest" || c === "badUrl") return { key: "badManifest", code: "OI-UPD-MANIFEST" };
    if (c === "checksum" || c === "badSize") return { key: "checksum", code: "OI-UPD-CHECKSUM" };
    if (c === "tooBig") return { key: "tooBig", code: "OI-UPD-SIZE" };
    if (c === "badArchive") return { key: "badArchive", code: "OI-UPD-PACKAGE" };
    if (c === "noWrite") return { key: "noWrite", code: "OI-UPD-PERMISSION" };
    if (c === "storage" || c === "ENOSPC") return { key: "storage", code: "OI-UPD-STORAGE" };
    if (c === "filesLocked") return { key: "filesLocked", code: "OI-UPD-LOCKED" };
    if (c === "appBusy") return { key: "appBusy", code: "OI-UPD-APP" };
    if (c === "swapFailed") return { key: "swapFailed", code: "OI-UPD-SWAP" };
    if (c === "noBackup") return { key: "noBackup", code: "OI-UPD-BACKUP" };
    return { key: "unknown", code: "OI-UPD-UNKNOWN" };
  }
  const releasesPage = () => RELEASES_PAGE;

  // --- automatic error reports (only with the user's permission) --------------------------------
  // Errors are queued from three places: the panel and the bridge (uncaught JavaScript errors) and
  // OrbitIt.exe ("unhandled"/"fatal" entries of orbitit.log). Nothing leaves the computer until the
  // user says yes (state.reports === true). Each error is sent once per version (fingerprint), at
  // most REPORTS_PER_DAY a day, through the same endpoint as suggestions (type "crash"), cleaned
  // like a bug report: no user or computer name, no paths, no project.
  const REPORTS_PER_DAY = 3, REPORT_QUEUE_MAX = 10;
  const queueFile = () => path.join(Orbit.dataDir, "error-reports.json");
  function readQueue() { try { const q = Orbit.readJsonFile(queueFile()); return Array.isArray(q) ? q : []; } catch (e) { return []; } }
  function writeQueue(q) { try { fs.mkdirSync(Orbit.dataDir, { recursive: true }); fs.writeFileSync(queueFile(), JSON.stringify(q.slice(-REPORT_QUEUE_MAX), null, 1)); } catch (e) { } }
  /** true (send), false (never) or null (not asked yet). */
  // On unless the person turned it off (App › Sugerencias); the panel says so once (privacy notice).
  function reportConsent() { return readState().reports !== false; }
  function setReportConsent(on) { writeState({ reports: !!on }); if (!on) writeQueue([]); }
  function fingerprint(source, message) {
    const first = String(message || "").split(/\r?\n/)[0].replace(/\d+/g, "#").slice(0, 200);
    return req("crypto").createHash("sha1").update(Orbit.version + "|" + source + "|" + first).digest("hex").slice(0, 16);
  }
  /** Queues an error (deduplicated). Returns true when it is new. */
  // Only real bugs are reported. Action notices ("select keyframes…") never get here, and these
  // come from the user's network or the browser, not from something we can fix.
  const NOISE = /^Script error\.?$|Failed to fetch|NetworkError|network (error|timeout)|ResizeObserver loop|E(CONNREFUSED|CONNRESET|TIMEDOUT|NOTFOUND|AI_AGAIN|HOSTUNREACH|NETUNREACH|PIPE)|socket hang up|getaddrinfo|AbortError|aborted|timed? ?out|ENOSPC|EPERM|EBUSY|EACCES/i;
  function isNoise(msg) { return NOISE.test(String(msg || "")); }
  function recordError(source, message, stack) {
    try {
      const msg = String(message || "").trim();
      if (!msg || isNoise(msg)) return false;
      writeState({ errCount: (readState().errCount || 0) + 1 });   // for the anonymous usage count (only a number)
      if (reportConsent() === false) return false;
      const fp = fingerprint(source, msg), st = readState();
      if ((st.reportedFps || []).indexOf(fp) >= 0) return false;
      const q = readQueue();
      if (q.some((x) => x.fp === fp)) return false;
      q.push({ fp, source: String(source).slice(0, 20), message: msg.slice(0, 600), stack: String(stack || "").slice(0, 3000), version: Orbit.version, at: Date.now() });
      writeQueue(q);
      return true;
    } catch (e) { return false; }
  }
  function pendingReports() { return readQueue().length; }

  // ---- anonymous usage count (only with permission): once a day, a random id that says nothing about
  // the person, the OrbitIt / After Effects / Windows versions, the language and how many times the wheel
  // was opened and how many errors happened since the last count. Tells which versions are in use and
  // how OrbitIt does on each After Effects version.
  function usageConsent() { return readState().usage !== false; }
  function setUsageConsent(on) { writeState({ usage: !!on }); }
  function installId() {
    let id = readState().installId;
    if (!/^[0-9a-f]{20}$/.test(id || "")) { id = req("crypto").randomBytes(10).toString("hex"); writeState({ installId: id }); }
    return id;
  }
  function wheelBook() { try { return Orbit.readJsonFile(path.join(Orbit.dataDir, "bitacora.json")) || {}; } catch (e) { return {}; } }
  /** The payload of the next count (also shown to the person: nothing else is sent). */
  function usagePayload(aeVersion, language) {
    const st = readState(), book = wheelBook(), opens = book.opens || 0, runs = book.runs || 0;
    return {
      id: installId(), version: Orbit.version, channel: betaEnabled() ? "beta" : "stable",
      ae: String(aeVersion || "").slice(0, 20), os: process.platform + " " + req("os").release(), language: String(language || "").slice(0, 10),
      opens: Math.max(0, opens - (st.pingOpens || 0)), runs: Math.max(0, runs - (st.pingRuns || 0)), errors: st.errCount || 0,
    };
  }
  /** Sends the daily count when it is due. Resolves true when one was sent. */
  async function usagePing(aeVersion, language) {
    if (!usageConsent()) return false;
    const st = readState();
    if (st.lastPing && Date.now() - st.lastPing < 20 * 3600 * 1000) return false;
    const fb = services().feedback || {}, url = fb.ping || String(fb.endpoint || "").replace(/feedback$/, "ping");
    const p = usagePayload(aeVersion, language), book = wheelBook();
    const r = await postJson(url, p);
    if (!r.ok) return false;
    writeState({ lastPing: Date.now(), pingOpens: book.opens || 0, pingRuns: book.runs || 0, errCount: Math.max(0, (readState().errCount || 0) - p.errors) });
    return true;
  }
  /** Unhandled/fatal entries the exe wrote to orbitit.log since the last look. */
  function scanAppLog() {
    let text = "";
    try { text = fs.readFileSync(path.join(Orbit.dataDir, "orbitit.log"), "utf8"); } catch (e) { return 0; }
    const since = readState().logScanAt || 0, lines = text.split(/\r?\n/);
    let found = 0, last = since;
    for (let i = 0; i < lines.length; i++) {
      const m = /^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}) ERR  (unhandled|fatal): (.*)$/.exec(lines[i]);
      if (!m) continue;
      const at = Date.parse(m[1].replace(" ", "T"));
      if (!(at > since)) continue;
      last = Math.max(last, at);
      const stack = [];
      for (let j = i + 1; j < lines.length && !/^\d{4}-\d\d-\d\d /.test(lines[j]) && stack.length < 40; j++) stack.push(lines[j]);
      if (recordError("app:" + m[2], m[3], stack.join("\n"))) found++;
    }
    writeState({ logScanAt: last || Date.now() });
    return found;
  }
  /** Sends what is queued (with permission). host: "After Effects 25.x". Resolves the number sent. */
  async function flushReports(host, language) {
    if (!reportConsent()) return 0;
    const q = readQueue();
    if (!q.length) return 0;
    const st = readState(), day = new Date().toISOString().slice(0, 10);
    let sentToday = st.reportsDay === day ? st.reportsSent || 0 : 0, sent = 0;
    const fps = (st.reportedFps || []).slice(-100), keep = [];
    let who = {};
    try { const os = Orbit.nodeRequire("os"); who = { user: os.userInfo().username, host: os.hostname() }; } catch (e) { }
    for (const r of q) {
      if (sentToday >= REPORTS_PER_DAY || r.version !== Orbit.version) { if (r.version === Orbit.version) keep.push(r); continue; }
      const res = await sendFeedback({
        type: "crash", message: cleanLog("[" + r.source + "] " + r.message, who).padEnd(10, "."), host: host || "After Effects", language: language || "",
        diagnostics: cleanLog(r.stack, who).slice(0, 1500) + "\n--\n" + diagnostics(20),
      });
      if (res.ok) { sent++; sentToday++; fps.push(r.fp); }
      else if ((r.tries || 0) < 20) keep.push(Object.assign(r, { tries: (r.tries || 0) + 1 }));   // try again later (offline, busy, or a server that doesn't know "crash" yet)
    }
    writeQueue(keep);
    writeState({ reportsDay: day, reportsSent: sentToday, reportedFps: fps });
    return sent;
  }
  /** Catches uncaught errors of a page (the panel or the bridge). */
  function watchErrors(source) {
    try {
      global.addEventListener("error", (e) => recordError(source, e.message || String(e.error || "error"), (e.error && e.error.stack) || (e.filename ? e.filename.replace(/^.*[\/]/, "") + ":" + e.lineno : "")));
      global.addEventListener("unhandledrejection", (e) => { const r = e.reason; recordError(source, (r && r.message) || String(r), r && r.stack); });
    } catch (e) { }
  }

  // --- news (messages.json), validated like EDITKIT's remote messages ----------------------------
  const NEWS_HOST_OK = (h) => h === "zickfx.com" || h.endsWith(".zickfx.com") || h === "github.com" || h === "discord.com" || h === "t.me";
  function localized(v, max) {
    if (typeof v === "string") v = { es: v };
    if (!v || typeof v !== "object" || Array.isArray(v)) return null;
    const out = {}; let n = 0;
    for (const k of Object.keys(v)) {
      const t = v[k];
      if (!/^[A-Za-z]{2,3}([-_][A-Za-z]{2,4})?$/.test(k) || typeof t !== "string" || !t.trim() || t.length > max || /[<>\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(t)) return null;
      out[k] = t.trim(); if (++n > 12) return null;
    }
    return n ? out : null;
  }
  function newsUrlOk(u) {
    try { const x = new URL(u); return x.protocol === "https:" && NEWS_HOST_OK(x.hostname.toLowerCase()) && u.length <= 500; } catch (e) { return false; }
  }
  /** Keeps the valid messages of a feed; a bad message is skipped, a bad feed gives []. */
  function parseNews(buf) {
    let f;
    try { f = JSON.parse(String(buf).replace(/^﻿/, "")); } catch (e) { return []; }
    if (!f || f.schema !== 1 || f.product !== "com.orbitit" || !Array.isArray(f.messages)) return [];
    const out = [], seen = {};
    for (const m of f.messages.slice(0, 50)) {
      if (!m || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(String(m.id || ""))) continue;
      const rev = m.revision === undefined ? 1 : Number(m.revision);
      if (!(rev >= 1 && rev <= 1e6 && Math.floor(rev) === rev)) continue;
      const exp = Date.parse(m.expiresAt), start = m.startsAt ? Date.parse(m.startsAt) : null;
      if (!isFinite(exp) || (start !== null && !isFinite(start)) || (start !== null && exp <= start)) continue;
      const title = localized(m.title, 90), body = m.body ? localized(m.body, 800) : null;
      if (!title) continue;
      let action = null;
      if (m.action) { const label = localized(m.action.label, 48); if (!label || !newsUrlOk(m.action.url)) continue; action = { label, url: m.action.url }; }
      if (m.minVersion && !/^\d+\.\d+\.\d+$/.test(m.minVersion)) continue;
      if (m.maxVersion && !/^\d+\.\d+\.\d+$/.test(m.maxVersion)) continue;
      const key = m.id + ":" + rev; if (seen[key]) continue; seen[key] = true;
      out.push({ id: m.id, revision: rev, key, priority: m.priority === "important" ? 1 : 0, publishedAt: Date.parse(m.publishedAt) || 0,
        startsAt: start, expiresAt: exp, minVersion: m.minVersion || "", maxVersion: m.maxVersion || "", title, body, action });
    }
    return out;
  }
  /** The message to show now (not dismissed, in date and version range), or null. */
  function pickNews(list, now) {
    now = now || Date.now();
    const dismissed = readState().dismissedNews || {};
    const ok = (list || []).filter((m) => !dismissed[m.key] && now < m.expiresAt && (m.startsAt === null || now >= m.startsAt)
      && (!m.minVersion || cmpVersion(Orbit.version, m.minVersion) >= 0) && (!m.maxVersion || cmpVersion(Orbit.version, m.maxVersion) <= 0));
    ok.sort((a, b) => (b.priority - a.priority) || (b.publishedAt - a.publishedAt));
    return ok[0] || null;
  }
  async function fetchNews() {
    const url = (services().updates || {}).messages;
    if (!url) return [];
    let list = [];
    try { list = parseNews(await fetcher(url, "manifest", MAX_FEED, 3)); } catch (e) { return (readState().news || []); }
    writeState({ news: list, newsAt: Date.now() });
    return list;
  }
  function currentNews() { return pickNews(readState().news || []); }
  function dismissNews(key) { const d = Object.assign({}, readState().dismissedNews || {}); d[key] = Date.now(); writeState({ dismissedNews: d }); }

  // --- suggestions ---------------------------------------------------------------------------
  // What a bug report attaches: the newest 40 lines of orbitit.log and 10 of editkit.log, each cut at
  // 240 characters, at most 3000 characters in all (the feedback service keeps 3500).
  const DIAG_LINES = 40, DIAG_EDITKIT_LINES = 10, DIAG_LINE_CHARS = 240, DIAG_MAX = 3000;

  /** A log text without personal data. File paths keep only their extension ("….aep"); URLs (webhooks,
      tokens in queries), e-mails, long tokens and the user's and computer's names become "…".
      who = { user, host }: the names to hide (diagnostics passes the real ones, the tests their own). */
  function cleanLog(text, who) {
    const ext = (p) => { const m = /\.([A-Za-z0-9]{1,8})$/.exec(p); return "…" + (m ? "." + m[1] : ""); };
    let s = String(text == null ? "" : text);
    s = s.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, "[url]");
    s = s.replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "…@…");
    // Windows (C:\… or C:/…) and network (\\server\…) paths; folders may have spaces, the last part may not
    s = s.replace(/(?:[A-Za-z]:|\\\\[^\\\/\s"'<>|]+)[\\\/](?:[^\\\/\r\n"'<>|:*?]+[\\\/])*(?:[^\\\/\r\n"'<>|:*?]*?\.[A-Za-z0-9]{1,8}(?=[\s"'<>|:,;)]|$)|[^\\\/\s"'<>|:*?]*)/gm, ext);
    // macOS and Linux home, volume and temporary folders
    s = s.replace(/(^|[\s"'(=:])\/(?:Users|home|Volumes|private|var|tmp|mnt|media)\/(?:[^\/\r\n"'<>|:*?]+\/)*[^\/\s"'<>|:*?]*/g, (m, pre) => pre + ext(m.slice(pre.length)));
    s = s.replace(/\b[A-Za-z0-9_-]{32,}\b/g, "…");
    for (const name of [who && who.user, who && who.host])
      if (name && String(name).length >= 2) s = s.replace(new RegExp(String(name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "…");
    return s;
  }

  /** The recent log for a bug report, cleaned (see cleanLog) and bounded. */
  function diagnostics(maxLines) {
    let who = {};
    try { const os = Orbit.nodeRequire("os"); who = { user: os.userInfo().username, host: os.hostname() }; } catch (e) { }
    const env = (typeof process !== "undefined" && process.env) || {};
    if (!who.user) who.user = env.USERNAME || env.USER || "";
    if (!who.host) who.host = env.COMPUTERNAME || "";
    const tail = (file, n) => { try { return fs.readFileSync(path.join(Orbit.dataDir, file), "utf8").split(/\r?\n/).filter(Boolean).slice(-n); } catch (e) { return []; } };
    const lines = tail("orbitit.log", maxLines || DIAG_LINES).concat(tail("editkit.log", DIAG_EDITKIT_LINES))
      .map((l) => { const c = cleanLog(l, who); return c.length > DIAG_LINE_CHARS ? c.slice(0, DIAG_LINE_CHARS) + "…" : c; });
    while (lines.length > 1 && lines.join("\n").length > DIAG_MAX) lines.shift();   // drop the oldest first
    return lines.join("\n").slice(-DIAG_MAX);
  }

  function sendFeedback(payload) { return postJson((services().feedback || {}).endpoint, payload); }
  /** POSTs {product, pluginVersion, ...payload} as JSON. Resolves {ok, id} or {ok:false, code}. */
  function postJson(endpoint, payload) {
    const fb = services().feedback || {};
    const limit = Number(fb.timeoutMs) || 20000;
    return new Promise((resolve) => {
      let finished = false, r = null;
      const deadline = setTimeout(() => { try { if (r) r.destroy(); } catch (e) { } done({ ok: false, code: "network" }); }, limit + 2000);
      function done(v) { if (finished) return; finished = true; clearTimeout(deadline); resolve(v); }
      try {
        const target = endpoint ? String(endpoint) : "";
        if (!target || !/^https:\/\/[^/\s]+\//i.test(target)) { done({ ok: false, code: "unavailable" }); return; }
        const body = Buffer.from(JSON.stringify(Object.assign({ product: "orbitit", pluginVersion: Orbit.version }, payload)), "utf8");
        // The URL goes in as plain text on purpose: inside CEP, `URL` is the browser's class, which Node's
        // https.request does not recognise. It took it as an options object and never called back, so the
        // form stayed on "Sending". A string is understood by every Node version.
        r = req("https").request(target, { method: "POST", headers: { "Content-Type": "application/json", "Content-Length": body.length, "User-Agent": "OrbitIt/" + Orbit.version } }, (res) => {
          let text = ""; res.setEncoding("utf8");
          res.on("data", (c) => { if (text.length < 4000) text += c; });
          res.on("error", () => done({ ok: false, code: "network" }));
          res.on("end", () => {
            let j = {}; try { j = JSON.parse(text); } catch (e) { }
            if ((res.statusCode === 202 || res.statusCode === 200) && j.ok) done({ ok: true, id: j.id || "" });
            else done({ ok: false, code: res.statusCode === 429 ? "rateLimited" : res.statusCode >= 500 ? "unavailable" : "invalid" });
          });
        });
        r.setTimeout(limit, () => { try { r.destroy(); } catch (e) { } done({ ok: false, code: "network" }); });
        r.on("error", () => done({ ok: false, code: "network" }));
        r.end(body);
      } catch (e) { done({ ok: false, code: "network" }); }
    });
  }

  Orbit.updates = {
    services, check, install, restore, backupVersion, betaEnabled, setBeta, pending, revoked, snoozed, snooze, notesFor,
    due, readState, writeState, cmpVersion, stopApp, startApp, killListener, locked, diagnostics, cleanLog, sendFeedback,
    reloadAll, reloadHost, onReload, takeJustUpdated, failure, releasesPage,
    fetchNews, currentNews, dismissNews, RELOAD_EVENT,
    installEditkit, editkitOfferHidden, closeEditkitOffer,
    applyPatches, activePatch, removePatch, takeJustPatched,
    reportConsent, setReportConsent, usageConsent, setUsageConsent, usagePayload, usagePing, installId, recordError, pendingReports, scanAppLog, flushReports, watchErrors,
    _test: { parseRevoked, offered, parseEditkitManifest, validateEditkit, unzip, signedLayout, validatePackage, parseManifest, parseNews, pickNews, manifestKey, needsRestart, swapInPlace, safeName,
      setFetcher: (f) => { fetcher = f || httpsGet; }, setHttps: (h) => { httpsOverride = h || null; } },
  };
})(typeof window !== "undefined" ? window : global);
