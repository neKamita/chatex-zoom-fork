"use strict";
/**
 * `vscode:uninstall` hook: restore the original Claude Code files when this extension is removed.
 *
 * Design: VS Code runs this as a plain Node process (no `vscode` API) after the extension is
 * fully uninstalled and VS Code restarts. The extensions directory is derived from this file's
 * location (`<extensionsDir>/<this extension>/dist/uninstall.js`). Failures are only printed;
 * there is no UI to report them in.
 */
Object.defineProperty(exports, "__esModule", { value: true });
const path_1 = require("path");
const claudePatcher_1 = require("./claudePatcher");
/** Restore every Claude Code install next to this extension. */
async function main() {
    const extensionsDir = (0, path_1.join)(__dirname, "..", "..");
    for (const install of await (0, claudePatcher_1.listInstalls)(extensionsDir)) {
        try {
            if (await (0, claudePatcher_1.restoreInstall)(install)) {
                console.log(`Restored Claude Code ${install.version}: ${install.dir}`);
            }
        }
        catch (error) {
            console.error(`Failed to restore Claude Code ${install.version}: ${String(error)}`);
        }
    }
}
void main();
//# sourceMappingURL=uninstall.js.map