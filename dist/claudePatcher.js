"use strict";
/**
 * File-system side of the patch: locating Claude Code installs, backing up, patching and restoring.
 *
 * Design: kept free of the `vscode` API so the same code runs in the extension, in the
 * `vscode:uninstall` hook (a plain Node process) and in tests against temporary directories.
 *
 * Safety rules:
 * - Both patched texts are computed before anything is written, so an anchor failure leaves
 *   the install untouched.
 * - Every write goes to a temporary file followed by `rename`, so a concurrent VS Code window
 *   or a crash never leaves a half-written bundle. Two windows patching at once produce the
 *   same deterministic output.
 * - The pristine file is kept as `<file>.orig`; outdated patches are re-applied from it.
 * - Patch and Mermaid versions only move forward: while windows running an older and a newer
 *   build of this extension coexist (for example during its own auto-update), the older build
 *   leaves the newer patch alone instead of the two overwriting each other on every check.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.loadMermaidBundle = loadMermaidBundle;
exports.parseInstallDir = parseInstallDir;
exports.compareInstalls = compareInstalls;
exports.listInstalls = listInstalls;
exports.findTargetInstalls = findTargetInstalls;
exports.isPatched = isPatched;
exports.inspectInstall = inspectInstall;
exports.patchInstall = patchInstall;
exports.restoreInstall = restoreInstall;
exports.compareVersions = compareVersions;
const crypto_1 = require("crypto");
const fs_1 = require("fs");
const path_1 = require("path");
const patchRules_1 = require("./patchRules");
/** Directory name prefix of Claude Code installs inside a VS Code extensions directory. */
const CLAUDE_DIR_RE = /^anthropic\.claude-code-(\d+)\.(\d+)\.(\d+)(?:-.+)?$/;
/** Suffix of pristine backups written next to patched files. */
const BACKUP_SUFFIX = ".orig";
/** Vendored Mermaid location inside a Claude Code install; referenced by the patched HTML. */
const VENDOR_RELATIVE = (0, path_1.join)("webview", "vendor", "mermaid.min.js");
/** Version stamp written next to the vendored Mermaid, as `{"version": "12.2.0"}`. */
const VENDOR_STAMP_RELATIVE = (0, path_1.join)("webview", "vendor", "mermaid.json");
/** Load the Mermaid bundle and its version stamp written by `scripts/copy-mermaid.js`. */
async function loadMermaidBundle(mediaDir) {
    const version = await readStampVersion((0, path_1.join)(mediaDir, "mermaid.json"));
    if (!version) {
        throw new Error(`missing Mermaid version stamp in ${mediaDir}`);
    }
    return { path: (0, path_1.join)(mediaDir, "mermaid.min.js"), version };
}
/** Bundle files patched in each install, paired with their transformation. */
const TARGETS = [
    { relative: "extension.js", transform: patchRules_1.patchExtensionJs },
    { relative: (0, path_1.join)("webview", "index.js"), transform: patchRules_1.patchWebviewJs },
];
/** Parse a Claude Code install directory name, or `undefined` for other directories. */
function parseInstallDir(dir) {
    const m = CLAUDE_DIR_RE.exec((0, path_1.basename)(dir));
    if (!m) {
        return undefined;
    }
    const parts = [Number(m[1]), Number(m[2]), Number(m[3])];
    return { dir, version: parts.join("."), parts };
}
/** Compare two installs by version. */
function compareInstalls(a, b) {
    for (let i = 0; i < 3; i++) {
        if (a.parts[i] !== b.parts[i]) {
            return a.parts[i] - b.parts[i];
        }
    }
    return a.dir.localeCompare(b.dir);
}
/** Directory names VS Code has marked for deletion in `<extensionsDir>/.obsolete`. */
async function readObsolete(extensionsDir) {
    try {
        const data = JSON.parse(await fs_1.promises.readFile((0, path_1.join)(extensionsDir, ".obsolete"), "utf8"));
        return new Set(Object.keys(data).filter((key) => data[key]));
    }
    catch {
        return new Set();
    }
}
/** All Claude Code installs in an extensions directory, oldest first, including obsolete ones. */
async function listInstalls(extensionsDir) {
    let entries;
    try {
        entries = await fs_1.promises.readdir(extensionsDir);
    }
    catch {
        return [];
    }
    const installs = [];
    for (const name of entries) {
        const install = parseInstallDir((0, path_1.join)(extensionsDir, name));
        if (install && (await isDirectory(install.dir))) {
            installs.push(install);
        }
    }
    return installs.sort(compareInstalls);
}
/** Installs that exist and are not marked obsolete, oldest first. */
async function listLiveInstalls(extensionsDir) {
    const obsolete = await readObsolete(extensionsDir);
    return (await listInstalls(extensionsDir)).filter((install) => !obsolete.has((0, path_1.basename)(install.dir)));
}
/**
 * Installs that should carry the patch.
 *
 * The running install is included while it still exists and is not obsolete. Newer, non-obsolete
 * installs are included too: they are updates that will be loaded after the next reload, and
 * patching them now means the reload already shows the patched UI. Older and obsolete installs
 * are skipped because VS Code is about to delete them. A window keeps running an old version
 * after another window's reload made VS Code delete it; that version is skipped as well. Without
 * a live running install and without newer ones, only the newest live install is used.
 */
async function findTargetInstalls(extensionsDir, runningDir) {
    const live = await listLiveInstalls(extensionsDir);
    const running = runningDir ? parseInstallDir(runningDir) : undefined;
    if (!running) {
        return live.slice(-1);
    }
    const isRunning = (install) => (0, path_1.basename)(install.dir) === (0, path_1.basename)(running.dir);
    const newer = live.filter((install) => compareInstalls(install, running) > 0 && !isRunning(install));
    const liveRunning = live.find(isRunning);
    if (liveRunning) {
        return [liveRunning, ...newer];
    }
    return newer.length > 0 ? newer : live.slice(-1);
}
/** Whether VS Code has deleted the install or marked it obsolete. */
async function isRemoved(install) {
    const live = await listLiveInstalls((0, path_1.dirname)(install.dir));
    return !live.some((other) => (0, path_1.basename)(other.dir) === (0, path_1.basename)(install.dir));
}
/** Classify one bundle file. */
function fileState(text) {
    if (text === undefined) {
        return "missing";
    }
    const version = (0, patchRules_1.patchVersionOf)(text);
    if (version === undefined) {
        return "unpatched";
    }
    return version === patchRules_1.PATCH_VERSION ? "patched" : version > patchRules_1.PATCH_VERSION ? "newer" : "outdated";
}
/** Whether a file state needs no work. */
function isPatched(state) {
    return state === "patched" || state === "newer";
}
/** Whether the install's vendored Mermaid is present and not older than `mermaid`. */
async function vendorCurrent(install, mermaid) {
    const stamp = await readStampVersion((0, path_1.join)(install.dir, VENDOR_STAMP_RELATIVE));
    return stamp !== undefined && compareVersions(stamp, mermaid.version) >= 0 && (await isFile((0, path_1.join)(install.dir, VENDOR_RELATIVE)));
}
/** Read the patch state of an install without modifying it. */
async function inspectInstall(install, mermaid) {
    const [extensionJs, webviewJs] = await Promise.all(TARGETS.map((t) => readOptional((0, path_1.join)(install.dir, t.relative))));
    return {
        install,
        extensionJs: fileState(extensionJs),
        webviewJs: fileState(webviewJs),
        vendor: await vendorCurrent(install, mermaid),
    };
}
/**
 * Apply the current patch to an install (idempotent).
 *
 * @param mermaid Mermaid browser bundle shipped with this extension.
 * @param warn Receives optional anchors that did not match; the rest of the patch is still applied.
 * @returns `"patched"` when any file changed (a window reload is needed), `"removed"` when VS Code
 *   deleted the install or marked it obsolete before or during the run, otherwise `"already-patched"`.
 * @throws PatchAnchorError when the bundle structure is not recognized; nothing is written then.
 */
async function patchInstall(install, mermaid, warn = () => { }) {
    try {
        return await patchExistingInstall(install, mermaid, warn);
    }
    catch (error) {
        if (error.code === "ENOENT" && (await isRemoved(install))) {
            return "removed";
        }
        throw error;
    }
}
/** Body of `patchInstall`; a missing file raises ENOENT, which the caller classifies. */
async function patchExistingInstall(install, mermaid, warn) {
    const plans = [];
    for (const target of TARGETS) {
        const path = (0, path_1.join)(install.dir, target.relative);
        const current = await fs_1.promises.readFile(path, "utf8");
        const state = fileState(current);
        if (isPatched(state)) {
            continue;
        }
        let source = current;
        if (state === "outdated") {
            const backup = await readOptional(path + BACKUP_SUFFIX);
            if (backup === undefined || patchRules_1.ANY_PATCH_MARKER_RE.test(backup)) {
                throw new Error(`${target.relative} carries an older patch but has no pristine ${BACKUP_SUFFIX} backup; reinstall Claude Code`);
            }
            source = backup;
        }
        plans.push({ path, source, patched: target.transform(source, (message) => warn(`${target.relative}: ${message}`)), backupNeeded: state === "unpatched" });
    }
    let changed = false;
    if (!(await vendorCurrent(install, mermaid))) {
        const vendorPath = (0, path_1.join)(install.dir, VENDOR_RELATIVE);
        // Not recursive: an install deleted meanwhile must fail with ENOENT, not be recreated as an empty shell.
        await fs_1.promises.mkdir((0, path_1.dirname)(vendorPath)).catch((error) => {
            if (error.code !== "EEXIST") {
                throw error;
            }
        });
        await atomicWrite(vendorPath, await fs_1.promises.readFile(mermaid.path));
        await atomicWrite((0, path_1.join)(install.dir, VENDOR_STAMP_RELATIVE), JSON.stringify({ version: mermaid.version }) + "\n");
        changed = true;
    }
    for (const plan of plans) {
        if (plan.backupNeeded) {
            await atomicWrite(plan.path + BACKUP_SUFFIX, plan.source);
        }
        await atomicWrite(plan.path, plan.patched);
        changed = true;
    }
    return changed ? "patched" : "already-patched";
}
/**
 * Restore the pristine Claude Code files and remove the vendored Mermaid.
 *
 * @returns `true` when anything changed.
 * @throws Error when a patched file has no usable backup; other files are still restored.
 */
async function restoreInstall(install) {
    let changed = false;
    const errors = [];
    for (const target of TARGETS) {
        const path = (0, path_1.join)(install.dir, target.relative);
        const backupPath = path + BACKUP_SUFFIX;
        const current = await readOptional(path);
        const backup = await readOptional(backupPath);
        if (current !== undefined && patchRules_1.ANY_PATCH_MARKER_RE.test(current)) {
            if (backup === undefined || patchRules_1.ANY_PATCH_MARKER_RE.test(backup)) {
                errors.push(`${target.relative} is patched but has no pristine ${BACKUP_SUFFIX} backup`);
                continue;
            }
            await atomicWrite(path, backup);
            changed = true;
        }
        if (backup !== undefined) {
            await fs_1.promises.rm(backupPath, { force: true });
            changed = true;
        }
    }
    const vendorDir = (0, path_1.dirname)((0, path_1.join)(install.dir, VENDOR_RELATIVE));
    if (await isDirectory(vendorDir)) {
        await fs_1.promises.rm(vendorDir, { recursive: true, force: true });
        changed = true;
    }
    if (errors.length > 0) {
        throw new Error(errors.join("; "));
    }
    return changed;
}
// #region helpers
/** Read a UTF-8 file, or `undefined` when it does not exist. */
async function readOptional(path) {
    try {
        return await fs_1.promises.readFile(path, "utf8");
    }
    catch (error) {
        if (error.code === "ENOENT") {
            return undefined;
        }
        throw error;
    }
}
/** Whether `path` exists and is a directory. */
async function isDirectory(path) {
    try {
        return (await fs_1.promises.stat(path)).isDirectory();
    }
    catch {
        return false;
    }
}
/** Whether `path` exists and is a regular file. */
async function isFile(path) {
    try {
        return (await fs_1.promises.stat(path)).isFile();
    }
    catch {
        return false;
    }
}
/** `version` from a `{"version": "..."}` stamp file, or `undefined` if absent or malformed. */
async function readStampVersion(path) {
    try {
        const version = JSON.parse(await fs_1.promises.readFile(path, "utf8")).version;
        return typeof version === "string" && /^\d+(\.\d+)*/.test(version) ? version : undefined;
    }
    catch {
        return undefined;
    }
}
/** Compare dotted numeric versions (`12.10.0` > `12.9.1`); a pre-release suffix is ignored. */
function compareVersions(a, b) {
    const parse = (v) => (/^\d+(\.\d+)*/.exec(v)?.[0] ?? "0").split(".").map(Number);
    const [x, y] = [parse(a), parse(b)];
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
        const diff = (x[i] ?? 0) - (y[i] ?? 0);
        if (diff !== 0) {
            return diff;
        }
    }
    return 0;
}
/** Write via a unique temporary file and `rename`, so readers never see partial content. */
async function atomicWrite(path, data) {
    const tmp = `${path}.${process.pid}-${(0, crypto_1.randomBytes)(4).toString("hex")}.tmp`;
    try {
        await fs_1.promises.writeFile(tmp, data);
        await fs_1.promises.rename(tmp, path);
    }
    catch (error) {
        await fs_1.promises.rm(tmp, { force: true });
        throw error;
    }
}
// #endregion
//# sourceMappingURL=claudePatcher.js.map