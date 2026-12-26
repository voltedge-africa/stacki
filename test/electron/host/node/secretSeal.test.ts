// Goal: a sealed secret opens again after a restart and nowhere else; the key is never written where a keyring could
// hold it, never shown to other programs, and never quietly replaced while something is still sealed with it.
// Method: `openSecretSealer` over a user data folder of the test's own and a stand-in for the system's commands that
// keeps a keyring in memory, so no test touches the keyring of the person running it. The stores that will use it
// (CMS connections, app settings) are run over it as they are.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'vite-plus/test';
import { CmsConnectionStore } from '#dist/electron/content/cmsConnectionStore.js';
import type { CommandRequest, RunCommand } from '#dist/electron/host/node/command.js';
import { openSecretSealer, sealedFormat, startOverWithNewKey, type SecretSealer } from '#dist/electron/host/node/secretSeal.js';
import { longTemporaryFolder } from '../../../helpers/longTemporaryFolder.ts';

type KeyringState = 'working' | 'locked' | 'not-installed' | 'forgetful';

class Computer {
  readonly userData: string;
  readonly asked: CommandRequest[] = [];
  keyring: KeyringState = 'working';
  stored: string | undefined;

  constructor(
    context: TestContext,
    private readonly platform: NodeJS.Platform = 'linux',
  ) {
    this.userData = longTemporaryFolder('webstudio-secrets-');
    context.onTestFinished(() => fs.rmSync(this.userData, { recursive: true, force: true }));
  }

  /** A start of the server. */
  start(): Promise<SecretSealer> {
    return openSecretSealer(this.userData, { platform: this.platform, run: this.run });
  }

  files(): readonly string[] {
    return fs.readdirSync(this.userData);
  }

  record(): string {
    return fs.readFileSync(this.recordFile(), 'utf8');
  }

  recordFile(): string {
    return path.join(this.userData, 'secret-key.json');
  }

  private readonly run: RunCommand = (request) => {
    this.asked.push(request);
    if (this.keyring === 'not-installed') {
      return Promise.resolve({ ok: false, error: { kind: 'not-started', code: 'ENOENT' } });
    }
    const [exitCode, stdout, stderr] = this.answer(request);
    return Promise.resolve({ ok: true, value: { exitCode, stdout, stderr } });
  };

  private answer(request: CommandRequest): readonly [number, string, string] {
    if (request.command === 'secret-tool') {
      if (request.args[0] === 'store') {
        return this.store(request.input);
      }
      // Its own manner: nothing found and a dismissed unlock both exit 1 without a word.
      return this.stored === undefined || this.keyring === 'locked' ? [1, '', ''] : [0, this.stored, ''];
    }
    if (request.command === '/usr/bin/security') {
      if (request.args[0] === '-i') {
        const [, key] = / -w (\S+)\n$/.exec(request.input ?? '') ?? [];
        this.store(key);
        return [0, '', '']; // Whatever happened.
      }
      if (this.keyring === 'locked') {
        return [36, '', 'security: SecKeychainSearchCopyNext: User interaction is not allowed.'];
      }
      return this.stored === undefined ? [44, '', 'could not be found'] : [0, `${this.stored}\n`, ''];
    }
    // DPAPI: here, a reversal only this "account" knows.
    if (this.keyring === 'locked') {
      return [1, '', 'Key not valid for use in specified state.'];
    }
    const input = Buffer.from(request.input ?? '', 'base64');
    return [0, Buffer.from([...input].reverse()).toString('base64'), ''];
  }

  private store(key: string | undefined): readonly [number, string, string] {
    if (this.keyring === 'locked') {
      return [1, '', 'Cannot create an item in a locked collection'];
    }
    this.stored = this.keyring === 'forgetful' ? undefined : key;
    return [0, '', ''];
  }
}

const seal = (sealer: SecretSealer, text: string): string => sealer.textSeal.seal(text);

for (const platform of ['linux', 'darwin'] as const) {
  test(`on ${platform} the keyring holds the key, and the next start opens what this one sealed`, async (context) => {
    const computer = new Computer(context, platform);
    const first = await computer.start();
    assert.deepEqual(first.protection, { kind: 'keyring' });
    assert.equal(first.textSeal.refusal(), undefined);
    const sealed = seal(first, 'clé 🔑');
    assert.equal(sealed.includes('clé'), false);
    assert.equal((await computer.start()).textSeal.open(sealed), 'clé 🔑');
    // The key is in the keyring alone: not on the disk, and in no argument other programs can list.
    const key = computer.stored ?? '';
    assert.equal(Buffer.from(key, 'base64').length, 32);
    assert.equal(computer.record().includes(key), false);
    assert.equal(
      computer.asked.some((request) => request.args.join(' ').includes(key)),
      false,
    );
  });
}

test('on Windows the key is kept encrypted for the account', async (context) => {
  const computer = new Computer(context, 'win32');
  const first = await computer.start();
  assert.deepEqual(first.protection, { kind: 'keyring' });
  const sealed = seal(first, 'secret');
  assert.match(computer.record(), /"place":"account"/);
  assert.equal((await computer.start()).textSeal.open(sealed), 'secret');
  computer.keyring = 'locked';
  const other = await computer.start();
  assert.equal(other.protection.kind, 'unavailable');
  assert.match(computer.record(), /"place":"account"/);
});

test('without a keyring the key is in a file for the person alone, and that is said', async (context) => {
  const computer = new Computer(context);
  computer.keyring = 'not-installed';
  const first = await computer.start();
  assert.deepEqual(first.protection, { kind: 'file-permissions', detail: 'secret-tool is not installed.' });
  const sealed = seal(first, 'secret');
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(computer.recordFile()).mode & 0o777, 0o600);
    fs.chmodSync(computer.recordFile(), 0o644);
  }
  assert.equal((await computer.start()).textSeal.open(sealed), 'secret');
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(computer.recordFile()).mode & 0o777, 0o600);
  }
  // Each store decides whether that is enough for what it keeps.
  assert.equal(first.crypt({ keyFile: 'accepted' }).available(), true);
  assert.equal(first.crypt({ keyFile: 'refused' }).available(), false);
});

test('a keyring that starts to work takes over the key from the file', async (context) => {
  const computer = new Computer(context);
  computer.keyring = 'not-installed';
  const sealed = seal(await computer.start(), 'secret');
  computer.keyring = 'working';
  const next = await computer.start();
  assert.deepEqual(next.protection, { kind: 'keyring' });
  assert.equal(next.textSeal.open(sealed), 'secret');
  assert.equal(computer.record().includes(computer.stored ?? 'nothing'), false);
});

test('a keyring that says it kept the key and did not is not trusted with it', async (context) => {
  const computer = new Computer(context);
  computer.keyring = 'forgetful';
  const first = await computer.start();
  assert.equal(first.protection.kind, 'file-permissions');
  assert.equal((await computer.start()).textSeal.open(seal(first, 'secret')), 'secret');
});

test('a locked keyring makes no second key: nothing seals until it opens, and then everything still does', async (context) => {
  const computer = new Computer(context);
  const sealed = seal(await computer.start(), 'secret');
  const record = computer.record();
  for (const state of ['locked', 'not-installed'] as const) {
    computer.keyring = state;
    const locked = await computer.start();
    assert.equal(locked.protection.kind, 'unavailable');
    assert.equal(locked.crypt({ keyFile: 'accepted' }).available(), false);
    assert.match(locked.textSeal.refusal() ?? '', /cannot encrypt/);
    assert.throws(() => locked.textSeal.seal('new'), /Assertion failed/);
    assert.equal(computer.record(), record);
  }
  computer.keyring = 'working';
  assert.equal((await computer.start()).textSeal.open(sealed), 'secret');
});

test('starting over makes a new key once the keyring is gone for good, and keeps the old record aside', async (context) => {
  const computer = new Computer(context);
  const sealed = seal(await computer.start(), 'secret');
  computer.stored = undefined;
  assert.equal((await computer.start()).protection.kind, 'unavailable');
  await startOverWithNewKey(computer.userData);
  const next = await computer.start();
  assert.deepEqual(next.protection, { kind: 'keyring' });
  assert.throws(() => next.textSeal.open(sealed), /sealed with another key/);
  assert.equal(computer.files().filter((name) => name.endsWith('.old.json')).length, 1);
});

test('a key file that is damaged is put aside, not written over', async (context) => {
  const computer = new Computer(context);
  computer.keyring = 'not-installed';
  fs.writeFileSync(computer.recordFile(), '{"format":1,"place":"file"');
  assert.equal((await computer.start()).protection.kind, 'file-permissions');
  const aside = computer.files().find((name) => name.endsWith('.old.json'));
  assert.equal(fs.readFileSync(path.join(computer.userData, aside ?? ''), 'utf8'), '{"format":1,"place":"file"');
});

test('a changed or cut value does not open', async (context) => {
  const sealer = await new Computer(context).start();
  const sealed = Buffer.from(seal(sealer, 'secret'), 'base64');
  const open = (data: Buffer): string => sealer.textSeal.open(data.toString('base64'));
  assert.equal(open(sealed), 'secret');
  for (let index = 0; index < sealed.length; index += 1) {
    const changed = Buffer.from(sealed);
    changed[index] = (changed[index] ?? 0) ^ 1;
    assert.throws(() => open(changed), `byte ${index}`);
    assert.throws(() => open(sealed.subarray(0, index)), `cut at ${index}`);
  }
  assert.notEqual(seal(sealer, 'secret'), seal(sealer, 'secret'));
  assert.equal(sealer.textSeal.open(seal(sealer, '')), '');
});

test('a value Electron sealed is told from one of ours and from anything else', async (context) => {
  const sealer = await new Computer(context).start();
  assert.equal(sealedFormat(seal(sealer, 'x')), 'webstudio');
  assert.equal(sealedFormat(sealer.crypt({ keyFile: 'accepted' }).encrypt('x')), 'webstudio');
  for (const prefix of ['v10', 'v11']) {
    const old = Buffer.concat([Buffer.from(prefix), Buffer.alloc(16, 7)]);
    assert.equal(sealedFormat(old), 'electron');
    assert.throws(() => sealer.textSeal.open(old.toString('base64')), /not sealed by this version/);
  }
  assert.equal(sealedFormat(Buffer.from('01000000d08c9ddf0115d1118c7a00c04fc297eb', 'hex')), 'electron');
  assert.equal(sealedFormat('plain text'), 'unknown');
  assert.equal(sealedFormat(''), 'unknown');
});

test('the CMS store works over it, and a connection saved under Electron reads as one to connect again', async (context) => {
  const computer = new Computer(context);
  const crypt = (await computer.start()).crypt({ keyFile: 'accepted' });
  const store = new CmsConnectionStore(crypt, () => computer.userData);
  assert.equal(store.list('/site').encryption, 'available');
  const saved = store.save('/site', { kind: 'sanity', label: 'Blog', projectId: 'abc12345', dataset: 'production', secret: 'token' });
  assert.equal(store.secret('/site', saved.id), 'token');
  const file = path.join(computer.userData, 'cms-connections.json');
  const contents = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, contents.replace(/"secret":"[^"]+"/, `"secret":"${Buffer.from('v11 sealed by electron').toString('base64')}"`));
  assert.equal(store.secret('/site', saved.id), undefined);
  assert.equal(store.list('/site').connections.length, 1);
});
