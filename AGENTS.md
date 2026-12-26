# AGENTS.md — how to work in this repository

Short on purpose. The owner cut this file down on 2026-12-24 because the long version was too
rigid: it is guidance for writing good code here, not a rulebook to satisfy. Where a rule below is
also held by lint, the lint message cites its section number, so the numbers are kept stable.

**Goals, in order: safety, performance, developer experience.** Make invalid states
unrepresentable, fail at compile time or at a boundary, and make the failures that remain loud.
Say why: in comments, in commit messages, in this file.

**Structure: small vertical features.** Each product feature lives in its own folder
(`src/features/<feature>/`, `studio/src/features/<feature>/`) and owns its panel, state, bridge,
styles and tests. Features meet only through lower layers (`shared/`, `src/ui`, `src/lib`,
`src/ipc`, `src/editor`). Structure is judged by what changes together, never by counts.

## The rule that overrides the others

**No limit on user content (rule 11).** Webstudio works with any size page, project, file,
collection, tree or stylesheet. Code never rejects, truncates, refuses to render, or asserts on
user content because it exceeds a fixed count or size. Bound loops by the input itself. Fixed
limits belong only where the outside world imposes them (platform maximums, third-party data,
untrusted input from outside the project). Where a huge input would be slow, make it fast.

## Core rules

1. No `any`: use `unknown` and narrow.
2. No type assertions on data you do not control; assert only inside a validated constructor or
   type guard.
3. No `enum`: string-literal unions and `as const`.
4. Parse every value that crosses a boundary (network, file, IPC, env, `JSON.parse`) before use.
5. `readonly` by default; mutation is local and owned by one function.
6. Expected failures are values (`Result`, or Effect's error channel); programmer errors are
   assertions that crash. Never mix the two.

## Sections (numbers are cited by lint messages)

- **§1 Unions.** Model state as a discriminated union with data only in the states that have it;
  switch exhaustively with a `never` default.
- **§2 Boundaries.** Parse, don't validate: a `parseX(input: unknown)` produces a trusted value
  once; after that the type proves validity.
- **§3 Results.** Expected failure is in the signature. `catch` binds `unknown`.
- **§4 Brands.** Use branded types where lookalike primitives could be swapped.
- **§5 Constants.** One source of truth: `as const` arrays and objects, types derived from them.
- **§6 Signatures.** Honest and simple: absence is `undefined` (not `null`), no boolean
  parameters (use a named options object), callbacks last.
- **§7 Immutability.** `readonly` in and out; update by construction.
- **§8 Generics.** Constrain them; avoid overloads.
- **§9 Assertions.** Assert the invariants types cannot express. One assertion that can fail
  beats three that cannot; split compound assertions. No machine counts them.
- **§10 Bounds.** Loops, queues, retries and caches end: say how. Prefer iteration to recursion.
  User content follows rule 11, never a fixed cap.
- **§11 Control flow.** Keep branching in the parent and pure work in helpers; braces always;
  smallest scope.
- **§12 Names.** No abbreviations (`source`, `target`); units and qualifiers last
  (`latencyMsMax`); one name, one meaning.
- **§13 Comments.** Sentences that say why. A test file opens with its goal and method.
- **§14 Numbers.** Index, count and size are different things; show rounding intent.
- **§15 Performance.** Think first: batch, and optimise the slowest resource first.
- **§16 Files.** Public API first. One file, one job. `webstudio/source-layers` holds the renderer
  layers (`lib → ipc → editor → ui → features → app`).
- **§17 Tooling.** Platform first; a new dependency carries a written reason in
  `docs/dependencies.md`. Bun, Vite+ (`vp`: Oxlint, Oxfmt, Vitest); Studio keeps npm, ESLint and
  Prettier. Scripts are TypeScript (`.mts`), not shell. Commit messages explain the change.
- **§18 Effect.** New effectful code (asynchronous, fallible, concurrent, owns a resource) is an
  `Effect` (v4). Effects run at the edge and do not cross IPC or HTTP. Before writing Effect code
  read `node_modules/effect/AGENTS.md`; the skills in `.claude/skills/effect-ts/` help.

## Checks

- Formatting is Oxfmt (`vp fmt`, width 160); lint is Oxlint (`vp lint`); the rule lists are
  `scripts/policy/lintConfig.mts` and `scripts/policy/formatConfig.mts`.
- Agent hooks format and check the files you edit, and check your changed files when you finish.
  They report findings; they do not block you. Fix what is yours.
- `bun run check:changed` runs the finish check by hand: format, lint, the policy scan and the
  TypeScript projects. It runs no tests.
- The full gate is `env -u ELECTRON_RUN_AS_NODE bun run test`; the pre-push hook runs it. Run
  suites only when the owner asks.
- Never skip git hooks with `--no-verify`.

## Workflow

- Planned work is tracked with OpenSpec (`openspec/`): `openspec list` shows the changes, and each
  change's `tasks.md` is the task list. The orchestrator ticks tasks when it merges.
- One worktree per agent, outside the repository, on its own branch with its own install
  (`docs/agent-worktrees.md`). Only the merger writes to `main`.
- **Never copy the whole checkout.** For an isolated copy run
  `node scripts/agent/scratchCopy.mts <new-folder-outside-the-repo>`. Never `cp -R`, `rsync` or
  `tar` the repository root or `.claude/worktrees`: they hold millions of files.
- `shared/` is the only cross-process contract surface; read `docs/contracts.md` before changing
  page trees, scans, preload methods, IPC channels or bridge modules.
- Test behaviour through a module's public entry, not by matching source text; no fixed pauses.

## Interface rules lint holds

- **Dropdowns.** A choice from a list is `Dropdown` (`src/ui/Dropdown.tsx`), never a native
  `<select>` (`webstudio/no-native-select`).
- **Tooltips.** Hover text is `data-tooltip="…"`, never `title`; an icon-only control keeps an
  `aria-label` (`webstudio/no-native-title`).
- **Scroll containers.** An element with `overflow` `auto`, `scroll` or `overlay` declares
  `scrollbar-gutter: stable` in the same rule; exceptions go in
  `test/helpers/scrollGutterAllowlist.json` (`docs/scroll-gutter.md`).

## Project editor metadata

Insertion defaults live in `.webstudio/components.json`, column guide preferences in
`.webstudio/guide.json`; both are tracked. When moving or renaming an Astro component, update its
recipe key and every nested `component` reference. Do not put Webstudio markup in Astro files.
Ignore generated `.webstudio/preview/` only, never the whole `.webstudio/` directory.
