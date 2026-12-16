# ChatEx Zoom Fork

An unofficial fork of the ChatEx extension by yacper ("ChatEx - Claude Code Enhancements",
MIT licensed). It keeps everything the original does (local images and Mermaid diagrams in the
Claude Code chat panel for VS Code) and replaces the static Mermaid picture with an interactive
viewer.

This fork is not affiliated with or endorsed by the original author or by Anthropic. The original
license and copyright notice are kept in `LICENSE.txt`; the original readme is in
`docs/UPSTREAM_README.md`.

## What the fork changes

Only the Mermaid viewer in `dist/webviewRuntime.js`:

- Zoom: Ctrl + mouse wheel (plain wheel when expanded), zoom buttons, 1:1 button.
- Pan: drag the diagram background. Dragging on a label selects text instead.
- Selectable text: labels are plain SVG text, not HTML inside a picture.
- Fit: scales the whole diagram to the viewport, on first render and on demand (double-click also works).
- Expand: full-screen view, close with the button or Esc.
- Copy buttons: copy the Mermaid source or the SVG markup.
- Floating icon bar inside the diagram; the viewport height follows the diagram.
- Larger Mermaid font and tighter node spacing.

The exact change is in `docs/zoom-viewer.patch` (a unified diff against the original file).

## Install

This repository holds the built extension, not the original TypeScript sources (the author has not
published them). Build a package and install it:

```sh
npx @vscode/vsce package
code --install-extension chatex-zoom-fork-*.vsix
```

Do not run it together with the original ChatEx extension: both patch the same Claude Code files.
Uninstall the original first.

After installing, run `ChatEx: Restore Original Claude Code Files`, then
`ChatEx: Apply Patch Now`, then `Developer: Reload Window`. The patch is applied to the Claude
Code extension, so it has to be applied again after Claude Code or this extension updates.

## Notes

- A function added to `dist/webviewRuntime.js` that the viewer calls must also be listed in the
  `fns` array at the end of that file. Only the listed functions are injected into the chat page.
- In a narrow chat panel a vertical diagram (`flowchart TD`) reads better than a horizontal one.
- Tested in headless Chromium with Mermaid 12.2.0; not tested on a light theme.

## License

MIT. See `LICENSE.txt`.
