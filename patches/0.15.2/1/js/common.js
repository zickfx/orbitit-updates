/* OrbitIt — helpers shared by the bridge and the editor panel (CEP, Node enabled). */
(function (global) {
  "use strict";
  const nodeRequire = global.cep_node ? global.cep_node.require : global.require;
  const fs = nodeRequire("fs");
  const path = nodeRequire("path");
  const os = nodeRequire("os");

  const cep = global.__adobe_cep__;

  function extensionPath() {
    let p = decodeURI(cep.getSystemPath("extension"));
    p = p.replace(/^file:\/{2,3}/, "");
    if (process.platform === "win32") p = p.replace(/^\/([A-Za-z]:)/, "$1");
    return path.normalize(p);
  }

  /** Path of a file of the extension ("jsx/host.jsx"): the hot-fixed copy when one is active (js/boot.js). */
  function resolve(rel) { return global.OrbitBoot ? global.OrbitBoot.resolve(rel) : path.join(extensionPath(), ...String(rel).split("/")); }

  function evalScript(code) {
    return new Promise((resolve) => cep.evalScript(code, (r) => resolve(r)));
  }

  async function evalJson(code) {
    const r = await evalScript(code);
    try { return JSON.parse(r); } catch (e) { throw new Error("ExtendScript: " + r); }
  }

  /** Calls into host.jsx, (re)loading it first if AE reset its ExtendScript engine —
      which happens e.g. right after startup, wiping globals loaded via ScriptPath. ScriptPath (read by AE,
      not by us) always loads the extension's own host.jsx, also each time a page opens: with a hot fix
      active, OrbitIt.src says whether the fixed copy is the one running. */
  function host(call) {
    const file = resolve("jsx/host.jsx").replace(/\\/g, "/");
    const own = path.join(extensionPath(), "jsx", "host.jsx").replace(/\\/g, "/");
    const f = JSON.stringify(file), src = JSON.stringify(file === own ? "" : file);
    return evalJson(`((typeof OrbitIt === "undefined" || (OrbitIt.src || "") !== ${src}) && ($.evalFile(new File(${f})), OrbitIt.src = ${src}), ${call})`);
  }

  const dataDir = process.platform === "win32"
    ? path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "OrbitIt")
    : path.join(os.homedir(), "Library", "Application Support", "OrbitIt");
  const configPath = path.join(dataDir, "config.json");

  // Antivirus, backup and sync tools (and OrbitIt.exe reading it) can hold a file for a moment:
  // reads and renames retry a few times on those errors instead of failing at once.
  const BUSY = /^(EBUSY|EPERM|EACCES)$/;
  function sleepSync(ms) { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch (e) { const end = Date.now() + ms; while (Date.now() < end) { } } }
  function retryBusy(fn) {
    for (let i = 0; ; i++) {
      try { return fn(); }
      catch (e) { if (i >= 7 || !e || !BUSY.test(e.code)) throw e; sleepSync(40 * (i + 1)); }
    }
  }
  function readJsonFile(p) { return JSON.parse(retryBusy(() => fs.readFileSync(p, "utf8")).replace(/^\uFEFF/, "")); }

  function defaultConfig() { return readJsonFile(resolve("shared/default-config.json")); }

  const NEW_CONTEXTS_2 = ["layers.multi", "prop", "prop.position", "viewer.comp", "viewer.layer", "layer.camera", "layer.text", "project.items"];
  const hasAction = (items, action) => (items || []).some((it) => it && (it.action === action || hasAction(it.items, action)));
  /** An entry by id anywhere in a menu, folders included (the defaults group entries into folders since 0.15). */
  const findDeepAction = (items, action) => { for (const it of items || []) { if (!it) continue; if (it.action === action) return it; const d = findDeepAction(it.items, action); if (d) return d; } return null; };
  const findDeep = (items, id) => { for (const it of items || []) { if (!it) continue; if (it.id === id) return it; const d = findDeep(it.items, id); if (d) return d; } return null; };
  // EDITKIT entries per context (0.5.0). [catalog id, es, en, icon, entry if not {id}]
  const EK_CONTEXTS = {
    keys: { items: [
      ["ease.preset.snappy", "Snappy", "Snappy", "spline"],
      ["ease.preset.sine-inout", "Sine InOut", "Sine InOut", "spline"],
      ["ease.preset.quad-inout", "Quad InOut", "Quad InOut", "spline"],
      ["ease.invert", "Invertir curva", "Invert curve", "flip-horizontal-2"],
      ["time.reverseCopy", "Copiar invertido", "Copy reversed", "copy"],
      ["time.scaleHalf", "Duración ×½", "Half duration", "minimize-2"],
      ["time.scaleDouble", "Duración ×2", "Double duration", "maximize-2"],
      ["time.bake", "Expresión a keyframes", "Bake expression", "braces"] ] },
    "layers.multi": { items: [
      ["quick.stackHorizontal", "Apilar en horizontal", "Stack horizontally", "columns-3"],
      ["quick.stackVertical", "Apilar en vertical", "Stack vertically", "rows-3"],
      ["quick.matchSize", "Igualar tamaño", "Match size", "scaling"],
      ["layer.parentNullFit", "Nulo padre ajustado", "Fitted parent null", "box"],
      ["comp.precomposeAll", "Precomponer en una", "Precompose together", "layers"],
      ["order.selection", "Ordenar por selección", "Order by selection", "list-ordered"],
      ["order.reverse", "Invertir orden", "Reverse order", "arrow-down-wide-narrow"],
      ["order.random", "Ordenar al azar", "Shuffle order", "sparkles"] ] },
    layer: { items: [
      ["expr.wiggle", "Vibración", "Wiggle", "activity"],
      ["expr.loop", "Bucle", "Loop", "repeat"],
      ["expr.inertia", "Inercia", "Inertia", "waves"],
      ["expr.autofade", "Auto Fade", "Auto fade", "blend"],
      ["time.freeze", "Congelar fotograma", "Freeze frame", "snowflake"],
      ["layer.adjustment", "Capa de ajuste encima", "Adjustment layer above", "layers-2"],
      ["layer.unparent", "Desemparentar", "Unparent", "unlink"],
      ["layer.stabilizeMotion", "Estabilizar", "Stabilize", "crosshair"] ] },
    "layer.text": { items: [
      ["text.splitChar", "Separar en letras", "Split into letters", "case-sensitive"],
      ["text.splitWord", "Separar en palabras", "Split into words", "whole-word"],
      ["text.splitLine", "Separar en líneas", "Split into lines", "text"],
      ["text.box", "Caja de texto", "Text box", "square-dashed"],
      ["captionit.run", "Crear subtítulos", "Create captions", "type", { tool: "captionit", run: true }] ] },
    "layer.audio": { ring: true, items: [
      ["vocal.voice", "Aislar voz", "Isolate voice", "mic", { kind: "vocalSplit", value: "voice", splitId: "orbitit-voice" }],
      ["vocal.music", "Separar música", "Isolate music", "music", { kind: "vocalSplit", value: "music", splitId: "orbitit-music" }],
      ["vocal.both", "Separar voz y música", "Split voice and music", "audio-lines", { kind: "vocalSplit", value: "both", splitId: "orbitit-both" }],
      ["audio.consolidate", "Consolidar audio", "Consolidate audio", "file-audio"],
      ["audio.import", "Importar pistas procesadas", "Import processed tracks", "import"],
      ["captionit.run", "Crear subtítulos", "Create captions", "type", { tool: "captionit", run: true }] ] },
    comp: { items: [
      ["comp.f169", "Versión 16:9", "16:9 version", "monitor"],
      ["comp.f916", "Versión 9:16", "9:16 version", "smartphone"],
      ["comp.f11", "Versión 1:1", "1:1 version", "square"],
      ["comp.f45", "Versión 4:5", "4:5 version", "ratio"],
      ["comp.fit", "Ajustar al contenido", "Fit to content", "shrink"],
      ["comp.saveFrame", "Guardar fotograma", "Save frame", "image"],
      ["layer.adjustmentComp", "Ajuste para toda la comp", "Whole-comp adjustment", "layers-3"],
      ["layer.camera", "Cámara", "Camera", "camera"] ] },
    project: { flat: true, items: [
      ["comp.organizeProject", "Organizar proyecto", "Organize project", "list-tree"],
      ["beta.feature.projectAudit", "Auditar proyecto", "Audit project", "list-checks"] ] },
  };
  const ekItem = ([id, es, en, icon, entry]) => ({ id: "ek-" + id.replace(/\W/g, "-"), type: "editkit", label: { es, en }, icon, entry: entry || { id } });

  // EDITKIT folders, second round (0.15.0): more of EDITKIT without one more segment on the first ring.
  // Each context's EDITKIT folder holds up to 8 entries; related actions go into subfolders.
  // A subfolder is { sub: "<slug>", es, en, icon, items, ekGroup? }: "ekGroup" is an id prefix the app
  // fills live from EDITKIT's catalog (the user's own EaseIt presets), the items are what shows without it.
  // Actions with a "two-faced" pair in EDITKIT (layer.adjustment, layer.parentNull, comp.precompose,
  // layer.solid/shape/text, layer.camera, time.freeze) show and run the pair with Alt (Controller.EkAlt).
  const ekSub = (sub, es, en, icon, items, extra) => Object.assign({ sub, es, en, icon, items }, extra || {});
  const EK_CONTEXTS_2 = {
    keys: [
      ekSub("ease-presets", "Presets de easing", "Easing presets", "spline", [
        ["ease.preset.snappy", "Snappy", "Snappy", "spline"],
        ["ease.preset.ease-inout", "Ease InOut", "Ease InOut", "spline"],
        ["ease.preset.sine-inout", "Sine InOut", "Sine InOut", "spline"],
        ["ease.preset.quad-inout", "Quad InOut", "Quad InOut", "spline"],
        ["ease.preset.ease-in", "Ease In", "Ease In", "spline"],
        ["ease.preset.ease-out", "Ease Out", "Ease Out", "spline"],
        ["ease.preset.linear", "Linear", "Linear", "spline"] ], { ekGroup: "ease.preset." }),
      ["time.ease", "Suavizar", "Easy ease", "spline-pointer"],
      ["time.easeIn", "Suavizar entrada", "Ease in", "chevron-left"],
      ["time.easeOut", "Suavizar salida", "Ease out", "chevron-right"],
      ["time.linear", "Lineal", "Linear", "minus"],
      ["time.hold", "Retención", "Hold", "pause"],
      ekSub("timing", "Tiempo", "Timing", "clock", [
        ["time.scaleHalf", "Duración ×½", "Half duration", "minimize-2"],
        ["time.scaleDouble", "Duración ×2", "Double duration", "maximize-2"],
        ["time.reverse", "Invertir tiempo", "Reverse time", "rewind"],
        ["time.reverseCopy", "Copiar invertido", "Copy reversed", "copy"],
        ["time.shiftBack", "Desplazar atrás", "Shift back", "skip-back"],
        ["time.shiftFwd", "Desplazar adelante", "Shift forward", "skip-forward"],
        ["ease.invert", "Invertir curva", "Invert curve", "flip-horizontal-2"] ]),
      ["time.bake", "Expresión a keyframes", "Bake expression", "braces"] ],
    "layers.multi": [
      ["quick.stackHorizontal", "Apilar en horizontal", "Stack horizontally", "columns-3"],
      ["quick.stackVertical", "Apilar en vertical", "Stack vertically", "rows-3"],
      ekSub("arrange", "Distribuir y tiempo", "Distribute & timing", "align-horizontal-distribute-center", [
        ["dist.h", "Distribuir en horizontal", "Distribute horizontally", "align-horizontal-distribute-center"],
        ["dist.v", "Distribuir en vertical", "Distribute vertically", "align-vertical-distribute-center"],
        ["time.sequence", "Secuenciar capas", "Sequence layers", "clapperboard"],
        ["time.organizeStagger", "Escalonar", "Stagger", "arrow-down-wide-narrow"],
        ["time.organizeStart", "Inicio al cursor", "Start at playhead", "skip-forward"],
        ["time.organizeEnd", "Final al cursor", "End at playhead", "skip-back"] ]),
      ["quick.matchSize", "Igualar tamaño", "Match size", "scaling"],
      ["layer.parentNullFit", "Nulo padre ajustado", "Fitted parent null", "box"],
      ["comp.precomposeAll", "Precomponer en una", "Precompose together", "layers"],
      ekSub("order", "Ordenar", "Order", "list-ordered", [
        ["order.selection", "Por selección", "By selection", "list-ordered"],
        ["order.name", "Por nombre", "By name", "a-large-small"],
        ["order.inPoint", "Por entrada", "By in point", "skip-back"],
        ["order.outPoint", "Por salida", "By out point", "skip-forward"],
        ["order.random", "Al azar", "Shuffle", "sparkles"],
        ["order.reverse", "Invertir orden", "Reverse order", "arrow-down-wide-narrow"] ]) ],
    layer: [
      ekSub("expr", "Expresiones", "Expressions", "braces", [
        ["expr.wiggle", "Vibración", "Wiggle", "activity"],
        ["expr.loop", "Bucle", "Loop", "repeat"],
        ["expr.inertia", "Inercia", "Inertia", "waves"],
        ["expr.autofade", "Auto Fade", "Auto fade", "blend"],
        ["expr.seed", "Desincronizar", "Desync", "sparkles"],
        ["expr.follow", "Seguir capa", "Follow layer", "link"],
        ["expr.clear", "Quitar expresión", "Remove expression", "circle-off"] ]),
      ["time.freeze", "Congelar fotograma", "Freeze frame", "snowflake"],
      ["layer.adjustment", "Capa de ajuste encima", "Adjustment layer above", "layers-2"],
      ["layer.parentNull", "Nulo padre", "Parent null", "box"],
      ["layer.unparent", "Desemparentar", "Unparent", "unlink"],
      ekSub("track", "Seguimiento", "Tracking", "crosshair", [
        ["layer.stabilizeMotion", "Estabilizar", "Stabilize", "crosshair"],
        ["layer.warpStabilize", "Estabilizador de deformación", "Warp stabilizer", "waves"],
        ["layer.trackMotion", "Seguir movimiento", "Track motion", "target"],
        ["layer.trackCamera", "Rastrear cámara", "Track camera", "camera"] ]),
      ekSub("flip", "Voltear y copiar", "Flip & copy", "flip-horizontal-2", [
        ["quick.flipH", "Voltear horizontal", "Flip horizontal", "flip-horizontal-2"],
        ["quick.flipV", "Voltear vertical", "Flip vertical", "flip-vertical-2"],
        ["quick.centerBoth", "Centrar con ancla", "Center with anchor", "focus"],
        ["tr.copyPosition", "Copiar posición", "Copy position", "move"],
        ["tr.copyScale", "Copiar escala", "Copy scale", "scaling"],
        ["tr.copyAnchor", "Copiar anclaje", "Copy anchor point", "anchor"] ]),
      ekSub("create", "Crear", "Create", "square-plus", [
        ["layer.solid", "Sólido", "Solid", "square"],
        ["layer.shape", "Capa de forma", "Shape layer", "shapes"],
        ["layer.text", "Texto centrado", "Centered text", "type"] ]) ],
    "layer.text": [
      ["text.splitChar", "Separar en letras", "Split into letters", "case-sensitive"],
      ["text.splitWord", "Separar en palabras", "Split into words", "whole-word"],
      ["text.splitLine", "Separar en líneas", "Split into lines", "text"],
      ["text.box", "Caja de texto", "Text box", "square-dashed"],
      ["text.stroke", "Extremos de trazo", "Stroke caps & joins", "pen-tool"],
      ["captionit.run", "Crear subtítulos", "Create captions", "type", { tool: "captionit", run: true }] ],
    comp: [
      ekSub("formats", "Formatos", "Formats", "ratio", [
        ["comp.f169", "Versión 16:9", "16:9 version", "monitor"],
        ["comp.f916", "Versión 9:16", "9:16 version", "smartphone"],
        ["comp.f11", "Versión 1:1", "1:1 version", "square"],
        ["comp.f45", "Versión 4:5", "4:5 version", "ratio"] ]),
      ["comp.fit", "Ajustar al contenido", "Fit to content", "shrink"],
      ["comp.precompose", "Precomponer cada capa", "Precompose each layer", "layers"],
      ekSub("clone", "Clonar", "Clone", "copy-plus", [
        ["comp.cloneCurrent", "Clonar comp activa", "Clone active comp", "copy"],
        ["comp.deepClone", "Clonar con precomps", "Clone with precomps", "copy-plus"],
        ["layer.clone", "Clonar precomp seleccionada", "Clone selected precomp", "files"],
        ["comp.extract", "Sacar a la comp padre", "Extract to parent comp", "arrow-up"] ]),
      ekSub("create", "Crear", "Create", "square-plus", [
        ["layer.camera", "Cámara", "Camera", "camera"],
        ["layer.autoParallax", "Parallax automático", "Auto parallax", "move-3d"],
        ["layer.adjustmentComp", "Ajuste para toda la comp", "Whole-comp adjustment", "layers-3"],
        ["layer.solid", "Sólido", "Solid", "square"],
        ["layer.shape", "Capa de forma", "Shape layer", "shapes"],
        ["layer.text", "Texto centrado", "Centered text", "type"] ]),
      ekSub("output", "Salida", "Output", "download", [
        ["comp.queue", "A la cola de render", "Add to render queue", "send"],
        ["comp.folder", "Carpeta de salida", "Output folder", "folder-open"],
        ["comp.saveFrame", "Guardar fotograma", "Save frame", "image"] ]) ],
  };
  // The EDITKIT tools, opened from the favourites' EDITKIT folder (not catalog ids: never judged missing)
  const EK_TOOLS = ekSub("tools", "Herramientas", "Tools", "wrench", [
    ["tool.easeit", "EaseIt", "EaseIt", "spline", { tool: "easeit" }],
    ["tool.quickit", "QuickIt", "QuickIt", "zap", { tool: "quickit" }],
    ["tool.alignit", "AlignIt", "AlignIt", "align-center-vertical", { tool: "alignit" }],
    ["tool.beatit", "BeatIt", "BeatIt", "music", { tool: "beatit" }],
    ["tool.bounceit", "BounceIt", "BounceIt", "activity", { tool: "bounceit" }],
    ["captionit.show", "CaptionIt", "CaptionIt", "type", { tool: "captionit" }] ]);
  /** A list of EK_CONTEXTS_2 rows as config items (subfolders included). prefix keeps subfolder ids unique per context. */
  function ekItems2(rows, prefix) {
    return rows.map((r) => Array.isArray(r) ? ekItem(r) : Object.assign({
      id: "ek-sub-" + prefix + "-" + r.sub, type: "folder", label: { es: r.es, en: r.en }, icon: r.icon, color: "#B9ACFF",
      items: r.items.map(ekItem) }, r.ekGroup ? { ekGroup: r.ekGroup } : {}));
  }
  /** Every [id, es, en] row of the 0.15.0 EDITKIT folders, for tools/i18n-extraer.js. */
  function ekRows2() {
    const out = [];
    const walk = (rows) => rows.forEach((r) => { if (Array.isArray(r)) out.push(r); else { out.push(["sub." + r.sub, r.es, r.en]); walk(r.items); } });
    Object.values(EK_CONTEXTS_2).forEach(walk);
    walk([EK_TOOLS]);
    return out;
  }

  const DOCK_MAX = 7, DOCK_ESSENTIALS = ["d-compsettings", "d-trimin", "d-trimout"];
  const MIGRATIONS = [
    ["contexts-2", (ctx, def) => { for (const k of NEW_CONTEXTS_2) if (!(k in ctx) && def[k]) ctx[k] = def[k]; }],
    // the "Align" folder (alignment wheel) in "Layer in viewer": first when that menu is still the factory one,
    // last when the user changed it; never twice, and not at all if the user removed that menu
    ["align-folder", (ctx, def) => {
      const ring = ctx["viewer.layer"], folder = (def["viewer.layer"] || []).find((x) => x && x.view === "align");
      if (!Array.isArray(ring) || !folder || ring.some((x) => x && x.type === "folder" && x.view === "align")) return;
      const FACTORY = ["vl-anchor", "vl-fit", "vl-ch", "vl-cv", "vl-reset", "vl-3d", "vl-null", "vl-dup"];
      const factory = ring.length === FACTORY.length && ring.every((x, i) => x && x.id === FACTORY[i] && !x.hidden);
      const copy = JSON.parse(JSON.stringify(folder));
      if (factory) ring.unshift(copy); else ring.push(copy);
    }],
    // 0.3.9: "duplicate reversed from the playhead" right after "reverse keyframes"
    ["keys-reverse-copy", (ctx, def) => {
      const keys = ctx.keys, item = findDeepAction(def.keys, "reverseKeysCopy");
      if (!Array.isArray(keys) || !item || hasAction(keys, "reverseKeysCopy")) return;
      const at = keys.findIndex((x) => x && x.action === "reverseKeys");
      keys.splice(at >= 0 ? at + 1 : keys.length, 0, JSON.parse(JSON.stringify(item)));
    }],
    // 0.3.9: when EDITKIT is installed, an EDITKIT folder in the favourites ring (once)
    ["editkit-favorites", (ctx) => {
      if (!editkit.installed()) return "skip";
      const fav = ctx.favorites = Array.isArray(ctx.favorites) ? ctx.favorites : [];
      if (fav.some((x) => x && x.id === "fav-editkit") || fav.length >= 14) return;
      fav.push(editkit.favoritesFolder());
    }],
    // 0.4.2: EDITKIT's public API can create captions (CaptionIt): add it to the EDITKIT folder
    ["editkit-captions", (ctx) => {
      if (!editkit.installed()) return "skip";
      const folder = (ctx.favorites || []).find((x) => x && x.id === "fav-editkit");
      if (!folder || !Array.isArray(folder.items) || folder.items.some((x) => x && x.id === "fav-ek-captionit")) return;
      folder.items.splice(Math.max(0, folder.items.length - 1), 0, { id: "fav-ek-captionit", type: "editkit",
        label: { es: "Crear subtítulos", en: "Create captions" }, icon: "type", entry: { tool: "captionit", run: true } });
    }],
    // 0.5.0: EDITKIT actions where they make sense, as one "EDITKIT" folder per context (once)
    ["editkit-contexts", (ctx) => {
      if (!editkit.installed()) return "skip";
      for (const [key, spec] of Object.entries(EK_CONTEXTS)) {
        const items = spec.items.map(ekItem);
        if (spec.ring) {                                   // a context of its own
          if (Array.isArray(ctx[key]) && ctx[key].length) continue;
          ctx[key] = items;
        } else if (spec.flat) {                            // a couple of entries straight into the ring
          const ring = ctx[key];
          if (!Array.isArray(ring)) continue;
          for (const it of items) if (!ring.some((x) => x && x.id === it.id)) ring.push(it);
        } else {
          const ring = ctx[key];
          if (!Array.isArray(ring) || ring.some((x) => x && x.id === "ek-folder-" + key)) continue;
          ring.push({ id: "ek-folder-" + key, type: "folder", label: { es: "EDITKIT", en: "EDITKIT" }, icon: "package", color: "#B9ACFF", items });
        }
      }
    }],
    // 0.15.0: the EDITKIT folders grow into subfolders (more of EDITKIT, nothing more on the first ring).
    // Only folders still as 0.5.0 made them (same entries, same order, none hidden): one the user changed is theirs.
    ["editkit-contexts-2", (ctx) => {
      if (!editkit.installed()) return "skip";
      for (const [key, rows] of Object.entries(EK_CONTEXTS_2)) {
        const ring = ctx[key], old = EK_CONTEXTS[key];
        if (!Array.isArray(ring) || !old) continue;
        const folder = ring.find((x) => x && x.id === "ek-folder-" + key && x.type === "folder");
        if (!folder || !Array.isArray(folder.items)) continue;
        const factory = old.items.map(ekItem).map((x) => x.id);
        const now = folder.items;
        if (now.length !== factory.length || now.some((x, i) => !x || x.id !== factory[i] || x.hidden)) continue;
        folder.items = ekItems2(rows, key);
      }
      // the EDITKIT tools in the favourites' EDITKIT folder
      const fav = (ctx.favorites || []).find((x) => x && x.id === "fav-editkit" && x.type === "folder");
      if (fav && Array.isArray(fav.items) && !fav.items.some((x) => x && x.id === "ek-sub-fav-tools") && fav.items.length < 8)
        fav.items.push(ekItems2([EK_TOOLS], "fav")[0]);
    }],
    // 0.11.0: fixed actions in every context: Comp Settings, Trim In and Trim Out join the floating
    // buttons under the ring (after the user's own, only the missing ones and only while there is room: max 7)
    ["dock-essentials", (ctx, def, preset, defPreset) => {
      if (!preset || !defPreset) return;
      const dock = preset.dock = Array.isArray(preset.dock) ? preset.dock : [];
      const same = (a, b) => a && b && (a.id === b.id || (b.cmd && a.type === "command" && a.cmd === b.cmd) || (b.action && a.action === b.action));
      const add = (defPreset.dock || []).filter((it) => DOCK_ESSENTIALS.indexOf(it.id) >= 0 && !dock.some((x) => same(x, it)));
      const room = Math.max(0, DOCK_MAX - dock.length);
      dock.push(...JSON.parse(JSON.stringify(add.slice(0, room))));    // after the user's own: their buttons keep their place (and their ⇧N)
    }],
    // 0.11.0: Move to playhead, Extend to comp end, Freeze frame and Marker in Layer › More; Marker in
    // Comp; Move to playhead in Several layers. Only into menus that still exist, never twice.
    ["workflow-1", (ctx, def) => {
      const copy = (x) => JSON.parse(JSON.stringify(x));
      const more = Array.isArray(ctx.layer) && ctx.layer.find((x) => x && x.id === "l-more" && Array.isArray(x.items));
      const defMore = (def.layer || []).find((x) => x && x.id === "l-more");
      if (more && defMore)
        for (const id of ["lm-tohead", "lm-extend", "lm-freeze", "lm-marker"]) {
          const it = findDeep(defMore.items, id);
          if (it && !hasAction(more.items, it.action)) more.items.push(copy(it));
        }
      for (const [key, id] of [["comp", "c-marker"], ["layers.multi", "mm-tohead"]]) {
        const it = findDeep(def[key], id);
        if (Array.isArray(ctx[key]) && it && !hasAction(ctx[key], it.action)) ctx[key].push(copy(it));
      }
    }],
    // 0.11.0: copy/paste easing in Keyframes (after "copy reversed"), matte / trim to keys / same label
    // in Layer › More, deep duplicate in Project items. Only into menus that exist, never twice.
    ["workflow-2", (ctx, def) => {
      const copy = (x) => JSON.parse(JSON.stringify(x));
      const keys = ctx.keys, defKeys = def.keys || [];
      if (Array.isArray(keys)) {
        let at = keys.findIndex((x) => x && x.action === "reverseKeysCopy");
        at = at >= 0 ? at + 1 : keys.length;
        for (const id of ["k-copyease", "k-pasteease"]) {
          const it = findDeep(defKeys, id);
          if (it && !hasAction(keys, it.action)) keys.splice(at++, 0, copy(it));
        }
      }
      const more = Array.isArray(ctx.layer) && ctx.layer.find((x) => x && x.id === "l-more" && Array.isArray(x.items));
      const defMore = (def.layer || []).find((x) => x && x.id === "l-more");
      if (more && defMore)
        for (const id of ["lm-matte", "lm-trimkeys", "lm-label"]) {
          const it = findDeep(defMore.items, id);
          if (it && !hasAction(more.items, it.action)) more.items.push(copy(it));
        }
      const items = ctx["project.items"], dd = (def["project.items"] || []).find((x) => x && x.id === "pi-deepdup");
      if (Array.isArray(items) && dd && !hasAction(items, dd.action)) items.splice(Math.min(1, items.length), 0, copy(dd));
    }],
    // 0.11.0, round 2: guide layer, wiggle with sliders, bake expression, numbered rename, comp to its layers.
    ["workflow-3", (ctx, def) => {
      const copy = (x) => JSON.parse(JSON.stringify(x));
      const defItem = (menu, id) => findDeep(def[menu], id);
      /** Adds the default item `id` of `menu` after the entry `afterId` (or at the end) unless its action is there. */
      const add = (menu, id, afterId) => {
        const list = ctx[menu], it = defItem(menu, id);
        if (!Array.isArray(list) || !it || hasAction(list, it.action)) return;
        const at = afterId ? list.findIndex((x) => x && x.id === afterId) : -1;
        list.splice(at >= 0 ? at + 1 : list.length, 0, copy(it));
      };
      add("prop", "pr-wigglesl", "pr-wiggle");
      add("prop", "pr-bake", "pr-noexpr");
      add("prop.position", "pp-wigglesl", "pp-wiggle");
      add("prop.position", "pp-bake", "pp-noexpr");
      add("layers.multi", "mm-rename");
      add("comp", "c-fitlayers", "c-trim");
      const more = Array.isArray(ctx.layer) && ctx.layer.find((x) => x && x.id === "l-more" && Array.isArray(x.items));
      const defMore = defItem("layer", "l-more"), guide = defMore && findDeep(defMore.items, "lm-guide");
      if (more && guide && !hasAction(more.items, guide.action)) more.items.push(copy(guide));
    }],
    // 0.11.0, round 3: keyframes to the playhead, cascade keyframes, select same type, explode shape groups.
    ["workflow-4", (ctx, def) => {
      const copy = (x) => JSON.parse(JSON.stringify(x));
      const place = (list, it, afterId) => {
        if (!Array.isArray(list) || !it || hasAction(list, it.action)) return;
        const at = afterId ? list.findIndex((x) => x && x.id === afterId) : -1;
        list.splice(at >= 0 ? at + 1 : list.length, 0, copy(it));
      };
      const defItem = (menu, id) => findDeep(def[menu], id);
      place(ctx.keys, defItem("keys", "k-tohead"), "k-pasteease");
      place(ctx["layers.multi"], defItem("layers.multi", "mm-cascade"), "m-stagger");
      const more = Array.isArray(ctx.layer) && ctx.layer.find((x) => x && x.id === "l-more" && Array.isArray(x.items));
      const defMore = defItem("layer", "l-more");
      if (more && defMore) {
        place(more.items, findDeep(defMore.items, "lm-type"), "lm-label");
        place(more.items, findDeep(defMore.items, "lm-explode"));
      }
    }],
    // Capa › Más got crowded (18 buttons): guide layer, same type and explode groups move into an "Organizar" folder.
    ["workflow-5", (ctx, def) => {
      const more = Array.isArray(ctx.layer) && ctx.layer.find((x) => x && x.id === "l-more" && Array.isArray(x.items));
      const defMore = (def.layer || []).find((x) => x && x.id === "l-more");
      const org = defMore && defMore.items.find((x) => x && x.id === "lm-org");
      if (!more || !org || more.items.some((x) => x && x.id === "lm-org")) return;
      const acts = org.items.map((x) => x.action);
      const isOrg = (x) => x && x.type === "action" && acts.indexOf(x.action) >= 0;
      const moved = more.items.filter(isOrg);             // keep the user's own copies; if none (fresh update), use the defaults
      more.items = more.items.filter((x) => !isOrg(x));
      const folder = JSON.parse(JSON.stringify(org));
      if (moved.length) folder.items = moved;
      const at = more.items.findIndex((x) => x && x.id === "lm-label");
      more.items.splice(at >= 0 ? at + 1 : more.items.length, 0, folder);
    }],
    // The Comp wheel (nothing selected) had 10 entries: Comp settings, Trim to work area, Fit to layers and
    // Render queue go into a "Composición" folder. Keeps the user's own copies; ones they removed stay removed.
    ["workflow-6", (ctx, def) => {
      const list = ctx.comp, folderDef = (def.comp || []).find((x) => x && x.id === "c-comp");
      if (!Array.isArray(list) || !folderDef || list.some((x) => x && x.id === "c-comp")) return;
      const same = (a, b) => a && b && (a.id === b.id || (a.type === b.type && (a.action ? a.action === b.action : a.cmd != null && a.cmd === b.cmd)));
      const picked = [];
      for (const d of folderDef.items) {
        const i = list.findIndex((x) => same(x, d));
        if (i >= 0) picked.push({ at: i, it: list[i] });
        else if (d.id === "c-fitlayers") picked.push({ at: -1, it: JSON.parse(JSON.stringify(d)) });   // new in 0.11
      }
      const found = picked.filter((p) => p.at >= 0);
      if (!found.length) { picked.forEach((p) => list.push(p.it)); return; }
      const first = Math.min.apply(null, found.map((p) => p.at));
      ctx.comp = list.filter((x, i) => !found.some((p) => p.at === i));
      const folder = JSON.parse(JSON.stringify(folderDef));
      folder.items = picked.map((p) => p.it);
      ctx.comp.splice(first, 0, folder);
    }],
    // 0.15.0: Property Controller: a folder in Several layers (selected / position / scale / rotation /
    // opacity) and one entry after "Wiggle + sliders" in Property and Position. Only into menus that exist, never twice.
    ["prop-controller", (ctx, def) => {
      const copy = (x) => JSON.parse(JSON.stringify(x));
      const defItem = (menu, id) => findDeep(def[menu], id);
      const has = (list) => list.some((x) => x && (x.action === "propSlider" || x.id === "mm-ctrl" ||
        (x.type === "folder" && Array.isArray(x.items) && x.items.some((y) => y && y.action === "propSlider"))));
      const place = (menu, id, afterId) => {
        const list = ctx[menu], it = defItem(menu, id);
        if (!Array.isArray(list) || !it || has(list)) return;
        const at = afterId ? list.findIndex((x) => x && x.id === afterId) : -1;
        list.splice(at >= 0 ? at + 1 : list.length, 0, copy(it));
      };
      place("layers.multi", "mm-ctrl");
      place("prop", "pr-ctrl", "pr-wigglesl");
      place("prop.position", "pp-ctrl", "pp-wigglesl");
    }],
    // 0.15.0: Several layers had 13 entries. Distribute H/V go into the Align folder ("Align & Distribute"),
    // stagger / cascade / sequence / to playhead into "Timing", parent null / parent to top into "Parent".
    // Keeps the user's own copies; ones they removed stay removed; a group with fewer than 2 found is left alone.
    ["multi-groups", (ctx, def) => {
      const ring = ctx["layers.multi"], defRing = def["layers.multi"] || [];
      if (!Array.isArray(ring)) return;
      const top = (action) => ring.filter((x) => x && x.type === "action" && x.action === action);
      const align = ring.find((x) => x && x.id === "m-align" && x.type === "folder" && Array.isArray(x.items));
      const dist = top("distributeLayers");
      if (align && dist.length && !align.items.some((x) => x && x.action === "distributeLayers")) {
        align.items.push(...dist);
        for (const d of dist) ring.splice(ring.indexOf(d), 1);
        const defAlign = defRing.find((x) => x && x.id === "m-align");
        if (defAlign && align.label && align.label.es === "Alinear") align.label = JSON.parse(JSON.stringify(defAlign.label));
      }
      for (const id of ["mm-time", "mm-parent"]) {
        const fd = defRing.find((x) => x && x.id === id);
        if (!fd || ring.some((x) => x && x.id === id)) continue;
        const found = [];
        for (const d of fd.items) for (const x of top(d.action)) if (found.indexOf(x) < 0) found.push(x);
        if (found.length < 2) continue;
        const at = Math.min.apply(null, found.map((x) => ring.indexOf(x)));
        const folder = JSON.parse(JSON.stringify(fd));
        folder.items = found;
        for (const x of found) ring.splice(ring.indexOf(x), 1);
        ring.splice(Math.min(at, ring.length), 0, folder);
      }
    }],
    // 0.15.0: the other crowded rings. Keyframes (12): Interpolation / Reverse / Copy easing folders;
    // Property and Position: the wiggle and loop expressions into "Expressions"; Layer in viewer: Centre H/V
    // leave the ring (the Align wheel has them). Same rules as multi-groups: the user's own copies go in,
    // removed ones stay removed, no folder for fewer than 2.
    ["crowded-rings", (ctx, def) => {
      const same = (a, b) => a && b && (a.id === b.id || (a.type === "action" && a.action === b.action &&
        JSON.stringify(a.args || {}) === JSON.stringify(b.args || {})));
      const fold = (key, folderId) => {
        const ring = ctx[key], fd = (def[key] || []).find((x) => x && x.id === folderId);
        if (!Array.isArray(ring) || !fd || ring.some((x) => x && x.id === folderId)) return;
        const found = [];
        for (const d of fd.items) { const x = ring.find((y) => y && y.type !== "folder" && same(y, d)); if (x && found.indexOf(x) < 0) found.push(x); }
        if (found.length < 2) return;
        const at = Math.min.apply(null, found.map((x) => ring.indexOf(x)));
        const folder = JSON.parse(JSON.stringify(fd));
        folder.items = found;
        for (const x of found) ring.splice(ring.indexOf(x), 1);
        ring.splice(Math.min(at, ring.length), 0, folder);
      };
      fold("keys", "k-interp"); fold("keys", "k-rev"); fold("keys", "k-ease");
      fold("prop", "pr-expr"); fold("prop.position", "pp-expr");
      const vl = ctx["viewer.layer"];
      if (Array.isArray(vl) && vl.some((x) => x && x.type === "folder" && x.view === "align"))
        ctx["viewer.layer"] = vl.filter((x) => !(x && (x.id === "vl-ch" || x.id === "vl-cv")));
    }],
    // 0.15.2: Capa › Más had 16 buttons. Timing (sequence, trims, to playhead, extend, freeze, trim to keys)
    // and switches (3D, motion blur, solo, lock) go into two folders. The user's own copies go in, removed
    // ones stay removed, no folder for fewer than 2; their other buttons keep their place.
    ["layer-more-groups", (ctx, def) => {
      const same = (a, b) => a && b && (a.id === b.id || (a.type === "action" && a.action === b.action &&
        JSON.stringify(a.args || {}) === JSON.stringify(b.args || {})));
      const more = Array.isArray(ctx.layer) && ctx.layer.find((x) => x && x.id === "l-more" && Array.isArray(x.items));
      const defMore = (def.layer || []).find((x) => x && x.id === "l-more");
      if (!more || !defMore) return;
      for (const folderId of ["lm-time", "lm-switch"]) {
        const fd = defMore.items.find((x) => x && x.id === folderId);
        if (!fd || more.items.some((x) => x && x.id === folderId)) continue;
        const found = [];
        for (const d of fd.items) { const x = more.items.find((y) => y && y.type !== "folder" && same(y, d)); if (x && found.indexOf(x) < 0) found.push(x); }
        if (found.length < 2) continue;
        const at = Math.min.apply(null, found.map((x) => more.items.indexOf(x)));
        const folder = JSON.parse(JSON.stringify(fd));
        folder.items = found;
        for (const x of found) more.items.splice(more.items.indexOf(x), 1);
        more.items.splice(Math.min(at, more.items.length), 0, folder);
      }
    }],
  ];
  /** One-time additions to an existing config. Each step runs once per preset (preset.migrations remembers it),
      so a menu the user removes later never comes back. Only adds what's missing. Returns true if cfg changed.
      Until 0.12 the list lived in cfg.migrations and only the active preset got the steps: on the first run with
      per-preset lists that preset inherits it and every other preset gets the steps it never had. */
  /** True when migrate would have steps to run (so a copy is taken first). */
  function needsMigration(cfg) {
    const presets = cfg.presets || {};
    return Object.keys(presets).some((n) => !presets[n] || !Array.isArray(presets[n].migrations) || MIGRATIONS.some(([step]) => presets[n].migrations.indexOf(step) < 0));
  }
  function migrate(cfg) {
    const presets = cfg.presets && typeof cfg.presets === "object" ? cfg.presets : {};
    const names = Object.keys(presets);
    if (!names.length) return false;
    let def, defPreset;
    try { defPreset = defaultConfig().presets.Default; def = defPreset.contexts; } catch (e) { return false; }
    const legacy = !names.some((n) => presets[n] && Array.isArray(presets[n].migrations));
    const oldTarget = presets[cfg.activePreset] ? cfg.activePreset : presets.Default ? "Default" : names[0];
    const global = Array.isArray(cfg.migrations) ? cfg.migrations : [];
    // the old list may belong to another preset (the one active back then): steps that see by themselves
    // whether they already ran (they look for their folder) run again on that first split
    const RERUN_ON_SPLIT = ["workflow-5", "workflow-6"];
    let changed = false;
    for (const name of names) {
      const preset = presets[name];
      if (!preset || typeof preset !== "object") continue;
      if (!Array.isArray(preset.migrations)) { preset.migrations = legacy && name === oldTarget ? global.filter((n) => RERUN_ON_SPLIT.indexOf(n) < 0) : []; changed = true; }
      for (const [step, fn] of MIGRATIONS) {
        if (preset.migrations.indexOf(step) >= 0) continue;
        try {
          preset.contexts = preset.contexts || {};
          if (fn(preset.contexts, def, preset, defPreset) === "skip") continue;     // try again next time (e.g. EDITKIT not installed yet)
        } catch (e) { continue; }
        preset.migrations.push(step);
        changed = true;
      }
    }
    const active = presets[cfg.activePreset] || presets[oldTarget];
    if (active && JSON.stringify(cfg.migrations) !== JSON.stringify(active.migrations)) { cfg.migrations = active.migrations.slice(); changed = true; }
    return changed;
  }

  // Liquid Glass is the look of new installs since 2026-12-12. The installer carries 0.15.2 with the old
  // look and this arrives minutes later as a hot fix, so a new user's config already has the old one:
  // change it once, only for someone who started that day or later and never touched the look.
  const LOOK_SINCE = "2026-12-12", OLD_LOOK = { scale: 1, accent: "#B9ACFF", labels: true, theme: "minimal" };
  function freshLook(cfg) {
    if (cfg.lookSet) return false;
    const a = cfg.appearance || {};
    const untouched = Object.keys(a).length === 4 && Object.keys(OLD_LOOK).every((k) => a[k] === OLD_LOOK[k]);
    if (untouched) {
      let first = "";
      try { first = String(readJsonFile(path.join(dataDir, "bitacora.json")).first || ""); } catch (e) { }
      if (!/^\d{4}-\d\d-\d\d/.test(first)) return false;        // the wheel hasn't run yet: look again next time
      if (first >= LOOK_SINCE) { try { cfg.appearance = defaultConfig().appearance; } catch (e) { return false; } }
    }
    cfg.lookSet = true;
    return true;
  }

  // --- configuration backups ------------------------------------------------------------------
  // Copies of config.json in %APPDATA%\OrbitIt\backups, taken before anything rewrites it on its own
  // (a migration, an import, a restore, an update) and once a day. The newest BACKUP_KEEP are kept.
  // A config.json that can't be read is kept aside and the newest good copy is used instead.
  const backupDir = path.join(dataDir, "backups");
  const BACKUP_KEEP = 5;
  const stamp = (d) => d.toISOString().replace(/[-:]/g, "").replace(/\..*$/, "").replace("T", "-");
  function listBackups() {
    let names = [];
    try { names = fs.readdirSync(backupDir).filter((n) => /^config-\d{8}-\d{6}(-\d+)?-[a-z]+\.json$/.test(n)); } catch (e) { return []; }
    return names.map((n) => {
      const full = path.join(backupDir, n), m = /^config-(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)(?:-(\d+))?-([a-z]+)\.json$/.exec(n);
      let presets = [];
      try { presets = Object.keys(readJsonFile(full).presets || {}); } catch (e) { presets = null; }
      return { file: full, name: n, at: Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]), n: +(m[7] || 1), reason: m[8], presets };
    }).filter((b) => b.presets).sort((a, b) => b.at - a.at || b.n - a.n);
  }
  /** Copies the current config.json (if it is valid) to the backups folder. Returns the copy or "". */
  function backupConfig(reason) {
    try {
      if (!fs.existsSync(configPath)) return "";
      const text = fs.readFileSync(configPath, "utf8");
      if (!JSON.parse(text.replace(/^\uFEFF/, "")).presets) return "";
      fs.mkdirSync(backupDir, { recursive: true });
      const latest = listBackups()[0];
      if (latest && fs.readFileSync(latest.file, "utf8") === text) return latest.file;     // nothing new to keep
      // copies made in the same second get -2, -3… (whatever their reason) so they still sort in order
      const base = "config-" + stamp(new Date()), tag = "-" + (String(reason || "manual").replace(/[^a-z]/g, "") || "manual") + ".json";
      const taken = fs.readdirSync(backupDir).filter((n) => n.startsWith(base + "-")).length;
      let file = path.join(backupDir, base + (taken ? "-" + (taken + 1) : "") + tag);
      for (let i = taken + 2; fs.existsSync(file); i++) file = path.join(backupDir, base + "-" + i + tag);
      fs.writeFileSync(file, text, "utf8");
      for (const old of listBackups().slice(BACKUP_KEEP)) { try { fs.unlinkSync(old.file); } catch (e) { } }
      return file;
    } catch (e) { return ""; }
  }
  /** Once a day, a copy of how the config was (called on read). */
  function dailyBackup() {
    const latest = listBackups()[0];
    // (a backup dated in the future, from a clock that was ahead, doesn't stop the daily copies)
    if (!latest || Date.now() - latest.at > 24 * 3600 * 1000 || latest.at > Date.now() + 3600 * 1000) backupConfig("daily");
  }
  /** Puts a backup back (the current config is backed up first). Returns the restored config. */
  function restoreBackup(file) {
    const full = path.resolve(file);
    if (path.relative(backupDir, full).startsWith("..")) throw new Error("not a backup");
    const cfg = readJsonFile(full);
    if (!cfg || !cfg.presets) throw new Error("not a config");
    backupConfig("restore");
    writeConfig(cfg);
    return readConfig();
  }

  let lastGood = null;   // the last config read or written here, for when the file is held by someone else
  function readConfig() {
    let cfg;
    try { cfg = readJsonFile(configPath); }
    catch (e) {
      // still locked after the retries, or any other I/O error: the file is probably fine, so never
      // replace it with a backup or the defaults (the next save would overwrite the user's presets)
      if (!(e instanceof SyntaxError) && fs.existsSync(configPath)) {
        if (lastGood) return JSON.parse(JSON.stringify(lastGood));
        throw e;
      }
      // unreadable (cut off, edited by hand…): keep it aside and use the newest good copy, if any
      if (fs.existsSync(configPath)) {
        try { fs.mkdirSync(backupDir, { recursive: true }); fs.copyFileSync(configPath, path.join(backupDir, "broken-" + stamp(new Date()) + ".json")); } catch (e2) { }
        const good = listBackups()[0];
        if (good) { try { cfg = readJsonFile(good.file); writeConfig(cfg); } catch (e2) { cfg = null; } }
      }
    }
    if (cfg && cfg.presets) {
      dailyBackup();
      if (needsMigration(cfg)) backupConfig("migrate");
      const look = freshLook(cfg);
      if (migrate(cfg) || look) { try { writeConfig(cfg); } catch (e) { } }
      lastGood = cfg;
      return cfg;
    }
    {
      const cfg = defaultConfig();
      if (!fs.existsSync(configPath)) writeConfig(cfg);
      return cfg;
    }
  }

  /** Where OrbitIt.exe listens: it writes bridge.json (port + token) once it has a port, which may
      not be the configured one (another program or another Windows user's OrbitIt can hold it).
      Without a live one: the configured port and no token (an old exe, or none running yet). */
  function bridgeTarget() {
    let cfgPort = 47321;
    try { cfgPort = (readJsonFile(configPath).bridge || {}).port || cfgPort; } catch (e) { }
    try {
      const b = readJsonFile(path.join(dataDir, "bridge.json"));
      let alive = false;
      try { process.kill(b.pid, 0); alive = true; } catch (e) { alive = e && e.code === "EPERM"; }
      if (alive && b.port > 0 && typeof b.token === "string") return { port: b.port, token: b.token, pid: b.pid };
    } catch (e) { }
    return { port: cfgPort, token: "", pid: 0 };
  }

  /** Atomic write so the native app never reads a half-written file. */
  function writeConfig(cfg) {
    fs.mkdirSync(dataDir, { recursive: true });
    // a temp name of its own, so the panel and the bridge never rename each other's half-written file
    const tmp = configPath + ".tmp-" + process.pid + "-" + Math.random().toString(36).slice(2, 8);
    fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), "utf8");
    try { retryBusy(() => fs.renameSync(tmp, configPath)); }
    catch (e) { try { fs.unlinkSync(tmp); } catch (e2) { } throw e; }
    lastGood = JSON.parse(JSON.stringify(cfg));
  }


  // --- EDITKIT bridge -----------------------------------------------------------------------
  // EDITKIT (zickfx.com.editkit) answers requests on its own CEP event bus, the one its extra
  // windows use: {k:"req", op, from, id, p} → {k:"res", op, to, id, p, err}. Its main panel
  // serves "ping", "catalog" (every QuickIt/EaseIt/AlignIt action and dock module) and "run".
  // The panel must be open: OrbitIt opens it when an action needs it.
  // Since EDITKIT's public API 1 (event "com.zick.editkit.api") OrbitIt uses that: it answers
  // "version" even while QuickIt loads, its catalog carries ready-to-run entries, and "run" reports
  // progress and a "done" event when the work really ends. Older EDITKIT builds keep the dock bus.
  const EK = { bundle: "zickfx.com.editkit", panel: "com.zick.editkit.panel", event: "com.zick.editkit.dock", api: "com.zick.editkit.api" };
  const editkit = (function () {
    let me = "com.orbitit";
    try { me = cep.getExtensionId() || me; } catch (e) { }
    const pending = {};
    let seq = 0, listening = false, installedCache = null, heard = 0;

    // A small diagnostic log next to the config: what was asked, what came back.
    const logFile = () => path.join(dataDir, "editkit.log");
    function log(...parts) {
      try {
        const f = logFile();
        try { if (fs.statSync(f).size > 200000) fs.renameSync(f, f + ".old"); } catch (e) { }
        fs.mkdirSync(dataDir, { recursive: true });
        fs.appendFileSync(f, new Date().toISOString() + " [" + me + "] " + parts.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ") + "\n");
      } catch (e) { }
    }

    const jobs = {};          // api run id -> event handler
    let helloWaiters = [];    // resolved when the panel greets on the api event
    function listen() {
      if (listening) return;
      listening = true;
      const parse = (ev) => {
        let msg = ev && ev.data;
        if (typeof msg === "string") { try { msg = JSON.parse(msg); } catch (e) { return null; } }
        return msg && typeof msg === "object" ? msg : null;
      };
      const onEvent = (ev) => {
        const msg = parse(ev);
        if (!msg || msg.k !== "res" || msg.to !== me) return;
        heard++;
        const done = pending[msg.id];
        if (done) { delete pending[msg.id]; done(msg); }
      };
      const onApi = (ev) => {
        const msg = parse(ev);
        if (!msg) return;
        if (msg.k === "hello") {
          log("api hello", { editkit: msg.editkit, ready: msg.ready });
          const w = helloWaiters; helloWaiters = []; w.forEach((f) => f(msg));
          return;
        }
        if (msg.to !== me) return;
        heard++;
        if (msg.k === "res") { const done = pending[msg.id]; if (done) { delete pending[msg.id]; done(msg); } }
        else if (msg.k === "evt" && jobs[msg.id]) jobs[msg.id](msg);
      };
      try { cep.addEventListener(EK.event, onEvent); cep.addEventListener(EK.api, onApi); log("listening on", EK.event, EK.api); }
      catch (e) { log("addEventListener failed", String(e)); }
    }

    /* How the event is built. EDITKIT sends `new CSEvent(type, "APPLICATION")` (no appId,
       no extensionId); some CEP builds only route events that name the host app. Until one
       of them gets an answer, pings go out both ways; after that, only the one that works. */
    let hostApp = "";
    try { hostApp = JSON.parse(cep.getHostEnvironment()).appId || ""; } catch (e) { }
    const SHAPES = [
      (data, type) => ({ type, scope: "APPLICATION", data }),
      (data, type) => ({ type, scope: "APPLICATION", appId: hostApp || "AEFT", extensionId: me, data }),
    ];
    let shape = -1;   // unknown until something answers
    function send(msg, which, type) {
      const data = JSON.stringify(msg);
      try { cep.dispatchEvent(SHAPES[which](data, type || EK.event)); }
      catch (e) { log("dispatchEvent failed", which, String(e)); }
    }

    function request(op, payload, timeout) {
      listen();
      const ask = (which) => new Promise((resolve) => {
        const id = me + ":" + Date.now() + ":" + (++seq);
        const timer = setTimeout(() => { delete pending[id]; resolve(null); }, timeout || 1500);
        pending[id] = (msg) => { clearTimeout(timer); resolve(msg); };
        send({ k: "req", op, from: me, id, p: payload === undefined ? null : payload }, which);
      });
      // only harmless requests are sent twice
      if (shape < 0 && (op === "ping" || op === "catalog")) {
        return new Promise((resolve) => {
          let left = SHAPES.length, done = false;
          SHAPES.forEach((_, which) => ask(which).then((r) => {
            left--;
            if (r && !done) { done = true; shape = which; log("answer uses event shape", which); resolve(r); }
            else if (!left && !done) resolve(null);
          }));
        });
      }
      return ask(shape < 0 ? 0 : shape);
    }

    /** A request on the public API. Harmless ops go out in both event shapes until one answers. */
    let apiShape = -1;
    function apiRequest(op, payload, timeout) {
      listen();
      const ask = (which) => new Promise((resolve) => {
        const id = me + ":api:" + Date.now() + ":" + (++seq);
        const timer = setTimeout(() => { delete pending[id]; resolve(null); }, timeout || 1500);
        pending[id] = (msg) => { clearTimeout(timer); msg.__id = id; resolve(msg); };
        send({ k: "req", api: 1, op, from: me, id, p: payload === undefined ? null : payload }, which, EK.api);
      });
      const known = apiShape >= 0 ? apiShape : shape;
      if (known < 0 && (op === "version" || op === "catalog" || op === "status")) {
        return new Promise((resolve) => {
          let left = SHAPES.length, done = false;
          SHAPES.forEach((_, which) => ask(which).then((r) => {
            left--;
            if (r && !done) { done = true; apiShape = which; log("api answers with event shape", which); resolve(r); }
            else if (!left && !done) resolve(null);
          }));
        });
      }
      return ask(known < 0 ? 1 : known);
    }

    /** Public API info ({api, editkit, ready:{quickit}, ops}) or null when nobody answers it. */
    async function apiVersion(timeout) {
      const r = await apiRequest("version", null, timeout || 700);
      return r && r.ok !== false && r.p ? r.p : null;
    }

    /** Waits for the panel's api hello (or a version answer). Resolves the version info or null. */
    async function apiWait(maxMs) {
      const until = Date.now() + maxMs;
      while (Date.now() < until) {
        const hello = new Promise((r) => { helloWaiters.push(r); setTimeout(() => r(null), 1000); });
        const [h, v] = await Promise.all([hello, apiVersion(900)]);
        if (v) return v;
        if (h) { const v2 = await apiVersion(900); if (v2) return v2; }
      }
      return null;
    }

    function openPanel() {
      log("opening", EK.panel);
      try { cep.requestOpenExtension(EK.panel, ""); } catch (e) { log("requestOpenExtension failed", String(e)); }
    }

    /** Which way to talk to EDITKIT right now: "api", "dock" or "" (nobody answers). */
    async function route() {
      if (await apiVersion(700)) return "api";
      if (await status(500)) return "dock";
      return "";
    }

    /** Folder of the installed EDITKIT extension (user or system CEP folder), or null. */
    function installed() {
      if (installedCache !== null) return installedCache || null;
      installedCache = "";
      const roots = [path.dirname(extensionPath())];
      if (process.platform === "win32") roots.push(path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Common Files", "Adobe", "CEP", "extensions"));
      else roots.push("/Library/Application Support/Adobe/CEP/extensions");
      for (const root of roots) {
        let dirs = [];
        try { dirs = fs.readdirSync(root); } catch (e) { continue; }
        for (const d of dirs) {
          try {
            const m = fs.readFileSync(path.join(root, d, "CSXS", "manifest.xml"), "utf8");
            if (new RegExp('ExtensionBundleId="' + EK.bundle.replace(/\./g, "\\.") + '"').test(m)) { installedCache = path.join(root, d); return installedCache; }
          } catch (e) { }
        }
      }
      return null;
    }

    /** "ready" (QuickIt answers), "starting" (the panel answers but QuickIt is still loading) or "" (no answer). */
    async function status(timeout) {
      const r = await request("ping", null, timeout || 700);
      if (!r) return "";
      if (r.err) { log("ping error", r.err); return "starting"; }
      return r.p ? "ready" : "starting";
    }
    async function ping(timeout) { return (await status(timeout)) === "ready"; }

    /** Opens EDITKIT's main panel if it isn't answering and waits until it is ready. Resolves "" or the reason it failed. */
    async function ensure(maxMs) {
      let st = await status(600);
      if (st === "ready") return "";
      if (!st) {
        log("no answer: opening", EK.panel);
        try { cep.requestOpenExtension(EK.panel, ""); } catch (e) { log("requestOpenExtension failed", String(e)); }
      }
      const until = Date.now() + (maxMs || 20000);
      while (Date.now() < until) {
        await new Promise((r) => setTimeout(r, 500));
        st = await status(800);
        if (st === "ready") return "";
      }
      log("gave up waiting; last status:", st || "silent", "responses heard:", heard);
      return st === "starting" ? "EDITKIT está cargando QuickIt: inténtalo de nuevo en unos segundos"
        : "EDITKIT no contesta. Abre su panel (Ventana › Extensiones › EDITKIT) y vuelve a intentarlo";
    }

    const cacheFile = () => path.join(dataDir, "editkit-catalog.json");
    const GROUP_ICONS = { time: "spline", layer: "layers", order: "list-ordered", expr: "braces", text: "type", comp: "film",
      audio: "volume-2", align: "align-center-vertical", dist: "align-horizontal-distribute-center", tr: "move", ease: "spline", easeit: "spline", beta: "sparkles",
      captionit: "type", vocal: "mic", editkit: "app-window", tool: "app-window" };
    function iconFor(a) {
      const g = String(a.group || a.id || "").split(".")[0].toLowerCase();
      return GROUP_ICONS[g] || "zap";
    }
    /** Entries that live outside EDITKIT's command catalog. */
    function extras(es) {
      const L = (a, b) => (es ? a : b);
      return [
        { id: "vocal.voice", label: L("Aislar voz", "Isolate voice"), group: L("Audio", "Audio"), icon: "mic", entry: { kind: "vocalSplit", value: "voice", splitId: "orbitit-voice" } },
        { id: "vocal.music", label: L("Separar música", "Isolate music"), group: L("Audio", "Audio"), icon: "music", entry: { kind: "vocalSplit", value: "music", splitId: "orbitit-music" } },
        { id: "vocal.both", label: L("Separar voz y música", "Split voice and music"), group: L("Audio", "Audio"), icon: "audio-lines", entry: { kind: "vocalSplit", value: "both", splitId: "orbitit-both" } },
        { id: "open", label: L("Abrir EDITKIT (subtítulos, CaptionIt…)", "Open EDITKIT (captions, CaptionIt…)"), group: "EDITKIT", icon: "app-window", entry: { open: true } },
      ];
    }
    function readCache() { try { return readJsonFile(cacheFile()); } catch (e) { return null; } }
    /* What the last catalog said about ids beyond the list itself (EDITKIT with the stable API):
       renamed ids (aliases: old → new, EDITKIT still runs the old one), retired ones (removed: id →
       {replacement}) and whether the list is partial (EDITKIT still loading: a missing id proves nothing). */
    let lastMeta = { partial: true, aliases: {}, removed: {} };
    const objOr = (o) => (o && typeof o === "object" && !Array.isArray(o) ? o : {});

    /** [{id, label, group, icon, entry}] — live from the panel when it's open, else the last copy. */
    async function catalog(lang, live) {
      if (!installed()) return [];
      const es = /^es/.test(lang || "");
      let list = null;
      if (live !== false && await apiVersion(600)) {
        const r = await apiRequest("catalog", null, 4000);
        const items = r && r.ok !== false && r.p && Array.isArray(r.p.items) ? r.p.items : null;
        if (items) {
          list = items.filter((a) => a && a.label && a.entry).map((a) => ({ id: String(a.id || ""), label: String(a.label), group: String(a.group || ""),
            tip: a.tip ? String(a.tip) : "", icon: iconFor(a), entry: a.entry, variants: a.variants && typeof a.variants === "object" ? a.variants : null }));
          log("api catalog", list.length, r.p.partial ? "(partial)" : "", r.p.hash || "");
          lastMeta = { partial: !!r.p.partial, aliases: objOr(r.p.aliases), removed: objOr(r.p.removed) };
          // a partial list (EDITKIT still loading) is never saved; an identical one (same hash) isn't rewritten
          const prev = r.p.hash ? readCache() : null;
          if (!r.p.partial && !(prev && prev.hash && prev.hash === r.p.hash && prev.v === 2)) try {
            fs.mkdirSync(dataDir, { recursive: true });
            fs.writeFileSync(cacheFile(), JSON.stringify({ at: Date.now(), api: 1, v: 2, hash: r.p.hash || "", aliases: lastMeta.aliases, removed: lastMeta.removed, items: list }));
          } catch (e) { }
          // the API lists focus, CaptionIt and vocal split itself: keep only our "open" shortcut
          return extras(es).filter((x) => x.id === "open").concat(list);
        }
      }
      if (live !== false && await ping(600)) {
        const r = await request("catalog", null, 3000);
        if (r && !r.err && Array.isArray(r.p)) {
          list = r.p.filter((a) => a && a.id && a.label).map((a) => ({ id: String(a.id), label: String(a.label), group: String(a.group || ""), tip: a.tip ? String(a.tip) : "", icon: iconFor(a), entry: { id: String(a.id) } }));
          try { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(cacheFile(), JSON.stringify({ at: Date.now(), items: list })); } catch (e) { }
          lastMeta = { partial: false, aliases: {}, removed: {} };
        }
      }
      let fromApi = false;
      if (!list) {
        const c = readCache();
        list = c && Array.isArray(c.items) ? c.items : []; fromApi = !!(c && c.api);
        // the saved copy was a complete list when it was written
        lastMeta = { partial: !list.length, aliases: objOr(c && c.aliases), removed: objOr(c && c.removed) };
      }
      return (fromApi ? extras(es).filter((x) => x.id === "open") : extras(es)).concat(list);
    }

    /** Brings EDITKIT's panel to the front (or opens it). */
    async function focus(tool) {
      const v = await apiVersion(700);
      if (!v) { openPanel(); return { ok: true, msg: "" }; }
      // AE's Window > Extensions command toggles: on a panel already on screen it closes it.
      // Newer EDITKIT builds say whether they are visible; then there is nothing to bring forward.
      if (v.visible === true && !tool) { log("focus: already visible"); return { ok: true, msg: "EDITKIT ya está abierto en pantalla" }; }
      const r = await apiRequest("focus", tool ? { tool } : {}, 2000);
      log("focus reply", r ? { ok: r.ok, err: r.err, p: r.p } : "none");
      if (r && r.p && r.p.method === "visible") return { ok: true, msg: "EDITKIT ya está abierto en pantalla" };
      if (r && r.p && r.p.method && r.p.method !== "menu") return { ok: true, msg: "" };
      // if the menu command closed it, give it a moment and reopen it only if it is really gone
      for (let i = 0; i < 3; i++) {
        await new Promise((res) => setTimeout(res, 1000));
        if (await apiVersion(900)) return { ok: true, msg: "" };
      }
      log("focus: panel stopped answering, reopening");
      openPanel();
      return { ok: true, msg: "" };
    }

    const API_ERRORS = { noQuickIt: "EDITKIT está cargando QuickIt: inténtalo de nuevo", unknown: "EDITKIT no reconoce esta acción (¿otra versión de EDITKIT?)",
      badRequest: "EDITKIT no entendió la petición", busy: "EDITKIT está ocupado con otra tarea", noTool: "Esa herramienta no está en EDITKIT",
      noMenu: "No se encontró EDITKIT en Ventana › Extensiones", failed: "EDITKIT no pudo ejecutarla" };

    /** Runs an entry through the public API, reporting progress until "done". */
    function apiRun(entry, mods, onEvent) {
      return new Promise(async (resolve) => {
        listen();
        const which = apiShape >= 0 ? apiShape : (shape >= 0 ? shape : 1);
        const id = me + ":run:" + Date.now() + ":" + (++seq);
        let accepted = false, lastToast = "";
        const finish = (res) => { delete jobs[id]; delete pending[id]; clearTimeout(acceptTimer); resolve(res); };
        const acceptTimer = setTimeout(() => { if (!accepted) { log("api run: no answer"); finish({ ok: false, msg: "EDITKIT no contestó" }); } }, 8000);
        jobs[id] = (ev) => {
          if (ev.type === "progress") { onEvent && onEvent({ msg: ev.msg || "", fraction: ev.fraction, stage: ev.stage }); return; }
          if (ev.type === "toast") { lastToast = ev.msg || ""; onEvent && onEvent({ msg: lastToast, error: !!ev.error }); return; }
          if (ev.type !== "done") return;
          log("api done", ev);
          const msg = ev.msg ? String(ev.msg) : (ev.error ? String(ev.error) : "");
          if (ev.cancelled) return finish({ ok: true, msg: "Cancelado" });
          if (ev.timeout) return finish({ ok: true, msg: msg || "EDITKIT sigue trabajando" });
          if (ev.waitingUser) return finish({ ok: true, msg: msg || "EDITKIT espera tu respuesta en su panel" });
          if (ev.ok === false) return finish({ ok: false, msg: msg || lastToast || "EDITKIT no pudo ejecutarla" });
          finish({ ok: true, msg: msg || lastToast });
        };
        pending[id] = (res) => {
          if (res.ok === false || res.err) { log("api run refused", res.err); finish({ ok: false, msg: API_ERRORS[res.err] || String(res.err || "EDITKIT no pudo ejecutarla") }); return; }
          accepted = true; clearTimeout(acceptTimer);
          log("api run accepted", res.p && res.p.job);
        };
        log("api run", entry);
        send({ k: "req", api: 1, op: "run", from: me, id, p: { entry, mods: mods || {} } }, which, EK.api);
      });
    }

    /** Runs an EDITKIT entry. Resolves {ok, msg}. onEvent({msg, fraction, error}) gets progress (API only). */
    async function run(entry, mods, onEvent) {
      if (!installed()) return { ok: false, msg: "EDITKIT no está instalado" };
      if (entry && (entry.open || entry.focus)) return focus(entry.tool);
      let how = await route();
      if (!how) {
        openPanel();
        onEvent && onEvent({ msg: "Abriendo EDITKIT…" });
        if (await apiWait(20000)) how = "api";
        else if (await status(800)) how = "dock";
      }
      if (how === "api") return apiRun(entry, mods, onEvent);
      if (entry && entry.tool) return { ok: false, msg: "Esta versión de EDITKIT no admite esa acción" };
      const why = await ensure();
      if (why) return { ok: false, msg: why };
      log("run", entry);
      const r = await request("run", { entry, mods: mods || {} }, 60000);
      log("run reply", r ? { err: r.err, p: r.p } : "none (still working)");
      if (!r) return { ok: true, msg: "Enviado a EDITKIT" };         // long tasks keep going in EDITKIT
      if (r.err) return { ok: false, msg: r.err === "noQuickIt" ? "EDITKIT está cargando QuickIt: inténtalo de nuevo" : String(r.err) };
      const p = r.p || {};
      if (p.unknown) return { ok: false, msg: "EDITKIT no reconoce esta acción (¿otra versión de EDITKIT?)" };
      if (p.error) return { ok: false, msg: p.msg ? String(p.msg) : "EDITKIT no pudo ejecutarla" };
      return { ok: true, msg: p.msg ? String(p.msg) : "" };
    }

    /** The folder the "editkit-favorites" migration drops into the favourites ring. */
    function favoritesFolder() {
      const es = true, ex = extras(es);
      const item = (e) => ({ id: "fav-ek-" + e.id.replace(/\W/g, "-"), type: "editkit", label: { es: e.label, en: extras(false).find((x) => x.id === e.id).label }, icon: e.icon, entry: e.entry });
      return { id: "fav-editkit", type: "folder", label: { es: "EDITKIT", en: "EDITKIT" }, icon: "package", color: "#B9ACFF", items: ex.map(item) };
    }

    /** Forget what installed() found (OrbitIt just installed EDITKIT). */
    function refresh() { installedCache = null; }
    const meta = () => lastMeta;
    return { installed, refresh, ping, status, ensure, catalog, meta, run, focus, request, apiRequest, apiVersion, favoritesFolder, log, extras };
  })();

  // --- menu command catalog from AE's own localisation dictionaries -------------------------
  // Entries look like:  "$$$/AE/MenuID/0006/Precompose_2071=&Precomponer..."
  function dictionaryFile(appPackage, lang) {
    const dir = path.join(appPackage, "Dictionaries");
    const own = path.join(dir, lang, "after_effects_" + lang + ".dat");
    if (fs.existsSync(own)) return { file: own, localized: true };
    // English installs ship no dictionary: any other one still gives us keys and ids.
    try {
      for (const d of fs.readdirSync(dir)) {
        const f = path.join(dir, d, "after_effects_" + d + ".dat");
        if (fs.existsSync(f)) return { file: f, localized: false };
      }
    } catch (e) { }
    return null;
  }

  function humanize(key) {
    return key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
  }

  function cleanText(t) {
    const win = t.split("{{*MSWindows*}}");
    t = (process.platform === "win32" && win.length > 1 ? win[1] : win[0]);
    return t.replace(/&(?!&)/g, "").replace(/\{\{[^}]*\}\}/g, "").trim();
  }

  function loadCommands(appPackage, lang) {
    const src = dictionaryFile(appPackage, lang);
    // labels: every entry by "group/Key[_id]", including submenu names that carry no id
    const cat = { list: [], byRef: {}, byKey: {}, groups: {}, labels: {} };
    if (!src) return cat;
    const text = fs.readFileSync(src.file, "utf8");
    const re = /^"\$\$\$\/AE\/MenuID\/(\d+)\/([^=]+)=(.*)"\s*$/gm;
    let m;
    while ((m = re.exec(text))) {
      const group = m[1], rest = m[2], value = cleanText(m[3]);
      if (rest.indexOf("Title/") === 0) {
        cat.groups[group] = src.localized ? value : humanize(rest.slice(6));
        continue;
      }
      const km = /^([A-Za-z0-9]+)_(\d+)$/.exec(rest);
      cat.labels[group + "/" + rest] = src.localized ? value : humanize(km ? km[1] : rest);
      if (!km) continue;
      // ref = "group/Key" (what older configs stored); xref = "group/Key_id" tells apart
      // entries that share a key, like Edit › Copy and its "with property links" variants.
      const key = km[1], id = +km[2], ref = group + "/" + key, xref = group + "/" + rest;
      const entry = { id, ref, xref, key, group, name: src.localized ? value : humanize(key) };
      if (!entry.name) continue;
      cat.list.push(entry);
      cat.byRef[ref] = id;
      cat.byRef[xref] = id;
      (cat.byKey[key] = cat.byKey[key] || []).push(id);
    }
    return cat;
  }

  /** Version-proof id for a command item: ref → key → stored id. */
  function resolveCommand(cat, item) {
    if (item.ref && cat.byRef[item.ref]) return cat.byRef[item.ref];
    const plain = item.ref ? item.ref.replace(/_\d+$/, "") : null;          // id changed in another AE version
    if (plain && cat.byRef[plain]) return cat.byRef[plain];
    const key = plain ? plain.split("/").pop() : null;
    if (key && cat.byKey[key]) return cat.byKey[key][0];
    return item.cmd || 0;
  }

  /** AE's menu bar (shared/ae-menus.json) resolved against this install:
      { kind: "menu" | "section", label, icon, items } | { kind: "cmd", label, icon, cmd, ref, find? } | { kind: "fx", label, matchName }.
      `effects` is the [displayName, matchName, category] list from the host (null → no Effect categories yet). */
  function aeMenus(cat, effects, lang) {
    let spec;
    try { spec = readJsonFile(resolve("shared/ae-menus.json")); } catch (e) { return []; }
    const es = /^es/.test(lang || ""), en = /^en/.test(lang || "");
    // AE's menus follow After Effects' language; names OrbitIt keeps itself come from shared/locales
    const I18N = global.OrbitI18n, code = I18N ? I18N.normalize(lang) : es ? "es" : "en";
    const tr = (o) => (I18N ? I18N.label(o, code) : es ? o.es : o.en);
    const byXref = {};
    for (const c of cat.list) byXref[c.xref] = c;
    const strip = (s) => String(s).replace(/(\.\.\.|…)$/, "").replace(/:$/, "").trim();
    const title = (t) => typeof t === "string" ? (t[0] === "@" ? cat.groups[t.slice(1)] : cat.labels[t]) : t && tr(t);
    const effectMenus = () => {
      const byCat = {};
      for (const e of effects || []) (byCat[e[2]] = byCat[e[2]] || []).push({ kind: "fx", label: e[0], icon: "sparkles", matchName: e[1] });
      return Object.keys(byCat).sort((a, b) => a.localeCompare(b)).map((c) => ({
        kind: "menu", label: c, icon: "folder", items: byCat[c].sort((a, b) => a.label.localeCompare(b.label)),
      }));
    };
    function node(n, icon) {   // icon: the submenu's itemIcon, shared by its plain entries
      if (typeof n === "string") {
        const c = byXref[n];
        return c ? [{ kind: "cmd", label: strip(c.name), icon: icon || guessIcon(c.key), cmd: c.id, ref: c.xref }] : [];
      }
      if (n.effects) return effectMenus();
      if (n.section) {
        const items = n.items.flatMap((x) => node(x, icon));
        return items.length ? [{ kind: "section", label: title(n.section), icon: n.icon || "folder", items }] : [];
      }
      if (n.items) {
        const items = n.items.flatMap((x) => node(x, n.itemIcon)), label = title(n.sub || n.title);
        return items.length && label ? [{ kind: "menu", label: strip(label), icon: n.icon || "folder", items }] : [];
      }
      // Outside the dictionary: AE finds it by its menu name; other languages only have the id.
      if (!n.id && !es && !en) return [];
      return [{ kind: "cmd", label: strip(tr(n)), icon: n.icon || "command", cmd: n.id || 0, ref: "find:" + n.en, find: { es: n.es, en: n.en } }];
    }
    return spec.menus.flatMap((m) => node(m));
  }

  // Menu command keys are English CamelCase ("SplitLayer"); map them to a fitting icon.
  const ICON_HINTS = [
    [/^fitto/i, "maximize"], [/flip/i, "flip-horizontal-2"], [/^(reset|revert)/i, "rotate-ccw"], [/zoomin/i, "zoom-in"], [/zoomout/i, "zoom-out"],
    [/motionblur/i, "wind"], [/position/i, "move"], [/scale/i, "scaling"], [/rotat|orient/i, "rotate-cw"], [/opacity/i, "blend"],
    [/matte/i, "contrast"], [/paste/i, "clipboard-paste"], [/^cut$/i, "scissors"], [/^(remove|delete|clear)/i, "trash-2"], [/export/i, "upload"],
    [/save/i, "save"], [/import/i, "import"], [/render|queue|encoder/i, "clapperboard"], [/precomp/i, "box"],
    [/duplicate/i, "copy"], [/split/i, "scissors"], [/comp/i, "film"], [/purge|cache/i, "eraser"], [/undo/i, "undo-2"],
    [/redo/i, "redo-2"], [/mask|path/i, "pen-tool"], [/text|font/i, "type"], [/camera/i, "video"], [/light/i, "lightbulb"],
    [/solid/i, "square"], [/null/i, "crosshair"], [/keyframe|ease/i, "spline"], [/unlock/i, "lock-open"], [/lock/i, "lock"],
    [/shy|hide/i, "eye-off"], [/solo|show/i, "eye"], [/fit/i, "maximize"], [/anchor|center/i, "anchor"], [/freeze/i, "snowflake"],
    [/reverse/i, "flip-horizontal-2"], [/time/i, "timer"], [/effect/i, "sparkles"], [/workspace|window/i, "app-window"],
    [/preview|play/i, "play"], [/setting|preference/i, "settings-2"], [/close/i, "x"], [/open/i, "folder-open"],
    [/guide|grid|ruler/i, "grid-3x3"], [/track/i, "target"], [/align/i, "align-center-horizontal"], [/new/i, "plus"],
    [/select/i, "mouse-pointer-2"], [/marker/i, "bookmark"], [/audio/i, "audio-lines"], [/3d/i, "box"], [/expression/i, "braces"],
  ];
  function guessIcon(key) {
    for (const [re, icon] of ICON_HINTS) if (re.test(key)) return icon;
    return "command";
  }

  /** Recursively lists presets (.ffx) and scripts (.jsx/.jsxbin) under a folder (bounded).
      Skips AE's Startup/Shutdown folders and "(support)"-style helper folders. */
  function scanFiles(dir, opts = {}) {
    const { presets = true, scripts = true, max = 5000 } = opts;
    const out = [];
    const walk = (d, depth) => {
      if (depth > 8 || out.length >= max) return;
      let entries;
      try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
      for (const e of entries) {
        if (out.length >= max) return;
        const full = path.join(d, e.name);
        if (e.isDirectory()) {
          if (/^\(.*\)$/.test(e.name) || /^(startup|shutdown|node_modules)$/i.test(e.name) || e.name.startsWith(".")) continue;
          walk(full, depth + 1);
        } else {
          const m = /\.(ffx|jsx|jsxbin)$/i.exec(e.name);
          if (!m) continue;
          const isPreset = m[1].toLowerCase() === "ffx";
          if ((isPreset && !presets) || (!isPreset && !scripts)) continue;
          out.push({ kind: isPreset ? "preset" : "script", path: full, name: e.name.slice(0, -m[0].length), folder: path.basename(d) });
        }
      }
    };
    walk(dir, 0);
    return out;
  }
  // kept for callers that only want presets
  const scanPresets = (roots, max = 4000) => roots.filter(Boolean).flatMap((r) => scanFiles(r, { scripts: false, max }))
    .map((f) => ({ path: f.path, name: f.name, folder: f.folder }));

  global.Orbit = {
    version: "0.15.2",
    nodeRequire, fs, path, os, extensionPath, evalScript, evalJson, host,
    resolve, dataDir, configPath, readConfig, writeConfig, retryBusy, bridgeTarget, backupDir, listBackups, backupConfig, restoreBackup, defaultConfig, readJsonFile, migrate, editkit,
    loadCommands, resolveCommand, aeMenus, guessIcon, scanPresets, scanFiles,
    i18nSources: { ekContexts: EK_CONTEXTS, ekRows2 },   // tools/i18n-extraer.js reads the EDITKIT texts from here
  };
})(window);
