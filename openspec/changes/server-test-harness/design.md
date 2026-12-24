# Design

## Decisions

- D1 Only 37 suites are affected: the owner's earlier ruling deleted 180 of the 181 suites that
  launched Electron, and ruled no replacements. This change moves what exists; it does not
  rebuild the deleted interface coverage.
- D2 `serverHarness.invoke` round-trips through the codec, so a value that would not survive the
  WebSocket fails in a handler suite.
- D3 Chromium is the gate's engine (it has the DevTools protocol); WebKit is a small separate
  check that the system webview works.
- D4 Every server, proxy and dev server in a test takes port 0; fixed ports cannot run in parallel.

## Risks

- A WebSocket hop where IPC was: wait on events, never fixed pauses.
