// `secret-key.json` in the user data folder: where the secret key is, and on a computer without a keyring, the key.
//
//   { "format": 1, "place": "keyring", "id": "<16 hex>" }                      the key is in the system's keyring
//   { "format": 1, "place": "account", "id": "<16 hex>", "blob": "<base64>" }  the key, encrypted by Windows for this account
//   { "format": 1, "place": "file",    "id": "<16 hex>", "key": "<base64>" }   the key itself, protected by the file's mode
//
// `id` is the start of the key's SHA-256. It is written for a keyring too, so that a keyring that is locked, or not
// there in this session, is told from one that never held a key: a second key made then would leave everything sealed
// with the first unreadable.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { record, text } from '../../../shared/core/boundary';
import { parseKey } from './secretKeeper';

const FILE_NAME = 'secret-key.json';
const OWNER_ONLY = 0o600;

export type KeyRecord =
  | { readonly place: 'keyring'; readonly id: string }
  | { readonly place: 'account'; readonly id: string; readonly blob: string }
  | { readonly place: 'file'; readonly id: string; readonly key: Buffer };

export type KeyRecordRead =
  | { readonly kind: 'none' }
  /** The file is there and is not a key record any more. */
  | { readonly kind: 'damaged' }
  | { readonly kind: 'read'; readonly record: KeyRecord };

/** Rejects when the file is there and the system will not let it be read: that may pass, so it is no reason to make a new key. */
export async function readKeyRecord(userData: string): Promise<KeyRecordRead> {
  const file = path.join(userData, FILE_NAME);
  let contents: string;
  try {
    contents = await fs.promises.readFile(file, 'utf8');
  } catch (error: unknown) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return { kind: 'none' };
    }
    throw error;
  }
  try {
    const found = parseKeyRecord(JSON.parse(contents));
    if (found.place === 'file') {
      // A backup or a sync tool can bring it back readable by others. Windows has no mode; its profile folder is private.
      await fs.promises.chmod(file, OWNER_ONLY);
    }
    return { kind: 'read', record: found };
  } catch {
    return { kind: 'damaged' };
  }
}

function parseKeyRecord(input: unknown): KeyRecord {
  const source = record(input);
  const id = text(source['id']);
  if (source['format'] !== 1 || !/^[0-9a-f]{16}$/.test(id)) {
    throw new Error('Not a key record');
  }
  switch (source['place']) {
    case 'keyring':
      return { place: 'keyring', id };
    case 'account':
      return { place: 'account', id, blob: text(source['blob']) };
    case 'file': {
      const key = parseKey(text(source['key']));
      if (key === undefined) {
        throw new Error('Not a key');
      }
      return { place: 'file', id, key };
    }
    default:
      throw new Error('Not a place a key is kept');
  }
}

/** Puts the record aside, under a name a person can find, so that the next start makes a new key. */
export async function setKeyRecordAside(userData: string): Promise<void> {
  const file = path.join(userData, FILE_NAME);
  await fs.promises.rename(file, path.join(userData, `secret-key.${randomBytes(6).toString('hex')}.old.json`));
}

/** Written whole or not at all, readable by the person alone from its first byte. */
export async function writeKeyRecord(userData: string, kept: KeyRecord): Promise<void> {
  await fs.promises.mkdir(userData, { recursive: true });
  const file = path.join(userData, FILE_NAME);
  const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  const body = kept.place === 'file' ? { ...kept, key: kept.key.toString('base64') } : kept;
  try {
    const handle = await fs.promises.open(temporary, 'wx', OWNER_ONLY);
    try {
      await handle.writeFile(`${JSON.stringify({ format: 1, ...body })}\n`);
      // The key cannot be made again, so it is on the disk before anything is sealed with it.
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.promises.rename(temporary, file);
  } catch (error: unknown) {
    await fs.promises.rm(temporary, { force: true });
    throw error;
  }
}
