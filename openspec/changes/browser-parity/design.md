# Design

## Decisions

- D1 The menu lives in the page for every client: the Linux system webview has no application
  menu, and one implementation beats three.
- D2 The folder browser is the fallback, the native picker the upgrade: the interface asks the
  server, which uses the shell when attached.
- D3 Screenshots are drawn by the frame script inside the preview (it already runs there), since
  a page cannot read a cross-origin frame and no client has `capturePage`.
- D4 Zoom is 1 outside the shell and reported by the shell inside it; `outerWidth / innerWidth`
  is wrong in a tab.
- D5 Preferences that matter move to the server so a changed port or a second client keeps them.

## Risks

- Rich-text and IME behaviour differs between engines and needs a manual pass on WebKitGTK.
- Browsers reserve some shortcuts (close tab, new window); those commands keep a menu entry.

## What a tab still cannot do (2026-12-25)

- Window commands belong to the browser; Close Project is Ctrl+Alt+W (no key on a Mac) because the browser owns Ctrl+Shift+W; Ctrl+S does nothing.
- A dropped folder's location is unknown to a page: the server looks in the usual places, then asks.
- A capture cannot draw frames from other sites inside the page.
- After a server restart a tab needs the new link (server-core 6.1), and calls in flight when a connection drops are not repeated.
- Safari and WebKit show a small Copy dialog when the clipboard cannot be written outside a click.
- App controls need Firefox 146, Safari 17.4 or Chromium 118 and later (`@scope`).

## Faults found and fixed while building

Dictation wrote nothing in any tab; Firefox dropped messages the editor sent to the canvas; WebKit
saved stray `<span>`s into pages; a previewed site could take over the whole tab; a click made
before the canvas read its markers was lost; on-demand files failed for good when the machine's
network changed (now retried twice).
