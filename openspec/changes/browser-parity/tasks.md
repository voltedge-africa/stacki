# Tasks

Starts after `server-core` is merged. One agent, own worktree.

- [x] 1.1 Build the in-app menu bar from the application menu's command list, shown when no native menu exists; verify every old menu command has an entry (a suite compares the lists)
- [x] 1.2 Bind keys for every command with a shortcut, noting those a browser reserves; verify undo, redo, save, settings and insert in Chromium
- [x] 2.1 Build the in-app folder and file browser on the server's paged listing; verify opening a project and a folder with very many entries
- [x] 2.2 Route every native picker call through the server so the shell's picker is used when attached; verify both paths
- [x] 2.3 Replace every remaining `getFilePath` use with upload; verify drops in assets, files, fonts, chat and terminal in a browser
- [x] 3.1 Apply the drag region and traffic-light padding only in the shell on the right OS; set zoom to 1 outside the shell; verify by screenshot in tab and shell
- [x] 3.2 Add `caretRangeAt` with the Firefox fallback at the five sites; add gesture-event pinch zoom; audit clipboard writes after a round trip; verify in Firefox and WebKit
- [x] 3.3 Answer the microphone permission in the shell and encode thumbnails in a format the engine supports; verify dictation starts in the shell
- [x] 4.1 Draw canvas captures in the frame script for AI screenshots, recordings and `canvas.snapshot`; verify an app receives an image in a browser tab
- [x] 5.1 Move lasting preferences to the server; verify the relaunch scenario
- [x] 6.1 Manual pass on WebKitGTK of rich text and IME; verify and record the findings in the change

## 7. Left over (2026-12-25)

Not tried: font drops in a browser (2.3), pinch zoom on a real device (3.2, unit test only), a CJK input method on WebKitGTK (6.1).

- [x] 7.1 Recognise speech on the server: in WebKitGTK the model takes about 43 s to load and 13 to 23 s per phrase (3.7 s to load in Chromium), so dictation in the shell gives up before it is ready; verify a spoken sentence becomes text in the shell within a few seconds (this also completes desktop-shell 5.2)
- [ ] 7.2 While the editor swaps in a reloaded canvas the old page stays visible with pointer events off, so a click reaches neither page (`src/features/preview/PreviewFrame.tsx`): hold the press for the new page or show the new page as soon as it can hold one; verify with a browser suite that clicks during the swap
- [ ] 7.3 Try font drops in a browser, pinch on a touchpad in the shell, and a CJK input method on WebKitGTK; verify and record
- [x] 7.4 Translate the few server error messages that are English only; verify the catalog parity suite
- [x] 7.5 Copy a person's existing Electron-era preferences to the server's `preferences.json` on first run instead of on next change; verify with a profile from 1.4.x
- [x] 7.6 A session the server recognises listens by loudness, because the page's Silero detector in WebKitGTK took 54 s for a sentence and grew the page to 5.5 GB: run the detector in the recogniser's process instead; verify the recorded sentence with quiet before and after it
- [x] 7.7 An undo pressed while a save is in flight leaves the canvas, and sometimes the variant field, showing the edited state although the file is right (between `useStepEdits` in `src/app/state/appHistory.ts`, `electron/preload/frameMove.ts` and `electron/previewClient/morphClient.ts`); verify with a suite that fails today
- [x] 7.8 In the canvas text editor, typing over a selection that crosses an inline `<span>` or a bound value wipes those words on screen (the save is refused and the file stays intact); verify with a browser suite
