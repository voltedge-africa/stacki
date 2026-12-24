# Tasks

Owner of the branch: agent B (thread "Thin client B"). Everything lives under `desktop/` and `test/desktop/`.

## 1. Shell

- [ ] 1.1 Add the Neutralino config and the pinned, checksummed binary fetch script; verify a fresh checkout fetches and starts a window on a stub server
- [ ] 1.2 Keep window bounds and maximised state, clamp to a visible screen, and avoid the white flash; verify the clamping suite and by eye

## 2. Launch

- [ ] 2.1 Write the launcher with lock file, hand-off and stale-lock replacement; verify the three suites
- [ ] 2.2 Tie server and window lifetimes together in every exit path; verify the clean-up suite with stub processes leaves none
- [ ] 2.3 Measure launcher resident versus handed off (PSS) and choose; verify the figures are in `desktop/README.md`

## 3. Native bridge

- [ ] 3.1 Write the typed bridge client in `desktop/bridge/` returning Result values; verify against a fake Neutralino WebSocket
- [ ] 3.2 Smoke-test the real shell: title change and bounds through the bridge; verify on this machine and record launch time and PSS per process

## 4. Links, packaging, updates

- [ ] 4.1 Register `stacki://` on Linux (.desktop), and write the macOS and Windows registrations; verify the Linux path delivers a link to a running instance
- [ ] 4.2 Write packaging scripts and the manifest for where server bundle and runtime go; verify a runnable app folder and tarball on Linux
- [ ] 4.3 Implement the update check against a static manifest replacing the app folder on next launch; verify with a local manifest
- [ ] 4.4 Write `desktop/README.md` with layout, the server contract, signing needs and untested platforms; verify every command in it runs as written
