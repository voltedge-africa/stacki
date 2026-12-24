# Proposal

## Why

A blank WebKitGTK page costs 73 MB; today's start screen raises it to 148 MB because it evaluates
the whole project editor, and at full load the palette parks 64 live preview frames. The client
must fit the 300 MB and 1 GB limits.

## What Changes

- A real idle scheduler for engines without `requestIdleCallback`.
- A start screen that loads only itself; the project shell loads when a project is opened.
- Heavy parts of the project shell load on first use; the panel prefetch narrows to the last-used panel.
- Translation catalogs load by need.
- Full-load bounds that cap nothing of the person's: few parked frames, cheap hidden terminals,
  caches dropped for closed projects, dictation released after use.
- `scripts/reports/clientWeight.mts` with a start-screen budget.

## Capabilities

### New Capabilities

- `client-footprint`: how much the interface loads and keeps.

### Modified Capabilities

None.

## Impact

src/app (startup, shell, panels), src/ui/central, src/lib/i18n, src/features/{welcome,palette,terminal,ai/voice}, a new report script.
