# Design

## Decisions

- D1 Last, and only when `resource-budget` passes and the gate is green without the Electron host.
- D2 The rename uses `scripts/move`, in one commit with no other change, so history follows.
- D3 User data stays where Electron put it ("Webstudio" under the platform's config folder), so no migration of settings; sealed secrets are the stated exception.
- D4 Version goes to 2.0.0: the runtime and install format change.

## Risks

- Auto-update from 1.4.x Electron builds to the new format needs a bridge release or a manual download; recorded for the owner, not solved by code.
- macOS and Windows builds are unverified on the Linux workstation.
