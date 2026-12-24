# Tasks

Owner of the branch: agent A (thread "Thin client A"). Electron must keep working and the gate
must stay green after every numbered group.

## 1. Contract

- [ ] 1.1 Add the runtime bridge table and build the preload bridge from it; verify a compile-time check fails when a `PreloadBridge` method is missing
- [ ] 1.2 Add the typed event registry for all 35 push events and type main's `send` against it; verify a suite sends each event through its parser
- [ ] 1.3 Add the wire codec; verify round-trip suites for `undefined` in arrays and objects, bytes, errors and a very large payload

## 2. Core

- [ ] 2.1 Define `PlatformHost` and move all service wiring and handler registration out of `main.ts` into a function that takes it; verify no file under the services imports Electron's values
- [ ] 2.2 Build the Electron `PlatformHost`; verify the full gate passes and the Electron app starts and opens a project

## 3. Server

- [ ] 3.1 Add the server entry and Node `PlatformHost` with stand-ins listed in the report; verify it starts headless and answers a call
- [ ] 3.2 Serve the interface with the boot seed inlined, and the WebSocket; verify a suite calls a channel and receives an event
- [ ] 3.3 Add `/asset`, `/app/<id>` (signed link, CSP sandbox) and `/model` routes; verify each against the old scheme's behaviour
- [ ] 3.4 Add the preview proxy on its own port with header stripping, upgrade forwarding and frame-script injection; verify with a site that forbids framing and one with a strict CSP
- [ ] 3.5 Add loopback bind, Host and Origin checks and the launch token; verify the refusals in the spec
- [ ] 3.6 Fix the loopback allowance in `safeFetcher.ts` so it does not depend on `process.versions.electron`; verify a loopback read works under Node

## 4. Client

- [ ] 4.1 Build `window.avb` over the WebSocket when absent, with reconnect; verify the reconnect scenario
- [ ] 4.2 Rewrite the three custom-scheme URLs to the HTTP routes when not in Electron; verify thumbnails, an app frame and a model fetch
- [ ] 4.3 Upload dropped files as bytes where `getFilePath` was used; verify a drop in a browser lands in the project
- [ ] 4.4 Split `platform` into the server's (paths) and the client's (shortcuts, layout); verify labels on a client whose OS differs from the server's
- [ ] 4.5 Add key bindings for menu commands that work without a native menu; verify undo, redo, save and settings by key in a browser

## 5. Proof

- [ ] 5.1 Add a suite that starts the server on a fixture, drives Chromium, opens the project, selects on the canvas and saves an edit to disk; verify it passes in the gate
- [ ] 5.2 Record server PSS at start-screen idle and with the fixture open, and time to interactive; verify the figures are in the report and marked measured
