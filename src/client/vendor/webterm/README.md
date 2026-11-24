# Kitty graphics from webterm

Source: https://github.com/Gaurav-Gosain/webterm/tree/016f9ef5ab6a03873f7bb25d2d0d6bdb99d61787/src/kitty

MIT, copyright 2026 Gaurav Gosain. See LICENSE.

Only the standalone Kitty graphics overlay and its dependencies are copied here.
The upstream project is not published to npm. The app does not use its terminal
wrapper, keyboard handling, clipboard, transports or chrome.

Local changes:

- `types.ts` contains only the `KittyOptions` interface.
- The placeholder font installation is omitted. Pi uses explicit placements,
  not Unicode placeholders; this integration does not advertise placeholder support.
- The optional `imageInteraction` hook reports an activated image and provides a
  snapshot of the decoded bitmap. Without it, placements do not capture pointer input.

The overlay was ported from `the-workspace-app-legacy` (`ab10876`) and requires
xterm's APC parser from the pinned 6.1 prerelease. It handles PNG uploads,
chunking, cached placement, source cropping and placement deletion without
discarding uploaded images. This port does not include iTerm2 or SIXEL.
