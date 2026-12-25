// The owner's five limits, and whether a run kept them (docs/plans/thin-client.md, "The limits this must meet").
//
// No exceptions, and no rounding in the app's favour: a figure passes only when it is under its limit. A figure
// that was not measured does not pass: a report that skipped a limit has not shown it kept.

export interface ResourceLimits {
  /** Summed proportional memory at idle, on the start screen and with a project open. */
  readonly idleMegabytes: number;
  /** The peak of summed proportional memory over the full-load session. */
  readonly fullLoadMegabytes: number;
  /** Process start to the window shown and the page's first frame. */
  readonly launchSeconds: number;
  /** Process start to an input answered. */
  readonly interactiveSeconds: number;
  /** The request to open a project to the canvas answering a selection. */
  readonly openProjectSeconds: number;
}

export const OWNER_LIMITS: ResourceLimits = {
  idleMegabytes: 300,
  fullLoadMegabytes: 1024,
  launchSeconds: 5,
  interactiveSeconds: 10,
  openProjectSeconds: 10,
};

/** What one run measured. `undefined` is "not measured", with the reason in the run's notes. */
export interface Measurements {
  readonly idleStartScreenMegabytes: number | undefined;
  readonly idleProjectMegabytes: number | undefined;
  readonly fullLoadPeakMegabytes: number | undefined;
  readonly launchSeconds: number | undefined;
  readonly interactiveSeconds: number | undefined;
  readonly openProjectSeconds: number | undefined;
}

export interface LimitVerdict {
  readonly name: string;
  readonly unit: 'MB' | 's';
  readonly measured: number | undefined;
  readonly limit: number;
  readonly outcome: 'pass' | 'missed' | 'not-measured';
}

const KILOBYTES_PER_MEGABYTE = 1024;

export function megabytesOf(kilobytes: number): number {
  return kilobytes / KILOBYTES_PER_MEGABYTE;
}

/** One verdict per limit; idle is two, since it must hold on the start screen and with a project open. */
export function judge(measured: Measurements, limits: ResourceLimits): readonly LimitVerdict[] {
  const verdict = (name: string, unit: LimitVerdict['unit'], value: number | undefined, limit: number): LimitVerdict => ({
    name,
    unit,
    measured: value,
    limit,
    outcome: value === undefined ? 'not-measured' : value < limit ? 'pass' : 'missed',
  });
  return [
    verdict('Idle, start screen', 'MB', measured.idleStartScreenMegabytes, limits.idleMegabytes),
    verdict('Idle, project open', 'MB', measured.idleProjectMegabytes, limits.idleMegabytes),
    verdict('Full load (peak)', 'MB', measured.fullLoadPeakMegabytes, limits.fullLoadMegabytes),
    verdict('Launch', 's', measured.launchSeconds, limits.launchSeconds),
    verdict('Interactive', 's', measured.interactiveSeconds, limits.interactiveSeconds),
    verdict('Open a project', 's', measured.openProjectSeconds, limits.openProjectSeconds),
  ];
}

/** Whether every limit was measured and kept. */
export function allKept(verdicts: readonly LimitVerdict[]): boolean {
  return verdicts.every((verdict) => verdict.outcome === 'pass');
}

/** The verdicts as the table the report prints. */
export function formatVerdicts(verdicts: readonly LimitVerdict[]): string {
  const figure = (value: number, unit: LimitVerdict['unit']): string => (unit === 'MB' ? `${value.toFixed(1)} MB` : `${value.toFixed(2)} s`);
  const rows = verdicts.map((verdict) => [
    verdict.name,
    verdict.measured === undefined ? 'not measured' : figure(verdict.measured, verdict.unit),
    `under ${verdict.unit === 'MB' ? `${String(verdict.limit)} MB` : `${String(verdict.limit)} s`}`,
    verdict.outcome === 'pass' ? 'pass' : verdict.outcome === 'missed' ? 'MISSED' : 'NOT MEASURED',
  ]);
  const header = ['Limit', 'Measured', 'Must be', 'Result'];
  const widths = header.map((title, column) => Math.max(title.length, ...rows.map((row) => (row[column] ?? '').length)));
  const line = (cells: readonly string[]): string =>
    cells
      .map((cell, column) => cell.padEnd(widths[column] ?? 0))
      .join('  ')
      .trimEnd();
  return [line(header), line(widths.map((width) => '-'.repeat(width))), ...rows.map(line)].join('\n');
}
