@AGENTS.md

## Non-negotiable

Webstudio works with any size page or project: never cap user content (AGENTS.md rule 11).

## Gates

- Before you finish, run `bun run check:changed`. It is the same check the stop hook runs, and it
  runs no tests.
- The full gate is `env -u ELECTRON_RUN_AS_NODE bun run test`; the pre-push hook runs it. Run suites
  only when the owner asks. CI on every pull request runs the static checks and the Windows risk set.
- While iterating, `env -u ELECTRON_RUN_AS_NODE bun run test <suite>` runs only the named suites:
  incremental builds, no clean, no whole-tree checks. It never replaces the full gate.
- Releasing a version: `bun run release:preflight`, then `bun run release:ship --confirm`;
  docs/release-runbook.md has the stops and fixes (patch versions only: 1.4.x).
