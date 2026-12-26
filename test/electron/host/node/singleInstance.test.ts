// Goal: one server per user data folder. Of any number of launches at once exactly one holds the lock, a lock left by a
// server that has gone is taken over, one that is alive is not, and what a second launch was asked to open reaches the
// first, from nobody but a program that can read the lock.
// Method: real lock files in a folder of the test's own, real listeners on loopback answering through
// `answerInstanceRequest`, and real processes for the launches that race. Time limits are given short; nothing sleeps.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { test, type TestContext } from 'vite-plus/test';
import {
  answerInstanceRequest,
  claimInstance,
  handOff,
  INSTANCE_PATH,
  runningInstance,
  type HandOff,
  type Instance,
} from '#dist/electron/host/node/singleInstance.js';
import { longTemporaryFolder } from '../../../helpers/longTemporaryFolder.ts';
import { repoPath } from '../../../helpers/sources.ts';

function profile(context: TestContext): string {
  const folder = longTemporaryFolder('webstudio-instance-');
  context.onTestFinished(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
}

interface Listener {
  readonly address: string;
  readonly received: HandOff[];
  /** Who the listener answers as; undefined answers 404, as another program on the port would. */
  instance: Instance | undefined;
}

async function listen(context: TestContext, manner: 'answers' | 'hangs' = 'answers'): Promise<Listener> {
  const received: HandOff[] = [];
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      if (manner === 'hangs') {
        return;
      }
      const url = new URL(request.url ?? '/', 'http://localhost');
      if (listener.instance === undefined || url.pathname !== INSTANCE_PATH) {
        response.writeHead(404).end('{}');
        return;
      }
      const given = request.headers['x-webstudio-proof'];
      const answer = answerInstanceRequest(listener.instance, {
        method: request.method ?? '',
        nonce: url.searchParams.get('nonce') ?? undefined,
        proof: typeof given === 'string' ? given : undefined,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      if (answer.handOff !== undefined) {
        received.push(answer.handOff);
      }
      response.writeHead(answer.status).end(answer.body);
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  context.onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  const bound = server.address();
  assert.equal(typeof bound, 'object');
  const listener: Listener = { address: `http://127.0.0.1:${typeof bound === 'object' ? bound?.port : ''}`, received, instance: undefined };
  return listener;
}

const lockFile = (userData: string): string => path.join(userData, 'instance.json');

/** The id of a process that has ended. */
const endedProcess = (): number => spawnSync(process.execPath, ['--version']).pid;

test('the first launch holds the lock; the second finds it and hands over', async (context) => {
  const userData = profile(context);
  const first = await listen(context);
  const claim = await claimInstance({ userData, address: first.address });
  assert.equal(claim.kind, 'held');
  first.instance = claim.kind === 'held' ? claim.lock.instance : undefined;
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(lockFile(userData)).mode & 0o777, 0o600);
  }
  const second = await claimInstance({ userData, address: (await listen(context)).address });
  assert.deepEqual(second, { kind: 'running', instance: first.instance });
  const given = { arguments: ['webstudio://open?repo=a', 'C:\\Sites\\é', ''], workingDirectory: '/home/ada' };
  assert.equal(second.kind, 'running');
  if (second.kind === 'running') {
    assert.deepEqual(await handOff(second.instance, given), { ok: true, value: undefined });
  }
  assert.deepEqual(first.received, [given]);
  assert.deepEqual(await runningInstance(userData), first.instance);
  assert.deepEqual(fs.readdirSync(userData), ['instance.json']);
});

test('a released lock is free, and releasing never removes another server’s', async (context) => {
  const userData = profile(context);
  const { address } = await listen(context);
  const first = await claimInstance({ userData, address });
  assert.equal(first.kind, 'held');
  if (first.kind !== 'held') {
    return;
  }
  assert.equal(first.lock.isHeld(), true);
  first.lock.release();
  assert.equal(fs.existsSync(lockFile(userData)), false);
  const second = await claimInstance({ userData, address });
  assert.equal(second.kind, 'held');
  assert.equal(first.lock.isHeld(), false);
  first.lock.release();
  assert.equal(second.kind === 'held' && second.lock.isHeld(), true);
});

test('a lock is taken over when its process has gone, its port refuses, another program has the port, or nobody answers', async (context) => {
  const userData = profile(context);
  const mine = await listen(context);
  const hanging = await listen(context, 'hangs');
  const stranger = await listen(context);
  const lock = { format: 1, pid: process.pid, address: 'http://127.0.0.1:1', secret: 'ab'.repeat(32), startedAt: 1 };
  const left: readonly string[] = [
    JSON.stringify({ ...lock, pid: endedProcess(), address: stranger.address }),
    JSON.stringify(lock),
    JSON.stringify({ ...lock, address: stranger.address }),
    JSON.stringify({ ...lock, address: hanging.address }),
    // An address off this computer is not asked, whatever it would answer.
    JSON.stringify({ ...lock, address: 'http://example.com' }),
    '',
    '{"format":2}',
  ];
  for (const contents of left) {
    fs.writeFileSync(lockFile(userData), contents);
    const claim = await claimInstance({ userData, address: mine.address, answerMs: 200 });
    assert.equal(claim.kind, 'held', contents);
    assert.deepEqual(fs.readdirSync(userData), ['instance.json']);
  }
});

test('a server that is slow to answer keeps its lock', async (context) => {
  const userData = profile(context);
  // A process whose event loop is blocked: the connection opens, the answer comes when it is done.
  const script = path.join(userData, 'busy.cjs');
  fs.writeFileSync(
    script,
    `const http = require('node:http');
     const { claimInstance, answerInstanceRequest } = require(${JSON.stringify(repoPath('dist/electron/host/node/singleInstance.js'))});
     let instance;
     const server = http.createServer((request, response) => {
       const nonce = new URL(request.url, 'http://x').searchParams.get('nonce') ?? undefined;
       const answer = answerInstanceRequest(instance, { method: request.method, nonce, proof: undefined, body: '' });
       response.writeHead(answer.status).end(answer.body);
     }).listen(0, '127.0.0.1', async () => {
       const claim = await claimInstance({ userData: process.argv[2], address: 'http://127.0.0.1:' + server.address().port });
       instance = claim.lock.instance;
       process.stdout.write('held', () => { const until = Date.now() + 700; while (Date.now() < until) {} });
     });`,
  );
  const busy = spawn(process.execPath, [script, userData], { stdio: ['ignore', 'pipe', 'inherit'] });
  context.onTestFinished(() => {
    busy.kill('SIGKILL');
  });
  await new Promise((resolve) => {
    busy.stdout.once('data', resolve);
  });
  const claim = await claimInstance({ userData, address: 'http://127.0.0.1:1' });
  assert.equal(claim.kind, 'running');
  assert.equal(claim.kind === 'running' ? claim.instance.pid : undefined, busy.pid);
});

test('of many launches at once over a stale lock, exactly one holds it', async (context) => {
  const userData = profile(context);
  const script = path.join(userData, 'launch.cjs');
  fs.writeFileSync(
    script,
    `const http = require('node:http');
     const { claimInstance, answerInstanceRequest } = require(${JSON.stringify(repoPath('dist/electron/host/node/singleInstance.js'))});
     let instance;
     const waiting = [];
     const answer = ([request, response]) => {
       const nonce = new URL(request.url, 'http://x').searchParams.get('nonce') ?? undefined;
       const said = answerInstanceRequest(instance, { method: request.method, nonce, proof: undefined, body: '' });
       response.writeHead(said.status).end(said.body);
     };
     const server = http.createServer((request, response) => (instance ? answer([request, response]) : waiting.push([request, response])));
     server.listen(0, '127.0.0.1', () => process.stdout.write('ready '));
     process.stdin.once('data', async () => {
       const claim = await claimInstance({ userData: process.argv[2], address: 'http://127.0.0.1:' + server.address().port });
       if (claim.kind === 'held') { instance = claim.lock.instance; waiting.forEach(answer); }
       process.stdout.write(claim.kind + ':' + (claim.instance ?? claim.lock.instance).pid + '.');
     });`,
  );
  const lock = { format: 1, pid: endedProcess(), address: 'http://127.0.0.1:1', secret: 'ab'.repeat(32), startedAt: 1 };
  fs.writeFileSync(lockFile(userData), JSON.stringify(lock));
  const launches = Array.from({ length: 8 }, () => spawn(process.execPath, [script, userData], { stdio: ['pipe', 'pipe', 'inherit'] }));
  context.onTestFinished(() => launches.forEach((launch) => launch.kill('SIGKILL')));
  const said = launches.map((launch) => {
    let text = '';
    let look = (): void => undefined;
    launch.stdout.on('data', (chunk) => {
      text += String(chunk);
      look();
    });
    return (sign: string): Promise<string> =>
      new Promise((resolve) => {
        look = () => {
          if (text.includes(sign)) {
            resolve(text);
          }
        };
        look();
      });
  });
  await Promise.all(said.map((until) => until('ready')));
  launches.forEach((launch) => launch.stdin.write('go'));
  const outcomes = (await Promise.all(said.map((until) => until('.')))).map((text) => text.slice('ready '.length, -1));
  const holders = outcomes.filter((outcome) => outcome.startsWith('held:'));
  assert.equal(holders.length, 1, outcomes.join(' '));
  const holder = holders[0]?.slice('held:'.length);
  assert.equal(
    outcomes.every((outcome) => outcome.endsWith(`:${holder}`)),
    true,
    outcomes.join(' '),
  );
});

test('a launch waits for another’s takeover to end, and does not wait for one that was cut off long ago', async (context) => {
  const { address } = await listen(context);
  const underTakeover = (): { readonly userData: string; readonly takeover: string } => {
    const userData = profile(context);
    fs.writeFileSync(lockFile(userData), 'left half written');
    fs.mkdirSync(path.join(userData, 'instance.takeover'));
    return { userData, takeover: path.join(userData, 'instance.takeover') };
  };
  const fresh = underTakeover();
  const abandoned = underTakeover();
  fs.utimesSync(abandoned.takeover, 1, 1);
  const waiting = claimInstance({ userData: fresh.userData, address }).then((claim) => ({ from: 'fresh', kind: claim.kind }));
  const claiming = claimInstance({ userData: abandoned.userData, address }).then((claim) => ({ from: 'abandoned', kind: claim.kind }));
  // Started second and done first: the other is still waiting for a takeover that has not ended.
  assert.deepEqual(await Promise.race([waiting, claiming]), { from: 'abandoned', kind: 'held' });
  assert.equal(fs.existsSync(abandoned.takeover), false);
  assert.equal(fs.existsSync(fresh.takeover), true);
  fs.rmdirSync(fresh.takeover);
  assert.deepEqual(await waiting, { from: 'fresh', kind: 'held' });
});

test('only a program that can read the lock is answered as one', async (context) => {
  const holder = await listen(context);
  const claim = await claimInstance({ userData: profile(context), address: holder.address });
  assert.equal(claim.kind, 'held');
  if (claim.kind !== 'held') {
    return;
  }
  const { instance } = claim.lock;
  holder.instance = instance;
  const given = { arguments: ['/etc'], workingDirectory: '/' };
  assert.deepEqual(await handOff({ ...instance, secret: '00'.repeat(32) }, given), { ok: false, error: 'refused' });
  assert.deepEqual(await handOff({ ...instance, address: 'http://127.0.0.1:1' }, given), { ok: false, error: 'unreachable' });
  const body = JSON.stringify({ nonce: '0'.repeat(32), ...given });
  for (const proof of [undefined, '', 'f'.repeat(64)]) {
    assert.deepEqual(answerInstanceRequest(instance, { method: 'POST', nonce: undefined, proof, body }), { status: 403, body: '{}', handOff: undefined });
  }
  assert.equal(answerInstanceRequest(instance, { method: 'GET', nonce: 'x', proof: undefined, body: '' }).status, 400);
  assert.equal(answerInstanceRequest(instance, { method: 'DELETE', nonce: undefined, proof: undefined, body: '' }).status, 400);
  assert.deepEqual(holder.received, []);
  // The secret is in the file and in no answer.
  assert.equal(answerInstanceRequest(instance, { method: 'GET', nonce: '0'.repeat(32), proof: undefined, body: '' }).body.includes(instance.secret), false);
});
