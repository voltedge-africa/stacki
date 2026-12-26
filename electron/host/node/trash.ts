// Moving files and folders to the person's own bin, where the system's file manager can put them back: Electron's
// `shell.trashItem` without Electron.
//
//   Linux    the freedesktop.org Trash specification 1.0, written here (trashFreedesktop.ts).
//   macOS    Finder, asked through `osascript`, so "Put Back" works.
//   Windows  the recycle bin, through PowerShell and Microsoft.VisualBasic.FileIO.
//
// Nothing is ever deleted for good. When an item cannot reach a bin the failure is returned and the item stays where
// it is; the two system commands that would delete instead of refusing (a drive without a recycle bin, a volume
// without a Trash) are kept away from those cases before they run.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assert } from '../../../shared/core/assert';
import { err, ok, type Result } from '../../../shared/core/result';
import { powerShellCommand, runCommand, type CommandRequest, type RunCommand } from './command';
import { moveToFreedesktopTrash } from './trashFreedesktop';
import { systemFailure, type TrashFailure, type TrashResult } from './trashResult';
import { hostWords } from '../hostWords';

export interface TrashHost {
  readonly platform: NodeJS.Platform;
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly homeDirectory: string;
  /** The person's numeric id, which names their bin on other volumes. Undefined on Windows. */
  readonly userId: number | undefined;
  readonly now: () => Date;
  readonly run: RunCommand;
}

export interface Trash {
  /** Moves the item at an absolute path to the bin; every expected failure is a value. A link is moved, never what it points at. */
  readonly move: (item: string) => Promise<TrashResult>;
  /** The same as `Electron.Shell['trashItem']`, for the callers written against it: a failure rejects, with `code` on the error. */
  readonly trashItem: (item: string) => Promise<void>;
}

const LIMITS = {
  /** Finder or PowerShell moving one item. A big folder on the same drive is a rename; the wait is for a sleeping disk. */
  commandMs: 120_000,
} as const satisfies Record<string, number>;

function thisComputer(): TrashHost {
  return {
    platform: process.platform,
    environment: process.env,
    homeDirectory: os.homedir(),
    userId: process.getuid?.(),
    now: () => new Date(),
    run: runCommand,
  };
}

/** The error `trashItem` rejects with: Electron's callers read `code` and show `message`. */
class TrashError extends Error {
  readonly code: string;

  constructor(item: string, failure: TrashFailure) {
    super(hostWords('error.server.trashFailed', { item, detail: failure.detail }));
    this.name = 'TrashError';
    this.code = failure.code ?? failure.kind;
  }
}

export function createTrash(host: TrashHost = thisComputer()): Trash {
  const move = async (item: string): Promise<TrashResult> => {
    assert(path.isAbsolute(item), 'Trash: an item is named by its absolute path');
    // Without a trailing slash, which would name what a link points at rather than the link.
    const target = path.resolve(item);
    const found = await stat(target);
    if (!found.ok) {
      return found;
    }
    if (host.platform === 'darwin') {
      return moveWithFinder(target, found.value, host);
    }
    return host.platform === 'win32' ? moveToRecycleBin(target, host) : moveToFreedesktopTrash(target, host);
  };
  return {
    move,
    trashItem: async (item) => {
      const moved = await move(item);
      if (!moved.ok) {
        throw new TrashError(item, moved.error);
      }
    },
  };
}

async function stat(item: string): Promise<Result<fs.Stats, TrashFailure>> {
  try {
    return ok(await fs.promises.lstat(item));
  } catch (error: unknown) {
    return err(systemFailure(error));
  }
}

// ───────────────────────────── macOS ─────────────────────────────

// The path is an argument, never part of the script's text.
const FINDER_SCRIPT = ['on run argv', 'tell application "Finder" to delete (POSIX file (item 1 of argv) as alias)', 'end run'];

// Foundation's own call, the one Electron makes. It never follows a link, and it fails on a volume without a Trash
// instead of deleting; but "Put Back" is only promised for what Finder moved.
const FOUNDATION_SCRIPT = [
  "ObjC.import('Foundation');",
  'function run(argv) {',
  '  const failure = Ref();',
  '  const moved = $.NSFileManager.defaultManager.trashItemAtURLResultingItemURLError($.NSURL.fileURLWithPath(argv[0]), null, failure);',
  '  if (!moved) { throw new Error(ObjC.unwrap(failure[0].localizedDescription)); }',
  '}',
].join('\n');

async function moveWithFinder(item: string, found: fs.Stats, host: TrashHost): Promise<TrashResult> {
  const foundation: CommandRequest = { command: '/usr/bin/osascript', args: ['-l', 'JavaScript', '-e', FOUNDATION_SCRIPT, item], timeoutMs: LIMITS.commandMs };
  const finder: CommandRequest = {
    command: '/usr/bin/osascript',
    args: [...FINDER_SCRIPT.flatMap((line) => ['-e', line]), item],
    timeoutMs: LIMITS.commandMs,
  };
  // Finder is asked only for what it is sure to bin: `as alias` can resolve a link to its target, and on a volume
  // without a Trash (a network share) Finder's `delete` is permanent.
  const home = await stat(host.homeDirectory);
  if (found.isSymbolicLink() || !home.ok || home.value.dev !== found.dev) {
    return runAndConfirm(item, foundation, host.run);
  }
  const moved = await runAndConfirm(item, finder, host.run);
  if (moved.ok) {
    return moved;
  }
  // Finder is not there to ask (a login over SSH), or the person has not allowed Webstudio to control it.
  return runAndConfirm(item, foundation, host.run);
}

// ───────────────────────────── Windows ─────────────────────────────

/** The exit code the script gives when the bin would not take the item, so it was not asked to. */
const NO_BIN_EXIT_CODE = 3;

/** What the script below says when it refuses, as words for the person: PowerShell's own console cannot carry every language. */
const REFUSALS = {
  'bin-off': 'error.server.trashBinOff',
  'drive-without-bin': 'error.server.trashDriveNoBin',
  'network-folder': 'error.server.trashNetworkFolder',
  'too-large': 'error.server.trashTooLarge',
} as const;

function refusalWords(printed: string): string {
  if (printed === '') {
    return hostWords('error.server.trashStillThere');
  }
  return isRefusal(printed) ? hostWords(REFUSALS[printed]) : printed;
}

function isRefusal(printed: string): printed is keyof typeof REFUSALS {
  return Object.hasOwn(REFUSALS, printed);
}

// SHFileOperation, which Microsoft.VisualBasic calls, deletes for good without a word where there is no recycle bin or
// the item is larger than it. So the script first asks what kind of drive this is and what its bin is set to take.
const RECYCLE_SCRIPT = [
  '$item = $env:WEBSTUDIO_TRASH_ITEM',
  `function Refuse($why) { [Console]::Error.WriteLine($why); exit ${NO_BIN_EXIT_CODE} }`,
  '$root = [IO.Path]::GetPathRoot($item)',
  "if ($root -notmatch '^[A-Za-z]:') { Refuse 'network-folder' }",
  "if ([IO.DriveInfo]::new($root).DriveType -ne [IO.DriveType]::Fixed) { Refuse 'drive-without-bin' }",
  "$volume = Get-CimInstance Win32_Volume -Filter ('DriveLetter=''' + $root.Substring(0, 2) + '''')",
  "$guid = if ($volume -and $volume.DeviceID -match '\\{[^}]+\\}') { $Matches[0] } else { '' }",
  "$settings = Get-ItemProperty -LiteralPath ('HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\BitBucket\\Volume\\' + $guid) -ErrorAction SilentlyContinue",
  "if ($settings.NukeOnDelete -eq 1) { Refuse 'bin-off' }",
  '$entry = Get-Item -LiteralPath $item -Force',
  '$isLink = [bool]($entry.Attributes -band [IO.FileAttributes]::ReparsePoint)',
  '$bytes = if ($isLink) { 0 } elseif ($entry.PSIsContainer) { (Get-ChildItem -LiteralPath $item -Recurse -Force -File | Measure-Object Length -Sum).Sum } else { $entry.Length }',
  "if ($settings.MaxCapacity -and $bytes -gt ([long]$settings.MaxCapacity * 1MB)) { Refuse 'too-large' }",
  'Add-Type -AssemblyName Microsoft.VisualBasic',
  "if ($entry.PSIsContainer) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($item, 'OnlyErrorDialogs', 'SendToRecycleBin', 'ThrowException') } else { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($item, 'OnlyErrorDialogs', 'SendToRecycleBin', 'ThrowException') }",
];

function moveToRecycleBin(item: string, host: TrashHost): Promise<TrashResult> {
  const program = powerShellCommand(RECYCLE_SCRIPT);
  return runAndConfirm(item, { ...program, environment: { WEBSTUDIO_TRASH_ITEM: item }, timeoutMs: LIMITS.commandMs }, host.run);
}

// ───────────────────────────── Both ─────────────────────────────

// The command's word is not taken for it, either way: the item has been moved once it is gone from where it was.
async function runAndConfirm(item: string, request: CommandRequest, run: RunCommand): Promise<TrashResult> {
  const ran = await run(request);
  const left = await stat(item);
  if (!left.ok && left.error.kind === 'missing') {
    return ok(undefined);
  }
  if (!ran.ok) {
    return err(
      ran.error.kind === 'timeout'
        ? { kind: 'refused', code: 'ETIMEDOUT', detail: hostWords('error.server.trashNoAnswer') }
        : { kind: 'refused', code: ran.error.code, detail: hostWords('error.server.trashNotStarted', { command: request.command }) },
    );
  }
  const detail = refusalWords(ran.value.stderr.trim());
  return err({ kind: ran.value.exitCode === NO_BIN_EXIT_CODE ? 'no-bin' : 'refused', code: undefined, detail });
}
