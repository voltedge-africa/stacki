# Proposal

## Why

When the server, shell, client and tests no longer need Electron, keeping it is 350 MB of
runtime, a second code path and a folder name that no longer says what it holds.

## What Changes

- **BREAKING** Electron, electron-builder and electron-updater are removed; the app ships as the
  Neutralino shell plus the server bundle.
- `electron/` is renamed `server/` (with `scripts/move`), the preload bridge and Electron host are deleted.
- Packaging, release scripts, docs and Studio's inventory follow.
- People's existing settings and recent projects are found; secrets sealed by Electron need connecting again.

## Capabilities

### New Capabilities

- `app-distribution`: how the app is built, installed, updated and carries a person's data over.

### Modified Capabilities

None.

## Impact

package.json, electron/ (renamed), scripts/build and scripts/release, .github/workflows (disabled but kept correct), docs, studio/scripts/shared-source.json, every `#dist/electron/` import in tests.
