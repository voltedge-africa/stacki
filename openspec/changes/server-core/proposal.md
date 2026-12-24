# Proposal

## Why

Every editor feature lives in Electron's main process and is reachable only through Electron's
IPC, so the interface cannot run anywhere but Electron. Electron measures 503 MB at idle, which
cannot meet the 300 MB limit. The services have to become a server any client can reach.

## What Changes

- A runtime bridge table (method to channel), a typed registry of the 35 push events, and a wire
  codec that keeps `undefined`, bytes and error messages.
- `PlatformHost`: one interface for everything the services took from Electron. `main.ts` is
  split into services (no Electron) and the Electron host.
- A headless server: static interface with the boot seed inlined, one WebSocket for calls, sends
  and events, HTTP routes for assets, apps and models, and the preview behind a proxy on its own
  port that injects the canvas frame script.
- The page builds `window.avb` itself when no preload did, and uploads dropped files as bytes.
- Loopback bind, Host and Origin checks, and a per-launch token.

## Capabilities

### New Capabilities

- `editor-server`: the server that holds every editor service and serves the interface.
- `editor-transport`: how a page calls the server and hears its events.
- `preview-proxy`: how the previewed site reaches the canvas.

### Modified Capabilities

None (no main specs exist yet).

## Impact

electron/main.ts, electron/handlers/mainHost.ts, electron/lib/ipcRegistrar.ts, electron/preload,
shared/ipc, src/ipc, src/main.tsx, src/ui/AssetThumb.tsx, the three custom-scheme users, a new
server entry and its package script, studio/scripts/shared-source.json.
