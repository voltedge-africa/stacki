# Proposal

## Why

Once the page can reach the server from a tab, some things still assume a native window: the
application menu, native pickers, window dragging, zoom, clipboard timing and a few
Chromium-only calls. Without them a browser or the system webview is a lesser client.

## What Changes

- An in-app menu bar with every command of the old application menu, and its key bindings.
- An in-app folder and file browser used when no shell is attached; uploads for files from the person's device.
- Shell-only window chrome (drag region, traffic-light padding) and zoom that does not rely on window size.
- WebKit and Firefox fixes: caret from point, pinch zoom, clipboard writes after a round trip,
  microphone permission, WebP thumbnails, `@scope` in the app UI kit.
- Captures without `capturePage`: the frame script draws the canvas for AI screenshots and app snapshots.
- Settings that must survive (preferences in `localStorage`) are kept by the server.

## Capabilities

### New Capabilities

- `client-parity`: what every client can do, whatever it runs in.

### Modified Capabilities

None.

## Impact

src/app (menu, shortcuts, settings), src/features/files and welcome (pickers), src/ui, electron/preload/frame*.ts, the server's upload and listing routes. Needs `server-core`, `native-replacements` and `desktop-shell` merged.
