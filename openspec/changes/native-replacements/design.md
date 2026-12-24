# Design

## Decisions

- D1 The bin is implemented to the freedesktop Trash specification on Linux, Finder through
  `osascript` on macOS and the recycle bin through PowerShell on Windows; a failure is a value
  and never a permanent delete.
- D2 Secrets are sealed with AES-256-GCM under one master key kept in the OS keyring by its own
  CLI (`secret-tool`, `security`, DPAPI); a 0600 key file is the stated fallback and the
  interface is told.
- D3 Values sealed by Electron's safeStorage cannot be opened without Electron: the app asks the
  person to connect again, and old-format values are detectable.
- D4 Hidden windows become a Chromium already on the machine, driven headless over the DevTools
  protocol with no new dependency; with none found the caller gets a value and shows a plain card.
- D5 `sharp` loads on first use, never at start: idle memory.
- D6 No zenity or kdialog: without a shell the picker is the in-app browser, paged by cursor so
  a folder of a million entries works (rule 11).

## Risks

- macOS and Windows code paths cannot be run on the Linux workstation.

## Found while building (2026-12-24)

- `secret-tool` is often not installed on Ubuntu-family systems although the keyring is: the
  Linux package must depend on `libsecret-tools`, or a small D-Bus client replaces the CLI.
- Electron-sealed secrets could be opened without Electron (Chromium's format is public and its
  key sits in the same keyring). Connect-again stays the plan; reading old values is an option
  if the owner wants no reconnecting.
- `app.getPath('documents')` (where new projects are created) has no replacement yet: `server-core` wiring must add it.
- `electron/host` needs an entry in `ELECTRON_AREAS` (scripts/policy/lintConfig.mts) to import from `electron/lib`.
- Wiring decisions taken by the orchestrator: deploy links and the Claude key keep today's rule
  (`keyFile: 'refused'`) until the keyring dependency is settled; macOS uses Finder for the bin
  so "Put Back" works, accepting the one-time permission prompt.
- macOS and Windows paths are written and not run.
