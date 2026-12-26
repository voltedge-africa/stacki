# Tasks

Owner of the branch: agent C (thread "Thin client C"). New files only, under `electron/host/node/` and `test/electron/host/node/`.

- [x] 1.1 `trash` for Linux (freedesktop), macOS and Windows; verify home and per-volume bins, name collisions and cross-device moves on Linux
- [x] 1.2 `secretSeal` with keyring CLI and key-file fallback, and old-format detection; verify seal/open, tamper refusal and the fallback report
- [x] 1.3 `utilityFork` matching the used subset of `utilityProcess.fork`; verify message passing, exit events and heap limits
- [x] 1.4 `imageOps` on lazily loaded `sharp`; verify resize and encode match the old outputs' sizes and that sharp is not loaded at import
- [x] 1.5 `headlessCapture`: find a browser, minimal DevTools client, screenshot and LCP/CLS, clean shutdown; verify no orphan on error, timeout and SIGTERM
- [x] 1.6 `nativeDialogs` listing with cursor paging, roots and volumes; verify unreadable entries and a very large folder
- [x] 1.7 `singleInstance` lock and hand-off; verify atomic create and stale detection
- [x] 1.8 `runtimePaths` matching Electron's folders for "Webstudio"; verify existing settings are found on Linux
- [x] 1.9 Write `docs/plans/thin-client-natives.md`; verify it states what ran on which OS
- [x] 1.10 Run the full gate on the final commit; verify 0 failures
