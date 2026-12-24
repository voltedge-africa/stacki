# Tasks

Owner of the branch: agent F (thread "Thin client F"). Stay out of `src/ipc/**` and the bridge parts of `src/main.tsx`.

- [ ] 1.1 Add `scripts/reports/clientWeight.mts` and record the before figures; verify it prints start-screen and project-open evaluated bytes
- [ ] 1.2 One idle scheduler replacing both `requestIdleCallback` sites; verify a suite with the API absent
- [ ] 2.1 Stop loading the shell and Settings on the start screen; move `useAppScope()` below the project boundary; verify the start-screen scenario
- [ ] 2.2 Make `CodeBlock`, wizard logos and icon geometry cost nothing until drawn; remove `react-dom/server` from the client; verify the entry is under 1.5 MB minified
- [ ] 2.3 Gate the WebGL background by engine, motion preference and visibility; verify the gradient shows on WebKit
- [ ] 3.1 Load on first use: PropsPanel's three importers, DesignModeHost, RemoteCmsView, pins, AppsPanel, PublishControl, the YAML path; cut StyleTagSettings from CodeChips; verify chunk contents in the report
- [ ] 3.2 Narrow the panel prefetch to the last-used panel and load the Astro grammar on first code view; verify the unused-panels scenario
- [ ] 4.1 Load translation catalogs by need with identical translate behaviour; verify the i18n suites
- [ ] 5.1 Park few or no palette frames by engine; verify memory with 64 components browsed
- [ ] 5.2 Make hidden terminals cheap without losing lines, drop caches of closed projects, release dictation after use; verify each with a suite or measurement
- [ ] 6.1 Emit ASCII-only JS if it helps; verify by measurement
- [ ] 6.2 Run the full gate and report the before/after table; verify 0 failures
