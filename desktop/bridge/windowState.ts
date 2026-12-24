// Where the window was, so the next launch opens it there: its windowed rectangle and whether it was maximized.
//
// The rectangle kept is the windowed one. A maximized window's own bounds are the whole screen, and storing those would
// make "un-maximize" return to a window as large as the screen.
//
// A saved rectangle was true for the screens connected when it was written. `fitBounds` puts it back on a screen when
// a monitor has been unplugged since, or the arrangement changed, so the title bar is never out of reach.

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { OperatingSystem } from './operatingSystem.ts';
import { isRecord, parseJson } from './shellResult.ts';

export interface Rectangle {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface WindowState {
  /** Absent until the window has been somewhere: the window manager then chooses the place. */
  readonly bounds: Rectangle | undefined;
  readonly maximized: boolean;
}

export const WINDOW_SIZE = {
  widthPxMin: 1024,
  heightPxMin: 640,
  /** What a window that opened maximized for the first time returns to. */
  widthPxFirst: 1440,
  heightPxFirst: 900,
} as const;

/** How much of the window must be on a screen for the person to be able to grab it. */
const VISIBLE_WIDTH_PX_MIN = 160;
const VISIBLE_HEIGHT_PX_MIN = 48;
const WINDOW_STATE_FILE = 'shell-window.json';

/**
 * Whether the window starts hidden, to be shown when the page has drawn, so that nobody sees a white flash.
 *
 * Never on Linux. GNOME tells a window when each of its frames has been drawn, and GTK waits for that; Neutralino hides
 * the window so soon after making it that the answer never comes, and the window then stays invisible for good, while
 * every question about it is answered as if it were there. On Linux the window is on the screen at once with a
 * transparent inside instead, which the page's own dark background fills: there is no flash either.
 */
export function startsHidden(system: OperatingSystem): boolean {
  return system !== 'linux';
}

/** The app is a canvas with panels down both sides, so it opens filled: every pixel it leaves is one the page misses. */
export const FIRST_WINDOW_STATE: WindowState = { bounds: undefined, maximized: true };

export function parseRectangle(input: unknown): Rectangle | undefined {
  if (!isRecord(input)) {
    return undefined;
  }
  const { x, y, width, height } = input;
  if (!isPixelCount(x) || !isPixelCount(y) || !isPixelCount(width) || !isPixelCount(height)) {
    return undefined;
  }
  return width > 0 && height > 0 ? { x, y, width, height } : undefined;
}

function isPixelCount(value: unknown): value is number {
  return Number.isSafeInteger(value);
}

export function parseWindowState(input: unknown): WindowState | undefined {
  if (!isRecord(input) || typeof input['maximized'] !== 'boolean') {
    return undefined;
  }
  return { bounds: parseRectangle(input['bounds']), maximized: input['maximized'] };
}

/** The saved state; a missing or damaged file means "open as the first time". */
export function readWindowState(stateFolder: string): WindowState {
  try {
    return parseWindowState(parseJson(fs.readFileSync(path.join(stateFolder, WINDOW_STATE_FILE), 'utf8'))) ?? FIRST_WINDOW_STATE;
  } catch {
    return FIRST_WINDOW_STATE;
  }
}

/** Writes through a second file and a rename, so a crash mid-write leaves the last state and not half of one. */
export function writeWindowState(stateFolder: string, state: WindowState): void {
  const file = path.join(stateFolder, WINDOW_STATE_FILE);
  try {
    fs.writeFileSync(`${file}.new`, JSON.stringify(state));
    fs.renameSync(`${file}.new`, file);
  } catch {
    // A disk that refuses costs the person a window in its old place, which is no reason to stop anything.
  }
}

/**
 * `bounds` as they should be now, given the screens there are, the first of them the main one. A window that can still
 * be reached stays where it is, moved wholly onto its screen and made no larger than it. One that cannot is centered on
 * the main screen. With no screens known there is no answer, and the window manager chooses the place.
 */
export function fitBounds(bounds: Rectangle, screens: readonly Rectangle[]): Rectangle | undefined {
  const main = screens[0];
  if (main === undefined) {
    return undefined;
  }
  const holder = screenHolding(bounds, screens);
  const screen = holder ?? main;
  const width = Math.max(WINDOW_SIZE.widthPxMin, Math.min(bounds.width, screen.width));
  const height = Math.max(WINDOW_SIZE.heightPxMin, Math.min(bounds.height, screen.height));
  if (holder === undefined) {
    return { x: centered(screen.x, screen.width, width), y: centered(screen.y, screen.height, height), width, height };
  }
  return { x: inside(bounds.x, screen.x, screen.width - width), y: inside(bounds.y, screen.y, screen.height - height), width, height };
}

/** The screen that shows most of `bounds`, among those that show enough of it to grab. */
function screenHolding(bounds: Rectangle, screens: readonly Rectangle[]): Rectangle | undefined {
  let best: Rectangle | undefined = undefined;
  let bestAreaPx = 0;
  for (const screen of screens) {
    const width = Math.min(bounds.x + bounds.width, screen.x + screen.width) - Math.max(bounds.x, screen.x);
    const height = Math.min(bounds.y + bounds.height, screen.y + screen.height) - Math.max(bounds.y, screen.y);
    if (width >= VISIBLE_WIDTH_PX_MIN && height >= VISIBLE_HEIGHT_PX_MIN && width * height > bestAreaPx) {
      best = screen;
      bestAreaPx = width * height;
    }
  }
  return best;
}

function centered(start: number, available: number, size: number): number {
  return start + Math.max(0, Math.floor((available - size) / 2));
}

/** A window larger than its screen starts at the screen's edge, where its title bar can be reached. */
function inside(value: number, start: number, slack: number): number {
  return Math.min(Math.max(value, start), start + Math.max(0, slack));
}
