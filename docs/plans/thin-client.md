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

Webstudio apps (extensions) keep working in full. Libraries stay: Effect, TanStack, Base UI, Astro.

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
   and file pickers, show-in-file-manager, the `webstudio://` scheme and second-launch hand-off, and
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
7. **Agent programs are counted apart, on one condition.** An agent's program (Claude's and Codex's
   adapters, `agy acp`, `opencode acp`) and what it starts are the person's own tools: 240 to 350 MB
   each, none of it Webstudio's to change. They are outside the limits and reported separately, as the
   site's dev server is, **only because Webstudio starts none before the person sends a first message
   or asks for something only the agent can answer** (its list of earlier sessions). Opening the AI
   panel, its settings probe, a chat being shown and starting early prepare nothing outside a program
   that already runs; a program started for a list and then not used ends after 20 seconds. The
   resource report holds this: it tells an agent's program by a line the server logs when it starts
   one, and fails the run when one is alive while idle or anywhere in its full-load session, which
   sends no message.
8. **Idle is measured twice, and both must pass**: on the start screen, and with a project open and
   untouched for 60 seconds. Untouched means the person is not interacting; the window may be
   visible.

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
| `webstudio-asset:`, `webstudio-app:`, `webstudio-model:` | `/asset/…`, `/app/<id>/…` (sandboxed frame, signed link), `/model/…` |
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

First round, before the server's second cuts ("Second round", below, has the figures as they stand):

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

### Second round (2026-12-25): the server's side

Three runs of the report after the server's cuts below, on the same computer. One WebKit program of somebody
else's was running, which lowers the page's and the shell's figures by up to 45 MB. No agent program started in any
run. Code intelligence did not start in these three runs either (the session did not yet ask it anything), so their
full-load figure leaves it out; the last row is what it adds.

| Limit | Run 1 | Run 2 | Run 3 | Result |
|---|---|---|---|---|
| Idle on the start screen, under 300 MB | 227.2 MB | 226.8 MB | 225.8 MB | kept |
| Idle with a project open, under 300 MB | 430.3 MB | 431.1 MB | 432.3 MB | **missed** |
| Full load at its peak, under 1 GB, code intelligence not started | 941.9 MB | 1167.0 MB | 1185.5 MB | **missed** |
| Launch, under 5 s | 0.97 s | 1.00 s | 2.01 s | kept |
| Interactive, under 10 s | 1.38 s | 1.63 s | 1.51 s | kept |
| Open a project, under 10 s | 3.63 s | 5.30 s | 3.56 s | kept |
| Full load with code intelligence asked one question (one trial run, 10 s idle, not official) | 1400.7 MB | | | **missed** |

By process, in MB (runs 1, 2, 3):

| | Server | Shell | Network process | Page's process | Others |
|---|---|---|---|---|---|
| Idle on the start screen | 91, 91, 92 | 42 | 15 | 80, 79, 78 | |
| Idle with a project open | 145, 145, 149 | 47 | 15 | 222, 224, 221 | |
| Full load at the peak | 240, 247, 189 | 49, 45, 49 | 32, 130, 140 | 616, 744, 807 | terminal 4 |
| Full load, the trial with code intelligence | 247 | 48 | 129 | 691 | code intelligence 353 |

Across the steps of a session the server is 162 to 286 MB, a hidden Chromium that draws page thumbnails 178 MB for
a few seconds, and `npm ci` 72 to 201 MB for a few seconds: opening the AI panel with an agent signed in and its
adapter not installed installs the adapter (`runSetup` in src/features/ai/aiStore.ts), which each run of the
report does because its folders are new.

What was cut in this round, and what each cut is worth:

| Cut | Measured effect |
|---|---|
| No agent program before the first message; one started for a list and not used ends after 20 s (`electron/handlers/ai/agentHost.ts`) | 553 to 585 MB out of the full-load session; the report fails a run in which one is alive |
| A full collection once the server has sent nothing for 20 s (`electron/host/node/idleRelease.ts`), with glibc told to give large blocks back (`desktop/bridge/serverAllocator.ts`) | the server with a project open and idle 169 to 248 MB down to 145 to 149 MB, and the same from run to run; on the start screen 95 to 91 MB. The two were not measured apart in the app; alone on the server, the allocator settings took 179 to 197 MB down to 150 to 156 |
| IPC payload parsers made on a channel's first call (`shared/ipc/ipcPayloads.ts`, 381 entries; the 8 family tables spread into it are still made at load) | inside the figures above; not measured apart |
| Code intelligence ends 60 s after its last question, not 5 minutes; it gets the allocator settings (`electron/host/node/utilityFork.ts`) | it held 399 MB, and holds 349 to 367 MB; ended, it holds nothing |

Code intelligence is one TypeScript language service over the site: 668 files and 8.9 million characters for the
site of six pages (TypeScript's library 2.4 million, Node's types 2.3, csstype 0.9, Astro 0.6, the compiler's own
declarations 0.6), 637,590 syntax nodes, 197 MB of heap in use after a collection. The site of forty pages costs the
same. It starts with the editor's first question (2 to 5 s to the first answer), never with the project.

What remains, largest first. Idle with a project open (430 MB): the page's process 222 and the network process 15
are the page side's; the server's 145 is 55 MB over its start-screen figure, which is what the project worker below
is for. Full load: the page's process 616 to 807 and the network process 130 to 144 are the page side's; code
intelligence 353 while a code editor is in use; the server 162 to 286, of which 50 to 90 MB is uncollected: it falls
to 162 to 197 whenever 20 quiet seconds happen in a session. A quiet time of 5 s was tried: it happens no more often
in a session at work, so it was not kept.

## The project worker (designed 2026-12-25, not built)

The server with a project open holds what opening it loaded: the TypeScript compiler, the Astro
parser, the scans. An idle minute later none of that is in use, and a runtime cannot unload a module.
The way to give it back is to have loaded it in another process, and end that process.

### What must stay in the resident server, and what a worker can rebuild

| State | Where | Why |
|---|---|---|
| The listener, sessions, tokens, the pages' sockets, the preview proxy, the shell's bridge | resident | a page that loses them is a person who has to sign in again |
| The project's watcher | resident | a change on disk while the worker is ended must still reach the page, and is what starts the worker again |
| The site's dev server, terminals, a publish that is running | resident | each is a child process or a job with its own life; none can end because the editor went quiet |
| Agent sessions | resident | a conversation lives in the agent's program, which the host keeps |
| Tokens that undo something on the server (a config change, a style move's journal) | resident, or written to disk | the page's undo stack outlives an idle minute; a token the worker took with it would make undo fail silently |
| **Project text: every write** | **one process only** | see below |
| Parse trees, the project index, scans, audits, the style model, the component catalog | worker | each is a function of the files, rebuilt in the time opening a project takes |
| The document actors' cache (checksums, retained text) | with the writer | it is a cache by design: an actor dropped from it reads the disk again on its next intent |

### Why the cut is not "reads in the worker, writes in the resident"

Every write of project text goes through the document actors
(`electron/documents/documentActors.ts`): one actor per file, the only writer, each intent checked
against the checksum the page last saw, stepped to its outcome before the call returns. That is what
"never silently overwrite" rests on, and it holds because there is one writer in one process.

- A write is planned by parsing: a style edit parses the page, finds the node and computes the
  splice. So a resident server that writes has the parser loaded from the first edit on, and keeps
  it. Reads in a worker would give the idle figure of a session in which nothing was edited, and
  nothing in a session of real work.
- A worker that writes while the resident also writes is two writers. The checksum check still
  catches a lost update, but the order of two intents on one file is no longer one queue's.
- The actors' calls are synchronous (`writeProjectText` returns the new checksum). A worker cannot
  ask the resident to write and wait for the answer without every handler above it becoming
  asynchronous, across the 444 channels.

So the cut that keeps the guarantee is by channel, not by function: **every channel that reads or
writes project text is answered in the worker, with the actors; the resident keeps the rows above
and forwards**. The worker may end only when it holds nothing that cannot be rebuilt: no intent in
flight, no undo token that is not on disk. It starts again on the next call or the watcher's next
change, with the open project's root as its one piece of state.

### What it needs before it can be built

1. The handlers' shared state taken out of `createAppServices`'s closure (`electron/core/appServices.ts`,
   1,172 lines): the open project, the settings and the stores are read by handlers of both sides.
2. Undo tokens and journals written to disk, or their handlers kept resident.
3. The `PlatformHost` a worker's handlers see: most of it asks the resident (a dialog, the clipboard,
   a capture), and its few synchronous answers (paths, the build, whether the window is in front)
   are sent once when the worker starts.
4. A suite that ends the worker between every two steps of an editing session and finds the same
   files and the same refusals as without it.

Expected, not measured: the resident server near its start-screen size (91 to 95 MB) plus the watcher,
against 147 MB with a project open now; the worker 150 to 200 MB while it lives, and a first call
after an idle minute that waits for it to start.

### Estimate (2026-12-25, after the fourth round)

- **Moves:** every channel that reads or writes project text, with the document actors, parsers, scans, audits, style model
  and catalog. Of 112 handler files, 39 files use the actors; 19 touch undo tokens or journals; the shared state is in the
  closure of `appServices.ts` (1,190 lines).
- **Resident figure:** 90 to 100 MB with a project open and untouched, against 122 to 123 now. Evidence: the server on the
  start screen is 84.5 MB, about 54 of it the Node binary's own pages; a probe without TypeScript alone read 15 MB lower.
  The app with a project open would go from about 340 MB to about 310 to 320: **the worker alone does not reach 300.**
- **While the worker lives:** a second runtime, so 60 to 100 MB more than now while editing, and about that on the full-load peak.
  The first action after an idle minute waits for it (a worker thread started cold in 0.6 to 1.1 s; a process is no faster).
- **Work:** 8 to 14 hours of agent working time: the state out of the closure 3 to 5, undo to disk 1 to 2, the host and
  channel forwarding 2 to 3, the suite that ends the worker between steps 2 to 3, measuring and fixing the rest.
- **Risk:** high. A mistake shows as a lost write, an undo that does nothing, or events out of order, and all 444 channels
  cross the new boundary or must be proved not to.

### What was done in its place (measured: "Second round", above)

The server gives memory back without a second process: a full collection once it has been quiet
(`electron/host/node/idleRelease.ts`), an allocator that returns large blocks to the system
(`desktop/bridge/serverAllocator.ts`), and parsers made per channel on first call
(`shared/ipc/ipcPayloads.ts`). That took the server with a project open from 169 to 248 MB down to
about 147 MB. The 55 MB between that and the start screen's figure is what the worker is for.

## Third round (2026-12-25): the server side

Measured in the packaged app on Linux, on a loaded machine; summed PSS.

| Figure | Before | After |
|---|---|---|
| Full load, peak | 1,071 MB | 751 MB |
| Code intelligence after one answer | 376 MB | 272 MB, and it leaves 3 s after the last visible code editor |
| Server across the full-load steps, peak | 272 to 309 MB | 258 MB |
| Server with a project open and untouched 60 s | 145 to 149 MB | 135 MB |
| Idle with a project open, whole app | 402.8 MB | 395.6 MB (the limit of 300 is still missed) |

What did it: editors report whether they can be seen; automatic `@types` are those the site's package.json files declare; the
intelligence child runs with a 2 MB semi-space; a burst that grew the heap is collected after 1.5 quiet seconds; TypeScript ships
minified; opening the AI panel installs no connector.

Not taken: skipping JSDoc parsing in code intelligence (about 20 MB, but hovers lose their documentation), and a helper for the
project scan alone. Thirty modules load TypeScript when a project opens (page parsing, the scan, settings tracing, fonts,
publishing) and every write parses, so a helper for one of them frees nothing. Keeping the compiler out of the resident server
is the project worker above, with its four prerequisites.

## Fourth round (2026-12-25): the resident server's runtime settings

Server PSS in the packaged app on Linux, reference project, each flag alone against none (139 to 146 MB with a project open and
untouched 60 s, 91 to 93 MB on the start screen).

| Setting | Start screen | Project open | Verdict |
|---|---|---|---|
| `--jitless`, `--lite-mode` | | | the window cannot be reached: no WebAssembly |
| `--no-turbofan`; `--no-maglev` | 87; 89 | 139; 143 | alone, little |
| Both of those together | 84 | 133 | processor time 9 s to 29 s |
| `--optimize-for-size` | 91 | 139 | alone, nothing |
| `--no-flush-bytecode` | 92 | 149 | the default flushing is worth 8 MB |
| `--flush-baseline-code --bytecode-old-age=1` | 90 | 135 | |
| `--single-threaded-gc`, `--v8-pool-size=0` or `1`, `--max-lazy`, `UV_THREADPOOL_SIZE=2` | 92 to 93 | 141 to 146 | nothing |
| `--optimize-for-size --flush-baseline-code --no-maglev` | 90 | 127 to 129 | **breaks a very long page**: it never answers a selection |
| `--flush-baseline-code --no-maglev` | 85 | 118 to 129 | with a project open, no different from none |
| **`--no-maglev`** | **about 2 MB under none** | no measured difference | **kept** (`desktop/launcher/serverProcess.mts`) |

The full-load session passes with the kept set and failed every time with `--optimize-for-size`, on the step that selects in the long
page. Why is not known (the recursion depth is the same with and without it). The idle figures alone did not show it: a server
setting is checked against the full-load session before it is kept.

Two other cuts are kept: modules staged without comments or indentation (`desktop/scripts/stripSource.mts`; 88.7 to 84.0 MB on
the start screen, 129 to 121 MB with a project open), and `MALLOC_MMAP_THRESHOLD_` at 32 KB instead of 64 (129 to 133 MB against
122 to 126 with a project open; 16 and 8 KB give the same, `MALLOC_ARENA_MAX=1` and `MALLOC_TOP_PAD_=1` nothing).

What the server holds at idle (heap snapshot and `/proc/<pid>/smaps` of the packaged server). On the start screen about 54 of
89 MB are pages of the Node binary itself, its code and its read-only data, and 33 MB are memory of its own: no cut in Webstudio's
modules reaches under 80 MB there. With a project open the heap holds 44 MB, of it 17 strings (module sources) and 11 compiled
code; no cache of the project's data is large, so there was none to drop. The TypeScript compiler is the largest module by far.

## Fifth round (2026-12-25): one Node for the server and the site

The kernel holds a binary file's code and read-only data once for all its processes, and twice for two identical files. The
server ran the packaged `runtime/node`, the site's dev server the computer's. The dev server now runs on the packaged one when
the computer's Node is the same major version and nothing in the project points elsewhere (`electron/lib/projectNodeChoice.ts`:
`.nvmrc`, `.node-version`, `volta.node`, an installed `node` package, `engines.node`); `server.log` says which and why.

Reference project open and untouched 60 s, no other copy of the app running, the computer's Node a private copy of 26.15.1:

| PSS, MB | Before | After |
|---|---|---|
| Server | 122 to 124 | 94 to 98 |
| Dev server | 291 to 299 | 270 to 279 |
| Both | 414 to 421 | 366 to 373 |

A computer on another major version is lent the packaged one too when the project pins nothing and every range admits it,
unless an installed add-on is compiled for the computer's (`electron/lib/nativeBuild.ts`). Installs, the project's own
command-line tools and terminals stay on the computer's Node: they are short-lived or the person's own.

| What the server starts | Runs on |
|---|---|
| Dev server, build for SEO, thumbnails and preview copies, `astro dev stop` and `logs`, config check | the choice above |
| Code intelligence, Prettier, font reader, dictation, content config, Sanity types, Studio's local server, CLI apps, agent bridges | the server's own binary, as before |
| Lint and format tools, module parse check, package CLIs, npm and other package managers, Studio install | the computer's Node, as before |
| Terminals, agent programs, git, publishing tools | the person's own programs |
