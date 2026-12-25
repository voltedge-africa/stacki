# Tasks

Owner of the branch: agent A (thread "Thin client A"). Electron must keep working and the gate
must stay green after every numbered group.

## 1. Contract

- [x] 1.1 Add the runtime bridge table and build the preload bridge from it; verify a compile-time check fails when a `PreloadBridge` method is missing
- [x] 1.2 Add the typed event registry for all 35 push events and type main's `send` against it; verify a suite sends each event through its parser
- [x] 1.3 Add the wire codec; verify round-trip suites for `undefined` in arrays and objects, bytes, errors and a very large payload

## 2. Core

- [x] 2.1 Define `PlatformHost` and move all service wiring and handler registration out of `main.ts` into a function that takes it; verify no file under the services imports Electron's values
- [x] 2.2 Build the Electron `PlatformHost`; verify the full gate passes and the Electron app starts and opens a project

## 3. Server

- [x] 3.1 Add the server entry and Node `PlatformHost` with stand-ins listed in the report; verify it starts headless and answers a call
- [x] 3.2 Serve the interface with the boot seed inlined, and the WebSocket; verify a suite calls a channel and receives an event
- [x] 3.3 Add `/asset`, `/app/<id>` (signed link, CSP sandbox) and `/model` routes; verify each against the old scheme's behaviour
- [x] 3.4 Add the preview proxy on its own port with header stripping, upgrade forwarding and frame-script injection; verify with a site that forbids framing and one with a strict CSP
- [x] 3.5 Add loopback bind, Host and Origin checks and the launch token; verify the refusals in the spec
- [x] 3.6 Fix the loopback allowance in `safeFetcher.ts` so it does not depend on `process.versions.electron`; verify a loopback read works under Node

## 4. Client

- [ ] 4.1 Build `window.avb` over the WebSocket when absent, with reconnect; verify the reconnect scenario
- [x] 4.2 Rewrite the three custom-scheme URLs to the HTTP routes when not in Electron; verify thumbnails, an app frame and a model fetch
- [x] 4.3 Upload dropped files as bytes where `getFilePath` was used; verify a drop in a browser lands in the project
- [x] 4.4 Split `platform` into the server's (paths) and the client's (shortcuts, layout); verify labels on a client whose OS differs from the server's
- [x] 4.5 Add key bindings for menu commands that work without a native menu; verify undo, redo, save and settings by key in a browser

## 5. Proof

- [x] 5.1 Add a suite that starts the server on a fixture, drives Chromium, opens the project, selects on the canvas and saves an edit to disk; verify it passes in the gate
- [x] 5.2 Record server PSS at start-screen idle and with the fixture open, and time to interactive; verify the figures are in the report and marked measured

## 6. Left over (2026-12-25)

Partly done above: 4.1 redials a lost socket to the same server without a reload, but after a server restart the page must start over, because the launch token is per launch (see design); 4.3 uploads work for the file tree, assets, hosted media and fonts, not for dropped folders, the chat composer or non-image files on the terminal.

- [ ] 6.1 Keep a page's session across a server restart (a session secret kept in the user data folder, rotated on sign-out) so the page reconnects without a reload; verify the restart scenario, then tick 4.1
- [x] 6.2 Finish uploads (dropped folders, composer, terminal) in `browser-parity` 2.3, then tick 4.3
- [x] 6.3 Wire the remaining Node natives into `nodeHost.ts`: imageOps (`decodeImage`), the paged folder listing, clipboard through the page; verified by browser suites (singleInstance is left to the shell's launcher, which owns `instance.json`)
- [x] 6.4 Show a visible "connection lost" notice with retry; verify by killing the server under an open page
- [x] 6.5 Load the 691 KB frame script by URL from the proxy instead of inline per document; verify the strict-CSP suite still passes and the document size drops
