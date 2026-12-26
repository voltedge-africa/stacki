# Tests

```bash
bun run check:changed                      # before you finish: format, lint, scan and types for what changed
bun run test                                   # the full gate (about 16 minutes); the push hook and CI run it
bun run roundtrip:report                   # where the parser stands, and what is left to fix
node dist/scripts/reports/roundtripReport.js ~/a-site  # same report against any Astro project
bun run test queryCache                     # one suite, by name (case and dashes do not matter)
bun run test simulator/                     # every suite under a folder: run the folders you touched while working
bun run test --list                         # the suites the gate runs
bun run performance:report d9f9c05      # compare preview diff with the pre-refactor checkpoint
```

The gate runs every file named `*.test.ts` under `test/`
(`scripts/gate/testDiscovery.ts`) under Vitest, each in a process of its own,
outside `fixtures/`, `corpus/` and `helpers/`. A new test is in
the gate the moment it exists; there is no list to add it to. The few suites
that need a different runner, Node flags or to run alone say so in
`scripts/gate/testSuites.ts`, keyed by path. Suites mirror the source: the
suites for `src/features/style/` are in `renderer/style/`, for
`electron/parse/` in `electron/parse/`, and so on (the policy scan holds the
mirror, and that only suites sit in it). Harnesses live in `helpers/`, and
`helpers/sources.ts` is how a test names a repository file (the policy scan
holds the spelling, `scripts/policy/sourcePathScan.mts`).

A suite imports `test` (and `vi`, `onTestFinished`, `beforeAll`…) from
`vite-plus/test` and asserts with `node:assert`. `vp test run <path>` runs suites
over the build that is already there; `bun run test <suite>` builds first. Only
the test file passes through Vite, so a suite may `require` what it tests: the
compiled CommonJS in `dist/`, as the app runs it. A file that imports nothing
from `vite-plus/test` is a program: it runs as `node <file>` (or under Electron,
which it often starts itself) and passes when it exits with 0
(`scripts/gate/programSuite.mts`). `scripts/gate/testConfig.mts` is the whole
configuration.

Suites that call the services by channel use `helpers/serverHarness.ts` (the
service core on a suite's own PlatformHost, every call through the wire
codec). Suites that need the interface use `helpers/webstudio.ts`:
`launchWebstudio` (the server in the suite's process and a headless Chromium
signed in to it) or `mountInBrowser` (one component in a page with a replayed
`window.avb`); either fails `close()` on a page error. The gate runs them in a
`browser` lane of their own (`--browser-jobs=<n>`). Where no Chromium-family
browser is installed they are skipped with the reason (`WEBSTUDIO_BROWSER` names
one); under `WEBSTUDIO_REQUIRE_BROWSER=1`, which the pre-push gate and CI set,
they fail instead. No suite needs a display.

`bun run test simulator/` runs the editor-core simulator (`simulator/`): seeded runs of
the step-wise actor over a fake disk, checked against the nine invariants of
plan §10, plus the oracle scenarios over the hostile corpus in
`fixtures/editor-core/`, and the step-2 suites (`diff`, `map-span`, `planner`)
that hold `shared/engine/diff.ts`, `shared/engine/mapSpan.ts` and `shared/engine/planner.ts` to the
brute-force references in `simulator/reference-diff.ts`.
`WEBSTUDIO_SIMULATOR_SEEDS=2000 bun run test simulator/` is
the long run. From step 3 the simulator's actor plans `set-attribute` with the
shipping planner, and every stale plan is judged against the byte origins the
simulator recorded (`simulator/provenance.ts`, `simulator/remap-judge.ts`); a
wrong-site plan fails the run. Everything under `simulator/` except its
entry points (`*.test.ts`, `*.bench.ts`) and the `*.entry.ts` modules only they
import is lint-fenced: no timers, clocks, promises, `Math.random` or I/O.

`bun run spike:editor-core` (after `bun run fixtures:large`) prints the step-3
spike report: remap verdicts per fixture over 400 seeds, and intent→applied and
last keystroke→disk latency on the six large fixtures, on a real disk, against
the pre-registered thresholds. It measures and asserts no threshold, so it is
not in the gate. `WEBSTUDIO_SPIKE_SEEDS`, `WEBSTUDIO_SPIKE_SAMPLES` and
`WEBSTUDIO_SPIKE_KEYSTROKES` change the sample counts.

The gate stays offline. Several older content tests use an optional
external project and report a skip if it is absent; the content worker
regressions still run.

## Electron-only suites

Suites and test tooling that go with Electron. Electron still ships while the thin client is built
(docs/plans/thin-client.md), so the suites below still run: their subject is Electron's own and disappears
only when Electron is deleted. The change that removes Electron deletes every file listed in this section in
one step, with the module it tests. Each line says what replaces the subject, or that nothing does.

Found by reading every suite whose subject imports `electron`, or exists only for Electron's window, menu,
cache or process model (2026-12-25, branch `t3/server-test-harness`).

### Suites

- `electron/app/ipcSenders.test.ts` (lib/ipcSenders.ts, the sender guard): replaced by the server's Host,
  Origin and session checks, held by `electron/http/editorServer.test.ts` and `electron/http/localAccess.test.ts`,
  and in a real browser by `electron/http/browserEditor.test.ts` (the canvas's site is refused the socket).
- `electron/app/windowHealth.test.ts` (app/windowHealth.ts, reload or recover a failing window): nothing; a
  browser tab reloads itself and the shell's window is Neutralino's. The crash log it writes to stays:
  `electron/app/crashLog.test.ts`.
- `electron/app/windowRecovery.test.ts` (app/windowRecovery.ts and recoveryPage.ts, the recovery screen):
  nothing yet. The process guards it also tested stay: `electron/app/processGuards.test.ts`.
- `electron/app/applicationMenu.test.ts` (app/applicationMenu.ts, the native menu in every language): replaced
  by the in-app menu bar and key bindings (openspec change browser-parity), which bring their own suites.
- `electron/app/reloadRouting.test.ts` (⌘R and ⇧⌘R through the native menu): replaced by the in-app key
  bindings, as above.
- `electron/app/httpCacheCleanup.test.ts` (clearing Electron's HTTP cache once per version): nothing; a browser
  keeps its own cache.
- `electron/app/microphoneAccess.test.ts` (app/microphoneAccess.ts, macOS's per-application microphone
  permission): nothing; in a browser the browser asks. The module stays in the core until then
  (`PlatformHost.microphone`).
- `electron/handlers/handlerImports.test.ts` (handler modules import `electron` for its types alone): nothing;
  with no `electron` package there is nothing to import.
- `renderer/ui/testWindowsHidden.test.ts` (no test puts a window on the screen): nothing; no suite opens a
  window. Goes with the helpers below.

Not on this list, because their subject outlives Electron:

- `electron/handlers/ai/screenshotCapture.test.ts`: the screenshot encoder over a stand-in image. Rewrite it onto
  `electron/host/node/imageOps.ts` when the encoder moves there and the frame script's bitmap replaces
  `capturePage` (docs/plans/thin-client.md, "What replaces each Electron-only part").
- `electron/app/dictationDownload.test.ts`: the downloader and the store serve the server too, and its scheme's
  replacement, the `/model` route, is held by `electron/http/editorServer.test.ts`.

Deleted already, because what replaces them is covered: `electron/project/deepLink/deepLinkInstall.test.ts`, by
`desktop/launcher/launcherHandOff.test.ts` (a first launch's own link, a second launch's link and folder handed
over), `desktop/launcher/launcherParts.test.ts` (what a command line opens, Windows' scheme keys, macOS's
`open location`, the Linux handler) and `electron/host/node/singleInstance.test.ts` (the lock file).

### Test tooling

- `helpers/hideWindows.mts`, `helpers/hideDockPreload.mts` and `helpers/visibleWindowAllowlist.json`: keep
  Electron windows off the screen and out of the Dock. `scripts/gate/testConfig.mts` preloads the Dock helper
  into the `electron` lane only.
- `helpers/capturePage.mts`: retries an Electron window's `capturePage`; no suite uses it now. Its rule in
  `scripts/release/windowsRiskScan.mts` and its entry in `scripts/gate/knipConfig.mts` go with it.
- The gate's `electron` lane: `startsElectron` in `scripts/gate/testDiscovery.ts`, the `electron` project in
  `scripts/gate/testConfig.mts`, `kind: 'electron'`, `electronJobs` and `--electron-jobs` in
  `scripts/gate/testPool.ts` and `runTests.ts`, `runner: 'electron'` in `scripts/gate/testSuites.ts` and
  `scripts/gate/programSuite.mts`. The lane is empty now and the gate skips an empty lane.
- `.github/workflows/candidate.yml`: the packaged Linux app's smoke test under `xvfb-run` goes with the Electron
  package. No gate job sets up a display or Electron's sandbox any more.

## The round-trip gate

Webstudio edits files it did not write. The contract that makes that safe is:

> Parsing a page and serializing it straight back must return **the original bytes**.

Anything else means opening a file and saving it rewrites parts the user never
touched — reformatted markup, reordered imports, lost blank lines. That turns a
one-prop change into a whole-file diff in their git history, and in the worst case
changes what the page does.

The parser should keep five properties for every fixture in `corpus/`:

| # | Property | Why |
|---|---|---|
| 1 | `parsePage` never throws | A crash on someone's project is the worst possible first impression |
| 2 | Editability is stable | A file silently dropping to code view is a feature regression |
| 3 | parse → serialize is identity | The contract above |
| 4 | Serialization is idempotent | Weaker fallback: if a file *is* damaged, it is damaged once, not on every save |
| 5 | One edit → one-line diff | Measures blast radius. Checked against the serializer's own output, so it stays meaningful while #3 is still failing |

## Known failures

`expectations.json` lists fixtures that **currently fail** property 3, each with the
root cause and a `severity`:

- **`corruption`** — the output is not equivalent to the input. It changes meaning
  or is invalid Astro. These are bugs.
- **`formatting`** — semantically the same file, reformatted. Still unacceptable
  for a tool that edits other people's repos, but it won't break a build.

No suite checks the corpus against this list since 2026-12-24; `bun run roundtrip:report`
shows where the parser stands.

That makes `expectations.json` the parser worklist. Shrinking it to `{}` is the goal.

## Adding a fixture

1. Drop a minimal, valid `.astro` file in `corpus/` named after the shape it covers.
2. Run `bun run roundtrip:report`.
3. If it passes, you're done.
4. If it fails, that's a real defect. Add an entry to `expectations.json` with the
   root cause (file:line) and a severity, and it becomes tracked work.

Fixtures should be **minimal and single-purpose**: one shape per file, named for the
shape. `named-imports.astro` covers named imports, not named imports *and* slots.

Currently uncovered, worth adding: CRLF line endings, `.mdx`, framework components
(`.jsx`/`.vue`/`.svelte`), dynamic routes (`[slug].astro`), TypeScript path aliases
in import specifiers.
