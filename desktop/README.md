# The desktop shell

Webstudio on the desktop is a native window on the local server, and nothing else. The window is
[Neutralinojs](https://neutralino.js.org) on the system's own webview. Everything the editor does is in the server
(`docs/plans/thin-client.md`), and the page in the window is the page a browser tab shows.

```text
desktop/
  bridge/       what the server uses: the native services as typed calls, the window's lifetime, the lock file
  launcher/     what a click starts: finds the running Webstudio, or starts the server and the window, and ends
  update/       what the server uses to find and download a new version
  scripts/      fetching Neutralino, packaging, the smoke test, a stub server
  neutralino.config.json   the fixed part of the window's configuration
  shell/patches/           what our own Linux shell changes in Neutralino
  neutralino.lock.json     the pinned Neutralino release, the source our Linux shell is built from, and their checksums
```

This is plain TypeScript, not Effect (AGENTS.md §18), on purpose. The bridge has to work with nothing else of the
repository beside it, and the launcher is started for every click and every link, where loading a library costs more
than all of its own work.

## Commands

Run from the repository's root. The smoke test needs Linux, a display that is awake, `wmctrl`, `xprop` and ImageMagick. On
a locked GNOME it skips, and says it skips, what the lock screen makes impossible: the page's color on the screen and the
window's size. All of it runs on a private display that has a window manager:

```sh
Xvfb :90 -screen 0 1920x1080x24 & DISPLAY=:90 metacity --sm-disable &
DISPLAY=:90 node desktop/scripts/smokeTest.mts
```

```sh
node desktop/scripts/fetchNeutralino.mts                      # the checked Neutralino program for this computer
node desktop/scripts/buildShell.mts [--unpatched]             # our own Linux x64 shell; prints the program's path
node desktop/scripts/smokeTest.mts                            # the real window around a stub server
node desktop/scripts/smokeTest.mts --measure-only             # only launch time and memory
node desktop/scripts/packageApp.mts --archive                 # release/desktop/: the app folder and its .tar.gz
node desktop/scripts/packageApp.mts --runtime="$(node -p process.execPath)" --server=<the server's folder>
bun run app:start                                             # builds, then the real window on the real server, from this checkout
bun run app:dev                                               # the same on what is built, with the server's log; Ctrl-C closes it
bun run app:package                                           # builds, then release/desktop/ with the real server and a runtime
node scripts/reports/resourceReport.mts                       # the owner's five limits, measured on that app folder (below)
env -u ELECTRON_RUN_AS_NODE bun run test desktop/             # the suites; they open no window
```

## Our own Linux shell

Linux x64 ships Neutralino built from its source tag with one patch (`shell/patches/fresh-page.patch`):

- A native method, `window.freshPage {url}`, ends the page's WebKit process and loads `url` in a new one. A long-lived
  page process keeps memory it no longer uses, and nothing short of ending it gives that back. The server calls it as
  `host.shell.freshPage`. Without a `url` it only says whether it can, which the bridge asks once when it connects.

A `url` given to `freshPage` is loaded by a page that remembers nothing, so it has to carry its own access
(`?token=…&client=shell`, a new one each time). The server is told whether the call was taken, not whether the page
loaded.

The released program has no such method, so the bridge answers `unsupported` with it, as it does on macOS, Windows and
Linux arm64, which all ship the released program.

The Linux x64 package holds both: the released program at `shell/webstudio` and ours at `shell/own/webstudio`, with
`shell/own-shell.json` saying what ours needs. At each start the launcher takes ours where this system's glibc is new
enough and `libwebkit2gtk-4.1.so.0` is there, and the released one otherwise (Ubuntu 20.04 and Debian 11 have only
WebKitGTK 4.0), so nobody loses the app to our changes. `logs/shell.log` begins with which, and why
(`launcher/shellChoice.mts`). The check reads files; it starts no process.

A `url` given to `freshPage` is loaded by a page that remembers nothing, so it has to carry its own access
(`?token=…&client=shell`, a new one each time). The server is told whether the call was taken, not whether the page
loaded.

The released program has no such method, so the bridge answers `unsupported` with it, as it does on macOS, Windows and
Linux arm64, which all ship the released program.

`packageApp.mts` builds the program when it is not in `~/.cache/webstudio-shell-build/` yet (the first time a few
minutes, and it needs the network).

With podman or docker the build runs inside the image pinned in `neutralino.lock.json`, Ubuntu 22.04: the oldest
distribution with `libwebkit2gtk-4.1`. Its tools come from the day of Ubuntu's archive pinned there too, so the same
pins build the same bytes, and the program is held to its checksum like the released one. A program asks for the glibc of
the system that built it or a newer one, so this one needs at most 2.35, and packaging stops if it asks for more.

Without podman or docker, or when the build in one fails, the program is built on the machine itself and packaging warns
with the glibc it needs (2.38 on Ubuntu 24.04). Where neither works, packaging says why and ships the released program.
So **read the packaging log of a release**. A release machine needs:

- Linux x64, `git`, and podman (rootless is enough) or docker.
- For the build without them: apt with current package lists, `cmake`, `g++`, `pkg-config`, `dpkg`, `strip` (`ninja`
  makes it faster). No root: the development packages it lacks are downloaded and unpacked into the cache.

`neutralino.lock.json` (`shellBuild`) pins the source commit, the patch's checksum, the image's digest, the archive's day
(`snapshot`), the packages and the built program's checksum; anything that differs stops packaging. After changing the
patch or a pin, write the new checksums there: the patch's, then the program's, which the stopped build prints. To move to another Neutralino, change `version`, the archive's checksums, and `shellBuild`'s `tag` and `commit`
together.

## A launch

1. The launcher takes the lock file, `instance.json` in the user data folder (the one Webstudio always had:
   `~/.config/Webstudio`, `~/Library/Application Support/Webstudio`, `%APPDATA%\Webstudio`). If a running Webstudio holds it, the
   folder or link of this launch is posted to its server, and the launcher ends. A lock whose process has ended, or whose
   server does not answer, is replaced.
2. It puts a downloaded update in place, if there is one.
3. It starts the guard and the server, and waits for the server's ready line. The server is given the data folder
   (`--user-data=<folder>`, after the manifest's own arguments) and a mark in its environment (`WEBSTUDIO_SERVER_MARK`,
   a random word), which the lock file keeps.
4. It starts the window on the server's address, writes both processes into the lock file, tells the server how to reach
   the window, and ends.

From then on the server and the window look after each other:

| What ends | Who notices | What happens |
|---|---|---|
| The person closes the window | the server, by an event | it may ask first, then closes the window and stops |
| The window's process dies | the server, by its socket closing | it stops |
| The server is told to stop | the server | it closes the window |
| The server dies (SIGKILL, out of memory, a native crash) | the guard | the window and whatever the server started are ended, and a message says so. What it started in its own process group ends with the group; what it started in groups of their own (a project's dev server, a terminal's shell) is found by the mark in its environment |
| The launcher is stopped halfway | the launcher | it stops what it started |

**The guard** is a program every system already has, blocked on reading a pipe whose other end only the server holds:
`xargs` on macOS and Linux, `cmd` on Windows. The kernel closes the pipe when the server ends, in whatever way, and the
guard then starts the launcher with `--after-server` to clean up. It costs 0.2 MB. The clean-up ends once the person has
closed the message: a message program that starts and cannot show anything is noticed, and the next one is tried.

The shell is started with the launcher's environment and, on Linux, at most one variable more: on a computer whose
only graphics card is NVIDIA's, run by NVIDIA's own driver, `__EGL_VENDOR_LIBRARY_FILENAMES` names that driver's file
(`launcher/graphicsDriver.mts`). The system's loader otherwise reads Mesa's driver as well, which nothing then uses:
39 MB over the shell and the page's process, measured. A person who sets that variable or
`__EGL_VENDOR_LIBRARY_DIRS` themselves has chosen, and a computer with a second card of another maker is left as it is.

The server is started with the launcher's environment, its mark, and on Linux two settings for the C library's
allocator (`MALLOC_ARENA_MAX=2`, `MALLOC_MMAP_THRESHOLD_=65536`, `bridge/serverAllocator.ts`): large blocks then go
back to the system when they are freed, which is 30 to 45 MB of the server with a project open, measured. The
library reads them once, at the start, so they are variables; one the person has set is left as it is. The server
forgets the ones it was given before it starts anything, so a terminal's shell, the site's dev server and an agent's
program do not inherit them.

### Why the launcher does not stay

Measured on 2026-12-24 (Linux, Node 26.15.1), it would be a second JavaScript runtime with nothing to do:

| | Memory |
|---|---|
| Launcher stays | 39 MB PSS, of which 33.5 MB is its own on every computer |
| Launcher hands over (chosen), guard included | 0.2 MB |

An AppImage is the exception: it is a disk that is only mounted while its first process runs, so there the launcher
waits. Prefer the archive.

## Measurements

The same day and computer (12 cores, NVIDIA, X11, GNOME 46), `smokeTest.mts --measure-only` three times on the real
display, with a stub page and a stub server. PSS in MB:

| Shell | WebKit web | WebKit network | Guard | Window in all | Stub server |
|---|---|---|---|---|---|
| 59.0 | 69.3 | 16.9 | 0.2 | **145.4** | 42.9 |

That leaves about 154 MB of the 300 MB idle limit for the server and for what the real page adds to WebKit. The window
was on the screen 519 to 576 ms after the click and the page had drawn after 591 to 668 ms, files already in the disk
cache; about 300 ms of that is the stub server starting. PSS divides shared pages among all programs that use them, so
the same build reads higher where nothing else has GTK or WebKit loaded (159 MB on a bare X server).

`WEBKIT_DISABLE_DMABUF_RENDERER=1` saved 7 MB more in one run, by giving up drawing on the graphics card. It is not set.
`WEBKIT_DISABLE_COMPOSITING_MODE=1`, `WEBKIT_SKIA_ENABLE_CPU_RENDERING=1`, `GDK_GL=disable` and `MALLOC_ARENA_MAX=2`
changed nothing that could be measured on the real page (WebKitGTK 2.52.6), and are not set either.

## The resource report

`scripts/reports/resourceReport.mts` measures the real app (the app folder `bun run app:package` makes: the shell,
the real server on the packaged runtime, the real page) against the owner's limits, and exits 1 when one is missed or
was not measured, 2 when it could not run. The figures and what holds the memory are in
`docs/plans/thin-client.md`, "Measured results". `bun run release:preflight` runs it on Linux.

```sh
node scripts/reports/resourceReport.mts                       # one run on $DISPLAY: about 7 minutes
node scripts/reports/resourceReport.mts --runs=3              # what "three runs in a row" means
node scripts/reports/resourceReport.mts --display=private     # on an X server of its own (not an official result)
node scripts/reports/resourceReport.mts --idle-seconds=10 --skip-full-load   # trying a change out (not official)
```

Each run is two launches, in folders of their own, never the person's:

1. **A person's launch**: no inspector, nothing driven. Launch time (the later of the window shown and the page's
   first frame), then 60 seconds untouched on the start screen, then the reference site opened as a second launch
   opens it and 60 seconds untouched again. The inspector costs the page's process about 25 MB, so the idle figures
   come from a launch without it.
2. **A driven launch**, through WebKit's own inspector (`WEBSTUDIO_INSPECT_PORT=<port>` turns it on for that launch;
   nothing sets it otherwise): the first input answered, a project opened until the canvas answers a selection, and
   the full-load session (a large site, every panel, a question to code intelligence when the Code panel opens, a
   page of 600 sections, 120 palette previews, ten thousand terminal lines, an installed app, the AI panel). Memory
   is read twice a second; the peak is the highest sum.

Memory is proportional memory (`Pss` of `/proc/<pid>/smaps_rollup`) summed over every process the app started: the
shell, WebKit's processes, the guard, the server and everything the server started. Three kinds are named and left out:
the site's own dev server and tools (the server starts them with `WEBSTUDIO_SITE_PROGRAM` in their environment), the
programs a person runs in a terminal (the terminal's own shell is counted), and agent programs (told by the line the
server logs when it starts one). Agent programs are left out on a condition the report holds: the app starts none
before the person's first message, and the session sends none, so **a run in which an agent's program is alive while
idle or anywhere in the full-load session fails**, whatever the figures (`docs/plans/thin-client.md`, decision 7). The record
(`release/reports/resource-report.json`) lists every process with its command line and what the app held as each
step of the session ended.

What makes a result unofficial is said in its output: other limits, a shorter idle, a skipped session, a private
display. It also says when other programs had WebKit loaded: proportional memory divides WebKit's libraries among
all of them, which lowers the app's figures by up to 45 MB. The screen should be unlocked and awake.

## Dictation

In the shell the server turns the speech into words (`electron/app/dictationRecogniser.ts`): the page sends each
window of audio to `POST /dictation/transcribe` and the answer is that request's reply. The model runs in a process
of its own, started by the first dictation and ended a minute after the last, so a server nobody dictates to holds
nothing of it. A page chooses per session between that and its own worker (`shared/properties/voice/serverRecogniser.ts`
`chooseRecogniser`): by what each way measured the last times (model load time and decode time against audio time,
kept in the browser's storage), and before anything is measured by whether the page has a graphics adapter (WebGPU),
which the webview has not and Chromium has. A way that fails is left for the other in the same session.

A session the server recognises does not load the page's voice detector (Silero, on WebAssembly) and listens by
loudness. In this webview the detector's presence cost 54 s to the sentence and 5.5 GB in the page's process, with
right and timely answers from it; why is not known. Running the detector in the recogniser's process would give those
sessions it back and is not done.

`scripts/reports/dictationReport.mts` measures it in the real app with the real model and a recorded sentence in place
of the microphone (a stand-in `parecord` first on that launch's PATH; nothing of the person's is touched):

```sh
node scripts/reports/dictationReport.mts --models=<a data folder's models/whisper>            # about two minutes
node scripts/reports/dictationReport.mts --models=<folder> --control                          # the same waits, no press
```

Measured on 2026-12-25 (Fast model, a 4.1 s sentence, WebKitGTK 2.52.6, display `:1`, a busy computer), two runs:

| | Run 1 | Run 2 |
| --- | --- | --- |
| Press to the sentence in the message box | 9.3 s | 6.4 s |
| Model load in the recogniser | 1.9 s | 1.3 s |
| Page's process before, while dictating, 60 s after the stop (MB PSS) | 221, 233, 284 | 233, 241, 244 |
| Recogniser's process while dictating (MB PSS) | 524 | 614 |
| Recogniser's process gone after the stop | 63 s | 60 s |

Without a press the page's process stayed where it was over the same time (235 MB, 230 MB, 235 MB), so run 1's 63 MB
is dictation's and run 2's 11 MB is too; what holds it in a run like the first was not found. Not run: a person at a
real microphone, the Balanced and Best models, macOS and Windows.

## The `webstudio` command

The launcher is also the command a person types; `make install` puts it on the path as `webstudio`.

```text
webstudio [folder|webstudio://link]        open Webstudio with that project or link; a running Webstudio comes to the front
webstudio open [folder|webstudio://link]   the same
webstudio connect                       print a link that signs one more browser on this computer in
webstudio help                          the usage
```

```text
webstudio settings                      say where the settings file is and what is in use; makes the file when there is none
```

## The settings file

`webstudio.toml` in the user data folder (`~/.config/Webstudio` on Linux), read by the server when it starts and by the
launcher at each launch (`bridge/settingsFile.ts`). Every setting has a default and the file lists them all.

| Setting | Default | What it says |
|---|---|---|
| `host` | `"127.0.0.1"` | the address the server with no window listens on; `"0.0.0.0"` is every address |
| `port` | `47610` | its port; each open site is previewed on a port after it |
| `name` | none | the name other computers open it by |
| `https` | `false` | whether something in front of it (`tailscale serve`) serves it over HTTPS under the same ports |
| `project` | none | the project a server opens when started with none |
| `server`, `key` | none | the server the desktop app shows when it is not its own; `webstudio connect` there prints both |

A server other computers open answers to its loopback names and to `name`, and to no other (`electron/http/localAccess.ts`):
its links, its origin and its sites' previews all carry `name`. A browser gives a page all the editor needs only on
loopback or over HTTPS, so over a network the server is put behind something that adds HTTPS under the same port
numbers, and `https = true` says so. With Tailscale: `host` stays loopback, `name` is the computer's Tailscale name,
and `tailscale serve --bg --https=<port> http://127.0.0.1:<port>` is run once for the editor's port and for each
preview port. The desktop app's own server ignores `host`, `name` and `https`: its window is on this computer.

With `server` set, the launcher starts no server. It asks that one for a sign-in link with `key` (`POST /shell/link`)
and opens the window on it (`openRemoteWindow` in `launcher/launch.mts`). To that server the window is a browser's
tab: it is given no native service of this computer, and it ends when it is closed. The key is kept in `client.key`
in the server's data folder, made when a server that other computers may open first starts.

`webstudio connect` asks every server that runs on the data folder for a sign-in link, each of which works once
(`launcher/connect.mts`). The window's server is found by the lock file. A server with no window (`electron/serve.ts`
without `--shell`, which is what the systemd service of `deploy/webstudio.service` runs) has no launcher and no lock file,
so it writes `server-<port>.json` beside it while it runs: its process, its address and its hand-off token, readable by
its owner only (`bridge/instanceRecord.ts`). The real server answers `POST /shell/link` with
`Authorization: Bearer <handOffToken>`, or the client key, by `{"url":"<its origin>/?token=…"}`; the stub server does
not. For a server other computers may open, `connect` also prints the `server` and `key` lines for their settings file.

## What the server must do

`desktop/scripts/stubServer.mts` is the smallest program that keeps this contract; the real one is
`electron/serve.ts` with `--shell` (its window is `electron/host/shellWindow.ts`), and
`test/electron/http/serveShell.test.ts` holds it to the contract under the real launcher.

1. **Print the ready line** on standard output once it answers requests: one line of JSON, made with `formatReadyLine`.
   Other output may come before it.

   ```json
   {"type":"webstudio-ready","url":"http://127.0.0.1:4321/?token=<one-time token>","handOffToken":"<another token>"}
   ```

   The address must be `http://127.0.0.1:<port>`. The hand-off token is used by every later launch, so it is not the
   one-time token. Standard output and error go to `logs/server.log` in the user data folder; the run before is
   `server.log.previous`.
2. **Call `startShellSession({ input: process.stdin, onCloseRequested, onGone })`** (`bridge/shellSession.ts`) right after
   that. The launcher writes one line to the server's standard input with the window's port, its process and the data
   folder; the session reads it. The bridge's address is never in the environment or on a command line. If standard
   input ends without that line the launch failed, and `onGone` is called.
   - `onGone`: stop. `session.end()` is part of every orderly stop: it remembers the window's place, closes it, and
     gives the lock back. A server that ends without it counts as crashed.
   - `onCloseRequested`: answer `stay` to keep the window open. A second click on the close button closes it anyway.
   - `session.firstFrame()`: call it when the page says it has drawn (macOS and Windows show the window then, or after
     5 seconds).
   - `session.bridge`: the native services. In a browser tab, or without a shell, each answers `{ kind: 'detached' }`.
   - `openRequested` events are links that wanted a new window. The shell opens nothing by itself; `bridge.openExternal`
     does.
3. **Answer `POST /shell/open`** with `Authorization: Bearer <handOffToken>` and a body `parseLaunchRequest` reads:
   `{"kind":"folder","folder":"/…"}`, `{"kind":"link","link":"webstudio://…"}` or `{"kind":"focus"}`. Send `102
   Processing` as soon as the token is right, then answer 2xx before opening anything, and bring the window to the
   front (`bridge.window.focus()`). A server that says nothing at all for 5 seconds is taken to hang; one that has
   sent the 102 is never replaced for being slow. Any other final answer means "not our server", and the launch
   replaces this one. The link is passed on as it came: its rules are the
   server's (`docs/deep-links.md`).
4. **Stop in order on SIGTERM and SIGINT**, with everything it started. After a crash the guard ends what is left: the
   server's own process group, and every process that still carries the server's mark, which is how a program the
   server started in a group of its own is found. So a server must not start a program with an environment that
   drops `WEBSTUDIO_SERVER_MARK`, unless that program is meant to outlive it.
5. **Keep its data in the folder `--user-data=<folder>` names.** The launcher holds the lock there; a server that
   kept its settings elsewhere would share them with a second copy that has its own lock.
6. **Use the same port at every launch** where it can, or keep nothing in `localStorage`. WebKit keeps website data on
   disk (checked), but for one address including the port: with a new port every setting in `localStorage` is gone.
7. **Paint the page's background dark at once**, in the first bytes of the HTML. On Linux the window is transparent until
   then.
8. **Say when the page has drawn**: one line on standard output, `{"type":"webstudio-first-frame"}`
   (`bridge/launchProtocol.ts`), when the page reports its first frame. The launcher has exited by then; the line is
   for the server's log, where the resource report reads the end of a launch.
9. **Mark the site's own programs**: the project's dev server is started with `WEBSTUDIO_SITE_PROGRAM` in its
   environment (`electron/lib/nodeTools.ts`), so a measurement can tell it, and what it starts, from the server's
   own helpers.
10. **Say when it starts an agent's program**: one line in its log, `[ai] agent program started: agent=<name> pid=<n>`
    (`shared/properties/ai/agentProgramLine.ts`). An agent's environment holds no variable of Webstudio's, so this line is
    how a measurement tells an agent's program, and what it starts, from the server's own helpers.

The bridge's files import each other with their `.ts` names, so that Node can run them as they are. A bundler takes
that as it is; `tsc` needs `"rewriteRelativeImportExtensions": true` (checked with `electron/tsconfig.json`'s settings).

## The app folder

`packageApp.mts` makes it for the system it runs on. `app.json` at its top names every part and the commands; it is the
one place that says how the server is started.

```text
webstudio-<version>-<platform>-<architecture>/     on macOS: Webstudio.app/Contents/Resources/app/
  app.json                    the manifest
  shell/                      Neutralino, its configuration, the icon
  launcher/launcher.mjs       the launcher, one file
  runtime/node                the program that runs the server and the launcher (Node 22.18 or later); a placeholder unless `--runtime` is given
  server/main.js              the server's entry; a placeholder unless `--server` is given
  server/dist/                with `--server=built`: the build output, which holds the services and the interface they serve
  server/node_modules/        with `--server=built`: the packages the services load, for this system only
  AppRun, webstudio.desktop, webstudio.png      Linux only: what `appimagetool` needs
  install.sh, uninstall.sh, webstudio.service   Linux only: `./install.sh` installs the app, the `webstudio` command, the menu
                              entry and the systemd user service for the person who runs it; `./uninstall.sh` takes them away
```

The server's own modules in `server/dist/` are not the build as compiled: each is rewritten to load what it imports
on first use (`scripts/loadOnFirstUse.mts`, applied by `stageServer.mts`). As compiled, starting the server loads
all 1,345 of its files; rewritten, the start screen loads 221 and an open project 687, and what a person never uses
is never read. Imports for their effect, Node's own modules and any import whose name the file declares again are
left as they were. `bun run app:start` and Electron run the build as compiled, so a fault that only shows in the
order modules load is found by running the packaged app, which is what the resource report does.

```json
{
  "version": "1.4.34",
  "platform": "linux-x64",
  "server": ["./runtime/node", "./server/main.js", "--shell"],
  "launcher": ["./runtime/node", "./launcher/launcher.mjs"],
  "shell": "./shell/webstudio",
  "shellConfig": "./shell/neutralino.config.json",
  "icon": "./shell/icon.png",
  "parts": [{ "path": "server", "what": "…", "state": "placeholder" }]
}
```

An entry that starts with `./` is a path in the folder. To fill a placeholder, pass `--runtime` or `--server`, or put the
files there and change nothing else. The runtime must be Node's own binary, not a version manager's `node`
(`--runtime=this` takes the one running the script). `--server=built` makes the server's folder from this checkout's
build (`stageServer.mts`): files, not one bundled file, because a runtime keeps the source of every script it has
loaded and the services load by need. The folder then runs from anywhere: `bun run app:package`, unpack, and start
`runtime/node launcher/launcher.mjs`.

`bun run app:start` does not copy anything: its app folder (`node_modules/.cache/webstudio-app`) names this checkout's
`dist/electron/serve.js`, the launcher's source and the fetched Neutralino, so a rebuild is what the next start runs.

## Links and folders

The launcher registers its own app folder: `<app>/runtime/node <app>/launcher/launcher.mjs --integrate`, and
`--remove-integration` takes it away again.

| System | How | State |
|---|---|---|
| Linux | `~/.local/share/applications/webstudio.desktop` with `x-scheme-handler/webstudio`, and `xdg-mime default` | works: the smoke test opens a link with `xdg-open` |
| Windows | keys under `HKCU\Software\Classes\webstudio`; the installer calls `--integrate` | not run |
| macOS | `CFBundleURLTypes` in the bundle. The link comes as an event, which Neutralino does not hear, so the outer bundle is an AppleScript applet that starts the launcher with it | not run |

## Updates

The launcher names the app folder to the server (`--app-folder=`). `app.json` there says where the feed is
(`updateFeed`) and which key its entries are signed with (`updateKey`); `packageApp.mts` writes both from
`WEBSTUDIO_UPDATE_FEED_URL` and `WEBSTUDIO_UPDATE_SIGNING_KEY`. A build without both takes no update and says so once in the
server's log. The feed is one static file:

```json
{ "version": "1.5.0", "files": { "linux-x64": { "url": "webstudio-1.5.0-linux-x64.tar.gz", "sha512": "<128 hex digits>",
                                             "signature": "<base64 Ed25519>" } } }
```

At start the server holds only a stub (`electron/app/shellUpdates.ts`). Five seconds later it reads the updater
(`update/updates.ts`), which looks then, once a day after that, and when the menu asks, and speaks the states of
`shared/ipc/updateState.ts`. A newer version is downloaded beside the app folder, checked against its SHA-512 and
unpacked. The next launch renames the folders, so the shell and the server are always of one version; the version before
is kept as `<app>.previous` until the new one has started. "Restart to update" is `session.restart()` followed by an
orderly stop.

Each entry is signed with Ed25519 over its version, system and SHA-512, and anything signed otherwise is refused.
The private key is never committed. A release makes the feed with:

```bash
WEBSTUDIO_UPDATE_SIGNING_KEY="$(cat update-key.pem)" node desktop/scripts/signFeed.mts 1.5.0 latest.json linux-x64=webstudio-1.5.0-linux-x64.tar.gz
```

A version that is put in place and does not start is rolled back: the launcher that put it there waits for the new
one, and on failure restores `<app>.previous`, writes the number to `<app>.rejected` (not downloaded again) and starts
the old version.

Limits: the folder that holds the app folder has to be writable. A version that starts and fails later is not rolled
back. Not done yet:

- **macOS**: the whole signed bundle has to be replaced, not the folder in it.
- **Windows**: a folder cannot be renamed while its `node.exe` runs, so the update is dropped with a line in the log. An
  installer that runs after Webstudio has ended is the way.
- **AppImage**: the image is read-only.

## Signing

| System | What it needs |
|---|---|
| Linux | nothing to run. A detached GPG signature beside the archive is customary |
| macOS | a Developer ID Application certificate. Sign from the inside out with the hardened runtime: native modules, `runtime/node` (with the JIT entitlements in `resources/entitlements.mac.plist`), the inner `Webstudio.app`, then the outer one. Notarize with `notarytool` and staple. Changing the applet's `Info.plist` breaks the signature `osacompile` gave it, so an unsigned build does not open by a double click |
| Windows | an Authenticode certificate for `shell/webstudio.exe`, `runtime/node.exe` and the installer. `packageApp.mts` marks `node.exe` as a program with a window (or every launch flashes a console), which breaks Node's own signature |

A Windows installer (NSIS, say) copies the folder to `%LOCALAPPDATA%\Programs\Webstudio`, makes a shortcut to
`runtime\node.exe launcher\launcher.mjs`, runs `--integrate`, and undoes both. WebView2 is part of Windows 11; for
Windows 10 the installer has to bring Microsoft's bootstrapper.

## Neutralino's faults, and what is done about them

Each was seen in 6.11.0 on Linux, or read in its source.

- **Its web server cannot be off.** The native API is served by it: with `enableServer: false` the window opens and no
  bridge can attach. It listens on 127.0.0.1 only.
- **That server gives out any file the person can read**, to any program or user on the computer, when resources are a
  folder (`/..%2f..%2f…`). So each launch writes a bundle instead, and `documentRoot` points nowhere.
- **The access token is given to whoever asks first.** The bridge asks within milliseconds of the start. If somebody was
  faster the window is closed and the server stops.
- **`os.open` and `newWindowPolicy: "browser"` build a shell command from an address**, so a link in the edited site
  could run a program. Neither is used, and `nativeAllowList` has no method that runs commands or reads files.
- **On Linux it calls GTK from the wrong thread.** Calls sent back to back, or while the window appears, crashed it. The
  bridge leaves 50 ms between calls and leaves a new window alone until it has settled. Keep calls few. `app.exit` has the
  same fault (one close in about seventy crashed), so on Linux the window is ended by SIGTERM, which Neutralino answers
  by leaving at once.
- **On GNOME a window that starts hidden stays invisible for good**, while every question about it is answered as if it
  were there. So on Linux it starts visible with a transparent inside.
- **A close click needs an answer** (`exitProcessOnClose: false`), which is why a dead server's window has to be ended
  from outside.
- **It answers nothing while a file dialog is open.** Calls wait in line, and `quit` does not.
- **It has no way to say yes to the microphone on Linux**: `getUserMedia` fails with `NotAllowedError`. The server
  records there (`GET /microphone`, the system's `parecord`), and recognises too ("Dictation" below).
- `gtk_window` size is ignored while GNOME has blanked or locked the screen (the smoke test skips the size checks then).

Neutralino does not start the server as its extension, although it could. It would have to be running first, the
window's address is only known once the server is, and the server would lose its way to outlive a restart of the window.
The extension is listed without a command; the server connects as that extension by itself.

## Not run

macOS and Windows: nothing in this folder has run there. The paths are written and their pure parts are tested. On Linux:
Wayland sessions (a program cannot place its windows there, so only size and the maximized state would be kept), other
desktops than GNOME and Metacity, more than one real screen, a doubled display scale (`xrandr` counts in other pixels
than GTK then), and the tray icon beyond its call.
