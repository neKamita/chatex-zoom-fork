"use strict";
/**
 * Extension-host runtime injected into Claude Code's `extension.js`: Paseo titles for the session history.
 *
 * Design: Claude Code titles a session by its custom title, then its AI-generated title, then its
 * last prompt. Sessions started through the Agent SDK never get an AI title, so a session started
 * by Paseo on a phone shows its last prompt, which rarely matches the title the user sees in Paseo.
 * Paseo records each agent in `<PASEO_HOME or ~/.paseo>/agents/<project>/<agent>.json` with the
 * Claude session id (`persistence.sessionId`) and its title. The patched `readSessionList` passes
 * the built list through `__chatexPaseoTitles`, which replaces the shown title (`summary`) of
 * sessions Paseo started.
 *
 * Only sessions whose transcript records an `sdk-*` entrypoint are retitled. Paseo can also take
 * over a session started in VS Code; such a session has a proper AI title, while Paseo titles it
 * with the raw first message (for example an `<ide_opened_file>` tag). A title the user set with
 * Rename in VS Code (`customTitle`) always wins.
 *
 * The function is real TypeScript so it can be type-checked and unit-tested, then serialized with
 * `Function.prototype.toString()` into a function expression. It must be self-contained: no
 * imports, no references to other functions of this module, and Node modules only through
 * `require`, which is in scope in Claude Code's CommonJS bundle. It never throws: any failure
 * leaves the list as Claude Code built it.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.__chatexPaseoTitles = __chatexPaseoTitles;
exports.paseoTitlesSource = paseoTitlesSource;
/**
 * Replace the shown title of Paseo-started sessions with their Paseo title, in place.
 *
 * Reads the Paseo agent records synchronously; results are cached per agent file by modification
 * time in `globalThis.__chatexPaseoCache`, so later list builds only `stat` the files. Turned off
 * by the `chatex.paseoTitles` setting; when this extension is disabled the setting is unregistered
 * and the default `true` applies.
 *
 * @param entries Session list built by Claude Code.
 * @returns The same array.
 */
function __chatexPaseoTitles(entries) {
    try {
        let enabled = true;
        try {
            enabled = require("vscode").workspace.getConfiguration("chatex").get("paseoTitles", true) !== false;
        }
        catch {
            // Outside VS Code (tests): keep the default.
        }
        if (!enabled || !Array.isArray(entries) || entries.length === 0) {
            return entries;
        }
        const fs = require("fs");
        const path = require("path");
        const os = require("os");
        const agentsDir = path.join(process.env.PASEO_HOME || path.join(os.homedir(), ".paseo"), "agents");
        const projectsDir = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "projects");
        /** Agent file → its modification time and the Paseo title of an SDK session, if any. */
        const cache = (globalThis.__chatexPaseoCache ??= new Map());
        const listDir = (dir) => {
            try {
                return fs.readdirSync(dir);
            }
            catch {
                return [];
            }
        };
        /**
         * Whether the first entrypoint recorded in the transcript is an Agent SDK one (sdk-cli,
         * sdk-ts, sdk-py). The first user line stores its message before the entrypoint key, so a
         * large first message (a pasted log, a phone screenshot as base64) pushes the key far into
         * the file: the file is scanned in chunks, carrying a short overlap so a key split across
         * chunks is still found, up to 16 MB. Decoded as latin1 since only ASCII is matched; quotes
         * inside message text are escaped, so they never match.
         */
        const startedBySdk = (cwd, sessionId) => {
            const file = path.join(projectsDir, cwd.replace(/[^a-zA-Z0-9]/g, "-"), sessionId + ".jsonl");
            const chunk = 65536;
            const overlap = 64;
            const limit = 16 * 1024 * 1024;
            let fd;
            try {
                fd = fs.openSync(file, "r");
                const buffer = Buffer.alloc(chunk);
                let carry = "";
                for (let position = 0; position < limit;) {
                    const bytes = fs.readSync(fd, buffer, 0, chunk, position);
                    if (bytes <= 0) {
                        return false;
                    }
                    const text = carry + buffer.toString("latin1", 0, bytes);
                    const m = /"entrypoint":\s*"([^"]*)"/.exec(text);
                    if (m) {
                        return m[1].startsWith("sdk-");
                    }
                    carry = text.slice(-overlap);
                    position += bytes;
                }
                return false;
            }
            catch {
                return false;
            }
            finally {
                if (fd !== undefined) {
                    fs.closeSync(fd);
                }
            }
        };
        /** Paseo title of the SDK session recorded in one agent file, re-read only when the file changed. */
        const read = (file) => {
            let mtimeMs;
            try {
                mtimeMs = fs.statSync(file).mtimeMs;
            }
            catch {
                return {};
            }
            const cached = cache.get(file);
            if (cached && cached.mtimeMs === mtimeMs) {
                return cached;
            }
            const result = { mtimeMs };
            try {
                const agent = JSON.parse(fs.readFileSync(file, "utf8"));
                const sessionId = agent?.persistence?.sessionId ?? agent?.runtimeInfo?.sessionId;
                const title = typeof agent?.title === "string" ? agent.title.replace(/\s+/g, " ").trim() : "";
                if (agent?.provider === "claude" && typeof sessionId === "string" && typeof agent.cwd === "string" && title && startedBySdk(agent.cwd, sessionId)) {
                    result.sessionId = sessionId;
                    result.title = title;
                    result.updatedAt = typeof agent.updatedAt === "string" ? agent.updatedAt : "";
                }
            }
            catch {
                // Unreadable or partially written record: retried after its next change.
            }
            cache.set(file, result);
            return result;
        };
        /** Session id → Paseo title; when several agents resumed one session, the most recently updated wins. */
        const titles = new Map();
        const seen = new Set();
        for (const project of listDir(agentsDir)) {
            for (const name of listDir(path.join(agentsDir, project))) {
                if (name.endsWith(".json")) {
                    const file = path.join(agentsDir, project, name);
                    seen.add(file);
                    const { sessionId, title, updatedAt = "" } = read(file);
                    const current = sessionId ? titles.get(sessionId) : undefined;
                    if (sessionId && title && (!current || updatedAt > current.updatedAt)) {
                        titles.set(sessionId, { title, updatedAt });
                    }
                }
            }
        }
        // Drop records of deleted agent files so the cache stays bounded.
        for (const file of [...cache.keys()]) {
            if (!seen.has(file)) {
                cache.delete(file);
            }
        }
        for (const entry of entries) {
            const title = entry && !entry.customTitle ? titles.get(entry.id)?.title : undefined;
            if (title) {
                entry.summary = title;
            }
        }
    }
    catch {
        // Never break the session history.
    }
    return entries;
}
/** Source of `__chatexPaseoTitles` as a parenthesized function expression, for injection into `extension.js`. */
function paseoTitlesSource() {
    return `(${__chatexPaseoTitles.toString()})`;
}
//# sourceMappingURL=hostRuntime.js.map