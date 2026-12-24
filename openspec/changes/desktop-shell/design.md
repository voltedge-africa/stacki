# Design

## Decisions

- D1 Neutralinojs 6, measured blank-page floor 154 MB (shell 65, WebKit network 16, web 73);
  Electrobun 2.0.8 measured 214 MB (its Bun main alone 114 MB). Chromium shells are out at 503 MB.
- D2 The page never talks to the shell. The server reaches Neutralino as an extension over its
  WebSocket, so the same page works in a browser tab.
- D3 Single instance is a lock file with the server's address and a secret (Neutralino and
  WebKitGTK give none); a second launch posts its arguments and exits.
- D4 Linux has no native application menu in the system webview: the menu is in the page for
  every client (see `browser-parity`).
- D5 Binaries are fetched by a TypeScript script with a pinned version and checksums, not committed.
- D6 Whether the launcher stays resident is decided by measurement: every resident process
  counts against 300 MB.

## Risks

- WebKitGTK must keep website data on disk for `localStorage`; needs checking in Neutralino.
- Microphone permission (dictation) needs the shell to answer WebKitGTK's permission request.
- macOS and Windows paths are written but cannot be run on the Linux workstation.
