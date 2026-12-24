// The screens that are connected, the main one first, in the coordinates windows are placed with. Neutralino can say how
// large the screens are but not where they are, so the system is asked. It is asked while the server starts, which takes
// longer. No answer is an answer: the window manager then chooses the place.

import { spawn } from 'node:child_process';
import { OPERATING_SYSTEM } from '../bridge/operatingSystem.ts';
import { parseRectangle, type Rectangle } from '../bridge/windowState.ts';
import { parseJson } from '../bridge/shellResult.ts';

const SCREENS_MS_MAX = 3_000;

// macOS counts from the bottom of the main screen, and Neutralino from the top, as X11 and Windows do.
const MACOS_SCRIPT = `ObjC.import('AppKit');
const screens = ObjC.unwrap($.NSScreen.screens).map((screen) => screen.frame);
const top = screens[0].size.height;
JSON.stringify(screens.map(({ origin, size }) => ({ x: origin.x, y: top - origin.y - size.height, width: size.width, height: size.height })))`;

const WINDOWS_SCRIPT = `Add-Type -AssemblyName System.Windows.Forms
ConvertTo-Json -Compress @([Windows.Forms.Screen]::AllScreens | Sort-Object -Property Primary -Descending | ForEach-Object {
  @{ x = $_.WorkingArea.X; y = $_.WorkingArea.Y; width = $_.WorkingArea.Width; height = $_.WorkingArea.Height } })`;

export async function readScreens(): Promise<readonly Rectangle[]> {
  switch (OPERATING_SYSTEM) {
    case 'macos':
      return parseScreenList(await outputOf('osascript', ['-l', 'JavaScript', '-e', MACOS_SCRIPT]));
    case 'windows':
      return parseScreenList(await outputOf('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_SCRIPT]));
    case 'linux':
      return parseXrandrMonitors(await outputOf('xrandr', ['--listmonitors']));
  }
}

export function parseScreenList(text: string): readonly Rectangle[] {
  const input = parseJson(text);
  return Array.isArray(input) ? input.map(parseRectangle).filter((screen) => screen !== undefined) : [];
}

/** Reads lines such as ` 0: +*DP-4 1920/521x1080/293+0+0  DP-4`, where the star marks the main screen. */
export function parseXrandrMonitors(text: string): readonly Rectangle[] {
  const screens: Rectangle[] = [];
  for (const match of text.matchAll(/^\s*\d+:\s+\+?(\*?)\S+\s+(\d+)\/\d+x(\d+)\/\d+([+-]\d+)([+-]\d+)/gm)) {
    const [, star, width, height, x, y] = match;
    const screen = parseRectangle({ x: Number(x), y: Number(y), width: Number(width), height: Number(height) });
    if (screen !== undefined && star === '*') {
      screens.unshift(screen);
    } else if (screen !== undefined) {
      screens.push(screen);
    }
  }
  return screens;
}

function outputOf(program: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn(program, args, { stdio: ['ignore', 'pipe', 'ignore'], timeout: SCREENS_MS_MAX, windowsHide: true });
    let output = '';
    child.stdout.setEncoding('utf8').on('data', (text: string) => {
      output += text;
    });
    child.once('error', () => resolve(''));
    child.once('close', () => resolve(output));
  });
}
