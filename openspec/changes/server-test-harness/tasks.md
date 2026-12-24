# Tasks

Starts when `server-core` is merged.

- [ ] 1.1 Write `serverHarness` on the fake `PlatformHost`; verify the 24 suites pass on both harnesses in one parity run
- [ ] 1.2 Switch the 24 suites and delete `mainHarness`; verify the gate
- [ ] 2.1 Write `launchStacki` and `mountInBrowser`; verify a smoke suite and `sheetSourceChromium` on it
- [ ] 2.2 Move Studio's four desktop scripts to `launchStacki`; verify they run
- [ ] 3.1 Rewrite or delete the Electron-only module suites (sender guard to server auth, menu to in-app menu, deep-link install to lock file, dictation protocol to the model route; delete window recovery and cache cleanup); verify each new suite and list the deleted ones
- [ ] 4.1 Rename the gate lane to `browser`, drop the window-hiding helpers and the `xvfb` wrappers, install the pinned Chromium in setup; verify the full gate with no display set
