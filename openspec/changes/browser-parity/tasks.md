# Tasks

Starts after `server-core` is merged. One agent, own worktree.

- [ ] 1.1 Build the in-app menu bar from the application menu's command list, shown when no native menu exists; verify every old menu command has an entry (a suite compares the lists)
- [ ] 1.2 Bind keys for every command with a shortcut, noting those a browser reserves; verify undo, redo, save, settings and insert in Chromium
- [ ] 2.1 Build the in-app folder and file browser on the server's paged listing; verify opening a project and a folder with very many entries
- [ ] 2.2 Route every native picker call through the server so the shell's picker is used when attached; verify both paths
- [ ] 2.3 Replace every remaining `getFilePath` use with upload; verify drops in assets, files, fonts, chat and terminal in a browser
- [ ] 3.1 Apply the drag region and traffic-light padding only in the shell on the right OS; set zoom to 1 outside the shell; verify by screenshot in tab and shell
- [ ] 3.2 Add `caretRangeAt` with the Firefox fallback at the five sites; add gesture-event pinch zoom; audit clipboard writes after a round trip; verify in Firefox and WebKit
- [ ] 3.3 Answer the microphone permission in the shell and encode thumbnails in a format the engine supports; verify dictation starts in the shell
- [ ] 4.1 Draw canvas captures in the frame script for AI screenshots, recordings and `canvas.snapshot`; verify an app receives an image in a browser tab
- [ ] 5.1 Move lasting preferences to the server; verify the relaunch scenario
- [ ] 6.1 Manual pass on WebKitGTK of rich text and IME; verify and record the findings in the change
