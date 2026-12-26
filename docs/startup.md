# Startup: what a cold start does, and what it must not

**The rule.** The first frame the person sees is the real app: the real shell with real content, or the real
start screen. Never a splash, spinner, skeleton shell, placeholder, animated intro or fade that delays content.
The window stays hidden until that frame exists, so nothing is ever drawn in front of it.
(Skeleton loaders for genuinely slow work inside the app are a separate matter: docs/ui-loading.md. None is used at boot.)

**The start screen loads only itself.** Its chunk holds no editing code: the project's (`src/app/ProjectApp.tsx`: the editing
state, the shell, the canvas) loads when a project is chosen, Settings when it is opened, and each dialog of the ways to start when
it is shown (`src/features/welcome/welcomeDialogs.ts`). Nothing is fetched ahead of a choice there: whoever only looks at the start
screen never pays for the editor. Pressing a recent project is the choice, so its code starts on the press, not on the click after it. `scripts/reports/clientWeight.mts` holds it to a budget.

**Scripts are written in ASCII** unless they are mostly text in another script (`scripts/build/asciiChunks.mts`): one wide character makes a
browser keep the whole file at two bytes per character.

## The path, in order

| Step | Where | Held by |
| --- | --- | --- |
| Compile cache on, so main-process modules load from disk | `electron/lib/compileCache.ts` | review (that `main.ts` imports it before the handlers) |
| Boot snapshot read (sync, tiny file) and boot channels registered before the window | `electron/boot/*`, `app.whenReady` in `electron/main.ts` | no suite |
| For a project the window will open: its root is allowed and its Astro dev server starts now, before the renderer loads | `startProjectPreview` (`electron/handlers/devServers.ts`), `earlyProject` in `main.ts` | joined by the renderer's own `dev:start` (one start per project) |
| Window created hidden at its last bounds (`electron/app/windowState.ts`), `backgroundColor` is `--bg-panel` | `createWindow` | review (bounds, hidden, color) |
| Preload reads the seed synchronously (`boot:read`) and exposes `window.webstudioBoot` | `electron/preload/preloadBridge.ts` | review |
| `index.html` is only the surface color and `#root`; the app script starts at once | `index.html` | review |
| The built `index.html` carries the window's Content Security Policy: scripts only from the app's files, each inline script by its SHA-256 (computed at build, so editing one needs nothing else); styles, images and frames open. Not in `bun run dev` | `scripts/build/rendererCsp.mts`, `vite.config.mts` | no suite |
| A window opening a project awaits the shell chunk, then renders: first commit is the real shell with the snapshot's page list, the last open page's panel and the branch chip | `src/main.tsx`, `src/lib/bootSeed.ts`, `src/app/shell/lazyShell.ts` | no suite |
| After two animation frames the renderer sends `boot:first-frame`; main shows the window | `src/app/startupMarks.ts`, `electron/app/windowReveal.ts` | review (not shown before the frame; 5 s safety fallback only for a page that never reports) |
| A project chosen on the start screen: main is asked for the watch, the dev server and the scan, and the project's code is fetched, in the same moment; the start screen stays until the code is here | `src/app/App.tsx`, `src/app/state/projectOpening.ts`, `src/app/shell/lazyShell.ts` | no suite |
| Fresh scan replaces the snapshot's list in place; open page, selection and scroll are not reset | `loadProject` in `src/app/state/appNavigation.ts` | |
| Snapshot kept current: page list, open page, left panel, branch | `src/app/boot/useBootSnapshotWriter.ts` | no suite |
| Update check 5 s after the window is shown; usage notice after it is shown | `afterWindowShown` in `main.ts` | |

A cold start with no project owed (a packaged launch) lands on the start screen, as before: reopening the last project
on a cold launch is a product decision, not a startup one. The snapshot serves every project open after that: a reload,
a project picked from the menu, a recent project.

## Snapshot contract

`boot-snapshot.json` in the app data folder (next to `settings.json`); parser `shared/properties/bootSnapshot.ts`.

- `{ version: 1, projects: BootSnapshot[] }`, at most 4 projects, most recent first, 1 MB file, 256 KB per project.
- A snapshot holds: project path, the page scan (pages, folders, layouts, components), open page name, left panel id,
  last branch chip state. **No page source, no file contents, no secrets, no screenshots.**
- Read through a hand-rolled parser (`unknown` to `Result`); anything invalid drops the whole snapshot and the project
  opens as it did before the cache existed. A snapshot whose project folder is gone is not handed to the renderer.
- Never written to the project. Written debounced (1 s quiet, 10 s ceiling), atomically, flushed on close.
- Stale while revalidate: the snapshot is what the first frame shows; the fresh scan replaces it in place.

## Budgets (opt-in, never asserted in CI)

These were measured with `test/integration/startupTimeline.js` (a copy of the fixture site, an isolated user-data
folder, the bundled renderer loaded from disk), which was deleted on 2026-12-24 with the other hand-run `.js` flows; git history keeps it. Numbers are milliseconds since the process began.

| Milestone | Budget (dev machine) |
| --- | --- |
| Window shown, real start screen or real shell on it | under 900 ms |
| Real shell with page list in the first frame (project open) | same frame as window shown |
| Canvas first frame | bounded by Astro's own start (about 3.5 s for the fixture), started as early as main can |

## Measuring

- Main: `[startup] appReady=… windowCreated=… windowShown=… rendererLoaded=…` (debug line).
- Renderer: marks `webstudio:html-parsed`, `webstudio:shell-painted`, `webstudio:interactive`, `webstudio:project-ready`.

- What the interface makes the browser evaluate: `node scripts/reports/clientWeight.mts` builds the renderer in memory and lists the chunks and
  modules of the start screen and of a freshly opened project; it fails when the start screen is over the budget written in the file.
- What that costs: `node scripts/reports/clientMemory.mts` opens the built renderer (`vp build` first) in headless Chromium with a stand-in bridge and
  reports the JavaScript heap, the web process's memory and the scripts really fetched, which must match the first report's lists.

## Not done yet

- The open page's tree (Navigator rows) is not in the snapshot: it needs the page source, which the snapshot must not
  hold; the Navigator fills when the page is read.
- Studio's boot screen is a separate surface (`studio/src/app/BootScreen.tsx`) and was not changed here.
