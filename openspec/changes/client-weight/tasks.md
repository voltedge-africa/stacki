# Tasks

Owner of the branch: agent F (thread "Thin client F"). Stay out of `src/ipc/**` and the bridge parts of `src/main.tsx`.

- [x] 1.1 Add `scripts/reports/clientWeight.mts` and record the before figures; verify it prints start-screen and project-open evaluated bytes
- [x] 1.2 One idle scheduler replacing both `requestIdleCallback` sites; verify a suite with the API absent
- [ ] 2.1 Stop loading the shell and Settings on the start screen; move `useAppScope()` below the project boundary; verify the start-screen scenario
- [x] 2.2 Make `CodeBlock`, wizard logos and icon geometry cost nothing until drawn; remove `react-dom/server` from the client; verify the entry is under 1.5 MB minified
- [x] 2.3 Gate the WebGL background by engine, motion preference and visibility; verify the gradient shows on WebKit
- [x] 3.1 Load on first use: PropsPanel's three importers, DesignModeHost, RemoteCmsView, pins, AppsPanel, PublishControl, the YAML path; cut StyleTagSettings from CodeChips; verify chunk contents in the report
- [x] 3.2 Narrow the panel prefetch to the last-used panel and load the Astro grammar on first code view; verify the unused-panels scenario
- [x] 4.1 Load translation catalogs by need with identical translate behaviour; verify the i18n suites
- [x] 5.1 Park few or no palette frames by engine; verify memory with 64 components browsed
- [ ] 5.2 Make hidden terminals cheap without losing lines, drop caches of closed projects, release dictation after use; verify each with a suite or measurement
- [x] 6.1 Emit ASCII-only JS if it helps; verify by measurement
- [x] 6.2 Run the full gate and report the before/after table; verify 0 failures

## 7. Left over (2026-12-25)

Partly done above: 2.1 was checked over 6 s of real fetches, not a minute, and a project owed at launch still scans after the shell; 5.2's dictation release was not run with a real microphone and model.

- [ ] 7.1 Start the scan and the shell together when a project is owed at launch (needs the boot lines in `src/main.tsx`, free once `server-core` is merged); verify 2.1's scenario over a full minute, then tick 2.1
- [ ] 7.2 Run dictation with a real microphone and model and confirm the worker and model are released; verify by web-process memory before, during and 60 s after, then tick 5.2
- [ ] 7.3 Move the bridge parsers out of the start chunk now that `src/ipc` is free; verify the entry size in `clientWeight.mts`
- [x] 7.4 Lower the dead-code export baseline from 3618 to 3608; verify `bun run check:dead-code`
