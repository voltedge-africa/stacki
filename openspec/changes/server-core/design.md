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
