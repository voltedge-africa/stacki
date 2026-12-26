# Tasks

Owner of the branch: agent B (thread "Thin client B"). Everything lives under `desktop/` and `test/desktop/`.

## 1. Shell

- [x] 1.1 Add the Neutralino config and the pinned, checksummed binary fetch script; verify a fresh checkout fetches and starts a window on a stub server
- [x] 1.2 Keep window bounds and maximised state, clamp to a visible screen, and avoid the white flash; verify the clamping suite and by eye

## 2. Launch

- [x] 2.1 Write the launcher with lock file, hand-off and stale-lock replacement; verify the three suites
- [x] 2.2 Tie server and window lifetimes together in every exit path; verify the clean-up suite with stub processes leaves none
- [x] 2.3 Measure launcher resident versus handed off (PSS) and choose; verify the figures are in `desktop/README.md`

## 3. Native bridge

- [x] 3.1 Write the typed bridge client in `desktop/bridge/` returning Result values; verify against a fake Neutralino WebSocket
- [ ] 3.2 Smoke-test the real shell: title change and bounds through the bridge; verify on this machine and record launch time and PSS per process

## 4. Links, packaging, updates

- [x] 4.1 Register `webstudio://` on Linux (.desktop), and write the macOS and Windows registrations; verify the Linux path delivers a link to a running instance
- [x] 4.2 Write packaging scripts and the manifest for where server bundle and runtime go; verify a runnable app folder and tarball on Linux
- [x] 4.3 Implement the update check against a static manifest replacing the app folder on next launch; verify with a local manifest
- [x] 4.4 Write `desktop/README.md` with layout, the server contract, signing needs and untested platforms; verify every command in it runs as written

## 5. Follow-ups found while building (2026-12-24)

Partly done above: 3.2 passed on private displays (the real `:1` display was blanked), 4.1 works on Linux through `xdg-open`, 4.2's tarball was built but not unpacked and run, 4.4's `--remove-integration` was not run.

- [x] 5.1 Connect the real server: ready line, `startShellSession` on stdin, `POST /shell/open`, `session.end()` on every stop, fixed port, dark first bytes; verify launch, hand-off and close with the real server
- [x] 5.2 Give dictation a route on Linux, where Neutralino never answers the microphone request (`NotAllowedError`); verify dictation starts in the shell
- [x] 5.3 Unpack and run the Linux tarball and run `--remove-integration`; verify 4.2 and 4.4 fully, then tick them
- [x] 5.4 Sign the update feed and roll back a version that does not start; verify with a bad build in a local feed
- [ ] 5.5 Check Wayland, two monitors and doubled scaling on Linux; verify window state and drag
