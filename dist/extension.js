"use strict";
/**
 * Extension entry: keeps the Claude Code chat webview patched across Claude Code updates.
 *
 * Design: Claude Code reinstalls into a new versioned directory on every update, dropping the
 * patch. This extension checks on startup, when the extensions directory changes (an update was
 * downloaded) and when the set of loaded extensions changes, patches the running and any newer
 * Claude Code install,
 * and tells the user whether patching succeeded, with a one-click window reload because the
 * patched bundles are only loaded on the next reload.
 */
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.activate = activate;
exports.deactivate = deactivate;
const fs_1 = require("fs");
const path_1 = require("path");
const vscode = __importStar(require("vscode"));
const claudePatcher_1 = require("./claudePatcher");
const patchRules_1 = require("./patchRules");
/** Marketplace identifier of the Claude Code extension. */
const CLAUDE_EXTENSION_ID = "anthropic.claude-code";
/**
 * Identifier of "Image & Mermaid for Claude Code", the extension ChatEx was renamed from. Both
 * share the patch marker, so running together is safe (the old build leaves the newer patch
 * alone), but its uninstall hook restores the pristine Claude Code files; ChatEx re-patches
 * when its directory disappears.
 */
const LEGACY_EXTENSION_ID = "yacper.claude-code-image-mermaid";
/** globalState key holding failure signatures already shown, to avoid repeating them on every startup. */
const SHOWN_FAILURES_KEY = "shownFailures";
/** Delay after an extension change before patching, letting VS Code finish moving files. */
const CHANGE_DEBOUNCE_MS = 2000;
/** Log channel shared by all commands. */
let log;
/** Serializes patch runs so startup, change events and commands never overlap. */
let queue = Promise.resolve();
/** Activate: register commands and run the automatic patch. */
function activate(context) {
    log = vscode.window.createOutputChannel("ChatEx", { log: true });
    context.subscriptions.push(log);
    const mermaid = (0, claudePatcher_1.loadMermaidBundle)((0, path_1.join)(context.extensionPath, "media"));
    // Errors surface where the promise is awaited inside `run`; avoid an unhandled rejection meanwhile.
    mermaid.catch(() => undefined);
    const run = (task) => {
        queue = queue.then(task).catch((error) => log.error(String(error)));
        return queue;
    };
    const autoPatch = () => {
        if (vscode.workspace.getConfiguration(patchRules_1.CONFIG_SECTION).get("autoPatch", true)) {
            void run(async () => patchAll(context, await mermaid, false));
        }
    };
    let timer;
    const schedule = () => {
        clearTimeout(timer);
        timer = setTimeout(autoPatch, CHANGE_DEBOUNCE_MS);
    };
    context.subscriptions.push(vscode.commands.registerCommand(`${patchRules_1.CONFIG_SECTION}.patch`, () => run(async () => patchAll(context, await mermaid, true))), vscode.commands.registerCommand(`${patchRules_1.CONFIG_SECTION}.restore`, () => run(() => restoreAll(context))), vscode.commands.registerCommand(`${patchRules_1.CONFIG_SECTION}.showStatus`, () => run(async () => showStatus(context, await mermaid))), vscode.extensions.onDidChange(schedule), watchExtensionsDir(locate(context).extensionsDir, schedule), { dispose: () => clearTimeout(timer) });
    autoPatch();
    void offerLegacyUninstall(context).catch((error) => log.error(`Uninstalling ${LEGACY_EXTENSION_ID} failed: ${String(error)}`));
}
/** globalState key set when the user declined to uninstall the legacy extension for good. */
const LEGACY_PROMPT_DISMISSED_KEY = "legacyUninstallDismissed";
/**
 * Ask to uninstall the old "Image & Mermaid for Claude Code" extension when it is still enabled,
 * unless the user chose "Don't Ask Again"; the prompt otherwise reappears on every startup.
 */
async function offerLegacyUninstall(context) {
    if (!vscode.extensions.getExtension(LEGACY_EXTENSION_ID) || context.globalState.get(LEGACY_PROMPT_DISMISSED_KEY)) {
        return;
    }
    const uninstall = vscode.l10n.t("Uninstall");
    const never = vscode.l10n.t("Don't Ask Again");
    const choice = await vscode.window.showWarningMessage(vscode.l10n.t('ChatEx replaces "Image & Mermaid for Claude Code". Uninstall the old extension? ChatEx patches Claude Code again after it is removed.'), uninstall, never);
    if (choice === uninstall) {
        await vscode.commands.executeCommand("workbench.extensions.uninstallExtension", LEGACY_EXTENSION_ID);
    }
    else if (choice === never) {
        await context.globalState.update(LEGACY_PROMPT_DISMISSED_KEY, true);
    }
}
/**
 * Watch the extensions directory for a newly downloaded Claude Code version, and for the removal
 * of the legacy extension, whose uninstall hook restores the pristine Claude Code files.
 *
 * VS Code extracts an update next to the running version before asking to restart extensions,
 * so patching at this point makes the very first reload show the patched UI. Watch failures
 * (unsupported file system, missing directory) only disable this early path; startup and
 * `onDidChange` checks still apply.
 */
function watchExtensionsDir(extensionsDir, onChange) {
    try {
        const watcher = (0, fs_1.watch)(extensionsDir, (_event, name) => {
            const entry = name ? String(name) : "";
            if (!entry || entry.startsWith("anthropic.claude-code-") || entry.startsWith(`${LEGACY_EXTENSION_ID}-`) || entry === ".obsolete") {
                onChange();
            }
        });
        watcher.on("error", (error) => log.warn(`Stopped watching ${extensionsDir}: ${String(error)}`));
        return { dispose: () => watcher.close() };
    }
    catch (error) {
        log.warn(`Cannot watch ${extensionsDir}: ${String(error)}`);
        return { dispose: () => undefined };
    }
}
/** Nothing to clean up; restoring on uninstall is handled by the `vscode:uninstall` hook. */
function deactivate() { }
// #region locating installs
/** Extensions directory holding Claude Code, plus the running Claude Code directory if any. */
function locate(context) {
    const claude = vscode.extensions.getExtension(CLAUDE_EXTENSION_ID);
    if (claude) {
        return { extensionsDir: (0, path_1.dirname)(claude.extensionPath), runningDir: claude.extensionPath };
    }
    return { extensionsDir: (0, path_1.dirname)(context.extensionPath) };
}
// #endregion
// #region commands
/**
 * Patch every target install and report the outcome.
 *
 * @param manual `true` for the command: also reports "already patched" and repeats failures.
 *   Automatic runs stay silent when nothing changed and show each distinct failure once.
 */
async function patchAll(context, mermaid, manual) {
    const { extensionsDir, runningDir } = locate(context);
    const installs = await (0, claudePatcher_1.findTargetInstalls)(extensionsDir, runningDir);
    if (installs.length === 0) {
        log.info(`No Claude Code install found in ${extensionsDir}`);
        if (manual) {
            void vscode.window.showWarningMessage(vscode.l10n.t("Claude Code is not installed in {0}.", extensionsDir));
        }
        return;
    }
    const patched = [];
    const current = [];
    const failed = [];
    for (const install of installs) {
        try {
            const result = await (0, claudePatcher_1.patchInstall)(install, mermaid, (message) => log.warn(`Claude Code ${install.version}: ${message}`));
            log.info(`Claude Code ${install.version}: ${result} (${install.dir})`);
            if (result !== "removed") {
                (result === "patched" ? patched : current).push(install);
            }
        }
        catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            log.error(`Claude Code ${install.version}: patch failed (${install.dir}): ${message}`);
            failed.push({ install, message });
        }
    }
    if (patched.length > 0) {
        void notifyReload(vscode.l10n.t("Patched Claude Code {0}. Reload the window to apply.", versions(patched)));
    }
    else if (manual && current.length > 0) {
        void vscode.window.showInformationMessage(vscode.l10n.t("Claude Code {0} is already patched.", versions(current)));
    }
    for (const failure of failed) {
        const signature = `${failure.install.version}|${patchRules_1.PATCH_VERSION}|${failure.message}`;
        const shown = context.globalState.get(SHOWN_FAILURES_KEY, []);
        if (!manual && shown.includes(signature)) {
            continue;
        }
        await context.globalState.update(SHOWN_FAILURES_KEY, [...shown.slice(-19), signature]);
        void notifyFailure(vscode.l10n.t("Failed to patch Claude Code {0}; its files were left unchanged. This Claude Code version may need an update of this extension. Details: {1}", failure.install.version, failure.message));
    }
}
/** Restore pristine files of every install, disable auto patching and report. */
async function restoreAll(context) {
    const restore = vscode.l10n.t("Restore");
    const answer = await vscode.window.showWarningMessage(vscode.l10n.t("Restore the original Claude Code files? Automatic patching will be turned off."), { modal: true }, restore);
    if (answer !== restore) {
        return;
    }
    await vscode.workspace.getConfiguration(patchRules_1.CONFIG_SECTION).update("autoPatch", false, vscode.ConfigurationTarget.Global);
    const restored = [];
    const errors = [];
    for (const install of await (0, claudePatcher_1.listInstalls)(locate(context).extensionsDir)) {
        try {
            if (await (0, claudePatcher_1.restoreInstall)(install)) {
                restored.push(install);
                log.info(`Claude Code ${install.version}: restored (${install.dir})`);
            }
        }
        catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            log.error(`Claude Code ${install.version}: restore failed: ${message}`);
            errors.push(`${install.version}: ${message}`);
        }
    }
    if (errors.length > 0) {
        void notifyFailure(vscode.l10n.t("Failed to restore some Claude Code files: {0}", errors.join("; ")));
    }
    if (restored.length > 0) {
        void notifyReload(vscode.l10n.t("Restored Claude Code {0}. Reload the window to apply.", versions(restored)));
    }
    else if (errors.length === 0) {
        void vscode.window.showInformationMessage(vscode.l10n.t("Claude Code files are already original."));
    }
}
/** Log the patch state of every install and summarize it in a notification. */
async function showStatus(context, mermaid) {
    const { extensionsDir, runningDir } = locate(context);
    const installs = await (0, claudePatcher_1.listInstalls)(extensionsDir);
    const targets = new Set((await (0, claudePatcher_1.findTargetInstalls)(extensionsDir, runningDir)).map((install) => install.dir));
    if (installs.length === 0) {
        void vscode.window.showWarningMessage(vscode.l10n.t("Claude Code is not installed in {0}.", extensionsDir));
        return;
    }
    const lines = [];
    for (const install of installs) {
        const status = await (0, claudePatcher_1.inspectInstall)(install, mermaid);
        const running = install.dir === runningDir ? " [running]" : targets.has(install.dir) ? " [pending update]" : "";
        lines.push(`${install.version}${running}: extension.js=${status.extensionJs}, webview/index.js=${status.webviewJs}, mermaid=${status.vendor ? "ok" : "missing or outdated"}`);
        if (install.dir === runningDir) {
            const ok = (0, claudePatcher_1.isPatched)(status.extensionJs) && (0, claudePatcher_1.isPatched)(status.webviewJs) && status.vendor;
            const summary = ok
                ? vscode.l10n.t("Running Claude Code {0} is patched (patch v{1}).", install.version, patchRules_1.PATCH_VERSION)
                : vscode.l10n.t("Running Claude Code {0} is not fully patched: {1}.", install.version, describe(status.extensionJs, status.webviewJs, status.vendor));
            void showWithLog(ok ? "info" : "warning", summary);
        }
    }
    log.info(`Status (patch v${patchRules_1.PATCH_VERSION}):\n  ${lines.join("\n  ")}`);
    if (!runningDir) {
        void showWithLog("warning", vscode.l10n.t("Claude Code is installed but not active in this window."));
    }
}
// #endregion
// #region notifications
/** Comma-separated version list. */
function versions(installs) {
    return installs.map((install) => install.version).join(", ");
}
/** Short human-readable description of an incomplete patch state. */
function describe(extensionJs, webviewJs, vendor) {
    return `extension.js=${extensionJs}, webview/index.js=${webviewJs}, mermaid=${vendor ? "ok" : "missing or outdated"}`;
}
/** Success notification with "Reload Window" and "Show Log" actions. */
async function notifyReload(message) {
    const reload = vscode.l10n.t("Reload Window");
    const showLog = vscode.l10n.t("Show Log");
    const choice = await vscode.window.showInformationMessage(message, reload, showLog);
    if (choice === reload) {
        await vscode.commands.executeCommand("workbench.action.reloadWindow");
    }
    else if (choice === showLog) {
        log.show();
    }
}
/** Error notification with a "Show Log" action. */
async function notifyFailure(message) {
    await showWithLog("error", message);
}
/** Notification of the given severity with a "Show Log" action. */
async function showWithLog(severity, message) {
    const showLog = vscode.l10n.t("Show Log");
    const show = severity === "error"
        ? vscode.window.showErrorMessage
        : severity === "warning"
            ? vscode.window.showWarningMessage
            : vscode.window.showInformationMessage;
    if ((await show(message, showLog)) === showLog) {
        log.show();
    }
}
// #endregion
//# sourceMappingURL=extension.js.map