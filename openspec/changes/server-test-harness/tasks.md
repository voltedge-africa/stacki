# Tasks

Starts when `server-core` is merged.

- [x] 1.1 Write `serverHarness` on the fake `PlatformHost`; verify the 24 suites pass on both harnesses in one parity run
- [x] 1.2 Switch the 24 suites and delete `mainHarness`; verify the gate
- [x] 2.1 Write `launchWebstudio` and `mountInBrowser`; verify a smoke suite and `sheetSourceChromium` on it
- [ ] 2.2 Move Studio's four desktop scripts to `launchWebstudio`; verify they run
- [x] 3.1 Rewrite or delete the Electron-only module suites (sender guard to server auth, menu to in-app menu, deep-link install to lock file, dictation protocol to the model route; delete window recovery and cache cleanup); verify each new suite and list the deleted ones
- [ ] 4.1 Rename the gate lane to `browser`, drop the window-hiding helpers and the `xvfb` wrappers, install the pinned Chromium in setup; verify the full gate with no display set

## 5. Left over (2026-12-25)

Partly done above: 2.2 moved all four Studio scripts, but `canvasText` and `canvasTextBreak` fail at the same steps they failed on Electron (out of date with the product) and `desktopEdits` missed an undo in 1 run of 4; 4.1 has the `browser` lane, empty-safe lanes, a required browser on pre-push, and no xvfb, but the window-hiding helpers stay while `testWindowsHidden` uses them.

- [ ] 5.1 Bring `canvasText` and `canvasTextBreak` up to date with the product and find why `desktopEdits` can miss the undo after a reorder; verify four runs each, then tick 2.2
- [ ] 5.2 Delete the window-hiding helpers and the `electron` lane with Electron (in `remove-electron` 1.1), using the list under "Electron-only suites" in test/README.md; verify the gate, then tick 4.1
- [x] 5.3 Make `test/helpers/webstudio.ts` call the server's own start function once `electron/serve` exports one, instead of repeating its set-up; verify the browser suites
- [x] 5.4 Give Astro dev servers a true port 0 in tests (today the port is derived from the project path and probed upward); verify two suites on the same fixture in parallel
