# Tasks

Starts when `server-core` and `desktop-shell` are merged and the app runs in the shell.

- [ ] 1.1 Write `scripts/reports/resourceReport.mts` measuring PSS per process, launch, interactive and open; verify it fails on a deliberately low limit and passes its own self-test
- [ ] 1.2 Script the full-load session; verify it runs unattended and repeats within 10%
- [ ] 2.1 Make the server load parsers and heavy modules on first project; verify server PSS on the start screen and record it
- [ ] 2.2 Choose the server runtime (Node or Bun) by measured PSS and compatibility (node-pty, sharp, node:sqlite); verify the gate and the smoke suite on the chosen runtime
- [ ] 3.1 Run the report; for each missed limit, find the largest holder and cut it; verify all five limits pass three runs in a row
- [ ] 3.2 Add the report to the release preflight and record the measured figures in docs/plans/thin-client.md; verify the doc matches the last run
