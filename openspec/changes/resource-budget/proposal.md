# Proposal

## Why

The owner set five limits with no exceptions. Nothing measures them today, so nothing would stop
a later change from breaking them.

## What Changes

- `scripts/reports/resourceReport.mts`: starts the packaged app, measures the five limits, and fails when one is missed.
- Server start that loads nothing heavy until a project is open (TypeScript, PostCSS, sharp, Effect paths).
- Whatever further cuts the report shows are needed to pass.

## Capabilities

### New Capabilities

- `resource-limits`: the limits and how they are measured.

### Modified Capabilities

None.

## Impact

Server entry and import structure, a new report script and gate entry, docs/plans/thin-client.md (measured results).
