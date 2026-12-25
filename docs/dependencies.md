# Dependencies

AGENTS.md §17: every dependency carries a written justification — what it does, why the platform
can't, and what it costs. `scripts/policy/scan.mts` holds this file to `package.json`: every
entry in `dependencies` and `devDependencies` must have a `### \`name\`` heading here, and every
heading must name a declared dependency. Adding a package without a paragraph fails the gate;
removing one without deleting its paragraph fails it too.

Each entry answers three questions: **Does** (what it does for Stacki), **Why not the platform**
(what Node, Electron, or the browser lacks), and **Cost** (install weight, risk, or lock-in).

## Downloaded programs

### Neutralinojs 6.11.0 (not an npm package)

**Does:** the desktop window (`desktop/`): one native window on the system's webview, its file dialogs, clipboard and
tray icon. **Why not the platform:** neither Node nor a browser opens a window of its own, and Electron brings a whole
Chromium (503 MB idle against 145 MB; `docs/plans/thin-client.md`). **Cost:** a 3 MB program per platform that is not
built here: `desktop/scripts/fetchNeutralino.mts` downloads it, and refuses anything but the checksums pinned in
`desktop/neutralino.lock.json`. Its known faults and how each is kept away from are in `desktop/README.md`. MIT license.

## Runtime (`dependencies`)

### `@astrojs/compiler`

**Does:** prints an `.astro` file as TSX with a source map for the code editor's type checker
(`electron/lib/codeIntel/`, in the code intelligence utility process only), and is the reference the
tests hold Stacki's own readers to. Main never loads it: its 2 GiB WebAssembly heap runs out on pages
of a few hundred kilobytes, so the property walks read pages through `electron/parse/astroTemplateTree.ts`,
and a trap in the utility process is contained (`electron/lib/codeIntel/compilerTrap.ts`).
**Why not the platform:** Astro's grammar (frontmatter, expressions, components) has no platform
parser; this is the reference implementation. **Cost:** WASM payload; its AST shape is a contract we
pin with round-trip tests.

### `@lezer/highlight`, `@lezer/javascript`

**Does:** syntax-highlight tags for the editors, and the JavaScript parser behind `src/features/props/jsCheck.ts`.
**Why not the platform:** no incremental JS parser exists in the browser. **Cost:** small; already
a transitive dependency of CodeMirror, declared because we import it directly.

### `effect`

**Does:** runs the main process's child processes (`electron/lib/processRunner.ts`): each run is an
effect with a timeout, a bounded retry schedule, interruption from an `AbortSignal`, and a finalizer
that stops the whole process tree (SIGTERM, then SIGKILL) on success, failure, timeout or quit.
**Why not the platform:** `child_process` gives a process, not its lifetime: tree kill, escalation,
cancellation and cleanup on every exit path were written separately in each runner, and differed.
Effect's scopes and interruption make the cleanup structural instead of per-call. **Cost:** a large
library and a second programming style, so it stays behind the runner's `Result`-returning API; no
other code takes `Effect` values. Adopted at the owner's request (2026-12-24).

### `electron-updater`

**Does:** in-app updates from GitHub releases. **Why not the platform:** Electron's `autoUpdater`
lacks the GitHub provider and differential downloads. **Cost:** runs with network access in main;
its inputs are release metadata we publish.

### `node-pty`

**Does:** spawns the terminal's pseudo-terminal. **Why not the platform:** Node's `child_process`
has no PTY. **Cost:** native module — the reason for `fix:install` and `afterPack` handling.

### `postcss`, `postcss-selector-parser`

**Does:** parses and rewrites stylesheets and selectors for the style panel. **Why not the
platform:** CSSOM drops comments and formatting, and edits must preserve the author's source.
**Cost:** moderate; parsing happens in the renderer on user-sized files.

### `smol-toml`

**Does:** reads TOML content files (`electron/content/formats/toml.ts`). **Why not the platform:** no TOML
parser in Node. **Cost:** small, dependency-free.

### `typescript`

**Does:** at runtime, the compiler API reads component property types
(`electron/property*.ts`) and its language service answers the code editor's suggestions, hover and
errors in a process of its own (`electron/lib/codeIntel/`; always this copy, never a project's, so
opening a project runs none of its code); at build time, it compiles the project. **Why not the platform:** no
TypeScript type-checker exists outside it. **Cost:** large install; required at runtime, so it
stays in `dependencies`.

### `yaml`

**Does:** frontmatter and YAML content files, keeping comments and formatting on round trip. **Why
not the platform:** no YAML parser in Node. **Cost:** moderate; its document API is what makes
lossless edits possible.

## Renderer, bundled at build time (`devDependencies`)

Vite bundles these into `dist/renderer`, and neither the main process nor the preload loads
them at run time, so they are `devDependencies`: electron-builder copies only `dependencies`
into the packaged app, and a copy there would be about 30 MB that nothing reads. A package
the main process starts to import belongs back under Runtime.

### `@base-ui/react`

**Does:** the behaviour of the shared controls in `src/ui` (state, keys, focus, ARIA), unstyled; each
component is our own source in the shadcn/ui manner and keeps our stylesheet. Adopted at the owner's
request (2026-12-24), without Tailwind. **Why not the platform:** native elements cover the simple
controls, and stay where they do; menus, roving focus, typeahead and nested layers have no platform
equivalent and were written by hand for each control. **Cost:** a renderer dependency that also enters
the app UI kit's script, so each control is measured there before it moves; it brings Floating UI and
reselect. Import one part at a time (`@base-ui/react/switch`), never the package root. Its Select,
ScrollArea and PasswordField inject `<style>` elements: do not use them.

### `@codemirror/autocomplete`, `@codemirror/commands`, `@codemirror/lang-css`, `@codemirror/lang-html`, `@codemirror/lang-javascript`, `@codemirror/lang-markdown`, `@codemirror/language`, `@codemirror/lint`, `@codemirror/search`, `@codemirror/state`, `@codemirror/view`, `codemirror`

**Does:** the code editor panels (source, CSS, frontmatter). **Why not the platform:** a
`<textarea>` has no syntax model, incremental parsing, or transactions. **Cost:** the largest
renderer dependency family; split per language so only what is used ships. `@codemirror/lint` draws
the code editor's error underlines and their tooltips; `codemirror`'s basic setup already ships it,
so declaring it adds nothing to the app.

### `@huggingface/transformers`

**Does:** runs OpenAI's Whisper on this computer for composer dictation, in a Web Worker
(`src/features/ai/voice/whisperWorker.ts`): audio features, tokenizer, the decoder loop, and ONNX
inference through its `onnxruntime-web` dependency (MIT). Pinned exactly (4.3.2, Apache-2.0).
**Why not the platform:** no browser or Electron API turns speech into text offline; Chromium's Web
Speech API needs Google's online service, which Electron lacks (docs/voice-engine.md). **Cost:** a
599 kB lazy chunk plus the 26.9 MB ONNX Runtime WebAssembly (6.7 MB gzipped), both fetched only when
a dictation session starts; a one-time model download to the app data folder (568.5 MB for the default Best tier, 338.4 MB Balanced, 100.0 MB Fast); about one core
for 2.5 s per decode.

The server runs the same package in Node for a page that cannot run it well itself, the desktop shell's webview first
(`electron/app/dictationRecogniserChild.ts`, a process of its own that is started by the first dictation and ended a
minute after the last; openspec `browser-parity` 7.1). There the package's Node build loads `onnxruntime-node` (MIT,
its own dependency, pinned by it; Stacki declares and imports nothing of it). **Cost:** in the app folder 45 MB for
`onnxruntime-node` (this system's library only: `desktop/scripts/stageServer.mts` leaves the other systems' out, and
`onnxruntime-web`, which the server never loads) and 1.4 MB for the package's Node build; while dictating about
520 MB to 610 MB in the recogniser's process with the Fast model, none a minute after. Electron builds package
neither: the page recognises there.

### `onnxruntime-web`

**Does:** runs Silero VAD, the neural voice detector that decides which audio Whisper may hear
(`src/features/ai/voice/vadWorker.ts`), so dictation never writes words for silence, a fan or a
keyboard. Pinned to the exact build `@huggingface/transformers` depends on (MIT), so Bun installs
one copy and the worker reuses the WebAssembly file Whisper already ships. **Why not the platform:**
no browser API runs an ONNX model; Transformers.js does not expose its runtime's sessions and has no
Silero pipeline. **Cost:** nothing new shipped beyond a small worker chunk; the 2.2 MB model is
downloaded and verified with the Whisper model.

### `@sanity/icons`

**Does:** draws the icon a site's Sanity schema gives each document type (`icon: UserIcon`) in
the CMS panel's collection list, reference rows and image-less list rows
(`src/features/cms/SanityTypeIcon.tsx`), so a connected Sanity reads as its own Studio does.
**Why not the platform:** the icons are Sanity's own drawings; the schema names them, it does not
contain them, and redrawing them by hand would drift. **Cost:** MIT, no dependencies of its own
(React is a peer); a 12 KB index whose icons each load lazily, so only the icons a schema names
are ever fetched. Pinned to the version Sanity Studio ships with.

### `@shikijs/core`, `@shikijs/engine-javascript`, `@shikijs/langs`, `@shikijs/themes`

**Does:** read-only Astro highlighting (`src/ui/astroHighlight.ts`) matching Astro's own output.
**Why not the platform:** TextMate grammars need an engine; the JavaScript engine avoids WASM.
**Cost:** grammar and theme payloads; imported per language.

### `@tanstack/store`, `@tanstack/react-store`

**Does:** the one store helper (`src/ui/createStore.ts`): an immutable state holder with
`set`, `update` and `useStoreSelector(store, selector)`, so a component re-renders only when the
slice it reads changes. **Why not the platform:** React's `useSyncExternalStore` is the primitive,
but every store re-wrote subscribe, emit and snapshot by hand, and most had no selectors.
**Cost:** small (no dependencies); adopted at the owner's request (2026-12-24).

### `@tanstack/react-virtual`

**Does:** the one list-windowing hook (`src/ui/useWindowedList.ts`), used by long lists of user
content (variables, pages, packages, file trees, the CMS table) so they draw only the rows in view
and stay fast at any size (AGENTS.md rule 11). **Why not the platform:** the browser has no
virtual list; six private copies of the row arithmetic existed. **Cost:** small (no dependencies);
adopted at the owner's request (2026-12-24).

### `@uiw/react-codemirror`

**Does:** the React binding for CodeMirror. **Why not the platform:** lifecycle glue between React
state and CodeMirror transactions. **Cost:** thin wrapper; replaceable by a local hook if it lags.

### `@xterm/addon-fit`, `@xterm/addon-serialize`, `@xterm/headless`, `@xterm/xterm`

**Does:** the integrated terminal. The serialize add-on writes a terminal's buffer out as the text
that rebuilds it; a hidden tab hands that text to the server, which keeps it in a headless terminal
with what the shell prints meanwhile (`electron/terminal/heldTerminals.ts`), so the page holds no
terminal for a tab nobody sees. **Why not the platform:** no terminal emulator exists in the browser
or in Node, and only xterm knows every attribute, mode and wrapped line its buffer holds. **Cost:**
renderer weight, loaded with the first terminal; `headless` and `serialize` are runtime dependencies
of the server, loaded with the first hidden terminal; paired with `node-pty`.

### `known-css-properties`

**Does:** the list of valid CSS property names for the style panel. **Why not the platform:**
`CSS.supports` answers per value, not "list every property", and differs by engine. **Cost:** a
data file; no code.

### `react`, `react-dom`

**Does:** the renderer UI. **Why not the platform:** the whole UI is built on it. **Cost:** the
framework choice; pinned to the 18 line.

## Development (`devDependencies`)

### `@astrojs/compiler-rs`

**Does:** the Astro 7+ compiler, exercised by tests that pin behavior across both compilers. **Why
not the platform:** as for `@astrojs/compiler`. **Cost:** native binary; tests only.

### `@types/node`, `@types/react`, `@types/react-dom`

**Does:** type declarations for Node and React. **Why not the platform:** neither ships its own
types. **Cost:** none at runtime.

### `@typescript-eslint/utils`

**Does:** the AST and rule types `scripts/eslintPlugin/` is written against. Type-only imports: nothing
loads it. The local rules keep ESLint's rule shape because Oxlint accepts it and Studio's ESLint loads
three of the same files. **Why not the platform:** Oxlint's own rule types would not type-check in Studio.
**Cost:** install only; it brings `eslint` in as a peer, which nothing here runs.

### `@vitejs/plugin-react`

**Does:** JSX transform and fast refresh for Vite. **Why not the platform:** browsers do not run
JSX. **Cost:** build-time only.

### `concurrently`, `wait-on`

**Does:** the `dev` script: runs Vite and Electron together, and waits for the dev server port.
**Why not the platform:** package scripts have no cross-platform process orchestration. **Cost:**
dev-only; candidates to fold into one TypeScript script, as the dev server URL already was
(`scripts/build/devElectron.ts`).

### `electron`

**Does:** the application runtime. **Why not the platform:** it is the platform. **Cost:** large
download; version pins the Chromium and Node the app ships with.

### `electron-builder`

**Does:** packages, signs, and notarizes releases. **Why not the platform:** Electron ships no
packager. **Cost:** large tree; release-time only.

Pinned to 26.15.3 to fix the AppImage search-path vulnerability
[GHSA-7g7r-gx96-252g](https://github.com/advisories/GHSA-7g7r-gx96-252g).
The signing password backport still applies to this upstream version; exact source hashes and
real signing-function regression tests protect it. Separate Apple Silicon and Intel Mac builds
avoid recompressing both Electron architectures when a code signature changes. Each package's
node-pty bindings and executable helper are verified for its target CPU before signing.

The build-time `@electron/get` dependency overrides `global-agent` to 4.1.3. Its compatible
`bootstrap` API preserves proxy downloads while removing the obsolete logging dependency that
pulls in vulnerable `sprintf-js`. This override adds no application runtime dependency.

### `esbuild`

**Does:** bundles the two runtime scripts that cannot load modules — the sandboxed preload
(`electron/preload/`, whose `require` reaches only `electron`) and the canvas's morph client
(`electron/previewClient/`, served as one virtual module's text) — each into one file
(`scripts/build/bundleClients.ts`); tests bundle source modules with it too. **Why not the
platform:** `tsc` emits one file per module and does not bundle. **Cost:** none new: it is the
copy Vite already installs, pinned to that exact version because a bundler upgrade changes what
ships, which must be a deliberate commit.

### `jsdom`

**Does:** a DOM for renderer tests under Node. **Why not the platform:** Node has no DOM. **Cost:**
large tree; tests only.

### `knip`

**Does:** finds files nothing loads and exports nothing imports, for the gate's dead-code check
(`scripts/gate/deadCode.ts`, configured by `scripts/gate/knipConfig.mts`): unused files are held at zero
and unused exports and types to a baseline that only shrinks (docs/codebase.md, "Tests"). Adopted at
the owner's ruling (2026-12-24), after the untyped suites were deleted and left helpers only they used.
**Why not the platform:** `tsc` reports unused locals, never an unused file or an export no other module
imports, and a grep cannot follow re-exports, type-only imports or module resolution. **Cost:** build-time
only (about 18 packages, its own parser and resolver); one run takes about five seconds over the whole
tree. Pinned to an exact version, because a knip upgrade changes what it reports and so what the gate
accepts.

### `prettier`

**Does:** stands in for a project's own Prettier in the tests of the features that run it
(`electron/lib/codeFormat/`, `electron/project/formatting/`), and reads the JSX two renderer suites
print. It does not format this repository: Oxfmt does. **Why not the platform:** the features are tested
against the real program. **Cost:** tests only; dependency-free and pinned to an exact version.

### `vite`, `vite-plus`

**Does:** the toolchain, behind one command (`vp`): Vite 8 for the renderer dev server and production
bundle, Vitest for the suites, Oxlint for lint and Oxfmt for formatting (AGENTS.md §17: one tool per job).
`vite` is an alias to Vite+'s own build of Vite, so a plugin that imports `vite` gets the copy `vp` runs.
**Why not the platform:** browsers load modules but do not bundle, transform TSX, or hot-reload; `tsc`
checks types, not policy; Node ships no formatter. **Cost:** build-time only; native binaries per
platform. Both are pinned to exact versions, because a formatter or linter upgrade changes what the gate
accepts, and that must be a deliberate commit.

### `sharp`

**Does:** bounded image decoding, orientation, resizing, WebP and AVIF encoding; and for the
server without Electron, the thumbnails and snapshots `nativeImage` made
(`electron/host/node/imageOps.ts`), which loads it with the first picture and not at start.
**Why not the platform:** Node has no image encoder and browser canvas does not
promise AVIF output. **Cost:** codec binaries, memory and CPU; jobs are serial,
with pixel, byte and processing-time limits. See `docs/image-conversion.md`.

### `@img/sharp-wasm32`

**Does:** portable sharp codecs, including the Apple Silicon and Intel
Mac apps. **Why not the platform:** a native codec binary cannot run on another
CPU architecture. **Cost:** a bundled WASM codec and its runtime; slower than
native encoding but bounded by the same conversion limits. Bundled licenses
are retained; Mac packages exclude architecture-specific sharp binaries.

## Vendored paths, no package

Copied source with no entry in `package.json`, so nothing is installed or updated by Bun.

**Central Icon System v1.35** by Iconists supplies rounded outline glyphs. Stacki includes only
the drawings it renders, as local SVG geometry, so the editor can use its own theme colors and
work offline without loading a whole icon library. See [asset terms](central-icons.md).

## Evaluated, not adopted

These were weighed and declined; the paragraph says why, so the question is not reopened without new facts.

**axe-core** (MPL-2.0), for the Audits panel's rendered accessibility checks. **Would do:** run its
rule set over the rendered page. **Why not:** it must run inside the audited document with its
scripts, which means executing the page's code in a frame the editor owns; its results name CSS
selectors, which do not map back to the `.astro` source element or to a deterministic fix, so
every result would need a second, hand-written mapping anyway; and most of its rules repeat checks
the static pass already makes on the source with a source location and a fix. The rendered checks
Stacki needs (computed contrast, the final heading outline, names that arrive through slots,
page-wide duplicate ids, the final head) are small, pure functions over a plain tree
(`shared/page/auditRendered.ts`, `shared/page/auditContrast.ts`), tested like the rest of
`shared/`, with no runtime dependency and no third-party code in the renderer. **Cost of
declining:** fewer rule families (for example ARIA attribute-value checks beyond role names);
those can be added as hand-rolled checks one at a time.

## Installed on demand, outside `package.json`

These are not dependencies of Stacki's build: nothing installs them until a person asks the AI chat
panel to connect an agent, and then only into `userData/agents/<agent>-<version>/`. They are recorded
here (as bold entries, not `###` headings, which the gate holds to `package.json`) because they are
third-party code Stacki runs. `electron/handlers/ai/agentRegistry.ts` pins each one: an exact
version, the lockfile Stacki ships in `resources/agents/` with its SHA-256, and the SHA-256 of the
installed entry file. `npm ci --omit=optional --ignore-scripts` verifies every tarball against the
lockfile's integrity; install scripts never run.

**`@agentclientprotocol/claude-agent-acp` 0.105.0.** **Does:** speaks the Agent Client Protocol on
stdio for Claude, by driving the Claude Agent SDK, which runs the person's own `claude` binary
(`CLAUDE_CODE_EXECUTABLE`) with their own sign-in. **Why not the platform:** the agent's session
handling, tools, permissions and streaming live in Anthropic's SDK; reimplementing them would mean
reimplementing Claude Code. Stacki's side, the ACP client, is hand-written (`shared/properties/ai/acpWire.ts`).
**Cost:** about 75 MB on disk once connected (the SDK's own platform binary is left out); a new
version is a deliberate pin bump. Runs as Electron-as-Node, so no Node install is needed.

**`@agentclientprotocol/codex-acp` 2.6.0.** **Does:** the same for Codex, driving the person's own
`codex` CLI (`CODEX_PATH`, signed in with `codex login`). **Why not the platform:** as above, for
OpenAI's app server protocol. **Cost:** about 21 MB on disk; the bundled Codex binary is left out.

**Gemini CLI, Antigravity CLI and OpenCode: no dependency.** All three speak ACP themselves
(`gemini --acp`, `agy acp`, `opencode acp`), so Stacki starts the person's own CLI from their PATH and
installs nothing (`electron/handlers/ai/agentRegistry.ts`, `native`). Why not pin a copy as for Claude and
Codex: those pins are adapters that translate a CLI into ACP, and these need none; a Stacki-installed Gemini
CLI (about 99 MB, Apache-2.0) or OpenCode would be a second copy the person never signed in to; and
Antigravity CLI is a proprietary native binary whose terms allow driving it over ACP but not redistributing it.
The panel's install button runs each vendor's own published package or installer on request
(`agentSetup.ts`); OpenCode's is `@opencode/cli` from npm, into the person's own `~/.local`.

`@agentclientprotocol/sdk` (the protocol's reference library) is not used at run time. Its
`schema.json` was the reference for the hand-written parsers and the recorded fixtures in
`test/fixtures/ai/acpTrace.jsonl`.
