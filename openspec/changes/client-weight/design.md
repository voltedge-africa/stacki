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
