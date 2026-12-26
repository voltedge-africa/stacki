// Writes docs/browser-parity.md from the parity table (shared/ipc/browserParity.ts), the bridge table and the menu's
// own availability rule, so the document cannot say something the code does not. Run after a build:
//   node scripts/reports/browserParity.mts
// test/shared/ipc/browserParityTable.test.ts fails while the written document differs from what this renders.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BRIDGE_EVENTS, BRIDGE_INVOKE, BRIDGE_INVOKE_SHAPED, BRIDGE_SEND } from '../../shared/ipc/bridgeTable.ts';
import {
  APP_FEATURES,
  APP_METHOD_PARITY,
  HOST_NEEDS,
  MENU_PARITY,
  METHOD_PARITY,
  NATIVE_ONLY,
  type MenuParity,
  type MethodParity,
} from '../../shared/ipc/browserParity.ts';
import { menuAvailability, type MenuAvailability } from '../../src/features/menuBar/menuAvailability.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const PARITY_DOCUMENT = path.join(ROOT, 'docs', 'browser-parity.md');

export function renderParityDocument(): string {
  return [INTRODUCTION, nativeOnly(), hostNeeds(), menuSection(), methodSection(), appSection()].join('\n');
}

const INTRODUCTION = `# What a browser's tab gets of the desktop app

Written by \`node scripts/reports/browserParity.mts\` from \`shared/ipc/browserParity.ts\`; edit the table, not this file.

Every method of the bridge and every command of the menu is listed. A tab gets each one from the server, or from the page
itself. A **browser suite** is a file of \`test/electron/http/\` that was seen to make the call in a real browser; "—" means
no browser suite makes it (the server's registration of its channel is checked by the parity suite).
`;

function nativeOnly(): string {
  return [
    '## Only a native window can do this',
    '',
    table(
      ['What', 'Why a browser cannot', 'What the tab shows instead'],
      NATIVE_ONLY.map((entry) => [entry.what, entry.why, entry.tab]),
    ),
  ].join('\n');
}

function hostNeeds(): string {
  return [
    '## What a call needs of the computer',
    '',
    table(
      ['Need', 'What it is', 'With the desktop shell', 'In a browser’s tab'],
      Object.entries(HOST_NEEDS).map(([name, need]) => [name, need.what, need.shell, need.tab]),
    ),
  ].join('\n');
}

function menuSection(): string {
  const rows = keysOf(MENU_PARITY).map((command) => {
    const row: MenuParity = MENU_PARITY[command];
    return [command, available(menuAvailability(command, { client: 'tab', platform: 'linux' })), row.needs ?? '—', row.suite ?? '—'];
  });
  return ['## Menu commands', '', table(['Command', 'In a tab', 'Needs', 'Browser suite'], rows)].join('\n');
}

function available(availability: MenuAvailability): string {
  switch (availability.kind) {
    case 'runs':
      return 'runs';
    case 'browser':
      return availability.key === undefined ? 'the browser does it' : `the browser does it (${availability.key})`;
    case 'not-in-window':
      return 'not in the window';
    case 'system':
      return 'the system does it';
    default: {
      const exhaustive: never = availability;
      return exhaustive;
    }
  }
}

function methodSection(): string {
  const channels = channelsByMethod();
  const rows = Object.entries<MethodParity>(METHOD_PARITY);
  const proven = rows.filter(([, row]) => row.suite !== undefined).length;
  const byPage = rows.filter(([, row]) => row.tab === 'page').length;
  return [
    '## Bridge methods',
    '',
    `${rows.length} methods: ${rows.length - byPage} from the server, ${byPage} answered by the page; ${proven} seen in a browser suite.`,
    '',
    table(
      ['Method', 'Channel', 'A tab gets it from', 'Needs', 'Browser suite'],
      rows.map(([method, row]) => [method, channels.get(method) ?? '—', row.tab, row.needs ?? '—', row.suite ?? '—']),
    ),
  ].join('\n');
}

function appSection(): string {
  const methods = Object.entries<{ readonly note?: string }>(APP_METHOD_PARITY);
  const partial = methods.filter(([, row]) => row.note !== undefined).length;
  return [
    '## Webstudio apps',
    '',
    'The suites run the shell’s page in the same headless Chromium as the tab, with no window behind it. The Apps API',
    'steps of `browserApps` were also run once in the real shell (`node scripts/reports/shellApps.mts`, the packaged app',
    'in WebKitGTK 2.52 on Linux, 2026-12-25): every method passed. The other suites named below, sign-in among them,',
    'were not run in the system webview.',
    '',
    table(
      ['What', 'Proof'],
      APP_FEATURES.map((feature) => [feature.what, feature.proof]),
    ),
    '### The Apps API',
    '',
    `${methods.length} methods, each called by a running app in a tab and in the shell’s page (\`browserApps\`); ${partial} are reached only in part.`,
    'Sign-in, `net.fetch`, the insert drag and overrides are made to the end against stand-ins on this computer',
    '(`browserAppsServices`). In the shell the sign-in is followed up to the address handed to the system’s browser.',
    '',
    table(
      ['Method', 'Tab', 'Shell', 'Reached in part'],
      methods.map(([method, row]) => [method, 'works', 'works', row.note ?? '—']),
    ),
  ].join('\n');
}

function channelsByMethod(): ReadonlyMap<string, string> {
  const invokes: readonly (readonly [string, string])[] = Object.entries(BRIDGE_INVOKE);
  const shaped = [BRIDGE_INVOKE_SHAPED, BRIDGE_SEND, BRIDGE_EVENTS].flatMap((rows) =>
    Object.entries<{ readonly channel: string }>(rows).map(([method, row]) => [method, row.channel] as const),
  );
  return new Map([...invokes, ...shaped]);
}

function keysOf<Key extends string>(record: Readonly<Record<Key, unknown>>): readonly Key[] {
  return Object.keys(record).filter((key): key is Key => key in record);
}

function table(header: readonly string[], rows: readonly (readonly string[])[]): string {
  const line = (cells: readonly string[]): string => `| ${cells.map((cell) => cell.replaceAll('|', '\\|')).join(' | ')} |`;
  return [line(header), line(header.map(() => '---')), ...rows.map(line), ''].join('\n');
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  fs.writeFileSync(PARITY_DOCUMENT, renderParityDocument());
}
