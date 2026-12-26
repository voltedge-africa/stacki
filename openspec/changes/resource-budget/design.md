# Design

## Decisions

- D1 Memory is proportional memory (PSS) from `/proc/<pid>/smaps_rollup`, summed over every
  process the app started except the Astro dev server and the site's own tools. Summed resident
  memory counts shared libraries once per process and overstates a multi-process app.
- D2 Idle is measured twice: on the start screen, and with a project open and untouched for
  60 s. Both must be under 300 MB.
- D3 Full load is a scripted session: a large fixture, every panel opened, the palette browsed,
  a terminal with ten thousand lines, an agent chat, an installed app running, dictation used.
- D4 Launch is process start to the window shown; interactive is process start to the first
  input answered; open is the click to the canvas answering a selection.
- D5 Budget arithmetic: floor 154 MB (shell 65, WebKit network 16, web 73), so the page and the
  server together have about 145 MB at idle. Node with the heavy parsers is 91 MB, Bun with
  nothing is 7 MB: the server loads parsers on first project and its runtime is chosen by measurement.

## Risks

- With a project open the page holds the preview frame; if idle-with-project cannot pass, the
  preview is suspended when the window is hidden or idle and restored on focus.

## Decisions after the first measurement (2026-12-25)

- D6 Third-party agent programs (`agy acp`, `opencode`, the Claude and Codex adapters and what
  they start) are counted the way the Astro dev server is: outside the limits and listed
  separately, because their memory is not ours to change. This holds only because Webstudio starts
  none before the person's first message; the report fails if one is alive at idle. The owner was
  told and can overrule.
- D7 The server stays on Node: Bun saved 15 to 60 MB but silently ignores `--permission` for app
  command modules and opened a project more slowly. Revisited in 4.5 for the resident process only.
- D8 A missed limit is printed by the release preflight but does not block a 1.4.x release
  (`RESOURCE_BUDGET_MODE = 'reported'`); it becomes `required` when Electron is removed.
- D9 Trimming cannot close a 210 to 295 MB gap at idle with a project open: the project's parsers
  leave the resident server (4.1) and the canvas is released when idle (4.6).
