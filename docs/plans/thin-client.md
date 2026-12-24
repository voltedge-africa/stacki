# Thin client: one server, a light shell, and the browser

Status: in progress (started 2026-12-24). This is the plan the owner asked for: the desktop app
becomes a client only, everything it does works from a browser, and Electron goes.

## The limits this must meet (the owner's, no exceptions)

Measured without the Astro dev server, as the sum of proportional memory (PSS) over every process
the app starts (shell, webview processes, server and its helpers):

| What | Limit |
|---|---|
| Idle | under 300 MB |
| Full load | under 1 GB |
| Launch (process start to window shown) | under 5 s |
| Interactive (process start to the interface answering input) | under 10 s |
| Open a project (the click to the editor being usable) | under 10 s |

Stacki apps (extensions) keep working in full. Libraries stay: Effect, TanStack, Base UI, Astro.

## Where we start (measured 2026-12-24, Linux, 12 cores)

- Electron 44 at idle on the start screen, no project: 503 MB PSS (main 232, GPU 113, renderer
  107, utility 23, zygotes 28). Chromium cannot meet the idle limit, so NW.js and CEF are out too.
- A blank page in the system webview (WebKitGTK 4.1): Electrobun 2.0.8 costs 214 MB (its Bun main
  process alone is 114 MB); Neutralinojs 6 costs 154 MB (shell 65, network 16, web 73).
- Node with `typescript`, `postcss`, `effect` and `yaml` loaded: 91 MB. Bun with nothing loaded: 7 MB.

## Decisions

1. **The shell is Neutralinojs.** It is the lightest prebuilt shell on the system webview on all
   three platforms, needs no Rust, Go or C toolchain, and has what a client-only shell needs: a
   window on a URL, native open and folder dialogs, tray, clipboard, opening links, and
   *extensions*: background processes it starts that reach its native API over a WebSocket.
   Electrobun fits the Bun toolchain better but its floor leaves no room under 300 MB.
2. **The server is the old main process without Electron.** `electron/handlers`, `project`,
   `documents`, `parse`, `content`, `properties`, `git`, `preview*` and `terminal` already avoid
   Electron's values (handlers get a `MainHost`). They move behind a `PlatformHost` and are served
   over HTTP and one WebSocket. Studio's server is not the base: it has its own save model (Yjs
   rooms without checksums or witnesses) and lives inside the site's `astro dev`.
3. **The page talks only to the server.** `window.avb` (the `PreloadBridge` contract, 444 invoke
   channels and 35 events) is built in the page from a runtime table and carried over the
   WebSocket. The shell is reached *by the server* (as a Neutralino extension) for the few native
   things; the page never knows whether it is in the shell or in a browser tab.
4. **Native-only, and optional:** the window itself (bounds, fullscreen, tray), the native folder
   and file pickers, show-in-file-manager, the `stacki://` scheme and second-launch hand-off, and
   updating the shell. Each has a browser answer (an in-app folder browser, uploads, a link the
   person opens), so nothing is desktop-only.
5. **One open project per server**, as today (`openProjectRoot`). Every connected client of that
   server sees the same project and receives the same events.
6. **Security.** The server binds to loopback, checks Host and Origin (Studio's `localAccess.ts`
   rules, including the Tailscale allowance behind an explicit setting), and requires a per-launch
   token: in the URL once, then a cookie. The previewed site is served through a proxy on a
   *different port*, so the site and the editor never share an origin.

## Shape

```
shared/ipc/            the contract: payloads, results, the bridge table, the event registry, the wire codec
electron/  -> server/  services and handlers (renamed last, with scripts/move)
server/host/           PlatformHost: paths, secrets, bin, links, dialogs, child processes, capture
server/http/           the HTTP and WebSocket listener, auth, static files, asset/app/model routes, uploads, preview proxy
desktop/               the Neutralino shell: config, the native bridge the server calls, packaging
src/ipc/transport/     window.avb over the WebSocket; the boot seed
```

## What replaces each Electron-only part

| Electron | Replacement |
|---|---|
| `contextBridge` / `ipcRenderer` | the bridge table + WebSocket transport; `undefined` and bytes survive the wire codec |
| `boot:read` (synchronous) | the seed is inlined in the HTML the server sends |
| preload in every frame (`nodeIntegrationInSubFrames`) | the frame script is injected by the preview proxy |
| `webRequest` header stripping, `will-frame-navigate` | the preview proxy strips framing headers and holds redirects |
| `stacki-asset:`, `stacki-app:`, `stacki-model:` | `/asset/…`, `/app/<id>/…` (sandboxed frame, signed link), `/model/…` |
| `safeStorage` | the OS keyring where there is one (`secret-tool`, `security`, DPAPI); a 0600 key file otherwise |
| `shell.trashItem` | the freedesktop bin, `osascript` on macOS, the recycle bin on Windows |
| `utilityProcess` | `child_process.fork` |
| `nativeImage` | `sharp` |
| `capturePage` (AI screenshot, app `canvas.snapshot`) | the frame script draws the page to a bitmap |
| hidden windows (thumbnails, audit measure) | the system's Chromium run headless when present; a plain card otherwise |
| `dialog.showOpenDialog` | the shell's native picker when attached; the in-app folder browser and uploads otherwise |
| `Menu` and accelerators | an in-app menu bar and key bindings (the system webview has no menu on Linux anyway) |
| `webUtils.getPathForFile` | dropped files are uploaded as bytes |
| `autoUpdater` | the shell's updater for the shell; the server bundle is replaced with it |
| single-instance lock, `open-url` | a lock file with the server's address; a second launch posts its arguments to it |

## Order of work

1. Contract: the bridge table, the event registry, the wire codec. (Electron still runs.)
2. Core: `PlatformHost`, and `main.ts` split into services and the Electron host.
3. Server: the listener, auth, routes, the preview proxy with the injected frame script.
4. Client: `window.avb` over the WebSocket, the in-app menu, uploads, the folder browser.
5. Shell: Neutralino, the native bridge, launch and hand-off, packaging.
6. Budget: lazy server modules, a small start screen, and `scripts/reports/resourceReport` that
   measures the five limits and fails when one is missed.
7. Tests: the suites that launched Electron launch the server and a headless browser instead.
8. Remove Electron, rename `electron/` to `server/`, update docs and Studio's inventory.
