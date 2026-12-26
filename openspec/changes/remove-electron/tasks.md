# Tasks

> Deferred by the owner on 2026-12-25: "for the time we have keep electron just continue on the rest". Do not start these tasks until he says so.

Last. Needs every other change merged and `resource-budget` passing.

- [ ] 1.1 Delete the Electron host, the preload bridge and the window code; verify nothing imports `electron`
- [ ] 1.2 Remove electron, electron-builder and electron-updater from package.json and the install scripts; verify a clean install and the gate
- [ ] 2.1 Rename `electron/` to `server/` with `scripts/move` in one commit; update `#dist` imports, tsconfigs and Studio's inventory; verify the gate and Studio's assemble
- [ ] 3.1 Replace build, dev and release scripts with the server bundle plus shell packaging; verify `bun run dev`, `bun run start` and a packaged Linux app start and open a project
- [ ] 3.2 Add the standalone `webstudio serve` command; verify the server-only scenario
- [ ] 4.1 Detect old sealed secrets and show the connect-again state; verify the scenario on a profile from 1.4.x
- [ ] 5.1 Update AGENTS.md, CLAUDE.md, docs (runtime, startup, contracts, release runbook) and delete what described Electron; verify no doc names a deleted path
- [ ] 5.2 Set the version to 2.0.0 and record the update-bridge question for the owner; verify the final resource report and the full gate
