"use strict";
/**
 * DOM-level runtime injected into the Claude Code chat webview.
 *
 * Design: patch v1 rewrote Claude Code's minified `img` and `pre` components, which broke on many
 * releases. This runtime only relies on the rendered markup instead: react-markdown's
 * `pre > code.language-mermaid` and the `span[title^="Image blocked: "]` placeholder that Claude
 * Code renders for images it does not show. A `MutationObserver` inserts sibling nodes next to
 * those React nodes and hides placeholders; React nodes are never moved or removed, so React's
 * reconciliation keeps working, and inserted nodes whose host React removed are cleaned up on the
 * next scan.
 *
 * The functions are real TypeScript so they can be type-checked and unit-tested, then serialized
 * with `Function.prototype.toString()` into an IIFE prepended to `webview/index.js`. They must be
 * self-contained: no imports, no closures over module state, and only references to each other by
 * their declared names. Shared state lives in the object created by `__chatexStart`.
 *
 * Page globals set by the loader injected into `extension.js`: `__CLAUDE_MAIN_SRC` (webview URI
 * of the main script) and `__CLAUDE_WS_ROOT` (file system path of the first workspace folder).
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.__chatexFileBase = __chatexFileBase;
exports.__chatexResolveImage = __chatexResolveImage;
exports.__chatexBlockedSource = __chatexBlockedSource;
exports.__chatexSyncImages = __chatexSyncImages;
exports.__chatexRender = __chatexRender;
exports.__chatexBlockAnchor = __chatexBlockAnchor;
exports.__chatexSyncMermaid = __chatexSyncMermaid;
exports.__chatexCleanup = __chatexCleanup;
exports.__chatexStart = __chatexStart;
exports.webviewRuntimeSource = webviewRuntimeSource;
/**
 * Webview resource base: the origin of the main script URI.
 *
 * VS Code webview resource URIs look like `https://<scheme>+<authority>.vscode-resource.vscode-cdn.net<path>`,
 * so the origin followed by an absolute file path addresses any file inside `localResourceRoots`.
 */
function __chatexFileBase() {
    try {
        return window.__CLAUDE_MAIN_SRC ? new URL(window.__CLAUDE_MAIN_SRC).origin : "";
    }
    catch {
        return "";
    }
}
/**
 * Resolve a Markdown image `src` to a webview resource URI.
 *
 * Accepts `data:image/...`, absolute POSIX paths, Windows drive paths, `file://` URLs and
 * workspace-relative paths. Any other URL scheme (http, https, ...) returns `null`, so the
 * placeholder keeps showing `[Image]`: remote images stay blocked, which prevents leaking chat
 * content through image URLs.
 */
function __chatexResolveImage(src) {
    if (typeof src !== "string" || src.length === 0) {
        return null;
    }
    if (/^data:image\//i.test(src)) {
        return src;
    }
    let path = src;
    if (/^file:\/\//i.test(path)) {
        path = path.replace(/^file:\/\/(localhost)?/i, "");
    }
    else if (/^[a-z][a-z0-9+.-]*:/i.test(path) && !/^[a-z]:[\\/]/i.test(path)) {
        return null;
    }
    try {
        path = decodeURIComponent(path);
    }
    catch {
        // Keep the raw path when it is not valid percent-encoding.
    }
    if (/^\/?[a-z]:[\\/]/i.test(path)) {
        path = "/" + path.replace(/^\//, "").replace(/\\/g, "/");
    }
    if (!path.startsWith("/")) {
        let root = window.__CLAUDE_WS_ROOT || "";
        if (!root) {
            return null;
        }
        if (/^[a-z]:[\\/]/i.test(root)) {
            root = "/" + root.replace(/\\/g, "/");
        }
        path = root.replace(/\/+$/, "") + "/" + path.replace(/^\.\//, "");
    }
    const base = __chatexFileBase();
    if (!base) {
        return null;
    }
    return base + path.split("/").map(encodeURIComponent).join("/");
}
/**
 * Original image source carried by a Claude Code `[Image]` placeholder, or `null` for other spans.
 * `unknown` is what Claude Code shows when the URL transform emptied the source, so it is not a path.
 */
function __chatexBlockedSource(span) {
    const title = span.getAttribute("title") || "";
    const src = title.startsWith("Image blocked: ") ? title.slice("Image blocked: ".length) : null;
    return src === "unknown" ? null : src;
}
/** Insert an `img` before every resolvable placeholder and hide the placeholder; a load error shows it again. */
function __chatexSyncImages(state) {
    for (const span of document.querySelectorAll('span[title^="Image blocked: "]')) {
        const src = __chatexBlockedSource(span);
        const url = __chatexResolveImage(src);
        let img = state.imageFor.get(span);
        if (!url) {
            if (img) {
                img.remove();
                state.imageFor.delete(span);
            }
            span.style.display = "";
            continue;
        }
        if (!img) {
            img = document.createElement("img");
            img.className = "chatex-node";
            img.style.maxWidth = "100%";
            img.style.height = "auto";
            img.onerror = () => {
                img.style.display = "none";
                span.style.display = "";
            };
            img.onload = () => {
                img.style.display = "";
                span.style.display = "none";
            };
            state.imageFor.set(span, img);
            state.spanOf.set(img, span);
            state.validity.set(img, () => span.isConnected && __chatexResolveImage(__chatexBlockedSource(span)) !== null);
        }
        if (img.nextSibling !== span) {
            span.before(img);
        }
        if (img.getAttribute("src") !== url) {
            img.src = url;
            img.alt = src;
            img.title = src;
        }
        if (img.style.display !== "none") {
            span.style.display = "none";
        }
    }
}
/**
 * Render Mermaid source into `box` as SVG.
 *
 * Debounced so streaming replies do not re-render on every token. Invalid (often still
 * incomplete) source keeps the last successful SVG; render errors hide the box and the source
 * block below it stays visible. Mermaid is re-initialized when the VS Code theme kind changes so
 * diagrams follow light/dark themes. If Mermaid is not loaded yet, the source is forgotten so the
 * scan triggered by the loader's `chatex-mermaid-ready` event (or any later DOM change) renders it.
 */
function __chatexRender(state, box, code) {
    if (box.__chatexSource === code) {
        return;
    }
    box.__chatexSource = code;
    clearTimeout(box.__chatexTimer);
    box.__chatexTimer = setTimeout(async () => {
        const mermaid = window.mermaid;
        if (!mermaid) {
            box.__chatexSource = undefined;
            return;
        }
        try {
            const classes = document.body.classList;
            const theme = classes.contains("vscode-dark") || classes.contains("vscode-high-contrast") ? "dark" : "default";
            if (state.theme !== theme) {
                mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme, htmlLabels: false, themeVariables: { fontSize: "16px" }, flowchart: { htmlLabels: false, useMaxWidth: false, nodeSpacing: 30, rankSpacing: 40, padding: 8 }, sequence: { useMaxWidth: false }, er: { useMaxWidth: false }, state: { useMaxWidth: false } });
                state.theme = theme;
            }
            if (!(await mermaid.parse(code, { suppressErrors: true }))) {
                return;
            }
            const { svg } = await mermaid.render("chatex-mermaid-" + ++state.seq, code);
            if (box.__chatexSource !== code) {
                return;
            }
            const content = __chatexEnsureViewer(box);
            content.innerHTML = svg;
            const el = content.querySelector("svg");
            if (el) {
                el.style.maxWidth = "none";
                el.style.userSelect = "text";
                el.style.webkitUserSelect = "text";
                el.querySelectorAll("text, tspan").forEach((t) => { t.style.userSelect = "text"; t.style.cursor = "text"; });
            }
            box.style.display = "block";
            if (!box.__cxTouched) {
                __chatexFit(box);
            }
        }
        catch {
            box.style.display = "none";
        }
    }, 250);
}

/** Build the zoom/pan viewer once per box: a viewport with floating icon buttons and a transformed content layer. */
function __chatexEnsureViewer(box) {
    if (box.__cx) {
        return box.__cx.content;
    }
    if (!document.getElementById("chatex-style")) {
        const st = document.createElement("style");
        st.id = "chatex-style";
        st.textContent = ".chatex-bar{position:absolute;top:8px;right:8px;z-index:2;display:flex;gap:2px;align-items:center;padding:3px;border-radius:8px;background:var(--vscode-editorWidget-background,rgba(30,30,30,.9));border:1px solid var(--vscode-editorWidget-border,var(--vscode-panel-border));box-shadow:0 2px 8px rgba(0,0,0,.3);opacity:.55;transition:opacity .15s}.chatex-view:hover .chatex-bar,.chatex-bar:focus-within{opacity:1}.chatex-btn{display:inline-flex;align-items:center;justify-content:center;min-width:26px;height:26px;padding:0 4px;cursor:pointer;background:transparent;color:var(--vscode-foreground);border:none;border-radius:5px;font-size:11px;font-family:inherit}.chatex-btn:hover{background:var(--vscode-toolbar-hoverBackground,rgba(128,128,128,.25))}.chatex-btn svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}.chatex-zoom{font-size:11px;min-width:38px;text-align:center;opacity:.75;font-family:inherit}.chatex-sep{width:1px;height:16px;background:var(--vscode-panel-border);margin:0 3px}";
        document.head.appendChild(st);
    }
    const ICONS = {
        plus: "M8 3v10M3 8h10",
        minus: "M3 8h10",
        fit: "M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4",
        expand: "M9 2h5v5M7 14H2V9M14 2L9 7M2 14l5-5",
        close: "M3 3l10 10M13 3L3 13",
        code: "M5 4L1 8l4 4M11 4l4 4-4 4",
        copy: "M6 6h8v8H6zM3 10V2h8",
        check: "M3 8.5l3.5 3.5L13 4.5",
    };
    const icon = (name) => '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="' + ICONS[name] + '"/></svg>';
    box.innerHTML = "";
    const wrap = document.createElement("div");
    Object.assign(wrap.style, { display: "flex", flexDirection: "column", height: "100%", minHeight: "0" });
    const viewport = document.createElement("div");
    viewport.className = "chatex-view";
    Object.assign(viewport.style, { overflow: "hidden", position: "relative", height: "240px", minHeight: "120px", resize: "vertical", border: "1px solid var(--vscode-panel-border)", borderRadius: "6px", cursor: "grab", background: "var(--vscode-editor-background)" });
    const content = document.createElement("div");
    Object.assign(content.style, { transformOrigin: "0 0", position: "absolute", left: "0", top: "0" });
    viewport.appendChild(content);
    const bar = document.createElement("div");
    bar.className = "chatex-bar";
    viewport.appendChild(bar);
    const view = { x: 0, y: 0, k: 1 };
    const zoomLabel = document.createElement("span");
    zoomLabel.className = "chatex-zoom";
    box.__cx = { content, viewport, view, zoomLabel };
    const apply = () => {
        content.style.transform = "translate(" + view.x + "px," + view.y + "px) scale(" + view.k + ")";
        zoomLabel.textContent = Math.round(view.k * 100) + "%";
    };
    box.__cx.apply = apply;
    const zoomAt = (factor, cx, cy) => {
        const k = Math.min(8, Math.max(0.1, view.k * factor));
        const r = k / view.k;
        view.x = cx - (cx - view.x) * r;
        view.y = cy - (cy - view.y) * r;
        view.k = k;
        box.__cxTouched = true;
        apply();
    };
    const copyText = (text, btn, name) => {
        const done = () => { btn.innerHTML = icon("check"); setTimeout(() => { btn.innerHTML = icon(name); }, 1200); };
        const fallback = () => {
            const ta = document.createElement("textarea");
            ta.value = text;
            ta.style.position = "fixed";
            ta.style.opacity = "0";
            document.body.appendChild(ta);
            ta.select();
            try { document.execCommand("copy"); done(); } catch { /* ignore */ }
            ta.remove();
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(done, fallback);
        }
        else {
            fallback();
        }
    };
    const mkBtn = (iconName, title, fn) => {
        const b = document.createElement("button");
        b.className = "chatex-btn";
        b.innerHTML = icon(iconName);
        b.title = title;
        b.setAttribute("aria-label", title);
        b.addEventListener("click", () => fn(b));
        bar.appendChild(b);
        return b;
    };
    const sep = () => { const d = document.createElement("span"); d.className = "chatex-sep"; bar.appendChild(d); };
    const center = () => ({ x: viewport.clientWidth / 2, y: viewport.clientHeight / 2 });
    bar.appendChild(zoomLabel);
    mkBtn("minus", "Zoom out", () => { const c = center(); zoomAt(0.8, c.x, c.y); });
    mkBtn("plus", "Zoom in", () => { const c = center(); zoomAt(1.25, c.x, c.y); });
    const oneToOne = mkBtn("fit", "Fit whole diagram (or double-click it)", () => { box.__cxTouched = false; __chatexFit(box, true); });
    const actual = document.createElement("button");
    actual.className = "chatex-btn";
    actual.textContent = "1:1";
    actual.title = "Actual size (100%)";
    actual.addEventListener("click", () => { view.k = 1; view.x = 0; view.y = 0; box.__cxTouched = true; apply(); });
    bar.insertBefore(actual, oneToOne);
    sep();
    mkBtn("code", "Copy Mermaid source", (b) => copyText(box.__chatexSource || "", b, "code"));
    mkBtn("copy", "Copy the diagram as SVG", (b) => { const el = content.querySelector("svg"); copyText(el ? el.outerHTML : "", b, "copy"); });
    sep();
    let overlay = null;
    let onKey = null;
    const closeOverlay = () => {
        if (!overlay) { return; }
        box.__cxExpanded = false;
        box.appendChild(wrap);
        overlay.remove();
        overlay = null;
        window.removeEventListener("keydown", onKey, true);
        viewport.style.flex = "";
        viewport.style.resize = "vertical";
        expandBtn.innerHTML = icon("expand");
        expandBtn.title = "Open full screen (Esc to close)";
        box.__cxTouched = false;
        __chatexFit(box);
    };
    const expandBtn = mkBtn("expand", "Open full screen (Esc to close)", () => {
        if (overlay) { closeOverlay(); return; }
        overlay = document.createElement("div");
        Object.assign(overlay.style, { position: "fixed", top: "0", left: "0", right: "0", bottom: "0", zIndex: "2147483000", background: "var(--vscode-editor-background)", padding: "12px", boxSizing: "border-box" });
        overlay.appendChild(wrap);
        document.body.appendChild(overlay);
        box.__cxExpanded = true;
        viewport.style.height = "";
        viewport.style.flex = "1";
        viewport.style.resize = "none";
        expandBtn.innerHTML = icon("close");
        expandBtn.title = "Close (Esc)";
        onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); closeOverlay(); } };
        window.addEventListener("keydown", onKey, true);
        box.__cxTouched = false;
        __chatexFit(box);
    });
    viewport.addEventListener("wheel", (e) => {
        if (!e.ctrlKey && !e.metaKey && !box.__cxExpanded) { return; }
        e.preventDefault();
        const r = viewport.getBoundingClientRect();
        zoomAt(e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });
    viewport.addEventListener("dblclick", (e) => {
        if (e.target.closest("text, tspan, .chatex-bar")) { return; }
        box.__cxTouched = false;
        __chatexFit(box, true);
    });
    let drag = null;
    viewport.addEventListener("mousedown", (e) => {
        if (e.button !== 0 || e.target.closest("text, tspan, .chatex-bar")) { return; }
        drag = { x: e.clientX - view.x, y: e.clientY - view.y };
        viewport.style.cursor = "grabbing";
        e.preventDefault();
    });
    window.addEventListener("mousemove", (e) => {
        if (!drag) { return; }
        view.x = e.clientX - drag.x;
        view.y = e.clientY - drag.y;
        box.__cxTouched = true;
        apply();
    });
    window.addEventListener("mouseup", () => { drag = null; viewport.style.cursor = "grab"; });
    wrap.appendChild(viewport);
    box.appendChild(wrap);
    return content;
}
/**
 * Fit the diagram to the viewport. Contain mode (strict): the whole diagram is scaled to fit both
 * width and height, down to 10%. Automatic mode (first render): never below 60%, so a very wide
 * diagram stays readable and scrolls sideways. Inline the viewport grows with the diagram up to 70%
 * of the window; expanded it fills the screen. A 44px strip on top is kept free for the icon bar.
 */
function __chatexFit(box, strict) {
    const cx = box.__cx;
    const el = cx && cx.content.querySelector("svg");
    if (!el) { return; }
    const vb = el.viewBox && el.viewBox.baseVal;
    const w = vb && vb.width ? vb.width : parseFloat(el.getAttribute("width")) || 600;
    const h = vb && vb.height ? vb.height : parseFloat(el.getAttribute("height")) || 300;
    el.style.width = w + "px";
    el.style.height = h + "px";
    const TOP = 44;
    const PAD = 8;
    const expanded = !!box.__cxExpanded;
    const vw = cx.viewport.clientWidth - PAD * 2;
    if (!expanded) {
        const kw = Math.min(1, Math.max(strict ? 0.1 : 0.6, vw / w));
        cx.viewport.style.height = Math.min(Math.max(h * kw + TOP + PAD, 160), window.innerHeight * 0.7) + "px";
    }
    const vh = cx.viewport.clientHeight - TOP - PAD;
    const fitK = Math.min(vw / w, vh / h);
    const k = expanded ? Math.min(2, Math.max(0.1, fitK)) : Math.min(1, Math.max(strict ? 0.1 : 0.6, strict ? fitK : vw / w));
    cx.view.k = k;
    cx.view.x = PAD + Math.max(0, (vw - w * k) / 2);
    cx.view.y = TOP + Math.max(0, (vh - h * k) / 2);
    cx.apply();
}
/**
 * Node before which a Mermaid box is inserted: the code block wrapper that also holds the
 * absolutely positioned copy button, so the button does not cover the diagram. Falls back to the
 * `pre` itself, which only changes the position.
 */
function __chatexBlockAnchor(pre) {
    const parent = pre.parentElement;
    return parent && /codeBlock/i.test(parent.className || "") ? parent : pre;
}
/** Insert an SVG box above every Mermaid code block; the source and its copy button stay below. */
function __chatexSyncMermaid(state) {
    for (const code of document.querySelectorAll("pre > code.language-mermaid")) {
        const pre = code.parentElement;
        const anchor = __chatexBlockAnchor(pre);
        let box = state.mermaidFor.get(pre);
        if (!box) {
            box = document.createElement("div");
            box.className = "chatex-node chatex-mermaid";
            Object.assign(box.style, {
                display: "none",
                background: "var(--vscode-editor-background)",
                padding: "8px",
                borderRadius: "4px",
                marginBottom: "4px",
            });
            state.mermaidFor.set(pre, box);
            state.validity.set(box, () => pre.isConnected && pre.querySelector(":scope > code.language-mermaid") !== null);
        }
        if (box.nextSibling !== anchor) {
            anchor.before(box);
        }
        __chatexRender(state, box, code.textContent || "");
    }
}
/** Remove inserted nodes whose host React removed or that no longer match, showing their placeholders again. */
function __chatexCleanup(state) {
    for (const node of document.querySelectorAll(".chatex-node")) {
        const valid = state.validity.get(node);
        if (valid && valid()) {
            continue;
        }
        node.remove();
        const span = state.spanOf.get(node);
        if (span) {
            state.imageFor.delete(span);
            span.style.display = "";
        }
    }
}
/**
 * Observe the page and scan at most once per animation frame.
 *
 * Every scan is idempotent and writes to the DOM only when something differs, so the observer
 * does not loop on its own changes; only `title` and `class` attributes are observed, while the
 * runtime itself only changes `style`. The loader's `chatex-mermaid-ready` event also schedules a
 * scan, for diagrams that were found before Mermaid finished loading.
 */
function __chatexStart() {
    if (window.__chatexRuntime) {
        return;
    }
    window.__chatexRuntime = true;
    const state = {
        validity: new WeakMap(),
        imageFor: new WeakMap(),
        spanOf: new WeakMap(),
        mermaidFor: new WeakMap(),
        theme: "",
        seq: 0,
        scheduled: false,
    };
    const schedule = () => {
        if (state.scheduled) {
            return;
        }
        state.scheduled = true;
        requestAnimationFrame(() => {
            state.scheduled = false;
            __chatexCleanup(state);
            __chatexSyncImages(state);
            __chatexSyncMermaid(state);
        });
    };
    window.addEventListener("chatex-mermaid-ready", schedule);
    new MutationObserver(schedule).observe(document.documentElement, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["title", "class"],
    });
    schedule();
}
/** Runtime source, ready to prepend to the webview bundle: all functions in an IIFE that starts the observer. */
function webviewRuntimeSource() {
    const fns = [
        __chatexFileBase,
        __chatexResolveImage,
        __chatexBlockedSource,
        __chatexSyncImages,
        __chatexEnsureViewer,
        __chatexFit,
        __chatexRender,
        __chatexBlockAnchor,
        __chatexSyncMermaid,
        __chatexCleanup,
        __chatexStart,
    ];
    return `(()=>{\n${fns.map((fn) => fn.toString()).join("\n")}\n__chatexStart();\n})();`;
}
//# sourceMappingURL=webviewRuntime.js.map