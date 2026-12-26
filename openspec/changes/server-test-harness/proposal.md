# Proposal

## Why

24 suites load `main.js` through a stub of Electron, one suite opens an Electron window, and
about 12 test Electron-only modules. They must run without Electron before it can be removed.

## What Changes

- `serverHarness`: the service core with a fake `PlatformHost`, calls through the wire codec.
- `launchWebstudio`: the server plus a headless browser, for suites that need a page.
- The 24 harness suites and `sheetSourceChromium` move over; the Electron-only suites are rewritten against the server or shell, or deleted with their subject.
- The gate's `electron` lane becomes a `browser` lane; window-hiding helpers go.

## Capabilities

None: tooling only, no behaviour of the product changes (`skip_specs`).

## Impact

test/helpers, 37 suites, scripts/gate (lanes), docs/dependencies.md (Playwright at the root).
