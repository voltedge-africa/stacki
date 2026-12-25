# Design

## Context

Research (2026-12-24): 444 invoke channels in `IPC_PAYLOADS`; 35 push events with channel strings
only in the preload; only five files import Electron values; handlers already take a `MainHost`.
The canvas frame script runs today because the preload loads in every subframe.

## Decisions

- D1 Lift the main process, not Studio's server. Studio has its own save model (Yjs rooms without
  checksums or witnesses) and lives inside the site's `astro dev`; desktop's document actors are
  the guarantee to keep.
- D2 One WebSocket for invoke, one-way sends and events; HTTP only for files. Terminal and AI
  streams already acknowledge, so flow control carries over.
- D3 The codec is ours and small: the contract refuses `null` and uses `undefined`, which JSON
  drops, and two channels carry bytes.
- D4 The boot seed is inlined in the HTML: `boot:read` was synchronous and a page cannot block
  on a socket.
- D5 The preview proxy listens on a different port from the interface so the site and the editor
  never share an origin; it strips framing headers, forwards upgrades, and injects the frame
  script first in `<head>`.
- D6 App frames are sandboxed without `allow-same-origin`, so they carry no cookie: their files
  are served by signed link and with a CSP `sandbox` header.
- D7 Auth is a per-launch random token, in the URL once, then an HttpOnly SameSite=Strict
  cookie; the WebSocket checks it. Studio's localAccess rules supply Host and Origin checks.
- D8 The interface's origin must be stable across launches or `localStorage` and IndexedDB are
  lost (127 sites): a fixed default port with fallback, and preferences that matter move to the
  server.
- D9 Electron keeps working through this change (strangler): it is removed in `remove-electron`.

## Risks

- The injected frame script shares the page's world: a site can see or block it, and the site's
  CSP can refuse it. Mitigation: the proxy rewrites the CSP for the script's hash and the script
  installs its listeners before any site script.
- `safeFetcher.ts` allows loopback only under Electron: fix or lose loopback reads silently.

## Measured (2026-12-25, Linux, 12 cores, Node)

Server ready 0.8 s (start screen) and 1.30 to 1.37 s (fixture project); usable editor in
Chromium 1.56 s and 2.46 to 2.58 s. Server PSS: 171 MB at ready on the start screen, 134 MB after
about 30 s; 212 to 218 MB with the fixture open. The Astro dev server (about 400 MB) is excluded
from every limit. With the shell's window that puts start-screen idle near 279 to 318 MB, so the
server must load its services by need (`resource-budget`).

## Found while building

- D7 and the transport spec conflict: a per-launch token means a restarted server does not know
  an open page. Task 6.1 resolves it with a session secret kept across restarts.
- Cookies are not isolated by port, so the previewed site is same-site to the editor: mitigated
  by Origin and `Sec-Fetch-Site` checks, the port in the cookie name, and stripping it in the proxy.
- The renderer compares frame origins with the dev URL in about 20 places; addresses are
  translated at the socket boundary.
- The suite drives Chromium through `host/node/headlessBrowser.ts`, with no Playwright dependency.
- Under Bun 1.5 the server starts, answers calls and starts the dev server; terminal, AI helpers
  and capture are untested there.
