# Tasks

Starts when `server-core` and `desktop-shell` are merged and the app runs in the shell.

- [x] 1.1 Write `scripts/reports/resourceReport.mts` measuring PSS per process, launch, interactive and open; verify it fails on a deliberately low limit and passes its own self-test
- [ ] 1.2 Script the full-load session; verify it runs unattended and repeats within 10%
- [ ] 2.1 Make the server load parsers and heavy modules on first project; verify server PSS on the start screen and record it
- [x] 2.2 Choose the server runtime (Node or Bun) by measured PSS and compatibility (node-pty, sharp, node:sqlite); verify the gate and the smoke suite on the chosen runtime
- [ ] 3.1 Run the report; for each missed limit, find the largest holder and cut it; verify all five limits pass three runs in a row
- [x] 3.2 Add the report to the release preflight and record the measured figures in docs/plans/thin-client.md; verify the doc matches the last run

## 4. Second round (2026-12-25): two limits are missed

Measured on the real packaged app (three runs): start-screen idle 267 MB (kept); idle with a project open 510 to 595 MB (missed); full load 2,081 to 2,479 MB (missed); launch 0.9 to 2.6 s, interactive 2.4 to 2.6 s, open a project 6.5 to 8.1 s (kept, read on a loaded machine). Partly done above: 1.2's peak spreads 19 %, not within 10 %; 2.1 reached 95 MB for the server on the start screen (the 60 MB target is below Node's own floor of 48 MB plus the listener); 2.2 chose Node.

Server side (agent G):
- [ ] 4.1 Run the project's heavy services (TypeScript, the Astro parser, PostCSS) in a worker process that ends when idle and restarts on input, keeping documents, undo and pending writes in the resident server; verify the resident server with a project open and idle is near its start-screen size and a saved edit is never lost across a worker restart
- [ ] 4.2 Load IPC payload parsers per channel family on first call (the table costs 34 MB at start); verify server PSS on the start screen
- [x] 4.3 Start no agent program before the first message, end a never-used one within seconds, and make the report list agent programs separately and fail if one is alive at idle; verify by opening the AI panel and reading the process list
- [x] 4.4 Start code intelligence only on first use and end it a minute after its last panel closes; verify by the process list at idle
- [ ] 4.5 Shrink the resident server (shared runtime binary, a start-up snapshot, or Bun for the resident process with the person's own Node for `--permission` children); verify by measurement and record the decision

Page side (agent J):
- [ ] 4.6 Release the live canvas after an idle minute (a still picture, reloaded on input or focus) and whatever else the page holds only for interaction; verify the page's process with a project open and idle, and that returning restores selection and scroll
- [x] 4.7 Find why 120 palette previews leave 450 MB that WebKit does not give back, and make previews cost nothing once out of view; verify the page's process after browsing the whole palette
- [ ] 4.8 Reduce what a 600-section page holds in the page (525 to 580 MB): the editor's own model, overlays and the frame script's indexes, never capping the page; verify on the large fixture
- [x] 4.9 Keep the WebKit network process small at full load (124 to 149 MB): response caching headers for the interface, assets and the proxy; verify at the full-load peak

Both:
- [ ] 4.10 Three report runs in a row with all five limits kept; verify and record the table in docs/plans/thin-client.md, then tick 1.2, 2.1 and 3.1
- [x] 4.11 A resting page wakes for everything that is not rest: a project opened by a second launch, a link or a server event, navigation and scripted input; rest never delays opening a project (measured 23.6 s on merged main, limit 10 s); verify with a browser suite and a completed report run
- [x] 4.12 Code intelligence ends when the last code editor closes and is not kept alive by other panels; its program is under 200 MB; verify in the packaged app
- [x] 4.13 The server collects after a burst, and what is needed only to open a project runs in a helper that exits; verify the server's figure at project-open idle and across the full-load steps
- [x] 4.14 The report can run the full-load session alone (`--only-full-load`) so that no measuring run takes over 10 minutes
