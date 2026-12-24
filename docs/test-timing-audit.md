# Test timing audit (Nov 19)

`Check` on 20293df9 was red on four suites that pass on the maintainer's Mac. The audit found their
causes, fixed the hazards in the test files changed since v1.4.7 (and one product race, in
`FirstTagLane`), and added the guard below. The suite-by-suite tables were about the `.js` suites deleted
on 2026-12-24 and are left to this file's git history.

## The guard

`scripts/gate/testTimingScan.ts` runs as `test-timing` in the gate's static phase, beside
`adapter-surface`. Its unit test, `test/scripts/gate/testTimingScan.test.ts`, also runs in its shard
(every suite runs in exactly one) and in targeted runs. It counts two patterns in `test/**` and `studio/test/**`:

- **fixed-pause**: an awaited sleep with a duration (`await wait(900)`, `waitForTimeout(500)`, `settle(OBSERVE_MS)`) and promise sleeps (`setTimeout(resolve, 50)`). Not counted: a zero delay or `setImmediate` (a task boundary), and `waitFor` / `waitForSteady`.
- **absolute-ms**: an asserting line that compares a duration to a number literal (`largeMs < 16`, `performance.now() - started < 1200`). Not counted: bounds from `measureSpeedFactor()` or `lagMsBound()`, and counted operations.

`scripts/gate/testTimingAllowlist.json` lists every site that exists today: file, rule, count,
reason, the day it was added and its expiry (at most 190 days). The gate fails when a file has more
sites than its entry, when a file has no entry, or when an entry has expired. It also fails on a malformed entry.
Fewer sites than the entry are reported, so the entry can be lowered. Refresh on purpose with
`node dist/scripts/gate/testTimingScan.js --baseline` (it prints the current counts).

## Reproduce a loaded runner on macOS

`taskset` is Linux-only. On macOS, run the suite as a background-QoS process, which keeps it on the
efficiency cores, beside 20 CPU burners on the same QoS:

```sh
for i in $(seq 1 20); do taskpolicy -c background node -e 'while(1);' & done
env -u ELECTRON_RUN_AS_NODE taskpolicy -c background npm test -- <suite>
pkill -f "node -e while"
```

When a race does not reproduce this way, control the timing instead: hold the slow step and act on the
observed state.
