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
