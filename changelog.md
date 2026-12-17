# Changelog

## 0.1.5

- Releases are published to Open VSX from GitHub Actions with trusted publishing; no code changes.

## 0.1.4

- Own icon (the original author's icon is no longer shipped).
- Package author is the fork maintainer; the original author stays credited in LICENSE.txt and README.
- README documents what the extension modifies, reads and writes.

## 0.1.3

- A new diagram is shown fully fitted (width and height), same as the Fit button.

## 0.1.2 (fork, based on upstream 0.1.2)

- Interactive Mermaid viewer: zoom, pan, fit, expand, copy buttons, selectable text. See README.

## 0.1.2

- Fix the Claude Code 2.1.337 session history failing to open. That release continues the session list call as `await this.buildSessionList().finally(...)`, and the Paseo title patch wrapped the awaited list, leaving `.finally` on a plain array (`TypeError: ... .finally is not a function`). The retitling is now chained onto the promise (`.then(...)`), which works with both the old and the new call shape.
- Patch v5: installs carrying patch v4 are re-patched from their `*.orig` backups.

## 0.1.1

- Show sessions started by Paseo with their Paseo title in the session history. Claude Code titles SDK sessions by their last prompt because they never get an AI title. The patched session list now reads the Paseo agent records (`$PASEO_HOME` or `~/.paseo`, `agents/*/*.json`) and uses their titles. Only sessions whose transcript records an `sdk-*` entrypoint are retitled, so VS Code sessions that Paseo took over keep their AI title, and a title set with Rename in VS Code always wins. Controlled by the new `chatex.paseoTitles` setting (on by default). If the anchor is missing, a warning is logged.
- Patch v4: installs carrying patch v3 are re-patched from their `*.orig` backups.

## 0.1.0

- Renamed to **ChatEx - Claude Code Enhancements** with the new extension ID `yacper.chatex-for-claude-code` (previously `yacper.claude-code-image-mermaid`, "Image & Mermaid for Claude Code"). Settings and commands moved from `claudeCodeImageMermaid.*` to `chatex.*`. When the old extension is still enabled, ChatEx offers to uninstall it, and re-patches Claude Code after the old extension's uninstall hook restores the original files. The patch marker is unchanged, so the two builds never patch over each other.
- List sessions started through the Agent SDK (for example by Paseo from a phone) in the Claude Code session history. Claude Code hides sessions whose transcript records an `sdk-cli`, `sdk-ts` or `sdk-py` entrypoint unless a process wrapper is configured. The patch adds the new `chatex.showSdkSessions` setting (on by default) to that check. The setting is read each time the list is built, so changing it needs no re-patch. If the anchor is missing, a warning is logged and the rest of the patch still applies.
- Patch v3: installs carrying patch v2 are re-patched from their `*.orig` backups.

## 0.0.3

- Support Claude Code 2.1.314, whose main script tag gained an `id` attribute and broke the previous patch.
- Rework the patch (v2) so Claude Code releases break it far less often: images and Mermaid diagrams are now added by a script that watches the rendered chat (`[Image]` placeholders and `mermaid` code blocks) instead of rewriting Claude Code's minified components. The bundles are matched in only three loose places, and the one for `file://` / `data:` images is optional: if it is missing, the rest is still patched and a warning is logged.
- Installs carrying the previous patch are re-patched from their `*.orig` backups.

## 0.0.2

- Skip a running Claude Code version that VS Code already deleted or marked obsolete after an update in another window, instead of reporting a spurious `ENOENT` patch failure; the replacing version is patched as before.

## 0.0.1

- Show local Markdown images (absolute, `file://`, workspace-relative, Windows and `data:` sources) in the Claude Code chat panel; remote images stay blocked.
- Render `mermaid` code blocks as SVG diagrams with the bundled Mermaid 12 (`securityLevel: "strict"`), following the VS Code theme.
- Patch automatically on startup and when a Claude Code update is downloaded, including the pending new version.
- Report success with a Reload Window action and failures with the reason; failed patches leave Claude Code untouched.
- Add `Apply Patch Now`, `Show Patch Status` and `Restore Original Claude Code Files` commands.
- Restore the original Claude Code files when this extension is uninstalled.
