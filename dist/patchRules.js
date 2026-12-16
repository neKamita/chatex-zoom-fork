"use strict";
/**
 * Text transformations applied to Claude Code's bundled `extension.js` and `webview/index.js`.
 *
 * Design: Claude Code ships minified bundles whose identifiers and component code change on every
 * release. Patch v1 rewrote the `img`/`pre` components and the URL transform selector directly,
 * and its anchors broke often. Since v2 the features live in a DOM-level runtime
 * (`webviewRuntime.ts`) that only relies on the rendered markup, and the bundles are touched in
 * a few loosely matched places:
 *
 * - `extension.js`: the start of every `localResourceRoots:[` array, and the main `<script>` tag
 *   (any attribute order, only `src` and a templated `nonce` are required), after which a small
 *   loader is injected.
 * - `extension.js` (optional): the `includeProgrammaticSessions` getters that decide whether the
 *   session history lists sessions started through the Agent SDK (for example from Paseo). A miss
 *   only hides those sessions again, so it is reported as a warning.
 * - `extension.js` (optional): every `await this.buildSessionList()`, whose result is passed
 *   through `__chatexPaseoTitles` (`hostRuntime.ts`) so Paseo-started sessions show their Paseo
 *   title. A miss only keeps Claude Code's titles, so it is reported as a warning.
 * - `webview/index.js`: react-markdown's own URL attribute write (third-party code, more stable
 *   than Claude Code's components). This anchor is optional: without it only `file://` and
 *   `data:` images are lost, so a miss is reported as a warning instead of failing the patch.
 *
 * A required anchor that does not match raises `PatchAnchorError` instead of silently skipping,
 * so a Claude Code release with a changed structure leaves the files untouched and is reported.
 *
 * This module is pure (no file system, no `vscode`), so it can be unit-tested against fixtures
 * and against the real installed bundles.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.URL_ATTR_ANCHOR = exports.PASEO_TITLES_ANCHOR = exports.SDK_SESSIONS_ANCHOR = exports.SHOW_SDK_SESSIONS_SETTING = exports.CONFIG_SECTION = exports.PatchAnchorError = exports.ANY_PATCH_MARKER_RE = exports.PATCH_MARKER = exports.PATCH_VERSION = void 0;
exports.patchVersionOf = patchVersionOf;
exports.patchExtensionJs = patchExtensionJs;
exports.patchWebviewJs = patchWebviewJs;
const hostRuntime_1 = require("./hostRuntime");
const webviewRuntime_1 = require("./webviewRuntime");
/** Bumped whenever the generated patch changes; an older marker triggers a re-patch from backup. */
exports.PATCH_VERSION = 5;
/**
 * Marker embedded in patched files; its presence means "patched by this patch version".
 *
 * The `CLAUDE_IMAGE_MERMAID_PATCH` name predates the rename to ChatEx and is kept on purpose: it
 * is an on-disk format shared with the previous extension (`yacper.claude-code-image-mermaid`)
 * and with `ai/claude/claude_vscode_media_patch.py`. With the same name, an old build still
 * installed next to ChatEx sees a newer patch and leaves it alone, and its uninstall hook
 * restores from the `*.orig` backup instead of deleting the backup under a patch it does not
 * recognize, which would leave ChatEx unable to re-patch.
 */
exports.PATCH_MARKER = `CLAUDE_IMAGE_MERMAID_PATCH[${exports.PATCH_VERSION}]`;
/**
 * Matches markers of any version of this patch, including the original standalone script's
 * `CLAUDE_MEDIA_PATCH` (treated as version 0). Group 1 holds the version of versioned markers.
 */
exports.ANY_PATCH_MARKER_RE = /CLAUDE_IMAGE_MERMAID_PATCH\[(\d+)\]|CLAUDE_MEDIA_PATCH/;
/**
 * Patch version found in `text`, `0` for the legacy standalone-script marker, or `undefined`
 * when the text is not patched.
 */
function patchVersionOf(text) {
    const m = exports.ANY_PATCH_MARKER_RE.exec(text);
    return m ? Number(m[1] ?? 0) : undefined;
}
/** Minified JavaScript identifier; includes `$`. */
const ID = String.raw `[\w$]+`;
/** Raised when an anchor does not match the expected number of times. */
class PatchAnchorError extends Error {
    anchor;
    expected;
    actual;
    /**
     * @param anchor Human-readable anchor name, used in logs and notifications.
     * @param expected Expected match count description, for example `1` or `>= 1`.
     * @param actual Actual match count.
     */
    constructor(anchor, expected, actual) {
        super(`anchor "${anchor}" expected ${expected} match(es), found ${actual}; the Claude Code bundle structure may have changed`);
        this.anchor = anchor;
        this.expected = expected;
        this.actual = actual;
        this.name = "PatchAnchorError";
    }
}
exports.PatchAnchorError = PatchAnchorError;
/** Return all matches of a global regex, checking the count against `[min, max]`. */
function matchAll(text, re, anchor, min = 1, max = 1) {
    const found = [...text.matchAll(re)];
    if (found.length < min || found.length > max) {
        const expected = min === max ? String(min) : max === Infinity ? `>= ${min}` : `${min}..${max}`;
        throw new PatchAnchorError(anchor, expected, found.length);
    }
    return found;
}
/** Groups object passed as the last argument of a `String.replace` callback with named groups. */
function groupsOf(args) {
    return args.at(-1);
}
/** Named group accessor that fails loudly if a regex was edited and lost a group. */
function group(m, name) {
    const value = m.groups?.[name];
    if (value === undefined) {
        throw new Error(`internal: regex group "${name}" missing`);
    }
    return value;
}
// #region extension.js
/**
 * Start of a webview resource roots array; `vs` captures the minified `vscode` module variable
 * from the first `X.Uri.` inside the array. The array's actual entries are not matched.
 */
const ROOTS_RE = new RegExp(String.raw `localResourceRoots:\[(?=[^\]]*?(?<![\w$.])(?<vs>${ID})\.Uri\.)`, "g");
/**
 * External script tag in an HTML template; requires `src` and a templated `nonce` in any order,
 * other attributes (such as `id` or `type="module"`) are allowed.
 */
const SCRIPT_RE = /<script\b(?=[^>]*\bsrc=)(?=[^>]*\bnonce="\$\{(?<nonce>[^{}"]+)\}")[^>]*>\s*<\/script>/g;
/** Configuration section of this extension; the patched session getter reads its setting at runtime. */
exports.CONFIG_SECTION = "chatex";
/** Setting that makes the patched Claude Code list Agent SDK sessions in its history. */
exports.SHOW_SDK_SESSIONS_SETTING = "showSdkSessions";
/**
 * Getter deciding whether the session history includes programmatic sessions, whose transcripts
 * record an `entrypoint` of `sdk-cli`, `sdk-ts` or `sdk-py`. The chat panel's version returns
 * `Boolean(<config>("claudeProcessWrapper"))`, so these sessions only appear when a process
 * wrapper is configured; another host returns `!0`. The body is captured without braces or `;`.
 */
const SDK_SESSIONS_RE = /get includeProgrammaticSessions\(\)\{return(?<expr>[^{};]+)\}/g;
/** Name of the optional SDK session getter anchor, used in warnings. */
exports.SDK_SESSIONS_ANCHOR = "includeProgrammaticSessions getter";
/**
 * Await of the session list Claude Code builds for the history and for its auto-archive sweep.
 * Retitling the sweep's copy is harmless: it only reads ids and activity times.
 *
 * The retitling is chained onto the promise (`.then(...)`) instead of wrapping the awaited value:
 * Claude Code 2.1.337 continues the call as `await this.buildSessionList().finally(...)`, and
 * wrapping the awaited array left `.finally` on a non-promise, which failed every history request.
 */
const BUILD_SESSION_LIST_RE = /await this\.buildSessionList\(\)/g;
/** Name of the optional session list anchor, used in warnings. */
exports.PASEO_TITLES_ANCHOR = "buildSessionList call";
/**
 * Patch the extension host bundle.
 *
 * - Prepends workspace folders, `/tmp`, the OS temp dir and the home dir to every
 *   `localResourceRoots`, so local images can be loaded as webview resources. The CSP is not
 *   relaxed, so remote images remain blocked.
 * - Injects a loader right after the main script tag. It runs inside the HTML template literal,
 *   so it contains no backtick, backslash or stray `${`; the only interpolations are the nonce
 *   expression captured from the tag itself and the workspace root. The loader takes the main
 *   script URI from `previousElementSibling` (the runtime derives the file resource base and the
 *   vendor directory from it, so the `getHtmlForWebview` parameter names are not needed) and
 *   loads the vendored Mermaid with the same nonce to satisfy the CSP. Mermaid may finish loading
 *   after the deferred module bundle rendered its first diagrams, so it dispatches
 *   `chatex-mermaid-ready` and the runtime rescans.
 */
function patchExtensionJs(text, warn = () => { }) {
    const roots = matchAll(text, ROOTS_RE, "localResourceRoots", 1, Infinity);
    const names = new Set(roots.map((m) => group(m, "vs")));
    if (names.size !== 1) {
        throw new PatchAnchorError("localResourceRoots (single vscode module name)", "1 distinct name", names.size);
    }
    const vs = [...names][0];
    matchAll(text, SCRIPT_RE, "main script tag", 1, Infinity);
    const os = `require("node:os")`;
    text = text.replace(ROOTS_RE, () => `localResourceRoots:[...(${vs}.workspace.workspaceFolders||[]).map((u)=>u.uri),${vs}.Uri.file("/tmp"),` +
        `${vs}.Uri.file(${os}.tmpdir()),${vs}.Uri.file(${os}.homedir()),`);
    // An interpolation inside Claude Code's HTML template; escaping `<` keeps a `</script>` in the path from closing the tag.
    const wsRoot = "$" + `{JSON.stringify(${vs}.workspace.workspaceFolders?.[0]?.uri.fsPath||"").replace(/</g,"\\\\u003c")}`;
    const loader = `(()=>{if(window.__chatexLoader)return;window.__chatexLoader=1;` +
        `let c=document.currentScript,p=c.previousElementSibling,b=p&&p.src||(document.querySelector("script[src]")||{}).src;` +
        `window.__CLAUDE_WS_ROOT=${wsRoot};if(!b)return;window.__CLAUDE_MAIN_SRC=b;` +
        `let s=document.createElement("script");s.nonce=c.nonce;s.src=new URL("vendor/mermaid.min.js",b).href;` +
        `s.onload=()=>window.dispatchEvent(new Event("chatex-mermaid-ready"));` +
        `document.head.appendChild(s)})()`;
    text = text.replace(SCRIPT_RE, (all, ...args) => {
        const { nonce } = groupsOf(args);
        return `${all}<!--${exports.PATCH_MARKER}--><script nonce="\${${nonce}}">${loader}</script>`;
    });
    return patchPaseoTitles(patchSdkSessions(text, warn), warn);
}
/**
 * Show Paseo titles for Paseo-started sessions in the session history (see `hostRuntime.ts`).
 * Whether it applies is decided at runtime by the `chatex.paseoTitles` setting. A missing anchor
 * calls `warn` and changes nothing.
 */
function patchPaseoTitles(text, warn) {
    const source = (0, hostRuntime_1.paseoTitlesSource)();
    let count = 0;
    text = text.replace(BUILD_SESSION_LIST_RE, (all) => {
        count++;
        return `${all}.then(${source})`;
    });
    if (count === 0) {
        warn(`optional anchor "${exports.PASEO_TITLES_ANCHOR}" not found; Paseo sessions keep Claude Code's titles in the session history`);
    }
    return text;
}
/**
 * Let the session history list Agent SDK sessions when `showSdkSessions` is on (the default).
 *
 * Claude Code hides sessions started through the SDK, such as those Paseo starts for the phone,
 * although their transcripts sit next to the others and resume normally. The original condition
 * is kept and the setting is OR-ed in; it is read through `require("vscode")` each time the list
 * is built, which avoids depending on a minified module alias that a local could shadow, and lets
 * the setting take effect without re-patching. When this extension is disabled its setting is
 * unregistered and the default `true` applies. A missing getter calls `warn` and changes nothing.
 */
function patchSdkSessions(text, warn) {
    let count = 0;
    text = text.replace(SDK_SESSIONS_RE, (_all, ...args) => {
        const { expr } = groupsOf(args);
        count++;
        return (`get includeProgrammaticSessions(){return(${expr.trim()})||` +
            `require("vscode").workspace.getConfiguration("${exports.CONFIG_SECTION}").get("${exports.SHOW_SDK_SESSIONS_SETTING}",!0)!==!1}`);
    });
    if (count === 0) {
        warn(`optional anchor "${exports.SDK_SESSIONS_ANCHOR}" not found; sessions started through the Agent SDK stay hidden in the session history`);
    }
    return text;
}
// #endregion
// #region webview/index.js
/**
 * react-markdown's write of a URL attribute (`node.properties[key] = urlTransform(String(value || ""), key, node)`).
 * The default transform empties `file:` and `data:` URLs before Claude Code's `img` component sees them.
 */
const URL_ATTR_RE = new RegExp(String.raw `(?<node>${ID})\.properties\[(?<key>${ID})\]=(?<call>${ID}\(String\((?<val>${ID})(?:\|\||\?\?)""\),\k<key>,\k<node>\))`, "g");
/** Name of the optional URL attribute anchor, used in warnings. */
exports.URL_ATTR_ANCHOR = "react-markdown url attribute";
/**
 * Patch the webview bundle.
 *
 * - Prepends the DOM runtime (`webviewRuntime.ts`), which renders Mermaid blocks and replaces
 *   `[Image]` placeholders with local images.
 * - Lets `img` `src` values starting with `file:`, `data:image/` or a Windows drive (`C:\`, `C:/`)
 *   through react-markdown unchanged, since its default transform empties them; every other URL still goes through the original transform. When this optional
 *   anchor is missing, `warn` is called and the rest of the patch is still applied.
 */
function patchWebviewJs(text, warn = () => { }) {
    let count = 0;
    text = text.replace(URL_ATTR_RE, (_all, ...args) => {
        const { node, key, val, call } = groupsOf(args);
        count++;
        return (`${node}.properties[${key}]=${key}==="src"&&${node}.tagName==="img"&&` +
            String.raw `/^(?:data:image\/|file:|[a-z]:[\\/])/i.test(String(${val}||""))?String(${val}):${call}`);
    });
    if (count === 0) {
        warn(`optional anchor "${exports.URL_ATTR_ANCHOR}" not found; file:// and data: images will not be shown`);
    }
    return `/*${exports.PATCH_MARKER}*/\n${(0, webviewRuntime_1.webviewRuntimeSource)()}\n${text}`;
}
// #endregion
//# sourceMappingURL=patchRules.js.map