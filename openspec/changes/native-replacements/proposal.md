# Proposal

## Why

The services used Electron for a handful of operating-system jobs. Without Electron each needs a
plain Node answer, or the server silently loses the bin, secret storage, thumbnails and audits.

## What Changes

- Node modules under `electron/host/node/`: `trash`, `secretSeal`, `utilityFork`, `imageOps`,
  `headlessCapture`, `nativeDialogs` (the server half of an in-app folder browser),
  `singleInstance`, `runtimePaths`.
- `docs/plans/thin-client-natives.md` describing each.

## Capabilities

### New Capabilities

- `host-services`: what the server gets from the operating system without Electron.

### Modified Capabilities

None.

## Impact

New files only, plus docs/dependencies.md if a dependency is justified. Wired in by `server-core`.
