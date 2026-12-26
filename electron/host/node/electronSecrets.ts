// Opening what Electron's `safeStorage` sealed, for the one-time import into the server's own seal
// (electron/app/secretImport.ts). `safeStorage` is Chromium's OSCrypt, and each system has its own rule:
//
//   Linux    AES-128-CBC. `v10` values use the fixed password `peanuts` (no keyring); `v11` values a password the
//            keyring keeps for the application.
//   macOS    AES-128-CBC with 1003 rounds; the password is the keychain item "<app> Safe Storage".
//   Windows  AES-256-GCM; the key is in `Local State`, wrapped by DPAPI for this account.
//
// Only reads: nothing Electron kept is written or removed, here or in the keyring.
import { createDecipheriv, pbkdf2Sync } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { RunCommand } from './command';
import { windowsProtection } from './secretKeeper';

/** The names Electron may have kept its key under: the product's, the package's, and Chromium's own. */
const APPLICATIONS = ['Webstudio', 'webstudio', 'chromium'] as const;
/** A locked keyring asks for its password; a person who does not answer is not kept from the program for long. */
const PROMPT_MS = 30_000;
const ITERATIONS = { linux: 1, darwin: 1003 } as const;
const IV = Buffer.alloc(16, ' ');
const GCM = { prefixBytes: 3, nonceBytes: 12, tagBytes: 16 } as const;

export interface ElectronSecretHost {
  readonly platform: NodeJS.Platform;
  readonly run: RunCommand;
}

/** Opens one sealed value; undefined when no key this computer gives opens it. */
export type OpenElectronSecret = (sealed: Buffer) => string | undefined;

export function deriveElectronKey(password: string, platform: 'linux' | 'darwin'): Buffer {
  return pbkdf2Sync(password, 'saltysalt', ITERATIONS[platform], 16, 'sha1');
}

/** Asks for the keys once; a keyring that is locked or missing leaves only what needs none. */
export async function electronSecretOpener(userData: string, host: ElectronSecretHost): Promise<OpenElectronSecret> {
  if (host.platform === 'win32') {
    const key = await windowsStateKey(userData, host.run);
    return (sealed) => (key !== undefined && prefixOf(sealed) === 'v10' ? openGcm(key, sealed) : undefined);
  }
  const platform = host.platform === 'darwin' ? 'darwin' : 'linux';
  const kept = await (platform === 'darwin' ? keychainPasswords(host.run) : secretServicePasswords(host.run));
  const keys =
    platform === 'darwin'
      ? { v10: kept.map((password) => deriveElectronKey(password, platform)), v11: [] }
      : // Chromium once sealed with an empty password when the keyring gave none, and still tries it.
        { v10: [deriveElectronKey('peanuts', platform)], v11: [...kept, ''].map((password) => deriveElectronKey(password, platform)) };
  return (sealed) => {
    const prefix = prefixOf(sealed);
    const candidates = prefix === 'v10' ? keys.v10 : prefix === 'v11' ? keys.v11 : [];
    for (const key of candidates) {
      const opened = openCbc(key, sealed.subarray(GCM.prefixBytes));
      if (opened !== undefined) {
        return opened;
      }
    }
    return undefined;
  };
}

const prefixOf = (sealed: Buffer): string => sealed.subarray(0, GCM.prefixBytes).toString('latin1');

async function secretServicePasswords(run: RunCommand): Promise<readonly string[]> {
  const found: string[] = [];
  for (const application of APPLICATIONS) {
    const ran = await run({ command: 'secret-tool', args: ['lookup', 'application', application], timeoutMs: PROMPT_MS });
    if (!ran.ok) {
      // No `secret-tool`, or a keyring that did not answer: asking again under another name ends the same way.
      break;
    }
    if (ran.value.exitCode === 0 && ran.value.stdout !== '') {
      found.push(ran.value.stdout);
    }
  }
  return found;
}

async function keychainPasswords(run: RunCommand): Promise<readonly string[]> {
  const found: string[] = [];
  for (const application of APPLICATIONS) {
    const args = ['find-generic-password', '-s', `${application} Safe Storage`, '-w'];
    const ran = await run({ command: '/usr/bin/security', args, timeoutMs: PROMPT_MS });
    if (!ran.ok) {
      break;
    }
    if (ran.value.exitCode === 0) {
      found.push(ran.value.stdout.replace(/\n$/, ''));
    }
  }
  return found;
}

async function windowsStateKey(userData: string, run: RunCommand): Promise<Buffer | undefined> {
  let wrapped: Buffer;
  try {
    const state: unknown = JSON.parse(fs.readFileSync(path.join(userData, 'Local State'), 'utf8'));
    const crypt: unknown = typeof state === 'object' && state !== null ? Reflect.get(state, 'os_crypt') : undefined;
    const encoded: unknown = typeof crypt === 'object' && crypt !== null ? Reflect.get(crypt, 'encrypted_key') : undefined;
    if (typeof encoded !== 'string') {
      return undefined;
    }
    wrapped = Buffer.from(encoded, 'base64');
  } catch {
    return undefined;
  }
  if (wrapped.subarray(0, 5).toString('latin1') !== 'DPAPI') {
    return undefined;
  }
  const opened = await windowsProtection(run).unprotect(wrapped.subarray(5).toString('base64'));
  return opened.ok ? opened.value : undefined;
}

// A wrong key passes the padding check about once in 256 values, so what comes out must also be text.
const text = (bytes: Buffer): string => new TextDecoder('utf-8', { fatal: true }).decode(bytes);

function openCbc(key: Buffer, sealed: Buffer): string | undefined {
  try {
    const decipher = createDecipheriv('aes-128-cbc', key, IV);
    return text(Buffer.concat([decipher.update(sealed), decipher.final()]));
  } catch {
    return undefined;
  }
}

function openGcm(key: Buffer, sealed: Buffer): string | undefined {
  try {
    const nonce = sealed.subarray(GCM.prefixBytes, GCM.prefixBytes + GCM.nonceBytes);
    const decipher = createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: GCM.tagBytes });
    decipher.setAuthTag(sealed.subarray(-GCM.tagBytes));
    return text(Buffer.concat([decipher.update(sealed.subarray(GCM.prefixBytes + GCM.nonceBytes, -GCM.tagBytes)), decipher.final()]));
  } catch {
    return undefined;
  }
}
