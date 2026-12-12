/*  OrbitIt — ExtendScript host
    Everything the radial menu does inside After Effects lives here. The CEP bridge calls
    OrbitIt.context() when the menu opens and OrbitIt.run(item) when an entry is chosen.
    All functions return JSON strings (ExtendScript has no native JSON).                      */

var OrbitIt = (function () {
    var ES = String(app.isoLanguage).indexOf("es") === 0;
    var G = (typeof $ !== "undefined" && $.global) || {};
    var TR = null;   // English text → text in the panel's language, from shared/locales (setLang)
    function T(es, en) { return TR && TR.hasOwnProperty(en) ? TR[en] : ES ? es : en; }
    /** Language of the messages: the CEP side sends its code and the "host.*" texts translated. */
    function setLang(code, table) {
        ES = String(code).indexOf("es") === 0; TR = table || null;
        G.OrbitItLang = { code: code, table: table };      // AE evaluates this file again when a page opens
        return "ok";
    }
    if (G.OrbitItLang) setLang(G.OrbitItLang.code, G.OrbitItLang.table);

    // --- tiny JSON writer --------------------------------------------------------------------
    function str(s) {
        return '"' + String(s).replace(/[\\"]/g, "\\$&").replace(/\n/g, "\\n").replace(/\r/g, "\\r")
            .replace(/\t/g, "\\t").replace(/[\x00-\x1f\u2028\u2029]/g, function (c) {
                return "\\u" + ("000" + c.charCodeAt(0).toString(16)).slice(-4);
            }) + '"';
    }
    function json(v) {
        if (v === null || v === undefined) return "null";
        var t = typeof v;
        if (t === "string") return str(v);
        if (t === "number") return isFinite(v) ? String(v) : "null";
        if (t === "boolean") return v ? "true" : "false";
        var i, out = [];
        if (v instanceof Array) {
            for (i = 0; i < v.length; i++) out.push(json(v[i]));
            return "[" + out.join(",") + "]";
        }
        for (i in v) if (v.hasOwnProperty(i)) out.push(str(i) + ":" + json(v[i]));
        return "{" + out.join(",") + "}";
    }

    function Fail(msg) { this.msg = msg; }
    function fail(msg) { throw new Fail(msg); }

    // --- helpers -----------------------------------------------------------------------------
    function comp() {
        var c = app.project.activeItem;
        if (!(c instanceof CompItem)) fail(T("Abre una composición", "Open a composition first"));
        return c;
    }
    function selected(c) {
        var s = c.selectedLayers;
        if (!s.length) fail(T("Selecciona al menos una capa", "Select at least one layer"));
        return s;
    }
    function isAV(l) { return l instanceof AVLayer || l instanceof TextLayer || l instanceof ShapeLayer; }
    function nextName(c, base) {
        var n = 1, names = {};
        for (var i = 1; i <= c.numLayers; i++) names[c.layer(i).name] = true;
        while (names[base + " " + n]) n++;
        return base + " " + n;
    }
    /** Inserts like AE does: above the first selected layer, then selects only the new one. */
    function placeNew(c, layer, sel) {
        if (sel && sel.length) {
            var top = sel[0];
            for (var i = 1; i < sel.length; i++) if (sel[i].index < top.index) top = sel[i];
            if (top !== layer) layer.moveBefore(top);
        }
        for (var j = 0; j < c.selectedLayers.length; j++) c.selectedLayers[j].selected = false;
        layer.selected = true;
        return layer;
    }
    function center(c) { return [c.width / 2, c.height / 2]; }
    function setVal(prop, v, t) { if (prop.numKeys > 0) prop.setValueAtTime(t, v); else prop.setValue(v); }

    function keyedProps(c) {
        var res = [], props = c.selectedProperties;
        for (var i = 0; i < props.length; i++) {
            var p = props[i];
            if (p instanceof Property && p.selectedKeys && p.selectedKeys.length) res.push(p);
        }
        return res;
    }

    // --- context -----------------------------------------------------------------------------
    function layerType(l) {
        if (l instanceof TextLayer) return "text";
        if (l instanceof ShapeLayer) return "shape";
        if (l instanceof CameraLayer) return "camera";
        if (l instanceof LightLayer) return "light";
        if (l.nullLayer) return "null";
        if (l.adjustmentLayer) return "adjustment";
        var src = l.source;
        if (src instanceof CompItem) return "precomp";
        if (src && src.mainSource instanceof SolidSource) return "solid";
        if (src && !src.hasVideo && src.hasAudio) return "audio";
        return "footage";
    }

    /** Kind of a selected property, for the "prop.<kind>" contexts. */
    function propKind(p) {
        var m = p.matchName;
        if (m === "ADBE Position" || m === "ADBE Position_0" || m === "ADBE Position_1" || m === "ADBE Position_2") return "position";
        if (m === "ADBE Scale") return "scale";
        if (m === "ADBE Rotate Z" || m === "ADBE Rotate X" || m === "ADBE Rotate Y" || m === "ADBE Orientation") return "rotation";
        if (m === "ADBE Opacity") return "opacity";
        if (m === "ADBE Anchor Point") return "anchor";
        if (m === "ADBE Text Document") return "text";
        if (m === "ADBE Mask Shape" || m === "ADBE Vector Shape") return "path";
        for (var q = p.parentProperty; q; q = q.parentProperty)
            if (q.matchName === "ADBE Effect Parade") return "effect";
        return "other";
    }

    /** Selected properties that hold a value (groups are skipped, except a whole effect). */
    function selectedProps(c) {
        var res = [], props = c.selectedProperties;
        for (var i = 0; i < props.length; i++) {
            var p = props[i];
            if (p instanceof Property) res.push(p);
            else if (p.parentProperty && p.parentProperty.matchName === "ADBE Effect Parade") res.push(p);
        }
        return res;
    }

    /** Which viewer has the keyboard focus: "comp", "layer", "footage" or "" (timeline, project...). */
    function viewerFocus() {
        try {
            var v = app.activeViewer;
            if (!v || !v.active) return "";
            if (v.type === ViewerType.VIEWER_COMPOSITION) return "comp";
            if (v.type === ViewerType.VIEWER_LAYER) return "layer";
            if (v.type === ViewerType.VIEWER_FOOTAGE) return "footage";
        } catch (e) { }
        return "";
    }

    function projectItemKind(it) {
        if (it instanceof CompItem) return "comp";
        if (it instanceof FolderItem) return "folder";
        if (it instanceof FootageItem) {
            if (it.mainSource instanceof SolidSource) return "solid";
            return "footage";
        }
        return "item";
    }

    /** Context chain, most specific first. The app shows the first context that has a menu:
          keys › prop.<kind> › prop › viewer.layer › layers.multi › layer.<type> › layer.3d › layer › viewer.comp › comp › default
          project.<kind> | project.multi › project.items › project › default                            */
    function context() {
        var c = app.project.activeItem, chain = [], i;
        if (!(c instanceof CompItem)) {
            var title = app.project.file ? app.project.file.displayName.replace(/\.aep$/i, "") : T("Proyecto", "Project");
            var items = app.project.selection, kind = "";
            if (items.length > 1) { chain.push("project.multi"); title = items.length + T(" elementos", " items"); kind = "multi"; }
            else if (items.length === 1) { kind = projectItemKind(items[0]); chain.push("project." + kind); title = items[0].name; }
            if (items.length) chain.push("project.items");
            chain.push("project", "default");
            return { chain: chain, title: title, items: items.length, kind: kind };
        }
        var layers = c.selectedLayers, keys = 0, title2 = c.name, view = viewerFocus(), props = [];
        if (layers.length) {
            var kp = keyedProps(c), propChain = [], whole = false;
            for (i = 0; i < kp.length; i++) keys += kp[i].selectedKeys.length;
            props = selectedProps(c);
            if (props.length) {
                var k0 = propKind(props[0]), same = true;
                for (i = 1; i < props.length; i++) if (propKind(props[i]) !== k0) same = false;
                if (same) propChain.push("prop." + k0);
                propChain.push("prop");
            }
            if (keys && props.length) {
                // Clicking a property's name selects all of its keyframes too: then the property
                // is what the user picked, and its keyframes are the second context.
                whole = true;
                for (i = 0; i < kp.length; i++) if (kp[i].selectedKeys.length < kp[i].numKeys) whole = false;
            }
            if (whole) { chain = chain.concat(propChain); chain.push("keys"); }
            else { if (keys) chain.push("keys"); chain = chain.concat(propChain); }
            if (view === "comp" || view === "layer") chain.push("viewer.layer");
            if (layers.length > 1) chain.push("layers.multi");
            var l0 = layers[0];
            chain.push("layer." + layerType(l0));
            if (isAV(l0) && l0.threeDLayer) chain.push("layer.3d");
            chain.push("layer");
            // NB: ExtendScript mis-evaluates chained ternaries (a ? b : c ? d : e) — keep if/else.
            if (keys && !whole) title2 = keys + (keys > 1 ? " keyframes" : " keyframe");
            else if (props.length === 1) title2 = props[0].name;
            else if (props.length > 1) title2 = props.length + T(" propiedades", " properties");
            else if (layers.length === 1) title2 = l0.name;
            else title2 = layers.length + T(" capas", " layers");
        } else if (view === "comp") chain.push("viewer.comp");
        chain.push("comp", "default");
        var margin = 0;
        try { margin = alignMargin(); } catch (e) { }
        return { chain: chain, title: title2, layers: layers.length, keys: keys, props: props.length, viewer: view, alignMargin: margin };
    }

    // --- easing ------------------------------------------------------------------------------
    function easeKeys(c, inInf, outInf) {
        var props = keyedProps(c), count = 0;
        if (!props.length) fail(T("Selecciona keyframes", "Select some keyframes"));
        for (var i = 0; i < props.length; i++) {
            var p = props[i], keys = p.selectedKeys;
            for (var k = 0; k < keys.length; k++) {
                var ki = keys[k];
                try {
                    var curIn = p.keyInTemporalEase(ki), curOut = p.keyOutTemporalEase(ki);
                    var newIn = [], newOut = [];
                    for (var d = 0; d < curIn.length; d++) {
                        newIn.push(inInf != null ? new KeyframeEase(0, inInf) : curIn[d]);
                        newOut.push(outInf != null ? new KeyframeEase(0, outInf) : curOut[d]);
                    }
                    var it = inInf != null ? KeyframeInterpolationType.BEZIER : p.keyInInterpolationType(ki);
                    var ot = outInf != null ? KeyframeInterpolationType.BEZIER : p.keyOutInterpolationType(ki);
                    p.setInterpolationTypeAtKey(ki, it, ot);
                    p.setTemporalEaseAtKey(ki, newIn, newOut);
                    count++;
                } catch (e) { /* property doesn't support temporal ease */ }
            }
        }
        return count;
    }

    function interpKeys(c, inType, outType) {
        var props = keyedProps(c);
        if (!props.length) fail(T("Selecciona keyframes", "Select some keyframes"));
        for (var i = 0; i < props.length; i++) {
            var p = props[i], keys = p.selectedKeys;
            for (var k = 0; k < keys.length; k++) {
                try {
                    p.setInterpolationTypeAtKey(keys[k],
                        inType == null ? p.keyInInterpolationType(keys[k]) : inType,
                        outType == null ? p.keyOutInterpolationType(keys[k]) : outType);
                } catch (e) { }
            }
        }
    }

    function reverseKeys(c) {
        var props = keyedProps(c), done = 0;
        for (var i = 0; i < props.length; i++) {
            var p = props[i], keys = p.selectedKeys;
            if (keys.length < 2) continue;
            var t0 = p.keyTime(keys[0]), t1 = p.keyTime(keys[keys.length - 1]), data = [];
            for (var k = 0; k < keys.length; k++) {
                var ki = keys[k], d = {
                    t: t0 + t1 - p.keyTime(ki), v: p.keyValue(ki),
                    it: p.keyInInterpolationType(ki), ot: p.keyOutInterpolationType(ki)
                };
                try { d.ie = p.keyInTemporalEase(ki); d.oe = p.keyOutTemporalEase(ki); } catch (e) { }
                if (p.isSpatial) { try { d.ist = p.keyInSpatialTangent(ki); d.ost = p.keyOutSpatialTangent(ki); } catch (e2) { } }
                data.push(d);
            }
            for (k = keys.length - 1; k >= 0; k--) p.removeKey(keys[k]);
            for (k = 0; k < data.length; k++) {
                var nd = data[k], idx = p.addKey(nd.t);
                p.setValueAtKey(idx, nd.v);
                p.setInterpolationTypeAtKey(idx, nd.ot, nd.it);
                if (nd.ie) try { p.setTemporalEaseAtKey(idx, nd.oe, nd.ie); } catch (e3) { }
                if (nd.ist) try { p.setSpatialTangentsAtKey(idx, nd.ost, nd.ist); } catch (e4) { }
                p.setSelectedAtKey(idx, true);
            }
            done++;
        }
        if (!done) fail(T("Selecciona 2+ keyframes en una propiedad", "Select 2+ keyframes on a property"));
    }

    /** First and last keyframe time on any property of a layer (span.a / span.b stay null without keys). */
    function keySpan(g, span) {
        var count = 0;
        try { count = g.numProperties; } catch (e) { return; }
        for (var i = 1; i <= count; i++) {
            var p = null;
            try { p = g.property(i); } catch (e2) { }
            if (!p || p.matchName === "ADBE Marker") continue;
            if (p instanceof Property) {
                if (p.numKeys > 0) {
                    var a = p.keyTime(1), b = p.keyTime(p.numKeys);
                    if (span.a === null || a < span.a) span.a = a;
                    if (span.b === null || b > span.b) span.b = b;
                }
            } else keySpan(p, span);
        }
    }
    var easeClip = null;   // copyEase → pasteEase

    /** Sets a layer's visible range exactly. Assigning inPoint makes AE slide outPoint (even when
        the value doesn't change), while assigning outPoint leaves inPoint alone — so touch inPoint
        only if needed, and always set outPoint last. */
    function setRange(l, a, b) {
        if (Math.abs(l.inPoint - a) > 1e-6) l.inPoint = a;
        l.outPoint = b;
    }

    /** Trims the selected layers' in (or out) point to the playhead, keeping the other edge.
        Only unlocked layers the playhead is inside are touched. */
    function trimEdge(isIn) {
        var c = comp(), sel = selected(c), t = c.time, done = 0, locked = 0;
        for (var i = 0; i < sel.length; i++) {
            var l = sel[i];
            if (l.locked) { locked++; continue; }
            if (!(l.inPoint < t && t < l.outPoint)) continue;
            if (isIn) setRange(l, t, l.outPoint);
            else setRange(l, l.inPoint, t);
            done++;
        }
        if (!done) {
            if (locked === sel.length) fail(T("Las capas seleccionadas están bloqueadas", "The selected layers are locked"));
            fail(T("Coloca el cursor de tiempo dentro de la capa", "Put the playhead inside the layer"));
        }
        if (locked) return locked + T(" capa(s) bloqueada(s) omitida(s)", " locked layer(s) skipped");
        return "";
    }


    // --- geometry for align / distribute -------------------------------------------------------
    /** Layer bounds in comp space at time t (ignores rotation and parents, like a quick align). */
    function bounds(l, t) {
        var r = l.sourceRectAtTime(t, false), tr = l.transform;
        var a = tr.anchorPoint.valueAtTime(t, false), s = tr.scale.valueAtTime(t, false), p = posAt(l, t);
        var sx = s[0] / 100, sy = s[1] / 100;
        var x0 = p[0] + (r.left - a[0]) * sx, y0 = p[1] + (r.top - a[1]) * sy;
        var x1 = x0 + r.width * sx, y1 = y0 + r.height * sy;
        return { l: Math.min(x0, x1), t: Math.min(y0, y1), r: Math.max(x0, x1), b: Math.max(y0, y1) };
    }
    function posAt(l, t) {
        var tr = l.transform;
        if (tr.position.dimensionsSeparated) return [tr.xPosition.valueAtTime(t, false), tr.yPosition.valueAtTime(t, false)];
        return tr.position.valueAtTime(t, false);
    }
    function moveBy(l, dx, dy, t) {
        var tr = l.transform;
        if (tr.position.dimensionsSeparated) {
            setVal(tr.xPosition, tr.xPosition.valueAtTime(t, false) + dx, t);
            setVal(tr.yPosition, tr.yPosition.valueAtTime(t, false) + dy, t);
            return;
        }
        var v = tr.position.valueAtTime(t, false);
        var nv = v.length > 2 ? [v[0] + dx, v[1] + dy, v[2]] : [v[0] + dx, v[1] + dy];
        setVal(tr.position, nv, t);
    }
    /** Selected AV layers that align/distribute can move (no parent, not locked). */
    function movable(c) {
        var sel = selected(c), res = [], skipped = 0;
        for (var i = 0; i < sel.length; i++) {
            var l = sel[i];
            if (isAV(l) && !l.parent && !l.locked) res.push(l); else skipped++;
        }
        if (!res.length) fail(T("Las capas seleccionadas no se pueden mover (bloqueadas, con padre o sin imagen)", "The selected layers can't be moved (locked, parented or not visual)"));
        return { layers: res, skipped: skipped };
    }
    function skippedMsg(n) { return n ? n + T(" capa(s) omitida(s): bloqueadas, con padre o sin imagen", " layer(s) skipped: locked, parented or not visual") : ""; }
    function byIndex(a, b) { return a.index - b.index; }

    /** Modifier keys held when the item was chosen (Alt / Shift / Ctrl). */
    function modifiers() {
        var m = { alt: false, shift: false, ctrl: false };
        try {
            var k = ScriptUI.environment.keyboardState;
            m.alt = !!k.altKey; m.shift = !!k.shiftKey; m.ctrl = !!(k.ctrlKey || k.metaKey);
        } catch (e) { }
        return m;
    }

    /** Project panel selection, or a message if it's empty. */
    function projectSelection() {
        var s = app.project.selection;
        if (!s.length) fail(T("Selecciona elementos en el panel Proyecto", "Select items in the Project panel"));
        return s;
    }
    function isAVItem(it) { return it instanceof CompItem || (it instanceof FootageItem && (it.hasVideo || it.hasAudio)); }


    // --- copy reversed keyframes (same behaviour as EDITKIT > QuickIt > "Copiar invertido") ----
    /** Every leaf property of a layer that passes `test`. */
    function walkProps(layer, test) {
        var out = [];
        function walk(g) {
            var n = 0;
            try { n = g.numProperties; } catch (e) { n = 0; }
            for (var i = 1; i <= n; i++) {
                var p = null;
                try { p = g.property(i); } catch (e2) { p = null; }
                if (!p) continue;
                var isGroup = false;
                try { isGroup = p.propertyType !== PropertyType.PROPERTY; } catch (e3) { isGroup = false; }
                if (isGroup) { walk(p); continue; }
                try { if (test(p)) out.push(p); } catch (e4) { }
            }
        }
        try { walk(layer); } catch (e) { }
        return out;
    }
    function rkEase(speed, influence) {
        if (isNaN(speed) || !isFinite(speed)) speed = 0;
        if (isNaN(influence) || !isFinite(influence)) influence = 16.666666;
        return new KeyframeEase(speed, Math.max(0.1, Math.min(100, influence)));
    }
    function rkSnapEase(arr) {
        if (!arr) return null;
        var out = [];
        for (var i = 0; i < arr.length; i++) {
            var sp = Number(arr[i].speed), inf = Number(arr[i].influence);
            out.push({ speed: isFinite(sp) ? sp : 0, influence: isFinite(inf) ? inf : 16.666666 });
        }
        return out;
    }
    function rkRead(prop, i) {
        var k = { t: prop.keyTime(i), v: prop.keyValue(i), inI: null, outI: null, inE: null, outE: null, tAuto: false, tCont: false };
        try { k.inI = prop.keyInInterpolationType(i); k.outI = prop.keyOutInterpolationType(i); } catch (e) { k.inI = k.outI = null; }
        try { k.inE = rkSnapEase(prop.keyInTemporalEase(i)); k.outE = rkSnapEase(prop.keyOutTemporalEase(i)); } catch (e2) { k.inE = k.outE = null; }
        try { k.tAuto = prop.keyTemporalAutoBezier(i); } catch (e3) { }
        try { k.tCont = prop.keyTemporalContinuous(i); } catch (e4) { }
        k.spatial = false;
        try { k.spatial = !!prop.isSpatial; } catch (e5) { }
        if (k.spatial) {
            try { k.inS = prop.keyInSpatialTangent(i); k.outS = prop.keyOutSpatialTangent(i); } catch (e6) { k.inS = null; }
            try { k.sAuto = prop.keySpatialAutoBezier(i); } catch (e7) { k.sAuto = false; }
            try { k.sCont = prop.keySpatialContinuous(i); } catch (e8) { k.sCont = false; }
            try { k.rove = prop.keyRoving(i); } catch (e9) { k.rove = false; }
        }
        return k;
    }
    /** Time runs backwards: in and out swap, and a non-spatial speed changes sign
        (spatial speeds are magnitudes, so they keep theirs). */
    function rkFlipEase(arr, spatial) {
        if (!arr || spatial) return arr;
        var out = [];
        for (var i = 0; i < arr.length; i++) out.push({ speed: -arr[i].speed, influence: arr[i].influence });
        return out;
    }
    function rkFlip(k) {
        var f = { t: k.t, v: k.v, spatial: k.spatial, inI: k.outI, outI: k.inI, tAuto: k.tAuto, tCont: k.tCont };
        f.inE = rkFlipEase(k.outE, k.spatial);
        f.outE = rkFlipEase(k.inE, k.spatial);
        if (k.spatial) { f.inS = k.outS; f.outS = k.inS; f.sAuto = k.sAuto; f.sCont = k.sCont; f.rove = k.rove; }
        return f;
    }
    function rkIndexAt(prop, t, eps) {
        var best = 0, bd = 1e12;
        for (var i = 1; i <= prop.numKeys; i++) { var d = Math.abs(prop.keyTime(i) - t); if (d < bd) { bd = d; best = i; } }
        return bd <= eps ? best : 0;
    }
    function rkStyle(prop, k, t) {
        var i = rkIndexAt(prop, t, 1e-4);
        if (i < 1) return;
        if (k.inI !== null && k.outI !== null) try { prop.setInterpolationTypeAtKey(i, k.inI, k.outI); } catch (e) { }
        if (k.spatial) {
            try { if (k.inS) prop.setSpatialTangentsAtKey(i, k.inS, k.outS); } catch (e2) { }
            try { prop.setSpatialAutoBezierAtKey(i, k.sAuto); } catch (e3) { }
            try { prop.setSpatialContinuousAtKey(i, k.sCont); } catch (e4) { }
            try { prop.setRovingAtKey(i, k.rove); } catch (e5) { }
        }
        // the flags go before the eases: turning auto-bezier on recomputes them
        try { prop.setTemporalAutoBezierAtKey(i, k.tAuto); } catch (e6) { }
        try { prop.setTemporalContinuousAtKey(i, k.tCont); } catch (e7) { }
        if (!k.tAuto && k.inE && k.outE) {
            var a = [], b = [], n;
            for (n = 0; n < k.inE.length; n++) a.push(rkEase(k.inE[n].speed, k.inE[n].influence));
            for (n = 0; n < k.outE.length; n++) b.push(rkEase(k.outE[n].speed, k.outE[n].influence));
            try { prop.setTemporalEaseAtKey(i, a, b); } catch (e8) { }
        }
    }

    /** Copies the selected keyframes reversed, starting at the playhead: the latest one lands on
        it and the rest follow (new time = playhead + (last − t)). Without selected keyframes it
        uses all the keyframes of the selected layers. One shared span keeps properties in sync. */
    function reverseKeysCopy(a) {
        var c = comp(), layers = selected(c), props = [], snap = [], i, j;
        function leafHasSel(p) { return p.canVaryOverTime && p.selectedKeys && p.selectedKeys.length > 0; }
        for (i = 0; i < layers.length; i++) props = props.concat(walkProps(layers[i], leafHasSel));
        // read the selection of every property before writing: adding a key changes it
        for (i = 0; i < props.length; i++) snap.push(props[i].selectedKeys.slice(0));
        if (!props.length) {
            for (i = 0; i < layers.length; i++) props = props.concat(walkProps(layers[i], function (p) { return p.numKeys > 0; }));
            for (i = 0; i < props.length; i++) { var all = []; for (j = 1; j <= props[i].numKeys; j++) all.push(j); snap.push(all); }
        }
        if (!props.length) fail(T("Las capas seleccionadas no tienen keyframes", "The selected layers have no keyframes"));
        var lo = null, hi = null, data = [];
        for (i = 0; i < props.length; i++) {
            var keys = [];
            for (j = 0; j < snap[i].length; j++) {
                try { var k = rkRead(props[i], snap[i][j]); keys.push(k); } catch (e) { continue; }
                if (lo === null || k.t < lo) lo = k.t;
                if (hi === null || k.t > hi) hi = k.t;
            }
            data.push(keys);
        }
        var at = c.time, made = 0, skipped = 0, keep = [];
        for (i = 0; i < props.length; i++) {
            var p = props[i], ks = data[i], news = [], bad = false;
            if (!ks.length) continue;
            for (j = 0; j < ks.length; j++) { var nt = at + (hi - ks[j].t); if (nt < -1e-6) bad = true; news.push(nt); }
            if (bad) { skipped++; continue; }
            // first every value (earliest first), then the styling, so a split segment keeps its ease
            var order = [];
            for (j = 0; j < ks.length; j++) order.push(j);
            order.sort(function (x, y) { return news[x] - news[y]; });
            var placed = [];
            for (j = 0; j < order.length; j++) {
                var o = order[j], f = rkFlip(ks[o]);
                try { p.setValueAtTime(news[o], f.v); } catch (e2) { continue; }
                placed.push({ k: f, t: news[o] });
            }
            for (j = 0; j < placed.length; j++) rkStyle(p, placed[j].k, placed[j].t);
            made += placed.length;
            keep.push({ p: p, t: news });
        }
        // leave only the new keyframes selected
        for (i = 0; i < keep.length; i++) {
            var kp2 = keep[i].p;
            for (j = 1; j <= kp2.numKeys; j++) {
                var hit = false, kt = kp2.keyTime(j);
                for (var m = 0; m < keep[i].t.length; m++) if (Math.abs(kt - keep[i].t[m]) < 1e-5) { hit = true; break; }
                try { kp2.setSelectedAtKey(j, hit); } catch (e3) { }
            }
        }
        if (!made && skipped) fail(T("La copia quedaría antes del inicio de la comp: mueve el cabezal", "The copy would start before 0: move the playhead"));
        if (!made) fail(T("Selecciona keyframes", "Select some keyframes"));
        return made + T(" keyframes copiados invertidos", " reversed keyframes copied") + (skipped ? " · " + skipped + T(" propiedad(es) omitida(s)", " propert(ies) skipped") : "");
    }

    /** Moves keyframes idxs of p by delta seconds, keeping value, ease, interpolation and tangents.
        The old ones go first (otherwise an overlap would merge them); only the moved ones stay selected
        (keepSel false: none, so a cascade over whole layers can be repeated as it was). */
    function shiftKeys(p, idxs, delta, keepSel) {
        var ks = [], i, j;
        for (i = 0; i < idxs.length; i++) ks.push(rkRead(p, idxs[i]));
        var desc = idxs.slice(0);
        desc.sort(function (x, y) { return y - x; });
        for (i = 0; i < desc.length; i++) p.removeKey(desc[i]);
        ks.sort(function (x, y) { return x.t - y.t; });
        for (i = 0; i < ks.length; i++) p.setValueAtTime(ks[i].t + delta, ks[i].v);
        for (i = 0; i < ks.length; i++) rkStyle(p, ks[i], ks[i].t + delta);
        for (j = 1; j <= p.numKeys; j++) {
            var kt = p.keyTime(j), hit = false;
            for (i = 0; i < ks.length; i++) if (Math.abs(kt - (ks[i].t + delta)) < 1e-5) { hit = true; break; }
            try { p.setSelectedAtKey(j, keepSel === false ? false : hit); } catch (e) { }
        }
        return ks.length;
    }
    function ownerLayer(p) { try { return p.propertyGroup(p.propertyDepth); } catch (e) { return null; } }

    // --- alignment (the alignment wheel) -------------------------------------------------------
    /*  OrbitIt.align(dir, mode, target, margin)
          dir     tl t tr l c r bl b br (the 3x3 grid), h v (centre on one axis)
          mode    position: moves the layer · anchor: moves the anchor point there without moving
                  the layer · both
          target  comp | selection (the box around every selected layer) | auto: comp for one
                  layer, selection for two or more
          margin  pixels kept from the edges (centres ignore it); null: the saved one
        Bounds come from sourceRectAtTime and go through the whole parent chain (anchor, scale,
        rotation and position of every parent), so parented, scaled and rotated layers land where
        they look. 3D layers align on the comp's X/Y (Z, orientation and X/Y rotation untouched).
        Writes at the current time when a property has keyframes, as AlignIt does.            */
    // [column, row] of the grid; −1 leaves that axis alone (edges move one axis, as in AlignIt)
    var ALIGN_DIRS = { tl: [0, 0], t: [-1, 0], tr: [2, 0], l: [0, -1], c: [1, 1], r: [2, -1], bl: [0, 2], b: [-1, 2], br: [2, 2], h: [1, -1], v: [-1, 1] };
    var alignLast = null;

    function alignMargin(v) {
        if (v !== undefined && v !== null && v !== "") {
            app.settings.saveSetting("OrbitIt", "alignMargin", String(Math.max(0, Number(v) || 0)));
            return;
        }
        try { if (app.settings.haveSetting("OrbitIt", "alignMargin")) return Math.max(0, Number(app.settings.getSetting("OrbitIt", "alignMargin")) || 0); } catch (e) { }
        return 0;
    }

    /** Affine 2D matrix [a, b, c, d, e, f]: (x, y) → (a·x + c·y + e, b·x + d·y + f). */
    function mMul(m, n) {
        return [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
                m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
    }
    function mApply(m, x, y) { return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]; }
    /** The linear part inverted, applied to a vector (comp-space shift → parent-space shift). */
    function mSolve(m, dx, dy) {
        var det = m[0] * m[3] - m[2] * m[1];
        if (Math.abs(det) < 1e-12) return null;
        return [(m[3] * dx - m[2] * dy) / det, (-m[1] * dx + m[0] * dy) / det];
    }
    function rot2(l, t) { try { return l.transform.rotation.valueAtTime(t, false) || 0; } catch (e) { return 0; } }
    /** Layer space → parent space: T(position) · R(rotation) · S(scale) · T(−anchor). */
    function ownMatrix(l, t) {
        var tr = l.transform, a = tr.anchorPoint.valueAtTime(t, false), s = tr.scale.valueAtTime(t, false), p = posAt(l, t);
        var r = rot2(l, t) * Math.PI / 180, cs = Math.cos(r), sn = Math.sin(r), sx = s[0] / 100, sy = s[1] / 100;
        var m = [cs * sx, sn * sx, -sn * sy, cs * sy, 0, 0];
        m[4] = p[0] - (m[0] * a[0] + m[2] * a[1]);
        m[5] = p[1] - (m[1] * a[0] + m[3] * a[1]);
        return m;
    }
    /** Parent space → comp space (identity without a parent). */
    function parentMatrix(l, t) {
        var m = [1, 0, 0, 1, 0, 0], chain = [], p = l.parent, guard = 0;
        while (p && guard++ < 100) { chain.push(p); p = p.parent; }
        for (var i = chain.length - 1; i >= 0; i--) m = mMul(m, ownMatrix(chain[i], t));
        return m;
    }
    function compMatrix(l, t) { return mMul(parentMatrix(l, t), ownMatrix(l, t)); }
    /** Comp-space box of a layer's content, or null (cameras, lights, empty layers). */
    function alignBox(l, t) {
        if (l instanceof CameraLayer || l instanceof LightLayer) return null;
        var r;
        try { r = l.sourceRectAtTime(t, false); } catch (e) { return null; }
        if (!r || (r.width <= 0 && r.height <= 0)) return null;
        var m = compMatrix(l, t), pts = [[r.left, r.top], [r.left + r.width, r.top], [r.left, r.top + r.height], [r.left + r.width, r.top + r.height]];
        var box = { l: Infinity, t: Infinity, r: -Infinity, b: -Infinity };
        for (var i = 0; i < 4; i++) {
            var q = mApply(m, pts[i][0], pts[i][1]);
            box.l = Math.min(box.l, q[0]); box.r = Math.max(box.r, q[0]);
            box.t = Math.min(box.t, q[1]); box.b = Math.max(box.b, q[1]);
        }
        return box;
    }
    /** Adds (dx, dy) in parent space to the position, as a key at t when it has keyframes. */
    function shiftPosition(l, dx, dy, t) {
        var tr = l.transform;
        if (tr.position.dimensionsSeparated) {
            if (dx) setVal(tr.xPosition, tr.xPosition.valueAtTime(t, true) + dx, t);
            if (dy) setVal(tr.yPosition, tr.yPosition.valueAtTime(t, true) + dy, t);
            return;
        }
        var v = tr.position.valueAtTime(t, true);
        setVal(tr.position, v.length > 2 ? [v[0] + dx, v[1] + dy, v[2]] : [v[0] + dx, v[1] + dy], t);
    }
    /** Grid cell (0, 1, 2 per axis; −1 = leave that axis) of a box, with the margin inside the edges. */
    function boxPoint(box, cell, margin) {
        function at(lo, hi, k) { if (k === 0) return lo + margin; if (k === 2) return hi - margin; return (lo + hi) / 2; }
        return [cell[0] < 0 ? null : at(box.l, box.r, cell[0]), cell[1] < 0 ? null : at(box.t, box.b, cell[1])];
    }
    /** Moves the anchor point to that cell of the layer's own content, keeping the layer in place. */
    function anchorTo(l, cell, t) {
        var r = l.sourceRectAtTime(t, false), tr = l.transform, a = tr.anchorPoint.valueAtTime(t, false);
        var na = [cell[0] < 0 ? a[0] : r.left + r.width * cell[0] / 2, cell[1] < 0 ? a[1] : r.top + r.height * cell[1] / 2];
        var da = [na[0] - a[0], na[1] - a[1]];
        if (Math.abs(da[0]) < 1e-9 && Math.abs(da[1]) < 1e-9) return;
        var own = ownMatrix(l, t), d = [own[0] * da[0] + own[2] * da[1], own[1] * da[0] + own[3] * da[1]];
        var pa = tr.anchorPoint.valueAtTime(t, true);
        setVal(tr.anchorPoint, pa.length > 2 ? [pa[0] + da[0], pa[1] + da[1], pa[2]] : [pa[0] + da[0], pa[1] + da[1]], t);
        shiftPosition(l, d[0], d[1], t);
    }
    function hasCamera(c) {
        for (var i = 1; i <= c.numLayers; i++) { var l = c.layer(i); if (l instanceof CameraLayer && l.enabled !== false) return true; }
        return false;
    }

    function align(dir, mode, target, margin) {
        if (dir === "repeat") {
            if (!alignLast) fail(T("Aún no has alineado nada", "Nothing aligned yet"));
            return align(alignLast.dir, alignLast.mode, alignLast.target, alignLast.margin);
        }
        var cell = ALIGN_DIRS[dir];
        if (!cell) fail("align: " + dir + "?");
        if (mode !== "anchor" && mode !== "both") mode = "position";
        if (margin === undefined || margin === null || margin === "") margin = alignMargin();
        margin = Math.max(0, Number(margin) || 0);
        var c = comp(), sel = selected(c), t = c.time, list = [], locked = 0, nested = 0, flat = 0, cam3d = 0, i, j;
        var picked = {};
        for (i = 0; i < sel.length; i++) picked[sel[i].index] = true;
        for (i = 0; i < sel.length; i++) {
            var l = sel[i], up = l.parent, inside = false;
            while (up) { if (picked[up.index]) { inside = true; break; } up = up.parent; }
            if (l.locked) { locked++; continue; }
            var box = alignBox(l, t);
            if (!box) { flat++; continue; }
            if (inside && mode !== "anchor") { nested++; continue; }   // it moves with its selected parent
            list.push({ l: l, box: box });
        }
        if (!list.length) fail(T("Las capas seleccionadas no se pueden alinear (bloqueadas o sin imagen)", "The selected layers can't be aligned (locked or not visual)"));
        if (target !== "comp" && target !== "selection") target = list.length > 1 ? "selection" : "comp";
        var area = { l: 0, t: 0, r: c.width, b: c.height };
        if (target === "selection" && list.length > 1) {
            area = { l: Infinity, t: Infinity, r: -Infinity, b: -Infinity };
            for (i = 0; i < list.length; i++) {
                var bx = list[i].box;
                area.l = Math.min(area.l, bx.l); area.t = Math.min(area.t, bx.t); area.r = Math.max(area.r, bx.r); area.b = Math.max(area.b, bx.b);
            }
        }
        var goal = boxPoint(area, cell, margin), camera = hasCamera(c);
        for (i = 0; i < list.length; i++) {
            var it = list[i], ly = it.l;
            if (ly.threeDLayer && camera) cam3d++;
            if (mode !== "anchor") {
                var have = boxPoint(it.box, cell, 0), dx = 0, dy = 0;
                // the layer's own edge meets the margin line: left edge to left + margin, and so on
                if (goal[0] !== null) dx = goal[0] - have[0];
                if (goal[1] !== null) dy = goal[1] - have[1];
                if (Math.abs(dx) > 1e-9 || Math.abs(dy) > 1e-9) {
                    var d = mSolve(parentMatrix(ly, t), dx, dy);
                    if (d) shiftPosition(ly, d[0], d[1], t);
                }
            }
            if (mode !== "position") anchorTo(ly, cell, t);
        }
        alignLast = { dir: dir, mode: mode, target: target, margin: margin };
        var notes = [];
        if (locked) notes.push(locked + T(" bloqueada(s)", " locked"));
        if (flat) notes.push(flat + T(" sin imagen", " not visual"));
        if (nested) notes.push(nested + T(" se mueve(n) con su padre", " move(s) with its parent"));
        if (cam3d) notes.push(T("3D con cámara: alineada en X/Y de la comp, Z sin tocar", "3D with a camera: aligned on the comp's X/Y, Z untouched"));
        return notes.join(" · ");
    }

    /** Asks for the margin (px) and keeps it in After Effects' settings. */
    function alignAskMargin() {
        var cur = alignMargin(), v = prompt(T("Margen de alineación (px)", "Alignment margin (px)"), String(cur));
        if (v === null) return "";
        var n = Number(String(v).replace(",", "."));
        if (!isFinite(n) || n < 0) fail(T("Escribe un número de píxeles (0 o más)", "Type a number of pixels (0 or more)"));
        alignMargin(n);
        return T("Margen: ", "Margin: ") + Math.round(n * 100) / 100 + " px";
    }

    // --- built-in actions --------------------------------------------------------------------
    var actions = {
        newSolid: function (a) {
            var c = comp(), sel = c.selectedLayers;
            var l = c.layers.addSolid(a.color || [0.16, 0.16, 0.18], nextName(c, T("Sólido", "Solid")), c.width, c.height, c.pixelAspect, c.duration);
            placeNew(c, l, sel);
        },
        newNull: function () {
            var c = comp(), sel = c.selectedLayers;
            var l = c.layers.addNull(c.duration);
            l.name = nextName(c, "Null");
            placeNew(c, l, sel);
        },
        newAdjustment: function () {
            var c = comp(), sel = c.selectedLayers;
            var l = c.layers.addSolid([1, 1, 1], nextName(c, T("Ajuste", "Adjustment")), c.width, c.height, c.pixelAspect, c.duration);
            l.adjustmentLayer = true;
            l.label = 5;
            placeNew(c, l, sel);
        },
        newShape: function () {
            var c = comp(), sel = c.selectedLayers;
            var l = c.layers.addShape();
            l.name = nextName(c, T("Forma", "Shape"));
            l.transform.position.setValue(center(c));
            placeNew(c, l, sel);
        },
        newText: function (a) {
            var c = comp(), sel = c.selectedLayers;
            var l = c.layers.addText(a.text || T("Texto", "Text"));
            var doc = l.sourceText.value;
            doc.justification = ParagraphJustification.CENTER_JUSTIFY;
            l.sourceText.setValue(doc);
            var r = l.sourceRectAtTime(c.time, false);
            l.transform.anchorPoint.setValue([r.left + r.width / 2, r.top + r.height / 2]);
            l.transform.position.setValue(center(c));
            placeNew(c, l, sel);
        },
        newCamera: function () {
            var c = comp(), sel = c.selectedLayers;
            var l = c.layers.addCamera(nextName(c, T("Cámara", "Camera")), center(c));
            placeNew(c, l, sel);
        },
        newLight: function (a) {
            var c = comp(), sel = c.selectedLayers;
            var l = c.layers.addLight(nextName(c, T("Luz", "Light")), center(c));
            var types = { point: LightType.POINT, spot: LightType.SPOT, parallel: LightType.PARALLEL, ambient: LightType.AMBIENT };
            l.lightType = types[a.type] || LightType.POINT;
            placeNew(c, l, sel);
        },
        newComp: function (a) {
            var c = app.project.items.addComp(a.name || T("Comp", "Comp") + " " + (app.project.numItems + 1),
                a.width || 1920, a.height || 1080, 1, a.duration || 10, a.fps || 30);
            c.openInViewer();
        },
        precompose: function () {
            var c = comp(), sel = selected(c), idx = [];
            for (var i = 0; i < sel.length; i++) idx.push(sel[i].index);
            idx.sort(function (x, y) { return x - y; });
            var name = (sel.length === 1 ? sel[0].name : T("Precomp", "Pre-comp")) + " " + T("comp", "comp");
            c.layers.precompose(idx, name, true);
            var l = c.layer(idx[0]);
            for (var j = 0; j < c.selectedLayers.length; j++) c.selectedLayers[j].selected = false;
            l.selected = true;
        },
        duplicate: function () {
            var c = comp(), sel = selected(c), dups = [];
            for (var i = 0; i < sel.length; i++) dups.push(sel[i].duplicate());
            for (i = 0; i < sel.length; i++) sel[i].selected = false;
            for (i = 0; i < dups.length; i++) dups[i].selected = true;
        },
        split: function () {
            var c = comp(), sel = selected(c), t = c.time, n = 0;
            for (var i = 0; i < sel.length; i++) {
                var l = sel[i];
                if (l.locked || t <= l.inPoint || t >= l.outPoint) continue;
                var out = l.outPoint, d = l.duplicate();
                l.outPoint = t;
                setRange(d, t, out);
                n++;
            }
            if (!n) fail(T("El cursor de tiempo no está dentro de la capa", "The playhead is outside the layer"));
        },
        toggle3D: function () {
            var c = comp(), sel = selected(c), on = false;
            for (var i = 0; i < sel.length; i++) if (isAV(sel[i]) && !sel[i].threeDLayer) on = true;
            for (i = 0; i < sel.length; i++) if (isAV(sel[i])) sel[i].threeDLayer = on;
        },
        toggleMotionBlur: function () {
            var c = comp(), sel = selected(c), on = false;
            for (var i = 0; i < sel.length; i++) if (isAV(sel[i]) && !sel[i].motionBlur) on = true;
            for (i = 0; i < sel.length; i++) if (isAV(sel[i])) sel[i].motionBlur = on;
            if (on) c.motionBlur = true;
        },
        sequenceLayers: function (a) {
            var c = comp(), sel = selected(c).slice(0), overlap = a.overlap || 0;
            sel.sort(function (x, y) { return x.index - y.index; });
            var t = sel[0].inPoint;
            for (var i = 0; i < sel.length; i++) {
                var l = sel[i];
                l.startTime += t - l.inPoint;
                t = l.outPoint - overlap;
            }
        },
        trimIn: function () { return trimEdge(true); },
        trimOut: function () { return trimEdge(false); },
        resetTransform: function () {
            var c = comp(), sel = selected(c), t = c.time;
            for (var i = 0; i < sel.length; i++) {
                var l = sel[i], tr = l.transform;
                if (!isAV(l)) continue;
                var three = l.threeDLayer;
                if (!tr.position.dimensionsSeparated) setVal(tr.position, three ? [c.width / 2, c.height / 2, 0] : center(c), t);
                setVal(tr.scale, three ? [100, 100, 100] : [100, 100], t);
                setVal(tr.rotation, 0, t);
                setVal(tr.opacity, 100, t);
                if (three) { setVal(tr.xRotation, 0, t); setVal(tr.yRotation, 0, t); setVal(tr.orientation, [0, 0, 0], t); }
            }
        },
        toggleSolo: function () {
            var c = comp(), sel = selected(c), on = false;
            for (var i = 0; i < sel.length; i++) if (!sel[i].solo) on = true;
            for (i = 0; i < sel.length; i++) try { sel[i].solo = on; } catch (e) { }
        },
        toggleLock: function () {
            var c = comp(), sel = selected(c);
            for (var i = 0; i < sel.length; i++) sel[i].locked = true;
        },
        unlockAll: function () {
            var c = comp();
            for (var i = 1; i <= c.numLayers; i++) c.layer(i).locked = false;
        },
        /** One control null for the selection, at its average position (Alt: one null per layer). */
        parentToNull: function (a) {
            var c = comp(), sel = selected(c).slice(0), i;
            function makeNull(group) {
                var sx = 0, sy = 0, n = 0, all3D = true;
                for (var j = 0; j < group.length; j++) {
                    var p = group[j].transform.position;
                    if (!p.dimensionsSeparated && !group[j].parent) { sx += p.value[0]; sy += p.value[1]; n++; }
                    if (!group[j].threeDLayer) all3D = false;
                }
                var nl = c.layers.addNull(c.duration);
                nl.name = nextName(c, group.length === 1 ? group[0].name + " " + T("control", "control") : T("Control", "Control"));
                nl.label = 2;
                if (all3D) nl.threeDLayer = true;
                nl.transform.position.setValue(n ? (all3D ? [sx / n, sy / n, 0] : [sx / n, sy / n]) : center(c));
                placeNew(c, nl, group);
                for (j = 0; j < group.length; j++) if (!group[j].parent) group[j].parent = nl;
                return nl;
            }
            if (a && a._mods && a._mods.alt) {
                var made = [];
                for (i = 0; i < sel.length; i++) made.push(makeNull([sel[i]]));
                for (i = 0; i < made.length; i++) made[i].selected = true;
            } else makeNull(sel);
        },
        ease: function (a) {
            var n = easeKeys(comp(), a["in"] != null ? a["in"] : null, a.out != null ? a.out : null);
            if (!n) fail(T("Esas propiedades no admiten easing", "Those properties don't support easing"));
        },
        linear: function () { interpKeys(comp(), KeyframeInterpolationType.LINEAR, KeyframeInterpolationType.LINEAR); },
        hold: function () { interpKeys(comp(), null, KeyframeInterpolationType.HOLD); },
        reverseKeys: function () { reverseKeys(comp()); },
        reverseKeysCopy: function (a) { return reverseKeysCopy(a); },
        expression: function (a) {
            var c = comp(), props = c.selectedProperties, n = 0;
            for (var i = 0; i < props.length; i++) {
                var p = props[i];
                if (p instanceof Property && p.canSetExpression) { p.expression = a.code || ""; n++; }
            }
            if (!n) fail(T("Selecciona una propiedad", "Select a property"));
        },
        tool: function (a) {
            if (!ToolType[a.tool]) fail("ToolType." + a.tool + "?");
            app.project.toolType = ToolType[a.tool];
        },
        // --- several layers ---------------------------------------------------------------------
        /** a.to: left | hcenter | right | top | vcenter | bottom. Relative to the comp; with Alt,
            to the bounds of the selection. */
        alignLayers: function (a) {
            var c = comp(), m = movable(c), ls = m.layers, t = c.time, to = a.to || "hcenter", i;
            var box = { l: 0, t: 0, r: c.width, b: c.height };
            if (a._mods && a._mods.alt) {
                if (ls.length < 2) fail(T("Selecciona 2+ capas para alinear entre sí", "Select 2+ layers to align them to each other"));
                box = bounds(ls[0], t);
                for (i = 1; i < ls.length; i++) {
                    var bb = bounds(ls[i], t);
                    box = { l: Math.min(box.l, bb.l), t: Math.min(box.t, bb.t), r: Math.max(box.r, bb.r), b: Math.max(box.b, bb.b) };
                }
            }
            for (i = 0; i < ls.length; i++) {
                var b = bounds(ls[i], t), dx = 0, dy = 0;
                if (to === "left") dx = box.l - b.l;
                else if (to === "right") dx = box.r - b.r;
                else if (to === "hcenter") dx = (box.l + box.r) / 2 - (b.l + b.r) / 2;
                else if (to === "top") dy = box.t - b.t;
                else if (to === "bottom") dy = box.b - b.b;
                else if (to === "vcenter") dy = (box.t + box.b) / 2 - (b.t + b.b) / 2;
                else fail("align: " + to + "?");
                if (dx || dy) moveBy(ls[i], dx, dy, t);
            }
            return skippedMsg(m.skipped);
        },
        /** Spreads the centres evenly between the two outermost layers (a.axis: h | v). */
        distributeLayers: function (a) {
            var c = comp(), m = movable(c), t = c.time, h = a.axis !== "v", i, list = [];
            if (m.layers.length < 3) fail(T("Selecciona 3+ capas para distribuir", "Select 3+ layers to distribute"));
            for (i = 0; i < m.layers.length; i++) {
                var b = bounds(m.layers[i], t);
                list.push({ l: m.layers[i], c: h ? (b.l + b.r) / 2 : (b.t + b.b) / 2 });
            }
            list.sort(function (x, y) { return x.c - y.c; });
            var first = list[0].c, step = (list[list.length - 1].c - first) / (list.length - 1);
            for (i = 1; i < list.length - 1; i++) {
                var d = first + step * i - list[i].c;
                if (h) moveBy(list[i].l, d, 0, t); else moveBy(list[i].l, 0, d, t);
            }
            return skippedMsg(m.skipped);
        },
        /** Offsets each layer a.frames after the previous one, in timeline order (Shift: reversed). */
        staggerLayers: function (a) {
            var c = comp(), sel = selected(c).slice(0), step = (a.frames != null ? a.frames : 2) * c.frameDuration, n = 0;
            if (sel.length < 2) fail(T("Selecciona 2+ capas", "Select 2+ layers"));
            sel.sort(byIndex);
            if (a._mods && a._mods.shift) sel.reverse();
            var base = sel[0].inPoint;
            for (var i = 0; i < sel.length; i++) {
                if (sel[i].locked) continue;
                sel[i].startTime += base + step * i - sel[i].inPoint;
                n++;
            }
            if (!n) fail(T("Las capas seleccionadas están bloqueadas", "The selected layers are locked"));
        },
        /** Parents every selected layer to the top-most one of the selection. */
        parentToTop: function () {
            var c = comp(), sel = selected(c).slice(0);
            if (sel.length < 2) fail(T("Selecciona 2+ capas", "Select 2+ layers"));
            sel.sort(byIndex);
            for (var i = 1; i < sel.length; i++) if (sel[i].parent !== sel[0]) try { sel[i].parent = sel[0]; } catch (e) { }
        },

        // --- time / work area ----------------------------------------------------------------
        /** Trims the selected layers (all of them if none is selected) to the work area. */
        trimToWorkArea: function () {
            var c = comp(), sel = c.selectedLayers, a0 = c.workAreaStart, a1 = a0 + c.workAreaDuration, n = 0, i, list = [];
            if (sel.length) list = sel; else for (i = 1; i <= c.numLayers; i++) list.push(c.layer(i));
            for (i = 0; i < list.length; i++) {
                var l = list[i];
                if (l.locked || l.outPoint <= a0 || l.inPoint >= a1) continue;
                setRange(l, Math.max(l.inPoint, a0), Math.min(l.outPoint, a1));
                n++;
            }
            if (!n) fail(T("Ninguna capa toca el área de trabajo", "No layer overlaps the work area"));
        },
        /** Sets the work area to span the selected layers. */
        workAreaToLayers: function () {
            var c = comp(), sel = selected(c), a0 = sel[0].inPoint, a1 = sel[0].outPoint;
            for (var i = 1; i < sel.length; i++) { a0 = Math.min(a0, sel[i].inPoint); a1 = Math.max(a1, sel[i].outPoint); }
            a0 = Math.max(0, a0); a1 = Math.min(c.duration, a1);
            if (a1 - a0 < c.frameDuration) fail(T("Las capas están fuera de la comp", "The layers are outside the comp"));
            c.workAreaStart = a0;
            c.workAreaDuration = a1 - a0;
        },
        /** Slides the selected layers so they start at the playhead (Alt: so they end there). */
        moveToPlayhead: function (a) {
            var c = comp(), sel = selected(c), t = c.time, toEnd = a._mods && a._mods.alt, n = 0;
            for (var i = 0; i < sel.length; i++) {
                var l = sel[i];
                if (l.locked) continue;
                l.startTime += t - (toEnd ? l.outPoint : l.inPoint);
                n++;
            }
            if (!n) fail(T("Las capas seleccionadas están bloqueadas", "The selected layers are locked"));
        },
        /** Stretches the out point of the selected layers to the end of the comp (as far as their footage allows). */
        extendToComp: function () {
            var c = comp(), sel = selected(c), end = c.duration, n = 0, tooShort = 0;
            for (var i = 0; i < sel.length; i++) {
                var l = sel[i];
                if (l.locked) continue;
                if (l.outPoint >= end) { n++; continue; }      // already reaches the end: never shorten it
                try { l.outPoint = end; } catch (e) { }
                if (l.outPoint < end - c.frameDuration / 2) tooShort++; else n++;
            }
            if (!n && !tooShort) fail(T("Las capas seleccionadas están bloqueadas", "The selected layers are locked"));
            if (tooShort) return tooShort + T(" capa(s) no llegan al final: su metraje es más corto", " layer(s) can't reach the end: their footage is shorter");
        },
        /** Marker at the playhead on the selected layers; on the comp when nothing is selected (Alt: always the comp). */
        addMarker: function (a) {
            var c = comp(), sel = c.selectedLayers, t = c.time, n = 0;
            if (!sel.length || (a._mods && a._mods.alt)) {
                if (!c.markerProperty) fail(T("Esta versión de After Effects no tiene marcadores de composición", "This After Effects version has no composition markers"));
                c.markerProperty.setValueAtTime(t, new MarkerValue(a.text || ""));
                return T("Marcador en la composición", "Composition marker added");
            }
            for (var i = 0; i < sel.length; i++) {
                try { sel[i].property("ADBE Marker").setValueAtTime(t, new MarkerValue(a.text || "")); n++; } catch (e) { }
            }
            if (!n) fail(T("No se pudo añadir el marcador", "Couldn't add the marker"));
        },
        /** Holds the frame under the playhead for the whole layer (time remapping with a single value). */
        freezeFrame: function () {
            var c = comp(), sel = selected(c), t = c.time, n = 0;
            for (var i = 0; i < sel.length; i++) {
                var l = sel[i];
                if (l.locked || !(l instanceof AVLayer) || !l.canSetTimeRemapEnabled) continue;
                var tr, v;
                if (l.timeRemapEnabled) v = l.property("ADBE Time Remapping").valueAtTime(t, false);
                else v = (t - l.startTime) * 100 / (l.stretch || 100);
                l.timeRemapEnabled = true;
                try {   // inside the footage: past its end there is no frame to hold
                    var src = l.source, fd = src.frameDuration || c.frameDuration;
                    if (src && src.duration > 0) v = Math.min(v, src.duration - fd);
                    v = Math.round(v / fd) * fd;
                } catch (e) { }
                // one keyframe holding that frame (AE refuses setValue on time remapping once it has no keys)
                tr = l.property("ADBE Time Remapping");
                var at = l.inPoint;
                tr.setValueAtTime(at, Math.max(0, v));
                for (var j = tr.numKeys; j >= 1; j--) if (Math.abs(tr.keyTime(j) - at) > 1e-6) tr.removeKey(j);
                n++;
            }
            if (!n) fail(T("Selecciona una capa de vídeo o precomposición", "Select a video or precomp layer"));
        },

        /** Trims each selected layer to its own animation: from its first keyframe to its last one. */
        trimToKeys: function () {
            var c = comp(), sel = selected(c), n = 0, none = 0;
            for (var i = 0; i < sel.length; i++) {
                var l = sel[i], span = { a: null, b: null };
                if (l.locked) continue;
                keySpan(l, span);
                if (span.a === null || span.b - span.a < c.frameDuration / 2) { none++; continue; }
                try { setRange(l, span.a, span.b + c.frameDuration); n++; } catch (e) { }
            }
            if (!n) fail(none ? T("Las capas necesitan 2+ keyframes en momentos distintos", "The layers need 2+ keyframes at different times")
                              : T("Las capas seleccionadas están bloqueadas", "The selected layers are locked"));
        },
        /** The layer above becomes each selected layer's track matte (alpha; Alt: luma). */
        matteToAbove: function (a) {
            var c = comp(), sel = selected(c).slice(0), luma = a._mods && a._mods.alt, n = 0;
            if (typeof TrackMatteType === "undefined") fail(T("Esta versión de After Effects no permite mates por script", "This After Effects version can't set mattes from scripts"));
            var type = luma ? TrackMatteType.LUMA : TrackMatteType.ALPHA;
            sel.sort(byIndex);
            for (var i = sel.length - 1; i >= 0; i--) {
                var l = sel[i];
                if (l.locked || l.index < 2 || !isAV(l)) continue;
                var up = c.layer(l.index - 1);
                if (!isAV(up)) continue;               // cameras, lights and audio can't be mattes
                try {
                    if (typeof l.setTrackMatte === "function") {
                        l.setTrackMatte(up, type);
                        if (up.enabled) try { up.enabled = false; } catch (e2) { }   // like the timeline: the matte itself stops showing
                    } else l.trackMatteType = type;    // before AE 2023 the matte is always the layer above
                    n++;
                } catch (e) { }
            }
            if (!n) fail(T("Selecciona una capa que tenga otra encima", "Select a layer with another layer above it"));
        },
        /** Selects every layer of the comp that has the label colour of a selected one. */
        selectSameLabel: function () {
            var c = comp(), sel = selected(c), labels = {}, n = 0, i;
            for (i = 0; i < sel.length; i++) labels[sel[i].label] = true;
            for (i = 1; i <= c.numLayers; i++) {
                var l = c.layer(i);
                if (labels[l.label] === true) { l.selected = true; n++; }
            }
            return n + T(" capa(s) seleccionada(s)", " layer(s) selected");
        },
        /** Duplicates the selected comps (or the open one) together with every pre-comp inside them,
            so the copy can be changed without touching the original. A pre-comp used twice is copied once. */
        deepDuplicate: function () {
            var sel = app.project.selection, comps = [], made = {}, count = 0, i;
            for (i = 0; i < sel.length; i++) if (sel[i] instanceof CompItem) comps.push(sel[i]);
            if (!comps.length && app.project.activeItem instanceof CompItem) comps.push(app.project.activeItem);
            if (!comps.length) fail(T("Selecciona o abre una composición", "Select or open a composition"));
            function dup(src, depth) {
                if (made[src.id]) return made[src.id];
                if (depth > 40) fail(T("Demasiados niveles de precomposición", "Too many pre-comp levels"));
                var d = src.duplicate();
                made[src.id] = d; count++;
                for (var k = 1; k <= d.numLayers; k++) {
                    var l = d.layer(k);
                    if (!(l.source instanceof CompItem)) continue;
                    var nd = dup(l.source, depth + 1), lk = l.locked;
                    l.locked = false;
                    try { l.replaceSource(nd, false); } finally { l.locked = lk; }
                }
                return d;
            }
            for (i = 0; i < comps.length; i++) dup(comps[i], 0);
            return count + T(" comp(s) duplicada(s) con sus precomps", " comp(s) duplicated with their pre-comps");
        },
        /** Selects every layer of the comp of the same kind (text, shape, null, solid…) as a selected one. */
        selectSameType: function () {
            var c = comp(), sel = selected(c), kinds = {}, n = 0, i;
            for (i = 0; i < sel.length; i++) kinds[layerType(sel[i])] = true;
            for (i = 1; i <= c.numLayers; i++) {
                var l = c.layer(i);
                if (kinds[layerType(l)] === true && !(l.shy && c.hideShyLayers)) { l.selected = true; n++; }
            }
            return n + T(" capa(s) seleccionada(s)", " layer(s) selected");
        },
        /** One shape layer per top-level group (Alt: deletes the original instead of hiding it). */
        explodeShapes: function (a) {
            var c = comp(), sel = selected(c).slice(0), made = [], i, j, g;
            var GROUP = "ADBE Vector Group", ROOT = "ADBE Root Vectors Group";
            var STYLE = { "ADBE Vector Graphic - Fill": true, "ADBE Vector Graphic - Stroke": true, "ADBE Vector Graphic - G-Fill": true, "ADBE Vector Graphic - G-Stroke": true };
            for (i = 0; i < sel.length; i++) {
                var L = sel[i];
                if (!(L instanceof ShapeLayer) || L.locked) continue;
                var root = L.property(ROOT), groups = [];
                for (j = 1; j <= root.numProperties; j++) if (root.property(j).matchName === GROUP) groups.push(j);
                if (groups.length < 2) continue;
                if (groups.length > 300) fail(T("Demasiados grupos (más de 300)", "Too many groups (over 300)"));
                for (g = 0; g < groups.length; g++) {
                    var keep = groups[g], d = L.duplicate();
                    // each copy keeps one group and the loose fills/strokes at the top (they paint every group);
                    // loose shapes or modifiers stay on the first copy only, so nothing is drawn twice
                    for (j = d.property(ROOT).numProperties; j >= 1; j--) {
                        var p = d.property(ROOT).property(j), mn = p.matchName;
                        if (mn === GROUP) { if (j !== keep) p.remove(); }
                        else if (g > 0 && !STYLE[mn]) p.remove();
                    }
                    d.name = L.name + " · " + d.property(ROOT).property(GROUP).name;
                    made.push(d);
                }
                if (a._mods && a._mods.alt) L.remove(); else L.enabled = false;
            }
            if (!made.length) fail(T("Selecciona una capa de forma con 2+ grupos", "Select a shape layer with 2+ groups"));
            for (i = 1; i <= c.numLayers; i++) c.layer(i).selected = false;
            for (i = 0; i < made.length; i++) made[i].selected = true;
            return made.length + T(" capas creadas", " layers created");
        },
        /** Moves the selected keyframes so the first one sits on the playhead (Alt: the last one). */
        keysToPlayhead: function (a) {
            var c = comp(), props = keyedProps(c), snap = [], lo = null, hi = null, i, j, locked = 0;
            for (i = 0; i < props.length; i++) {
                var L = ownerLayer(props[i]);
                if (L && L.locked) { props.splice(i, 1); i--; locked++; continue; }
                snap.push(props[i].selectedKeys.slice(0));
                for (j = 0; j < snap[i].length; j++) {
                    var t = props[i].keyTime(snap[i][j]);
                    if (lo === null || t < lo) lo = t;
                    if (hi === null || t > hi) hi = t;
                }
            }
            if (!props.length && locked) fail(T("Las capas seleccionadas están bloqueadas", "The selected layers are locked"));
            if (!props.length) fail(T("Selecciona keyframes", "Select some keyframes"));
            var delta = c.time - (a._mods && a._mods.alt ? hi : lo);
            if (Math.abs(delta) < 1e-6) return T("Ya están en el cabezal", "Already at the playhead");
            if (lo + delta < -1e-6) fail(T("Quedarían antes del inicio: mueve el cabezal", "They would start before 0: move the playhead"));
            var n = 0;
            for (i = 0; i < props.length; i++) n += shiftKeys(props[i], snap[i], delta);
            return n + T(" keyframe(s) movido(s)", " keyframe(s) moved");
        },
        /** Each selected layer's keyframes start N frames after the previous layer's (the layers stay put).
            Uses the selected keyframes, or all of them when none is selected. Shift: reverse order. */
        cascadeKeys: function (a) {
            var c = comp(), sel = selected(c).slice(0), step = (a.frames != null ? a.frames : 2) * c.frameDuration, i, j, n = 0;
            if (sel.length < 2) fail(T("Selecciona 2+ capas", "Select 2+ layers"));
            if (!(step > 0)) fail(T("Pon al menos 1 frame entre capas", "Set at least 1 frame between layers"));
            sel.sort(byIndex);
            if (a._mods && a._mods.shift) sel.reverse();
            function hasSel(p) { return p.canVaryOverTime && p.selectedKeys && p.selectedKeys.length > 0; }
            var any = false;
            for (i = 0; i < sel.length && !any; i++) if (walkProps(sel[i], hasSel).length) any = true;
            var k = 0;
            for (i = 0; i < sel.length; i++) {
                if (sel[i].locked) continue;
                var props = walkProps(sel[i], any ? hasSel : function (p) { return p.numKeys > 0 && p.matchName !== "ADBE Marker" && p.matchName !== "ADBE Time Remapping"; });
                if (!props.length) continue;
                var delta = step * k++;
                if (delta === 0) continue;
                for (j = 0; j < props.length; j++) {
                    var idx = [];
                    if (any) idx = props[j].selectedKeys.slice(0);
                    else for (var q = 1; q <= props[j].numKeys; q++) idx.push(q);
                    n += shiftKeys(props[j], idx, delta, any);
                }
            }
            if (k < 2) fail(T("Hacen falta 2+ capas con keyframes", "Needs 2+ layers with keyframes"));
            return n + T(" keyframe(s) en cascada", " keyframe(s) cascaded");
        },
        /** Turns the selected layers into guide layers (seen while working, never rendered), or back. */
        toggleGuide: function () {
            var c = comp(), sel = selected(c), list = [], i, turnOn = false;
            for (i = 0; i < sel.length; i++) if (!sel[i].locked && sel[i] instanceof AVLayer) list.push(sel[i]);   // cameras and lights can't be guides
            if (!list.length) fail(T("Selecciona capas visuales sin bloquear", "Select unlocked visual layers"));
            // a mixed selection all becomes guides (like the depth of field switch); only all-guides turns off
            for (i = 0; i < list.length; i++) if (!list[i].guideLayer) turnOn = true;
            for (i = 0; i < list.length; i++) try { list[i].guideLayer = turnOn; } catch (e) { }
            return turnOn ? list.length + T(" capa(s) guía: no salen en el render", " guide layer(s): left out of the render")
                          : T("Ya no son capas guía", "No longer guide layers");
        },
        /** Wiggle on the selected properties (Position if none) driven by two sliders on the layer. */
        wiggleSliders: function () {
            var c = comp(), props = selectedProps(c), work = [], i, n = 0;
            var FREQ = "Wiggle Freq", AMP = "Wiggle Amp", SL = "ADBE Slider Control";
            var VT = PropertyValueType, wigglable = {};
            wigglable[VT.OneD] = wigglable[VT.TwoD] = wigglable[VT.TwoD_SPATIAL] = wigglable[VT.ThreeD] = wigglable[VT.ThreeD_SPATIAL] = true;
            for (i = 0; i < props.length; i++)
                if (props[i].canSetExpression && props[i].propertyDepth >= 1 && wigglable[props[i].propertyValueType] === true) work.push(props[i]);
            var leaf = false;
            for (i = 0; i < props.length; i++) if (props[i] instanceof Property) leaf = true;
            if (!work.length && !leaf) {
                // nothing to wiggle selected (or only an effect): the layers' Position, axis by axis when separated
                var sel = selected(c);
                for (i = 0; i < sel.length; i++) {
                    var tg = sel[i].property("ADBE Transform Group"), pos = tg && tg.property("ADBE Position");
                    if (!pos) continue;
                    if (pos.dimensionsSeparated) {
                        work.push(tg.property("ADBE Position_0"), tg.property("ADBE Position_1"));
                        if (sel[i].threeDLayer) work.push(tg.property("ADBE Position_2"));
                    } else if (pos.canSetExpression) work.push(pos);
                }
            }
            if (!work.length) fail(T("Selecciona una propiedad numérica o una capa", "Select a numeric property or a layer"));
            // adding effects makes the Property objects stale: remember each one as a path of indices
            var jobs = [];
            for (i = 0; i < work.length; i++) {
                var p = work[i], path = [], d = p.propertyDepth;
                for (var q = p; q.propertyDepth > 0; q = q.parentProperty) path.unshift(q.propertyIndex);
                jobs.push({ layer: p.propertyGroup(d), path: path });
            }
            var locked = 0, noFx = 0;
            for (i = 0; i < jobs.length; i++) {
                var L = jobs[i].layer;
                if (L.locked) { locked++; continue; }
                var fx = L.property("ADBE Effect Parade");
                if (!fx || !fx.canAddProperty(SL)) { noFx++; continue; }      // cameras and lights have no effects
                if (!fx.property(FREQ)) { var f = fx.addProperty(SL); f.name = FREQ; f.property(1).setValue(2); }
                if (!fx.property(AMP)) { var a = L.property("ADBE Effect Parade").addProperty(SL); a.name = AMP; a.property(1).setValue(30); }
                var t = L;
                for (var k = 0; k < jobs[i].path.length; k++) t = t.property(jobs[i].path[k]);
                try {
                    t.expression = 'wiggle(effect("' + FREQ + '")(1), effect("' + AMP + '")(1))';
                    n++;
                } catch (e) { }
            }
            if (!n && locked) fail(T("Las capas seleccionadas están bloqueadas", "The selected layers are locked"));
            if (!n && noFx) fail(T("Las cámaras y luces no admiten controles de efecto", "Cameras and lights can't hold effect controls"));
            if (!n) fail(T("No se pudo añadir el wiggle a esa propiedad", "Couldn't add the wiggle to that property"));
            return T("Wiggle con controles en Efectos", "Wiggle with controls in Effects");
        },
        /** Property controller: one control (slider, point or colour) that drives the same property on the
            selected layers. prop: "selected" (the selected properties) or position / scale / rotation / opacity.
            One layer: the control goes in its own Effects; several: on a new "Controlador" null above them.
            Absolute by default (every layer takes the control's value); Alt keeps each layer's offset. */
        propSlider: function (a) {
            var c = comp(), which = (a && a.prop) || "selected", rel = !!(a && a._mods && a._mods.alt), i, j, k;
            var VT = PropertyValueType, MN = { position: "ADBE Position", scale: "ADBE Scale", rotation: "ADBE Rotate Z", opacity: "ADBE Opacity" };
            var cand = [];
            if (which === "selected") {
                var sp = selectedProps(c);
                for (i = 0; i < sp.length; i++) if (sp[i] instanceof Property) cand.push(sp[i]);
                if (!cand.length) fail(T("Selecciona una propiedad de una o varias capas", "Select a property on one or more layers"));
            } else {
                if (!MN[which]) fail(T("Propiedad desconocida", "Unknown property"));
                var sl = selected(c);
                for (i = 0; i < sl.length; i++) {
                    var tg = sl[i].property("ADBE Transform Group"), pr = tg && tg.property(MN[which]);
                    if (!pr) continue;
                    if (which === "position" && pr.dimensionsSeparated) {
                        cand.push(tg.property("ADBE Position_0"), tg.property("ADBE Position_1"));
                        if (sl[i].threeDLayer) cand.push(tg.property("ADBE Position_2"));
                    } else cand.push(pr);
                }
            }
            // what each property needs: a slider (numbers, and Scale as one uniform %), a point or a colour
            var jobs = [], locked = 0;
            for (i = 0; i < cand.length; i++) {
                var p = cand[i];
                if (!p || !p.canSetExpression) continue;
                var vt = p.propertyValueType, kind = null, dims = 1, axis = -1;
                if (p.matchName === "ADBE Scale") { kind = "scale"; dims = p.value.length; }
                else if (/^ADBE Position_[012]$/.test(p.matchName)) { kind = "point"; axis = +p.matchName.charAt(14); dims = 1; }
                else if (vt === VT.OneD) kind = "slider";
                else if (vt === VT.TwoD || vt === VT.TwoD_SPATIAL) { kind = "point"; dims = 2; }
                else if (vt === VT.ThreeD || vt === VT.ThreeD_SPATIAL) { kind = "point"; dims = 3; }
                else if (vt === VT.COLOR) kind = "color";
                if (!kind) continue;
                var L = p.propertyGroup(p.propertyDepth);
                if (L.locked) { locked++; continue; }
                // adding effects makes Property objects stale: keep a path of indices to find it again
                var path = [];
                for (var q = p; q.propertyDepth > 0; q = q.parentProperty) path.unshift(q.propertyIndex);
                var v0 = p.valueAtTime(c.time, true);
                jobs.push({ layer: L, path: path, kind: kind, dims: dims, axis: axis, key: axis >= 0 ? "ADBE Position" : p.matchName,
                            name: axis >= 0 ? p.propertyGroup(1).property("ADBE Position").name : p.name, v0: v0 });
            }
            if (!jobs.length && locked) fail(T("Las capas seleccionadas están bloqueadas", "The selected layers are locked"));
            if (!jobs.length) fail(T("Esa propiedad no admite un controlador", "That property can't take a controller"));

            // where the controls live: the layer itself when there is only one (and it holds effects), else a null
            var one = jobs[0].layer, single = true;
            for (i = 1; i < jobs.length; i++) if (jobs[i].layer !== one) single = false;
            var host = null;
            if (single) { var fx0 = one.property("ADBE Effect Parade"); if (fx0 && fx0.canAddProperty("ADBE Slider Control")) host = one; }
            if (!host) {
                var layersUsed = [];
                for (i = 0; i < jobs.length; i++) { var seen = false; for (j = 0; j < layersUsed.length; j++) if (layersUsed[j] === jobs[i].layer) seen = true; if (!seen) layersUsed.push(jobs[i].layer); }
                host = c.layers.addNull(c.duration);
                host.name = nextName(c, T("Controlador", "Controller"));
                host.label = 2;
                host.transform.position.setValue(center(c));
                placeNew(c, host, layersUsed);
                // keep the layers selected (not the null), so another controller or 0 (repeat) works on them again
                host.selected = false;
                for (i = 0; i < layersUsed.length; i++) layersUsed[i].selected = true;
            }
            function quote(s) { return '"' + String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"'; }
            function num(v) { return String(Math.round(v * 10000) / 10000); }
            function arr(v) { var o = []; for (var n = 0; n < v.length; n++) o.push(num(v[n])); return "[" + o.join(", ") + "]"; }

            // one control per property (Position X and Y share one point); the first layer's value is its start
            var fx = host.property("ADBE Effect Parade"), groups = {}, order = [];
            for (i = 0; i < jobs.length; i++) {
                var jb = jobs[i], gk = jb.key + "|" + jb.kind + "|" + (jb.axis >= 0 ? (jb.layer.threeDLayer ? 3 : 2) : jb.dims);
                if (!groups[gk]) { groups[gk] = { jobs: [], first: jb }; order.push(gk); }
                groups[gk].jobs.push(jb);
                if (jb.axis >= 0) { groups[gk].pt = groups[gk].pt || []; if (groups[gk].first.layer === jb.layer) groups[gk].pt[jb.axis] = jb.v0; }
            }
            var names = {}, made = [], n = 0;
            for (i = 1; i <= fx.numProperties; i++) names[fx.property(i).name] = true;
            for (k = 0; k < order.length; k++) {
                var g = groups[order[k]], f = g.first, mn, start;
                if (f.kind === "slider") { mn = "ADBE Slider Control"; start = f.v0; }
                else if (f.kind === "scale") { mn = "ADBE Slider Control"; start = f.v0[0]; }
                else if (f.kind === "color") { mn = "ADBE Color Control"; start = f.v0; }
                else if (f.axis >= 0) { start = g.pt || []; while (start.length < (f.layer.threeDLayer ? 3 : 2)) start.push(0); mn = start.length === 3 ? "ADBE Point3D Control" : "ADBE Point Control"; }
                else { mn = f.dims === 3 ? "ADBE Point3D Control" : "ADBE Point Control"; start = f.v0; }
                if (!fx.canAddProperty(mn)) continue;
                var ctl = fx.addProperty(mn), nm = f.name, s2 = 2;
                while (names[nm]) nm = f.name + " " + (s2++);
                names[nm] = true; ctl.name = nm;
                try { ctl.property(1).setValue(start); } catch (e1) { }
                made.push(nm);
                for (j = 0; j < g.jobs.length; j++) {
                    var J = g.jobs[j], t = J.layer;
                    for (var d = 0; d < J.path.length; d++) t = t.property(J.path[d]);
                    var ref = (host === J.layer ? "effect(" : "thisComp.layer(" + quote(host.name) + ").effect(") + quote(nm) + ")(1)", ex;
                    if (J.kind === "slider") ex = rel ? "value + (" + ref + " - " + num(start) + ")" : ref;
                    else if (J.kind === "scale") ex = rel && start !== 0 ? "value * (" + ref + " / " + num(start) + ")"
                                                   : "s = " + ref + ";\n[s, s, s].slice(0, value.length)";
                    else if (J.kind === "color") ex = ref;
                    else if (J.axis >= 0) ex = rel ? "value + (" + ref + "[" + J.axis + "] - " + num(start[J.axis]) + ")" : ref + "[" + J.axis + "]";
                    else ex = rel ? "value + (" + ref + " - " + arr(start) + ")" : ref;
                    try { t.expression = ex; n++; } catch (e2) { }
                }
            }
            if (!n) fail(T("No se pudo crear el controlador", "Couldn't create the controller"));
            return T("Controlador ", "Controller ") + made.join(", ") + (host === one && single ? "" : T(" en ", " on ") + host.name)
                 + (rel ? T(" (mantiene las diferencias)", " (keeps the offsets)") : "");
        },
        /** Bakes the expression of each selected property into one keyframe per frame and removes the
            expression (Alt: keeps it, disabled). Normalized so Alt = keep, like clearExpression. */
        bakeExpression: function (a) {
            var c = comp(), props = selectedProps(c), fd = c.frameDuration, n = 0, keep = a._mods && a._mods.alt, broken = 0, tooLong = 0;
            for (var i = 0; i < props.length; i++) {
                var p = props[i];
                if (!(p instanceof Property) || !p.expression || !p.expressionEnabled || !p.canVaryOverTime) continue;
                if (p.propertyValueType === PropertyValueType.NO_VALUE || p.propertyValueType === PropertyValueType.CUSTOM_VALUE) continue;
                if (p.expressionError) { broken++; continue; }          // baking an error would freeze wrong values
                var L = p.propertyGroup(p.propertyDepth);
                if (L.locked) continue;
                var from = Math.max(0, L.inPoint), to = Math.min(c.duration, L.outPoint);
                from = Math.ceil(from / fd - 1e-6) * fd;
                var count = Math.floor((to - from) / fd + 1e-6);
                if (count < 1) continue;
                if (count > 20000) { tooLong++; continue; }
                var times = [], vals = [];
                for (var f = 0; f < count; f++) { var tt = from + f * fd; times.push(tt); vals.push(p.valueAtTime(tt, false)); }
                if (keep) p.expressionEnabled = false; else p.expression = "";
                for (var k = p.numKeys; k >= 1; k--) p.removeKey(k);
                p.setValuesAtTimes(times, vals);
                n++;
            }
            if (!n && broken) fail(T("La expresión tiene un error: corrígela antes de convertirla", "The expression has an error: fix it before baking"));
            if (!n && tooLong) fail(T("La capa es demasiado larga para convertirla fotograma a fotograma", "The layer is too long to bake frame by frame"));
            if (!n) fail(T("Selecciona una propiedad con una expresión activa", "Select a property with an active expression"));
            return n + T(" propiedad(es) convertida(s) a keyframes", " propert(ies) baked to keyframes") + (broken + tooLong ? " · " + (broken + tooLong) + T(" omitida(s)", " skipped") : "");
        },
        /** Renames the selected layers (or project items) "Name 01", "Name 02"… in order. Alt: find and replace. */
        batchRename: function (a) {
            var c = app.project.activeItem, list = [], i;
            if (c instanceof CompItem && c.selectedLayers.length) { list = c.selectedLayers.slice(0); list.sort(byIndex); }
            else for (i = 0; i < app.project.selection.length; i++) list.push(app.project.selection[i]);
            if (!list.length) fail(T("Selecciona capas o elementos del proyecto", "Select layers or project items"));
            var n = 0;
            if (a._mods && a._mods.alt) {
                var find = prompt(T("Buscar:", "Find:"), "");
                if (find === null || find === "") return "";
                var rep = prompt(T("Reemplazar por:", "Replace with:"), "");
                if (rep === null) return "";
                for (i = 0; i < list.length; i++) {
                    if (list[i].locked) continue;
                    var nm = list[i].name.split(find).join(rep);
                    if (nm !== list[i].name) { list[i].name = nm; n++; }
                }
                return n + T(" nombre(s) cambiado(s)", " name(s) changed");
            }
            var base = prompt(T("Nombre base (se numeran en orden):", "Base name (numbered in order):"), String(list[0].name).replace(/[\s_\-]*\d+$/, ""));
            if (base === null || base === "") return "";
            var width = Math.max(2, String(list.length).length);
            for (i = 0; i < list.length; i++) {
                if (list[i].locked) continue;
                var num = String(i + 1);
                while (num.length < width) num = "0" + num;
                list[i].name = base + " " + num;
                n++;
            }
            return n + T(" renombrado(s)", " renamed");
        },
        /** The comp lasts exactly as long as its layers (the selected ones, or all): starts at the first, ends at the last. */
        compToLayers: function () {
            var c = comp(), sel = c.selectedLayers, all = [], i, j, lo = Infinity, hi = -Infinity, fd = c.frameDuration;
            for (i = 1; i <= c.numLayers; i++) all.push(c.layer(i));
            var src = sel.length ? sel : all;
            for (i = 0; i < src.length; i++) { lo = Math.min(lo, src[i].inPoint); hi = Math.max(hi, src[i].outPoint); }
            lo = Math.max(0, Math.floor(lo / fd + 1e-6) * fd);        // never cut the first frame
            hi = Math.ceil(hi / fd - 1e-6) * fd;
            var dur = hi - lo;
            if (!(dur >= fd)) fail(T("Las capas no ocupan tiempo dentro de la comp", "The layers take no time inside the comp"));
            if (dur > 10800) fail(T("Duraría más de 3 horas", "It would last over 3 hours"));   // AE's limit: check before changing anything
            if (lo > 0) {
                for (i = 0; i < all.length; i++) {
                    var l = all[i], lk = l.locked;
                    l.locked = false;
                    try { l.startTime -= lo; } finally { l.locked = lk; }
                }
                // comp markers move with the layers
                try {
                    var mk = c.markerProperty, ms = [];
                    for (j = mk.numKeys; j >= 1; j--) { ms.push({ t: mk.keyTime(j) - lo, v: mk.keyValue(j) }); mk.removeKey(j); }
                    for (j = 0; j < ms.length; j++) if (ms[j].t >= 0) mk.setValueAtTime(ms[j].t, ms[j].v);
                } catch (e) { }
                // where this comp is nested, it keeps playing the same frames at the same moment
                var used = c.usedIn;
                for (i = 0; i < used.length; i++)
                    for (j = 1; j <= used[i].numLayers; j++) {
                        var u = used[i].layer(j);
                        if (u.source !== c) continue;
                        var uk = u.locked;
                        u.locked = false;
                        try {
                            if (u.timeRemapEnabled) {
                                // remapped: its keys name inner times, which all moved lo earlier
                                var tr = u.property("ADBE Time Remapping");
                                for (var rk = 1; rk <= tr.numKeys; rk++) tr.setValueAtKey(rk, Math.max(0, tr.keyValue(rk) - lo));
                            } else {
                                // the same frames at the same moment, and the same trim on screen
                                var oi = u.inPoint, oo = u.outPoint;
                                u.startTime += lo * (u.stretch || 100) / 100;
                                try { u.inPoint = Math.max(oi, u.startTime); u.outPoint = oo; } catch (e3) { }
                            }
                        } finally { u.locked = uk; }
                    }
            }
            c.duration = dur;
            try { c.workAreaStart = 0; c.workAreaDuration = c.duration; } catch (e2) { }
            return T("Duración de la comp: ", "Comp duration: ") + Math.round(dur * 100) / 100 + " s";
        },

        // --- keyframes: copy / paste easing ----------------------------------------------------
        /** Remembers the easing of the first selected keyframe (Alt: the last one). */
        copyEase: function (a) {
            var c = comp(), props = keyedProps(c);
            if (!props.length) fail(T("Selecciona un keyframe", "Select a keyframe"));
            var p = props[0], keys = p.selectedKeys, k = a._mods && a._mods.alt ? keys[keys.length - 1] : keys[0];
            easeClip = { match: p.matchName, it: p.keyInInterpolationType(k), ot: p.keyOutInterpolationType(k),
                         ie: p.keyInTemporalEase(k)[0], oe: p.keyOutTemporalEase(k)[0] };
            return T("Easing copiado", "Easing copied");
        },
        /** Gives every selected keyframe the copied easing (influence always; speed only on the same kind of property). */
        pasteEase: function () {
            if (!easeClip) fail(T("Primero copia el easing de un keyframe", "Copy a keyframe's easing first"));
            var c = comp(), props = keyedProps(c), n = 0;
            for (var i = 0; i < props.length; i++) {
                var p = props[i], keys = p.selectedKeys, same = p.matchName === easeClip.match;
                for (var j = 0; j < keys.length; j++) {
                    var k = keys[j];
                    try {
                        // the ease first: setting it turns a key into Bezier, so the copied types go on last
                        var ie = p.keyInTemporalEase(k), oe = p.keyOutTemporalEase(k), ni = [], no = [];
                        for (var d = 0; d < ie.length; d++) {
                            ni.push(new KeyframeEase(same ? easeClip.ie.speed : ie[d].speed, easeClip.ie.influence));
                            no.push(new KeyframeEase(same ? easeClip.oe.speed : oe[d].speed, easeClip.oe.influence));
                        }
                        p.setTemporalEaseAtKey(k, ni, no);
                        p.setInterpolationTypeAtKey(k, easeClip.it, easeClip.ot);
                        n++;
                    } catch (e) { }
                }
            }
            if (!n) fail(T("Selecciona los keyframes donde pegarlo", "Select the keyframes to paste it on"));
        },

        // --- properties ----------------------------------------------------------------------
        /** Keyframe at the playhead with the current value on each selected property. */
        addKeyframe: function () {
            var c = comp(), props = selectedProps(c), t = c.time, n = 0;
            for (var i = 0; i < props.length; i++) {
                var p = props[i];
                if (!(p instanceof Property) || !p.canVaryOverTime) continue;
                try { p.setValueAtTime(t, p.valueAtTime(t, true)); n++; } catch (e) { }
            }
            if (!n) fail(T("Selecciona una propiedad animable", "Select a property that can be animated"));
        },
        /** Removes the expression from each selected property (Alt: only disables it). */
        clearExpression: function (a) {
            var c = comp(), props = selectedProps(c), n = 0, off = a._mods && a._mods.alt;
            for (var i = 0; i < props.length; i++) {
                var p = props[i];
                if (!(p instanceof Property) || !p.canSetExpression || !p.expression) continue;
                if (off) p.expressionEnabled = false; else p.expression = "";
                n++;
            }
            if (!n) fail(T("Ninguna propiedad seleccionada tiene expresión", "None of the selected properties has an expression"));
        },

        // --- cameras -------------------------------------------------------------------------
        toggleDepthOfField: function () {
            var c = comp(), sel = selected(c), cams = [], on = false, i;
            for (i = 0; i < sel.length; i++) if (sel[i] instanceof CameraLayer) cams.push(sel[i]);
            if (!cams.length) fail(T("Selecciona una cámara", "Select a camera"));
            for (i = 0; i < cams.length; i++) if (!cams[i].cameraOption.depthOfField.value) on = true;
            for (i = 0; i < cams.length; i++) cams[i].cameraOption.depthOfField.setValue(on ? 1 : 0);
        },

        // --- project panel -------------------------------------------------------------------
        /** One comp with the selected footage/comps stacked (Alt: one comp per item). */
        compFromItems: function (a) {
            var items = projectSelection(), av = [], i;
            for (i = 0; i < items.length; i++) if (isAVItem(items[i])) av.push(items[i]);
            if (!av.length) fail(T("Selecciona metraje o comps", "Select footage or comps"));
            function make(list, name) {
                var w = 0, h = 0, par = 1, fps = 0, dur = 0;
                for (var j = 0; j < list.length; j++) {
                    var it = list[j];
                    if (!w && it.hasVideo && it.width) { w = it.width; h = it.height; par = it.pixelAspect || 1; }
                    if (!fps && it.frameRate > 0) fps = it.frameRate;
                    dur = Math.max(dur, it.duration || 0);
                }
                var cc = app.project.items.addComp(name, w || 1920, h || 1080, par, dur || 10, fps || 30);
                cc.parentFolder = list[0].parentFolder;
                for (j = list.length - 1; j >= 0; j--) cc.layers.add(list[j]);
                return cc;
            }
            var last;
            if (a._mods && a._mods.alt) for (i = 0; i < av.length; i++) last = make([av[i]], av[i].name.replace(/\.[^.]+$/, ""));
            else last = make(av, av.length === 1 ? av[0].name.replace(/\.[^.]+$/, "") : T("Comp", "Comp") + " " + (app.project.numItems + 1));
            last.openInViewer();
        },
        /** Moves the selected project items into a new folder. */
        groupInFolder: function (a) {
            var items = projectSelection(), parent = items[0].parentFolder;
            var folder = app.project.items.addFolder(a.name || T("Carpeta", "Folder") + " " + (app.project.numItems + 1));
            folder.parentFolder = parent;
            for (var i = 0; i < items.length; i++) if (items[i] !== folder) try { items[i].parentFolder = folder; } catch (e) { }
        },
        /** Shows the selected footage file in Explorer / Finder. */
        revealInExplorer: function () {
            var items = projectSelection(), f = null;
            for (var i = 0; i < items.length && !f; i++)
                if (items[i] instanceof FootageItem && items[i].file) f = items[i].file;
            if (!f) fail(T("Selecciona un metraje con archivo", "Select footage that has a file"));
            if (!f.exists) fail(T("El archivo no existe: ", "File not found: ") + f.fsName);
            reveal(f);
        },
        save: function () { app.project.save(); }
    };

    /** Opens the file's folder with the file selected. */
    function reveal(f) {
        try {
            if ($.os.indexOf("Windows") >= 0) system.callSystem('explorer.exe /select,"' + f.fsName + '"');
            else system.callSystem('open -R "' + f.fsName + '"');
        } catch (e) {
            // callSystem needs "Allow Scripts to Write Files…": open the folder instead
            if (!f.parent.execute()) fail(T("Activa «Permitir que los scripts escriban archivos» en Preferencias › Scripting", "Enable \u201cAllow Scripts to Write Files\u201d in Preferences › Scripting"));
        }
    }

    // app.effects rebuilds the whole list on every access: read it once.
    function effectName(matchName) {
        var all = app.effects;
        for (var i = 0; i < all.length; i++) if (all[i].matchName === matchName) return all[i].displayName;
        return matchName;
    }

    function addEffect(matchName) {
        var c = comp(), sel = c.selectedLayers, targets = [], i;
        for (i = 0; i < sel.length; i++) if (isAV(sel[i])) targets.push(sel[i]);
        if (!targets.length) {
            // Nothing selected: apply to a fresh adjustment layer, ready to tweak.
            var adj = c.layers.addSolid([1, 1, 1], effectName(matchName), c.width, c.height, c.pixelAspect, c.duration);
            adj.adjustmentLayer = true;
            adj.label = 5;
            placeNew(c, adj, sel);
            targets.push(adj);
        }
        for (i = 0; i < targets.length; i++) {
            var fx = targets[i].property("ADBE Effect Parade");
            if (!fx.canAddProperty(matchName)) fail(T("Efecto no disponible: ", "Effect not available: ") + matchName);
            fx.addProperty(matchName);
        }
    }

    function applyPreset(path) {
        var f = new File(path);
        if (!f.exists) fail(T("No se encuentra el preset", "Preset not found"));
        var c = comp(), sel = selected(c).slice(0);
        for (var i = 0; i < sel.length; i++) {
            for (var j = 0; j < c.selectedLayers.length; j++) c.selectedLayers[j].selected = false;
            sel[i].selected = true;
            sel[i].applyPreset(f);
        }
    }

    /** Composition > Save Frame As (2233, the submenu: does nothing by itself) > File (2104: run from a
        script, AE only leaves a Photoshop still waiting in the Render Queue). Ask where, write the PNG at
        full size and offer to open its folder. */
    var SAVE_FRAME = 2104, SAVE_FRAME_MENU = 2233;
    function saveFrame() {
        var c = comp();
        if (typeof c.saveFrameToPng !== "function") { app.executeCommand(SAVE_FRAME); return ""; }
        var dir = app.project.file ? app.project.file.parent : Folder.desktop;
        var name = c.name.replace(/[\\\/:*?"<>|]/g, "_") + "_" + Math.round(c.time * c.frameRate);
        var f = new File(dir.fsName + "/" + name + ".png").saveDlg(T("Guardar fotograma", "Save frame"), $.os.indexOf("Windows") >= 0 ? "PNG:*.png" : undefined);
        if (!f) return "";
        if (!/\.png$/i.test(f.name)) {
            // typed without the extension: the dialog didn't ask about this name, so never write over a file
            var base = f.fsName, n = 2;
            f = new File(base + ".png");
            while (f.exists) f = new File(base + " (" + (n++) + ").png");
        }
        // the PNG takes the viewer's resolution (Half, Quarter…). No try/finally: ExtendScript breaks it.
        var x = c.resolutionFactor[0], y = c.resolutionFactor[1], err = null;
        if (x !== 1 || y !== 1) c.resolutionFactor = [1, 1];
        try { c.saveFrameToPng(c.time, f); } catch (e) { err = e; }
        if (x !== 1 || y !== 1) c.resolutionFactor = [x, y];
        if (err) throw err;
        var msg = T("Fotograma guardado: ", "Frame saved: ") + decodeURI(f.name);
        var w = new Window("dialog", "OrbitIt");
        w.alignChildren = "fill";
        w.add("statictext", undefined, msg);
        w.add("statictext", undefined, f.parent.fsName, { truncate: "middle" }).preferredSize.width = 380;
        var row = w.add("group");
        row.alignment = "right";
        row.add("button", undefined, T("Cerrar", "Close"), { name: "cancel" });
        row.add("button", undefined, T("Abrir carpeta", "Open folder"), { name: "ok" });
        if (w.show() === 1) { if (f.exists) reveal(f); else f.parent.execute(); }
        return msg;
    }

    // --- entry points ------------------------------------------------------------------------
    function run(item) {
        var undo = item.type === "action" || item.type === "effect" || item.type === "preset" || item.type === "jsx" ||
            (item.type === "align" && item.dir !== "margin");
        var label = item.type;
        if (typeof item.label === "string") label = item.label;
        else if (item.label) label = item.label[ES ? "es" : "en"] || item.label.en || label;
        var r;
        try {
            if (undo) app.beginUndoGroup("OrbitIt: " + label);
            switch (item.type) {
                case "action":
                    if (!actions[item.action]) fail(T("Acción desconocida: ", "Unknown action: ") + item.action);
                    var args = item.args || {};
                    args._mods = modifiers();
                    if (item.noShift) args._mods.shift = false;     // Shift+digit only picked the floating button
                    r = actions[item.action](args);
                    break;
                case "command":
                    var cmd = item.cmd;
                    if (item.find) {
                        // Panels and keyframe assistants: AE knows them by their menu name.
                        var name = item.find[ES ? "es" : "en"];
                        var found = name ? app.findMenuCommandId(name) : 0;
                        if (found) cmd = found;
                    }
                    if (!cmd) fail(T("Comando no disponible en esta versión", "Command not available in this version"));
                    if (Number(cmd) === SAVE_FRAME || Number(cmd) === SAVE_FRAME_MENU) { r = saveFrame(); break; }
                    app.executeCommand(cmd);
                    break;
                case "align":
                    // the wheel sends the mode it saw (click / Shift / Alt); otherwise the keys held now
                    var am = item.mode;
                    if (!am) { var mk = modifiers(); am = "position"; if (mk.shift) am = "anchor"; if (mk.alt) am = "both"; }   // no chained ternaries in ExtendScript
                    r = item.dir === "margin" ? alignAskMargin() : align(item.dir, am, item.target, item.margin);
                    break;
                case "effect": addEffect(item.matchName); break;
                case "preset": applyPreset(item.path); break;
                case "script":
                    var f = new File(item.path);
                    if (!f.exists) fail(T("No se encuentra el script", "Script not found"));
                    $.evalFile(f);
                    break;
                case "jsx": r = eval(item.code); break;
                default: fail(T("Tipo desconocido: ", "Unknown type: ") + item.type);
            }
            if (undo) app.endUndoGroup();
            return json({ ok: true, msg: typeof r === "string" ? r : "" });
        } catch (e) {
            if (undo) try { app.endUndoGroup(); } catch (e2) { }
            var msg;
            if (e instanceof Fail) msg = e.msg;
            else msg = String(e.message || e) + (e.line ? " (line " + e.line + ")" : "");
            return json({ ok: false, msg: msg });
        }
    }

    function info() {
        // Documents/Adobe/After Effects <year>/User Presets: AE 22+ names it by year (25 → 2025),
        // AE 17/18 were 2020/2021, older ones used the version number.
        var major = parseInt(app.version, 10);
        var year = "";   // no chained ternaries: ExtendScript gets them wrong
        if (major >= 22) year = String(2000 + major);
        else if (major === 18) year = "2021";
        else if (major === 17) year = "2020";
        var names = [year, String(major)];
        var userPresets = null;
        for (var n = 0; n < names.length && !userPresets; n++) {
            if (!names[n]) continue;
            var dir = new Folder(Folder.myDocuments.fsName + "/Adobe/After Effects " + names[n] + "/User Presets");
            if (dir.exists) userPresets = dir.fsName;
        }
        if (!userPresets) userPresets = Folder.myDocuments.fsName + "/Adobe/After Effects " + (names[0] || names[1]) + "/User Presets";
        return json({
            version: app.version, lang: app.isoLanguage, appPackage: Folder.appPackage.fsName,
            scripts: Folder.appPackage.fsName + "/Scripts", presets: Folder.appPackage.fsName + "/Presets", userPresets: userPresets,
            userScripts: Folder.userData.fsName + "/Adobe/After Effects/" + app.version.split(".").slice(0, 2).join(".") + "/Scripts",
            tools: (function () { var t = []; for (var k in ToolType) t.push(k); return t; })()
        });
    }

    function effects() {
        var list = [], all = app.effects;
        for (var i = 0; i < all.length; i++) {
            var e = all[i];
            if (e.category) list.push([e.displayName, e.matchName, e.category]);
        }
        return json(list);
    }

    return {
        context: function () { try { return json(context()); } catch (e) { return json({ chain: ["comp", "default"], error: String(e) }); } },
        run: run,
        /** OrbitIt.align(dir, mode, target, margin): see align() above. JSON reply like run(). */
        align: function (dir, mode, target, margin) { return run({ type: "align", dir: dir, mode: mode, target: target, margin: margin, label: T("Alinear", "Align") }); },
        info: info,
        effects: effects,
        setLang: setLang,
        json: json
    };
})();
