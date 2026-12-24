# Design

## Decisions

- D1 The root cause is `useAppScope()` at the top of `App.tsx` and the idle `loadShell()`:
  project state moves below the point where a project exists.
- D2 On a loopback server a chunk arrives in milliseconds, so prefetching buys little and costs
  parse and style memory: load on first use.
- D3 Nothing of the person's is capped (rule 11): undo depth, transcripts and scrollback keep
  their sizes; savings come from not loading, not parking and releasing.
- D4 The WebGL background runs only on Chromium-family engines without reduced motion and pauses
  when hidden; elsewhere the CSS gradient.
- D5 Memory is measured in Chromium until the transport lands, then in WebKitGTK as PSS;
  figures say which.

## Risks

- First open of a panel shows a skeleton for a frame; accepted.
- Merge overlap with `server-core` in `src/main.tsx` and `App.tsx`: this change stays out of
  `src/ipc` and the bridge parts of `main.tsx`.

## Measured (2026-12-25, stand-in bridge, medians of 4 to 5 runs)

| | Before | After |
|---|---|---|
| Entry chunk | 4,334 KB | 1,423 KB |
| Start screen, code evaluated | 8,297 KB | 1,424 KB |
| Project open, code evaluated | 8,298 KB + 2,190 KB at 1.5 s | 4,412 KB |
| WebKitGTK 2.52 web process, start / project | 245 / 176 MB | about 61 / 97 MB |
| Chromium web process, start / project | 75.8 / 107.4 MB | 60.1 / 65.0 MB |

A real project's own data is not in these figures. Opening a project is about 50 ms slower after
a click on a recent project and about 170 to 230 ms slower by picker or menu, because the editor
is no longer loaded before the click. No chunk is prefetched at all (D2). ASCII-only output is
chosen per chunk by `scripts/build/asciiChunks.mts`: the bundler's own option made Arabic 10 MB larger.
