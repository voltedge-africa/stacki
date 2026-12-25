// The one-time import of what the Electron app (1.4.x) sealed, for the server that uses the same data folder: each
// value is opened by the system's rule (host/node/electronSecrets.ts) and sealed again with the server's own seal.
// Before a file is first rewritten it is copied beside itself (`<name>.electron`), so the older app's values are never
// lost. A value that cannot be opened stays as it is and is tried again at the next start; the person is told of it
// once (`secrets-import.json` remembers what they were told).
import fs from 'node:fs';
import path from 'node:path';
import { record, text } from '../../shared/core/boundary';
import { electronSecretOpener, type ElectronSecretHost, type OpenElectronSecret } from '../host/node/electronSecrets';
import { sealedFormat } from '../host/node/secretSeal';
import type { SecretSealer } from '../host/platformHost';

const TOLD_FILE = 'secrets-import.json';
const COPY_SUFFIX = '.electron';

/** Which setting a value is, as far as its file says: what the person is asked to enter again. */
export type ImportedSecret =
  | { readonly kind: 'cms' | 'media'; readonly name: string }
  | { readonly kind: 'deploy' | 'claude' }
  | { readonly kind: 'settings' | 'signIn'; readonly name: string };

export interface SecretImport {
  /** The values that could not be opened and that the person has not been told of yet. */
  readonly untold: readonly ImportedSecret[];
  /** Remembers that they have been. */
  readonly told: () => void;
}

/** One sealed string inside a parsed file, and how to put another in its place. */
interface SealedField {
  readonly secret: ImportedSecret;
  readonly id: string;
  readonly value: string;
  readonly replace: (sealed: string) => void;
}

export async function importElectronSecrets(options: {
  readonly userData: string;
  readonly secrets: SecretSealer;
  readonly host: ElectronSecretHost;
}): Promise<SecretImport> {
  const { userData, secrets } = options;
  let opener: Promise<OpenElectronSecret> | undefined;
  const unopened: { readonly id: string; readonly secret: ImportedSecret }[] = [];
  for (const file of sealedFiles(userData)) {
    const found = readFields(file);
    const sealed = found?.fields.filter((field) => sealedFormat(field.value) === 'electron') ?? [];
    if (found === undefined || sealed.length === 0) {
      continue;
    }
    // The keys are asked for only when there is something to open: a new install never touches the keyring.
    opener ??= electronSecretOpener(userData, options.host);
    const open = await opener;
    let changed = false;
    for (const field of sealed) {
      const plain = secrets.available() ? open(Buffer.from(field.value, 'base64')) : undefined;
      if (plain === undefined) {
        unopened.push({ id: `${path.relative(userData, file)}:${field.id}`, secret: field.secret });
        continue;
      }
      field.replace(secrets.encrypt(plain).toString('base64'));
      changed = true;
    }
    if (changed) {
      keepCopy(file);
      writeFile(file, JSON.stringify(found.document));
    }
  }
  const before = readTold(userData);
  const untold = unopened.filter((entry) => !before.has(entry.id));
  return {
    untold: untold.map((entry) => entry.secret),
    told: () => writeFile(path.join(userData, TOLD_FILE), JSON.stringify({ format: 1, told: [...before, ...untold.map((entry) => entry.id)] })),
  };
}

function sealedFiles(userData: string): readonly string[] {
  const vault = path.join(userData, 'app-secrets');
  let vaults: readonly string[] = [];
  try {
    vaults = fs.readdirSync(vault).filter((name) => name.endsWith('.json'));
  } catch {
    // No app has kept a secret.
  }
  const stores = ['cms-connections.json', 'media-connections.json', 'deploy-links.json', 'claude-billing.json'];
  return [...stores.map((name) => path.join(userData, name)), ...vaults.map((name) => path.join(vault, name))];
}

/** A store's file and the sealed strings in it; undefined when there is none, or it is not what the store writes. */
function readFields(file: string): { readonly document: unknown; readonly fields: readonly SealedField[] } | undefined {
  try {
    const document = record(JSON.parse(fs.readFileSync(file, 'utf8')));
    if (document['version'] !== 1) {
      return undefined;
    }
    return { document, fields: fieldsOf(path.basename(file), document) };
  } catch {
    // The store itself says what a damaged file means; the import leaves it alone.
    return undefined;
  }
}

function fieldsOf(name: string, document: Record<string, unknown>): readonly SealedField[] {
  const field = (holder: Record<string, unknown>, key: string, id: string, secret: ImportedSecret): SealedField => ({
    id,
    secret,
    value: text(holder[key]),
    // `record` answers the parsed object itself, so this changes the document that is written back.
    replace: (sealed) => void Reflect.set(holder, key, sealed),
  });
  if (name === 'cms-connections.json' || name === 'media-connections.json') {
    const kind = name === 'cms-connections.json' ? 'cms' : 'media';
    return Object.entries(record(document['projects'])).flatMap(([project, entries]) =>
      (Array.isArray(entries) ? entries : []).map((entry: unknown, index) =>
        field(record(entry), 'secret', `${project}:${String(index)}`, { kind, name: path.basename(project) }),
      ),
    );
  }
  if (name === 'deploy-links.json') {
    const links = record(document['links']);
    return Object.keys(links).map((key) => field(links, key, key, { kind: 'deploy' }));
  }
  if (name === 'claude-billing.json') {
    return [field(document, 'sealed', 'key', { kind: 'claude' })];
  }
  const kind = name.endsWith('.auth.json') ? 'signIn' : 'settings';
  return Object.entries(record(document['apps'])).flatMap(([app, values]) => {
    const holder = record(values);
    return Object.keys(holder).map((key) => field(holder, key, `${app}:${key}`, { kind, name: app }));
  });
}

/** The file as Electron left it, kept once: a later rewrite must not replace it with the server's values. */
function keepCopy(file: string): void {
  if (!fs.existsSync(`${file}${COPY_SUFFIX}`)) {
    fs.copyFileSync(file, `${file}${COPY_SUFFIX}`, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(`${file}${COPY_SUFFIX}`, 0o600);
  }
}

function writeFile(file: string, source: string): void {
  const temporary = `${file}.${String(process.pid)}.tmp`;
  fs.writeFileSync(temporary, source, { mode: 0o600 });
  fs.renameSync(temporary, file);
}

function readTold(userData: string): ReadonlySet<string> {
  try {
    const told = record(JSON.parse(fs.readFileSync(path.join(userData, TOLD_FILE), 'utf8')))['told'];
    return new Set(Array.isArray(told) ? told.filter((id): id is string => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}
