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
   *different port*, so the site and the editor never share an origin. The cookie's session is made
   from a secret kept in the user data folder (`session-secret.json`, mode 0600, sealed with the
   person's secret key where there is one), so a page left open is still signed in after the server
   is started again; first contact is always the launch's own token, and File › Sign Out of Every
   Browser replaces the secret.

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

## Measured results

Measured 2026-12-25 with `node scripts/reports/resourceReport.mts --runs=3` (desktop/README.md, "The resource
report") on the packaged app, version 1.4.34: Neutralino 6.11 on WebKitGTK 2.52.6, the server on Node 26.15.1.
The computer: Intel Xeon w3-2423 (12 cores), 62 GB, one NVIDIA card on NVIDIA's driver, Linux 6.17, X11, GNOME, on
the real display with the screen locked. No other program had WebKit loaded.

| Limit | Run 1 | Run 2 | Run 3 | Result |
|---|---|---|---|---|
| Idle on the start screen, under 300 MB | 266.9 MB | 267.1 MB | 266.9 MB | kept |
| Idle with a project open, under 300 MB | 510.2 MB | 514.2 MB | 595.1 MB | **missed** |
| Full load at its peak, under 1 GB | 2479.2 MB | 2374.7 MB | 2081.0 MB | **missed** |
| Launch, under 5 s | 0.90 s | 1.47 s | 2.55 s | kept |
| Interactive, under 10 s | 2.36 s | 2.53 s | 2.61 s | kept |
| Open a project, under 10 s | 6.53 s | 7.45 s | 8.10 s | kept |

Three limits are kept and two are missed: idle with a project open, and full load. Neither can be met by trimming;
what each would take is below. The times were read while other work loaded the computer (a load average of 20 to
190 on 12 cores), so they are upper figures. The full-load peak differs by 19 % between runs, not the 10 % asked
for: it depends on which helper programs are alive at the same moment.

Not measured: dictation (the shell's webview cannot be given the microphone on Linux), an agent chat with a provider
signed in (the session opens the AI panel and sends nothing), any computer without an NVIDIA card, macOS and Windows.

### Before the cuts (2026-12-25, the same computer, one run)

Idle 405.2 MB on the start screen and 593.0 MB with a project open; full load 2016.5 MB; launch 1.75 s,
interactive 2.14 s, open 4.63 s. Those idle figures were read with the inspector on, which the report no longer
does for idle (it costs the page's process about 25 MB).

### What was cut, and what each cut is worth

| Cut | Measured effect |
|---|---|
| The packaged server loads its modules on first use (`desktop/scripts/loadOnFirstUse.mts`): 221 files at the start, not 1,345 | server on the start screen 175 MB to 95 MB; launch 1.75 s to about 1.1 s |
| Effect imported by module (`effect/Effect`), not by the package's index | 17 MB of heap and 650 ms of the start, inside the figure above; 22 MB with a project open |
| Only the driver that draws is loaded, on a computer whose only card is NVIDIA's (`desktop/launcher/graphicsDriver.mts`) | 39 MB: the shell 71 to 52 MB, the page's process 121 to 101 MB |
| The idle figures are read on a launch with no inspector | 25 MB that was the instrument's, not the app's |

Tried and not kept, because nothing changed that could be measured: `WEBKIT_DISABLE_COMPOSITING_MODE=1`,
`WEBKIT_SKIA_ENABLE_CPU_RENDERING=1`, `GDK_GL=disable`, `MALLOC_ARENA_MAX=2`, V8's `--max-semi-space-size=2` (the
server with a project open varies between 169 and 260 MB from run to run with or without them). Starting the AI
panel's agent when the person types, not when the panel opens, was tried and taken out again: the agents still
started, through the panel's settings probe and its list of sessions (see full load, below).

### The server's runtime: Node

| | Node 26.15.1 | Bun 1.5.0 |
|---|---|---|
| An empty process | 48 MB | 24 MB |
| The server on the start screen | 102 to 103 MB | 73 to 74 MB |
| The server with the reference project open, 20 s after | 190 to 238 MB | 174 to 175 MB |
| Open a project, side by side | 3.9 to 4.1 s | 4.6 to 7.7 s (12.9 and 21.2 s under load) |
| `node-pty`, `sharp`, `node:sqlite`, `fork` with messages | work | work |
| `--permission` for the children that run a project's own code (`electron/project/cli/cliAppModule.ts`) | enforced | **ignored without a word** |
| The gate | runs on it | does not run on it |

Bun is 29 MB lighter on the start screen and 15 to 60 MB lighter with a project open. That changes no verdict above,
and it would cost the permission sandbox and put the server on a runtime that none of the suites of the gate run on. So the server
stays on Node, and the app folder ships the Node it was measured on. Bun is the third option under "idle with a
project open" below, with what it needs first.

The floor on Node: an empty process is 48 MB (36 MB of it the program's own code), and the start screen's server is
95 MB: the HTTP and WebSocket stack, 221 modules and the handlers' tables. The target of 60 MB is not reachable on
Node; on Bun it would be about 73 MB as the server is now.

### What holds the memory with a project open (510 to 595 MB)

| Process | MB | What it is |
|---|---|---|
| The page's WebKit process | 257 to 269 | 80 MB of libraries (WebKit 38, JavaScriptCore 16, the graphics driver 11), 177 MB of its own: the editor and the site's page in the canvas. On the start screen it is 101 MB |
| The server | 169 to 248 | 55 MB of Node's program, 121 MB of its own, of which V8's heap holds 56 to 75 MB in use. 687 modules are loaded. By module, loaded alone: TypeScript 48 MB, the IPC payload table 34 MB, Effect's modules 16 MB; the Astro parser brings TypeScript with it (54 MB together) |
| The shell | 57 | Neutralino and GTK |
| WebKit's network process | 20 | |

The floor is the start screen's own figure, 267 MB: an open project may add 33 MB, and it adds 245 to 330. So this
limit is met only by an app that, left alone for a minute, lets go of nearly everything the project brought. The
options, largest first:

1. **The project's services in a process of their own, ended when the app has been idle and started again on the
   next input.** The server falls back to its start-screen size: about 75 to 150 MB less. Not measured. It is a
   change of structure: every handler that keeps a project in memory moves, and the first input after an idle
   minute waits for the process to come back.
2. **The canvas let go when idle**: a still picture in place of the live site after a minute untouched, the site
   loaded again on the next input. Up to the 160 MB the page's process gains with a project. Not measured. A person
   would notice: the canvas loads again when they come back, and what the site's page held (a menu left open, a
   form half filled) is gone.
3. **Bun as the server's runtime**: 15 to 60 MB less (measured, above). Needs first: Node kept for the children that
   use `--permission`, the gate run on Bun, and the time to open a project under load understood.
4. **A shell built from Neutralino's source with WebKit's settings set** (its cache model, its memory limit):
   not measured. It ends decision 1's "no toolchain".

With all four the sum would be the shell 57, the network process 20, the page about 100 and the server about 73:
250 MB. Without the first two it does not pass.

### What holds the memory at full load (2081 to 2479 MB)

| Process | MB at the peak | What it is |
|---|---|---|
| The page's WebKit process | 899 to 1053 | about 400 with the large site open, 525 to 580 on the page of 600 sections, and 450 more after 120 palette previews, which it does not give back. The page already keeps at most 4 preview frames and 24 MB of preview pictures: the rest is WebKit's own |
| Agent programs | 553 to 585 | `agy acp` 243, `opencode acp` 85 to 91 and its `opencode serve` 222 to 252: the person's own installed agents, started when the AI panel opens (its settings probe, its list of sessions, its early start), with no message sent, and kept for up to 30 minutes |
| The server | 291 to 398 | |
| Code intelligence | 309 to 314 in two runs of three | the TypeScript language service for the site, in its own process, started by the Code and Files panels |
| WebKit's network process | 124 to 149 | grows with what the previews fetch |
| The shell | 60 | |

The options, largest first:

1. **An agent's program starts with the first message, and one that has never been sent a message is ended after
   seconds, not 30 minutes**: 553 to 585 MB less in a session with no chat; in one with a chat, that agent's own
   243 to 340 MB stays. A person would notice the first message of a chat taking the agent's start longer.
2. **WebKit told to give memory back** (its memory limit and cache model): reachable only from a shell built from
   source. Not measured; the palette's 450 MB and the network process's 100 MB are what it is aimed at.
3. **Code intelligence ended when no panel that uses it has been open for a minute**: about 310 MB less at the peak.
4. **Bun as the server's runtime.** Not measured at full load.

With the first and the third the peak would be about 1,200 to 1,600 MB. Under 1 GB needs the second as well: the
page's process alone is 900 MB or more at the peak.
