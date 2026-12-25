// `session-secret.json` in the user data folder: the secret every page's session is made from (localAccess.ts), kept
// from one launch to the next, so that a page left open while the server was started again is still known to it
// (openspec server-core, task 6.1). Without it a restart sent every open tab back for a new link.
//
//   { "format": 1, "sealed": "<base64>" }   the secret, sealed with the person's secret key (host/node/secretSeal.ts)
//   { "format": 1, "plain": "<base64>" }    the secret itself, where nothing can be sealed now (a locked keyring)
//
// Either way the file is the person's alone (mode 0600), as the key file is. Signing out makes a new secret: every
// cookie made from the old one stops working, in every browser.
//
// A secret that cannot be read (the file is damaged, or was sealed with a key that is gone) is replaced: the pages
// of earlier launches then need the launch link again, which is what they needed before this file existed. One that
// cannot be written is kept in memory for this launch, for the same reason.
//
// Synchronous: it is read once before the server listens and written when a person signs out, and a session that
// is answered must already be the one on the disk.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { record } from '../../shared/core/boundary';

const FILE_NAME = 'session-secret.json';
const OWNER_ONLY = 0o600;
export const SESSION_SECRET_BYTES = 32;

/** What seals the secret for the disk: the platform's sealer (host/platformHost.ts `SecretSealer`), as far as this needs it. */
export interface SessionSeal {
  readonly available: () => boolean;
  readonly encrypt: (text: string) => Buffer;
  readonly decrypt: (data: Buffer) => string;
}

export interface SessionSecret {
  /** The secret sessions are made from now. */
  readonly current: () => Buffer;
  /** Makes a new one and keeps it: what was made from the old one is worth nothing from here on. */
  readonly rotate: () => Buffer;
}

export interface SessionSecretOptions {
  readonly userData: string;
  readonly seal: SessionSeal;
  readonly random?: (bytes: number) => Buffer;
}

/** The kept secret, made and kept now when there is none that can be read. */
export function openSessionSecret(options: SessionSecretOptions): SessionSecret {
  const random = options.random ?? randomBytes;
  const file = path.join(options.userData, FILE_NAME);
  const keepNew = (): Buffer => {
    const made = random(SESSION_SECRET_BYTES);
    try {
      writeSecret(file, made, options.seal);
    } catch (error: unknown) {
      console.warn('[server] the session secret could not be kept, so open pages will need a new link after a restart:', messageOf(error));
    }
    return made;
  };
  let secret = readSecret(file, options.seal) ?? keepNew();
  return {
    current: () => secret,
    rotate: () => {
      secret = keepNew();
      return secret;
    },
  };
}

/** The secret in the file, or undefined when there is no file or it does not hold one this launch can open. */
function readSecret(file: string, seal: SessionSeal): Buffer | undefined {
  let contents: string;
  try {
    contents = fs.readFileSync(file, 'utf8');
    // A backup or a sync tool can bring the file back readable by others. Windows has no mode; its profile folder is private.
    fs.chmodSync(file, OWNER_ONLY);
  } catch {
    return undefined;
  }
  try {
    const fields = record(JSON.parse(contents));
    if (fields['format'] !== 1) {
      return undefined;
    }
    const sealed = fields['sealed'];
    const plain = fields['plain'];
    const encoded = typeof sealed === 'string' && seal.available() ? seal.decrypt(Buffer.from(sealed, 'base64')) : plain;
    const secret = typeof encoded === 'string' ? Buffer.from(encoded, 'base64') : undefined;
    return secret?.length === SESSION_SECRET_BYTES ? secret : undefined;
  } catch {
    // Not JSON, or sealed with a key that is gone.
    return undefined;
  }
}

/** Written whole or not at all, and the person's alone from its first byte. Throws when the folder will not take it. */
function writeSecret(file: string, secret: Buffer, seal: SessionSeal): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const encoded = secret.toString('base64');
  const body = seal.available() ? { sealed: seal.encrypt(encoded).toString('base64') } : { plain: encoded };
  const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    const handle = fs.openSync(temporary, 'wx', OWNER_ONLY);
    try {
      fs.writeFileSync(handle, `${JSON.stringify({ format: 1, ...body })}\n`);
      // On the disk before a cookie made from it is given out: a crash must not leave a session no restart knows.
      fs.fsyncSync(handle);
    } finally {
      fs.closeSync(handle);
    }
    fs.renameSync(temporary, file);
  } catch (error: unknown) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
