# Proposal

## Why

With the services in a server, the desktop app only needs a window on it. Electron's window
costs about 350 MB before the app; the system webview through Neutralinojs costs 154 MB.

## What Changes

- A Neutralino app under `desktop/` whose window loads the server's address.
- A launcher: one instance per profile by lock file, hand-off of a second launch's arguments,
  start and stop of server and window together, no orphans.
- A native bridge the server calls: folder, file and save pickers, show in file manager, open
  link, clipboard, window controls and events, quit.
- Window state kept between launches; no white flash.
- `webstudio://` registration per platform, packaging scripts, and updates of shell and server together.

## Capabilities

### New Capabilities

- `desktop-shell`: the native window, its launch and its native services.

### Modified Capabilities

None.

## Impact

New `desktop/`, tests under `test/desktop/`, docs/dependencies.md (Neutralino binaries).
