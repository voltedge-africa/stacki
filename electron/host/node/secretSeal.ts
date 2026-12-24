// Sealing the secrets Stacki keeps on this computer (CMS and media keys, deploy links, the Claude key, app settings):
// Electron's `safeStorage` without Electron.
//
// One random 256-bit key per person, made at the first run, seals every value with AES-256-GCM. The key is kept by
// the operating system where it has a keyring (secretKeeper.ts), else in a file only the person can read
// (secretKeyFile.ts). `protection` says which, so the interface can tell the person that their secrets are protected
// by file permissions alone.
//
// A sealed value: "stk1", the key's id (8 bytes), a nonce (12), the tag (16), the ciphertext. The first two are
// authenticated too. The id tells a value sealed with another key from a damaged one.
//
// Values Electron sealed. `safeStorage` has a key of its own (another keychain item, another cipher), and this module
// does not read it. `sealedFormat` recognises such a value. On the first run without Electron, the stores find values
// they cannot open and answer as they do for a locked keychain, as if nothing were saved; the app should say which
// connections need the person to connect again, and must not delete the old values before they have.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { assert } from '../../../shared/core/assert';
import { runCommand, type RunCommand } from './command';
import { readKeyRecord, setKeyRecordAside, writeKeyRecord, type KeyRecord } from './secretKeyFile';
import { KEY_BYTES, systemKeyring, windowsProtection, type Keyring } from './secretKeeper';

export type SecretProtection =
  /** The system's keyring, or on Windows the account's own encryption, holds the key. */
  | { readonly kind: 'keyring' }
  /** The key is in a file only this person's account may read; `detail` says why there is no keyring. */
  | { readonly kind: 'file-permissions'; readonly detail: string }
  /** Nothing can be sealed or opened now: the keyring that holds the key is locked or gone, or no key could be kept. */
  | { readonly kind: 'unavailable'; readonly detail: string };

/** What the stores take (`CmsCrypt`, `DeployLinkCrypt`, `ClaudeBillingCrypt`). */
export interface SecretCrypt {
  readonly available: () => boolean;
  readonly encrypt: (text: string) => Buffer;
  readonly decrypt: (data: Buffer) => string;
}

/** What app settings take (`SecretSeal` in electron/project/appSettingsStore.ts). */
export interface TextSeal {
  readonly refusal: () => string | undefined;
  readonly seal: (value: string) => string;
  readonly open: (sealed: string) => string;
}

export interface SecretSealer {
  readonly protection: SecretProtection;
  /**
   * `keyFile: 'refused'` is for the stores that today refuse Linux's `basic_text` (deploy links, the Claude key): they
   * answer "unavailable" when the key is protected by file permissions alone.
   */
  readonly crypt: (policy: { readonly keyFile: 'accepted' | 'refused' }) => SecretCrypt;
  readonly textSeal: TextSeal;
}

export interface SecretHost {
  readonly platform: NodeJS.Platform;
  readonly run: RunCommand;
}

/**
 * Finds or makes the key. Asynchronous because a keyring is: a locked one waits for the person's password, so start
 * this at launch without holding the window for it, and await it before the first store is used. Never rejects.
 */
export async function openSecretSealer(userData: string, host: SecretHost = { platform: process.platform, run: runCommand }): Promise<SecretSealer> {
  try {
    return sealer(await (host.platform === 'win32' ? windowsKey(userData, host.run) : keyringKey(userData, systemKeyring(host.platform, host.run))));
  } catch (error: unknown) {
    // The user data folder cannot be read or written: no key can be kept, so nothing may be sealed.
    return sealer({ kind: 'unavailable', detail: error instanceof Error ? error.message : String(error) });
  }
}

/**
 * Gives up the present key, for a person whose keyring is gone for good (a deleted keyring, a reset Windows password):
 * until then nothing can be saved, because a second key would leave what the first one sealed unreadable. Ask first.
 * The next `openSecretSealer` makes a new key, and everything sealed before it has to be entered again.
 */
export function startOverWithNewKey(userData: string): Promise<void> {
  return setKeyRecordAside(userData);
}

// ───────────────────────────── Finding the key ─────────────────────────────

type HeldKey =
  | { readonly kind: 'held'; readonly key: Buffer; readonly protection: Exclude<SecretProtection, { readonly kind: 'unavailable' }> }
  | Extract<SecretProtection, { readonly kind: 'unavailable' }>;

const held = (key: Buffer, protection: Exclude<SecretProtection, { readonly kind: 'unavailable' }>): HeldKey => ({ kind: 'held', key, protection });
const unavailable = (detail: string): HeldKey => ({ kind: 'unavailable', detail });
const keyId = (key: Buffer): string => createHash('sha256').update(key).digest('hex').slice(0, 16);

/** What the key file says. One that is no longer a record says nothing more, so it is put aside and the search goes on. */
async function recordedKey(userData: string): Promise<KeyRecord | undefined> {
  const found = await readKeyRecord(userData);
  if (found.kind === 'damaged') {
    await setKeyRecordAside(userData);
  }
  return found.kind === 'read' ? found.record : undefined;
}

async function keyringKey(userData: string, keyring: Keyring): Promise<HeldKey> {
  const recorded = await recordedKey(userData);
  const read = await keyring.read();
  switch (read.kind) {
    case 'found': {
      const id = keyId(read.key);
      // A key file from before the keyring worked seals what is on this disk, so it stays the key.
      if (recorded?.place === 'file' && recorded.id !== id) {
        return held(recorded.key, { kind: 'file-permissions', detail: 'The keyring holds another key.' });
      }
      if (recorded?.place !== 'keyring' || recorded.id !== id) {
        await writeKeyRecord(userData, { place: 'keyring', id });
      }
      return held(read.key, { kind: 'keyring' });
    }
    case 'absent': {
      if (recorded?.place === 'keyring') {
        return unavailable('The keyring is locked, or no longer holds the secret key.');
      }
      return keepNewKey(userData, keyring, recorded);
    }
    case 'unavailable': {
      if (recorded?.place === 'keyring') {
        return unavailable(read.detail);
      }
      return keyInFile(userData, recorded, read.detail);
    }
    default: {
      const exhaustive: never = read;
      return exhaustive;
    }
  }
}

/** A keyring that holds nothing yet gets the key: the one in the key file when there is one, else a new one. */
async function keepNewKey(userData: string, keyring: Keyring, recorded: KeyRecord | undefined): Promise<HeldKey> {
  const key = recorded?.place === 'file' ? recorded.key : randomBytes(KEY_BYTES);
  const written = await keyring.write(key);
  const back = written.ok ? await keyring.read() : undefined;
  if (back?.kind === 'found' && back.key.equals(key)) {
    // Only now may a key file go: the record that replaces it holds the id alone.
    await writeKeyRecord(userData, { place: 'keyring', id: keyId(key) });
    return held(key, { kind: 'keyring' });
  }
  const detail = written.ok ? 'The keyring did not keep the secret key.' : written.error;
  return keyInFile(userData, recorded?.place === 'file' ? recorded : { place: 'file', id: keyId(key), key }, detail);
}

async function keyInFile(userData: string, recorded: KeyRecord | undefined, detail: string): Promise<HeldKey> {
  const key = recorded?.place === 'file' ? recorded.key : randomBytes(KEY_BYTES);
  await writeKeyRecord(userData, { place: 'file', id: keyId(key), key });
  return held(key, { kind: 'file-permissions', detail });
}

async function windowsKey(userData: string, run: RunCommand): Promise<HeldKey> {
  const account = windowsProtection(run);
  const recorded = await recordedKey(userData);
  if (recorded?.place === 'account') {
    const opened = await account.unprotect(recorded.blob);
    return opened.ok ? held(opened.value, { kind: 'keyring' }) : unavailable(opened.error);
  }
  const key = recorded?.place === 'file' ? recorded.key : randomBytes(KEY_BYTES);
  const blob = await account.protect(key);
  const back = blob.ok ? await account.unprotect(blob.value) : blob;
  if (blob.ok && back.ok && back.value.equals(key)) {
    await writeKeyRecord(userData, { place: 'account', id: keyId(key), blob: blob.value });
    return held(key, { kind: 'keyring' });
  }
  return keyInFile(userData, { place: 'file', id: keyId(key), key }, back.ok ? 'Windows did not give the key back.' : back.error);
}

// ───────────────────────────── Sealing ─────────────────────────────

const MAGIC = Buffer.from('stk1', 'latin1');
const ID_BYTES = 8;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = MAGIC.length + ID_BYTES;
const OVERHEAD_BYTES = HEADER_BYTES + NONCE_BYTES + TAG_BYTES;

function sealer(found: HeldKey): SecretSealer {
  const protection = found.kind === 'held' ? found.protection : found;
  const key = (): Buffer => {
    assert(found.kind === 'held', 'secretSeal: a store asks `available` before it seals or opens');
    return found.key;
  };
  const encrypt = (text: string): Buffer => sealBytes(key(), text);
  const decrypt = (data: Buffer): string => openBytes(key(), data);
  return {
    protection,
    crypt: (policy) => ({
      available: () => protection.kind === 'keyring' || (protection.kind === 'file-permissions' && policy.keyFile === 'accepted'),
      encrypt,
      decrypt,
    }),
    textSeal: {
      refusal: () => (protection.kind === 'unavailable' ? 'This computer cannot encrypt secrets, so Stacki will not keep them.' : undefined),
      seal: (value) => encrypt(value).toString('base64'),
      open: (sealed) => decrypt(Buffer.from(sealed, 'base64')),
    },
  };
}

function sealBytes(key: Buffer, text: string): Buffer {
  const header = Buffer.concat([MAGIC, Buffer.from(keyId(key), 'hex')]);
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES }).setAAD(header);
  const sealed = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return Buffer.concat([header, nonce, cipher.getAuthTag(), sealed]);
}

// A value that does not open throws, as `safeStorage.decryptString` does: every store catches it.
function openBytes(key: Buffer, data: Buffer): string {
  if (sealedFormat(data) !== 'stacki') {
    throw new Error('This value was not sealed by this version of Stacki.');
  }
  const header = data.subarray(0, HEADER_BYTES);
  if (header.subarray(MAGIC.length).toString('hex') !== keyId(key)) {
    throw new Error('This value was sealed with another key.');
  }
  const nonce = data.subarray(HEADER_BYTES, HEADER_BYTES + NONCE_BYTES);
  const tag = data.subarray(HEADER_BYTES + NONCE_BYTES, OVERHEAD_BYTES);
  const decipher = createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES }).setAAD(header).setAuthTag(tag);
  return Buffer.concat([decipher.update(data.subarray(OVERHEAD_BYTES)), decipher.final()]).toString('utf8');
}

/** The start of a value Windows' DPAPI encrypted: its version, then the start of its provider's id. */
const DPAPI_START = Buffer.from('01000000d08c9ddf', 'hex');

/**
 * Who sealed a value, given its bytes or the base64 the stores keep. `electron` is one from before the app left
 * Electron, which only the person can replace, by connecting again.
 */
export function sealedFormat(sealed: Buffer | string): 'stacki' | 'electron' | 'unknown' {
  const data = typeof sealed === 'string' ? Buffer.from(sealed, 'base64') : sealed;
  if (data.length >= OVERHEAD_BYTES && data.subarray(0, MAGIC.length).equals(MAGIC)) {
    return 'stacki';
  }
  // Chromium's OSCrypt marks its values `v10`, `v11`, and later numbers for later key providers.
  if (/^v\d\d/.test(data.subarray(0, 3).toString('latin1')) || data.subarray(0, DPAPI_START.length).equals(DPAPI_START)) {
    return 'electron';
  }
  return 'unknown';
}
