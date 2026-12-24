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
