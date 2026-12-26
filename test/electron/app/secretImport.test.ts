// Goal: what the Electron app (1.4.x) sealed in a person's data folder is read by the server after its first start, and
// what cannot be opened is said once.
// Method: a data folder laid out as 1.4.x left it, its values sealed here by Chromium's own rules (AES-128-CBC with
// the `peanuts` password, and with a password only a fake keyring holds); the server is started on it and its stores
// are asked. The keyring, keychain and DPAPI commands are stand-ins: no suite touches the person's own.
import assert from 'node:assert/strict';
import { createCipheriv, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'vite-plus/test';
import { CmsConnectionStore } from '#dist/electron/content/cmsConnectionStore.js';
import { importElectronSecrets } from '#dist/electron/app/secretImport.js';
import type { RunCommand } from '#dist/electron/host/node/command.js';
import { deriveElectronKey, electronSecretOpener } from '#dist/electron/host/node/electronSecrets.js';
import { openSecretSealer, sealedFormat } from '#dist/electron/host/node/secretSeal.js';
import { startServe } from '#dist/electron/serve.js';
import { readAppSettings, secretVaultFile } from '#dist/electron/project/appSettingsStore.js';
import { parseAppManifest } from '#dist/shared/properties/apps.js';
import { makeSite } from '../../helpers/editorInBrowser.ts';
import { longTemporaryFolder } from '../../helpers/longTemporaryFolder.ts';
import { launchWebstudio } from '../../helpers/webstudio.ts';

function sealCbc(prefix: 'v10' | 'v11', password: string, text: string, platform: 'linux' | 'darwin' = 'linux'): Buffer {
  const cipher = createCipheriv('aes-128-cbc', deriveElectronKey(password, platform), Buffer.alloc(16, ' '));
  return Buffer.concat([Buffer.from(prefix), cipher.update(text, 'utf8'), cipher.final()]);
}

const noKeyring: RunCommand = async () => ({ ok: false, error: { kind: 'not-started', code: 'ENOENT' } });
const printed = (stdout: string): Awaited<ReturnType<RunCommand>> => ({ ok: true, value: { exitCode: 0, stdout, stderr: '' } });
/** `secret-tool` holding one password for the application Webstudio. */
const fakeKeyring =
  (password: string): RunCommand =>
  async ({ command, args }) =>
    command === 'secret-tool' && args.at(-1) === 'Webstudio' ? printed(password) : { ok: true, value: { exitCode: 1, stdout: '', stderr: '' } };

const CMS_ID = '5b0f5a52-3c4e-4f7a-9a5c-0f4a1a2b3c4d';
const MANIFEST = parseAppManifest({
  manifestVersion: 1,
  id: 'mailer',
  name: 'Mailer',
  version: '1.0.0',
  entry: 'index.html',
  settings: [{ id: 'password', label: 'Password', kind: 'secret' }],
});

/** A 1.4.x data folder: one CMS key, one app password and one sign-in token, each sealed by `seal`. */
function profile(userData: string, project: string, seal: (text: string) => Buffer) {
  const sealed = (text: string): string => seal(text).toString('base64');
  const write = (file: string, content: unknown): void => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(content));
  };
  const cms = path.join(userData, 'cms-connections.json');
  const connection = { id: CMS_ID, kind: 'sanity', projectId: 'abc123', dataset: 'production', label: 'Content' };
  write(cms, { version: 1, projects: { [project]: [{ connection, secret: sealed('cms-key') }] } });
  const vault = secretVaultFile({ directory: () => path.join(userData, 'app-secrets') }, project);
  write(vault, { version: 1, apps: { mailer: { password: sealed('app-password') } } });
  const tokens = vault.replace(/\.json$/, '.auth.json');
  write(tokens, { version: 1, apps: { mailer: { mail: sealed('{"accessToken":"sign-in-token"}') } } });
  return { cms, vault, tokens };
}

async function serverSeal(userData: string) {
  const sealer = await openSecretSealer(userData, { platform: 'linux', run: noKeyring });
  const crypt = sealer.crypt({ keyFile: 'accepted' });
  return { crypt, secrets: { available: crypt.available, strong: () => false, encrypt: crypt.encrypt, decrypt: crypt.decrypt } };
}

function tokenOf(file: string, open: (sealed: Buffer) => string): string {
  const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
  const sealed = /"mail":"([^"]+)"/.exec(JSON.stringify(parsed))?.[1] ?? '';
  return open(Buffer.from(sealed, 'base64'));
}

test.runIf(process.platform === 'linux')('the server started on a 1.4.x profile reads its CMS key, app password and sign-in token', async (context) => {
  const root = longTemporaryFolder('webstudio-secrets-');
  const site = fs.realpathSync(makeSite(root));
  const userData = path.join(root, 'data');
  const files = profile(userData, site, (text) => sealCbc('v10', 'peanuts', text));
  const before = fs.readFileSync(files.cms, 'utf8');

  // The server itself, with its own platform: the seal asked below is the one its stores are given.
  const served = await startServe({
    folder: site,
    port: 0,
    previewFirstPort: 0,
    userData,
    secretKey: 'file',
    reach: 'none',
    quit: () => undefined,
  });
  context.onTestFinished(() => served.close());

  const crypt = served.platform.secrets;
  assert.equal(new CmsConnectionStore(crypt, () => userData).secret(site, CMS_ID), 'cms-key');
  const vault = {
    directory: () => path.join(userData, 'app-secrets'),
    seal: {
      refusal: () => undefined,
      seal: (value: string) => crypt.encrypt(value).toString('base64'),
      open: (value: string) => crypt.decrypt(Buffer.from(value, 'base64')),
    },
  };
  assert.deepEqual(readAppSettings(site, vault, MANIFEST), { password: 'app-password' });
  assert.equal(tokenOf(files.tokens, crypt.decrypt), '{"accessToken":"sign-in-token"}');
  assert.equal(fs.readFileSync(`${files.cms}.electron`, 'utf8'), before, 'what Electron kept is still there');
});

test.runIf(process.platform === 'linux')('what the keyring sealed is said once when there is no keyring, and opened when it is back', async (context) => {
  const root = longTemporaryFolder('webstudio-secrets-locked-');
  const site = fs.realpathSync(makeSite(root));
  const userData = path.join(root, 'data');
  const files = profile(userData, site, (text) => sealCbc('v11', 'keyring-password', text));
  const before = fs.readFileSync(files.cms, 'utf8');

  const first = await launchWebstudio(context, { project: site, userData });
  await first.page.waitUntil('the window is drawn', `document.querySelector('.app') !== null`, { pollCountMax: 400 });
  for (let poll = 0; poll < 400 && first.calls().notices.length === 0; poll += 1) {
    await first.page.evaluate('new Promise((resolve) => requestAnimationFrame(() => resolve(true)))');
  }
  assert.equal(first.calls().notices.length, 1);
  assert.match(first.calls().notices[0] ?? '', /could not be opened/);
  assert.equal(fs.readFileSync(files.cms, 'utf8'), before, 'an unopened value is left as it was');
  await first.close();

  const { secrets } = await serverSeal(userData);
  const locked = await importElectronSecrets({ userData, secrets, host: { platform: 'linux', run: noKeyring } });
  assert.deepEqual(locked.untold, [], 'told once');

  const unlocked = await importElectronSecrets({ userData, secrets, host: { platform: 'linux', run: fakeKeyring('keyring-password') } });
  assert.deepEqual(unlocked.untold, []);
  assert.equal(new CmsConnectionStore(secrets, () => userData).secret(site, CMS_ID), 'cms-key');
  assert.equal(tokenOf(files.tokens, secrets.decrypt), '{"accessToken":"sign-in-token"}');
  assert.equal(sealedFormat(fs.readFileSync(files.vault, 'utf8').split('"password":"')[1]?.split('"')[0] ?? ''), 'webstudio');
});

test('a macOS value opens with the keychain item’s password', async () => {
  const run: RunCommand = async ({ args }) =>
    args.includes('Webstudio Safe Storage') ? printed('mac-password\n') : { ok: true, value: { exitCode: 44, stdout: '', stderr: '' } };
  const open = await electronSecretOpener('/unused', { platform: 'darwin', run });
  assert.equal(open(sealCbc('v10', 'mac-password', 'secret', 'darwin')), 'secret');
  assert.equal(open(sealCbc('v10', 'another', 'secret', 'darwin')), undefined);
});

test('a Windows value opens with the key Local State holds for this account', async () => {
  const userData = longTemporaryFolder('webstudio-secrets-windows-');
  const key = randomBytes(32);
  const wrapped = Buffer.concat([Buffer.from('DPAPI'), Buffer.from('wrapped')]).toString('base64');
  fs.writeFileSync(path.join(userData, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: wrapped } }));
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  const sealed = Buffer.concat([Buffer.from('v10'), nonce, cipher.update('secret', 'utf8'), cipher.final(), cipher.getAuthTag()]);
  // DPAPI through PowerShell: the stand-in answers the key itself.
  const open = await electronSecretOpener(userData, { platform: 'win32', run: async () => printed(key.toString('base64')) });
  assert.equal(open(sealed), 'secret');
});
