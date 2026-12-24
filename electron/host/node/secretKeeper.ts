// Where the one secret key per person is kept (secretSeal.ts says what it seals): the operating system's own keyring,
// reached through the command each system has for it.
//
//   Linux    `secret-tool` (libsecret): GNOME Keyring, KWallet, KeePassXC. Not installed everywhere, see below.
//   macOS    `security`: an item in the login keychain.
//   Windows  DPAPI through PowerShell: it stores nothing itself, so the key encrypted for this Windows account goes
//            into the key file (secretKeyFile.ts) as a blob only that account opens.
//
// The key is never an argument of a command, where every program on the computer could read it: it goes in through
// standard input and comes out through standard output.
import { err, ok, type Result } from '../../../shared/core/result';
import { powerShellCommand, type CommandEnd, type RunCommand } from './command';

export type KeyringRead =
  | { readonly kind: 'found'; readonly key: Buffer }
  /** The keyring answered, and holds no key of Stacki's. */
  | { readonly kind: 'absent' }
  /** There is no keyring here, or it would not answer: locked, dismissed, or out of reach of this session. */
  | { readonly kind: 'unavailable'; readonly detail: string };

export interface Keyring {
  readonly read: () => Promise<KeyringRead>;
  /** Keeps the key. The caller reads it back: some of these commands exit 0 whatever happened. */
  readonly write: (key: Buffer) => Promise<Result<undefined, string>>;
}

export const KEY_BYTES = 32;

const LIMITS = {
  /** A locked keyring asks the person for its password in a window of its own, which this waits for. */
  promptMs: 120_000,
  /** PowerShell takes about half a second to start; a busy or scanned computer, many times that. */
  powerShellMs: 30_000,
} as const satisfies Record<string, number>;

/** How the key is found again. Not user-facing on Linux and Windows; macOS shows the service in Keychain Access. */
const SERVICE = 'Stacki';
const ACCOUNT = 'secret-key';

/** The keyring a system has; Windows has a cipher instead of a store (`windowsProtection`). */
export function systemKeyring(platform: Exclude<NodeJS.Platform, 'win32'>, run: RunCommand): Keyring {
  return platform === 'darwin' ? keychain(run) : secretService(run);
}

/** The key a command printed, or undefined when what it printed is not one. */
export function parseKey(printed: string): Buffer | undefined {
  const text = printed.trim();
  if (!/^[A-Za-z0-9+/]{43}=$/.test(text)) {
    return undefined;
  }
  const key = Buffer.from(text, 'base64');
  return key.length === KEY_BYTES ? key : undefined;
}

function foundKey(end: CommandEnd): KeyringRead {
  const key = parseKey(end.stdout);
  return key === undefined ? { kind: 'unavailable', detail: 'The keyring gave something that is not a key.' } : { kind: 'found', key };
}

const wentWrong = (end: CommandEnd): string => end.stderr.trim() || `exit code ${end.exitCode ?? 'none'}`;

// ───────────────────────────── Linux ─────────────────────────────

function secretService(run: RunCommand): Keyring {
  const attributes = ['application', SERVICE, 'purpose', ACCOUNT];
  return {
    read: async () => {
      const ran = await run({ command: 'secret-tool', args: ['lookup', ...attributes], timeoutMs: LIMITS.promptMs });
      if (!ran.ok) {
        return { kind: 'unavailable', detail: ran.error.kind === 'timeout' ? 'The keyring did not answer.' : 'secret-tool is not installed.' };
      }
      if (ran.value.exitCode === 0) {
        return foundKey(ran.value);
      }
      // It exits 1 for "nothing found" and for a failure alike, and only a failure says something. A keyring the person
      // did not unlock reads as nothing found too; the key file remembers that there should have been a key.
      return ran.value.stderr.trim() === '' ? { kind: 'absent' } : { kind: 'unavailable', detail: wentWrong(ran.value) };
    },
    write: async (key) => {
      const ran = await run({
        command: 'secret-tool',
        args: ['store', '--label', SERVICE, ...attributes],
        input: key.toString('base64'),
        timeoutMs: LIMITS.promptMs,
      });
      if (!ran.ok) {
        return err(ran.error.kind);
      }
      return ran.value.exitCode === 0 ? ok(undefined) : err(wentWrong(ran.value));
    },
  };
}

// ───────────────────────────── macOS ─────────────────────────────

/** `errSecItemNotFound` as `security` exits with it. */
const NOT_FOUND_EXIT_CODE = 44;

function keychain(run: RunCommand): Keyring {
  return {
    read: async () => {
      const args = ['find-generic-password', '-s', SERVICE, '-a', ACCOUNT, '-w'];
      const ran = await run({ command: '/usr/bin/security', args, timeoutMs: LIMITS.promptMs });
      if (!ran.ok) {
        return { kind: 'unavailable', detail: ran.error.kind };
      }
      if (ran.value.exitCode === 0) {
        return foundKey(ran.value);
      }
      return ran.value.exitCode === NOT_FOUND_EXIT_CODE ? { kind: 'absent' } : { kind: 'unavailable', detail: wentWrong(ran.value) };
    },
    write: async (key) => {
      // `-i` reads commands from standard input, which keeps the key out of the argument list. It exits 0 even when a
      // command in it failed. Base64 has no character its parser treats specially.
      const command = `add-generic-password -U -s ${SERVICE} -a ${ACCOUNT} -w ${key.toString('base64')}\n`;
      const ran = await run({ command: '/usr/bin/security', args: ['-i'], input: command, timeoutMs: LIMITS.promptMs });
      if (!ran.ok) {
        return err(ran.error.kind);
      }
      return ran.value.exitCode === 0 ? ok(undefined) : err(wentWrong(ran.value));
    },
  };
}

// ───────────────────────────── Windows ─────────────────────────────

/** Encrypts and decrypts for this Windows account alone; base64 in, base64 out. */
export interface AccountProtection {
  readonly protect: (key: Buffer) => Promise<Result<string, string>>;
  readonly unprotect: (blob: string) => Promise<Result<Buffer, string>>;
}

export function windowsProtection(run: RunCommand): AccountProtection {
  const convert = async (method: 'Protect' | 'Unprotect', input: string): Promise<Result<string, string>> => {
    const script = [
      'Add-Type -AssemblyName System.Security',
      '$bytes = [Convert]::FromBase64String([Console]::In.ReadLine())',
      `[Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${method}($bytes, $null, 'CurrentUser')))`,
    ];
    const ran = await run({ ...powerShellCommand(script), input: `${input}\n`, timeoutMs: LIMITS.powerShellMs });
    if (!ran.ok) {
      return err(ran.error.kind);
    }
    return ran.value.exitCode === 0 ? ok(ran.value.stdout.trim()) : err(wentWrong(ran.value));
  };
  return {
    protect: (key) => convert('Protect', key.toString('base64')),
    unprotect: async (blob) => {
      const opened = await convert('Unprotect', blob);
      if (!opened.ok) {
        return opened;
      }
      const key = parseKey(opened.value);
      return key === undefined ? err('Windows gave something that is not a key.') : ok(key);
    },
  };
}
