// One server per user profile: Electron's single-instance lock without Electron. The first launch holds a lock file
// that says where its server answers; a second launch finds it, hands its arguments over (a folder, a `webstudio://`
// link) and ends.
//
// THE FILE FORMAT, shared with whatever launches Webstudio (desktop/). `instance.json` in the user data folder, readable
// by the person alone (0600), always written whole:
//
//   { "format": 1,                          a reader that knows no such number treats the lock as somebody else's
//     "pid": 4711,                          the server's process
//     "address": "http://127.0.0.1:49653",  where it answers: loopback, no path, no trailing slash
//     "secret": "<64 hex characters>",      new for every start; proves that both sides can read this file
//     "startedAt": 1798099200000 }          milliseconds since 1970, for people and logs
//
// THE PROTOCOL, at `INSTANCE_PATH` on that address. The secret itself is never sent, since the port may by now belong
// to somebody else's program; HMAC-SHA256 over it is, in hex.
//
//   GET  ?nonce=<32 hex>    200 { "proof": hmac("alive:" + nonce) }
//   POST <body>             200 { "proof": hmac("taken:" + nonce) }, or 403 when the proof does not fit the body
//        x-webstudio-proof: hmac("hand-off:" + body)
//        body: { "nonce": "<32 hex>", "arguments": ["…"], "workingDirectory": "/…" }
//
// How to use it: listen first, on a port the system picks, then claim the lock with that address. So a lock that can
// be read is one that can be answered, and there is no "starting" state to wait in. A launch that finds a live
// instance closes its listener again.
//
// Nothing here is imported but Node (or Bun) and shared/core, so the launcher can take the file as it is.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { assert } from '../../../shared/core/assert';
import { count, record, text } from '../../../shared/core/boundary';
import { err, ok, type Result } from '../../../shared/core/result';
import { toArray } from '../../../shared/core/record';

const LOCK_FILE = 'instance.json';
const TAKEOVER_FOLDER = 'instance.takeover';
export const INSTANCE_PATH = '/.webstudio/instance';
const PROOF_HEADER = 'x-webstudio-proof';

const LIMITS = {
  /**
   * How long a server whose process is there may take to answer. Generous, because taking the lock of a server that is
   * only busy puts two on one profile. One that has gone refuses the connection at once, so nobody waits this long for it.
   */
  answerMs: 5_000,
  /** The answer is one proof; anything longer is not our server. */
  answerCharsMax: 4_096,
  /** Tries at the lock: each lost race means another launch won one, so a second round nearly always settles it. */
  claimsMax: 20,
  /** Taking over a stale lock is a few file operations; a takeover older than this was cut off. */
  takeoverMs: 10_000,
  /** Between looks at another launch's takeover. */
  takeoverPollMs: 25,
  /** How long an empty lock file is given to be filled by the launch that has just made it. */
  fillMs: 250,
} as const satisfies Record<string, number>;

export interface Instance {
  readonly pid: number;
  readonly address: string;
  readonly secret: string;
  readonly startedAt: number;
}

interface InstanceLock {
  readonly instance: Instance;
  /** Whether the lock is still this server's. It is not after another launch took it, having waited in vain for an answer. */
  readonly isHeld: () => boolean;
  /** Gives the lock up, if it is still held. Synchronous, so that it can be the last thing a process does. */
  readonly release: () => void;
}

export type Claim =
  | { readonly kind: 'held'; readonly lock: InstanceLock }
  /** Another server is running: hand over to it (`handOff`) and end. */
  | { readonly kind: 'running'; readonly instance: Instance };

export interface ClaimOptions {
  readonly userData: string;
  /** Where this server already listens. */
  readonly address: string;
  readonly answerMs?: number;
}

/** Takes the lock, or finds who has it. Rejects only when the user data folder cannot be written. */
export async function claimInstance(options: ClaimOptions): Promise<Claim> {
  const { userData } = options;
  await fs.promises.mkdir(userData, { recursive: true });
  const mine: Instance = { pid: process.pid, address: parseAddress(options.address), secret: randomBytes(32).toString('hex'), startedAt: Date.now() };
  for (let round = 0; round < LIMITS.claimsMax; round += 1) {
    if (await createLock(userData, mine)) {
      return { kind: 'held', lock: lockOf(userData, mine) };
    }
    const found = readLock(userData);
    if (found.kind === 'held' && (await isAlive(found.instance, options.answerMs ?? LIMITS.answerMs))) {
      return { kind: 'running', instance: found.instance };
    }
    if (found.kind !== 'none') {
      await removeStale(userData, found.contents);
    }
  }
  throw new Error('singleInstance: the lock kept changing hands');
}

/** The server that holds the lock now, if it answers. For a launcher that only wants to know. */
export async function runningInstance(userData: string, answerMs: number = LIMITS.answerMs): Promise<Instance | undefined> {
  const found = readLock(userData);
  return found.kind === 'held' && (await isAlive(found.instance, answerMs)) ? found.instance : undefined;
}

// ───────────────────────────── The file ─────────────────────────────

type LockRead =
  | { readonly kind: 'none' }
  | { readonly kind: 'unreadable'; readonly contents: string }
  | { readonly kind: 'held'; readonly contents: string; readonly instance: Instance };

function readLock(userData: string): LockRead {
  let contents: string;
  try {
    contents = fs.readFileSync(path.join(userData, LOCK_FILE), 'utf8');
  } catch (error: unknown) {
    if (errorCode(error) === 'ENOENT') {
      return { kind: 'none' };
    }
    throw error;
  }
  try {
    return { kind: 'held', contents, instance: parseInstance(JSON.parse(contents)) };
  } catch {
    return { kind: 'unreadable', contents };
  }
}

function parseInstance(input: unknown): Instance {
  const source = record(input);
  const secret = text(source['secret']);
  if (source['format'] !== 1 || !/^[0-9a-f]{64}$/.test(secret)) {
    throw new Error('Not an instance lock');
  }
  return { pid: count(source['pid']), address: parseAddress(text(source['address'])), secret, startedAt: count(source['startedAt']) };
}

// Loopback only: the file could otherwise send what a person opens to another computer.
function parseAddress(address: string): string {
  const url = new URL(address);
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.origin !== address) {
    throw new Error(`singleInstance: ${address} is not a loopback address`);
  }
  return address;
}

/** Whether the lock was free and is now `mine`. The file appears whole: it is written aside, then linked into place. */
async function createLock(userData: string, mine: Instance): Promise<boolean> {
  const file = path.join(userData, LOCK_FILE);
  const written = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  const contents = `${JSON.stringify({ format: 1, ...mine })}\n`;
  await fs.promises.writeFile(written, contents, { flag: 'wx', mode: 0o600 });
  try {
    await fs.promises.link(written, file);
    return true;
  } catch (error: unknown) {
    if (errorCode(error) === 'EEXIST') {
      return false;
    }
    // A file system without hard links (exFAT, some network drives): made exclusively and written at once instead. A
    // reader in that instant finds an empty lock, which `removeStale` gives time to fill.
    return await createDirectly(file, contents);
  } finally {
    await fs.promises.rm(written, { force: true });
  }
}

async function createDirectly(file: string, contents: string): Promise<boolean> {
  try {
    await fs.promises.writeFile(file, contents, { flag: 'wx', mode: 0o600 });
    return true;
  } catch (error: unknown) {
    if (errorCode(error) === 'EEXIST') {
      return false;
    }
    throw error;
  }
}

// Two launches can find the same stale lock. If both simply removed it, the slower one would remove the faster one's
// new lock. So removing is done by one at a time, who looks again once alone: only the very file judged stale goes.
async function removeStale(userData: string, judged: string): Promise<void> {
  const takeover = path.join(userData, TAKEOVER_FOLDER);
  try {
    await fs.promises.mkdir(takeover);
  } catch (error: unknown) {
    if (errorCode(error) !== 'EEXIST') {
      throw error;
    }
    await takeoverEnded(takeover);
    return;
  }
  try {
    if (judged === '') {
      await pause(LIMITS.fillMs);
    }
    const now = readLock(userData);
    if (now.kind !== 'none' && now.contents === judged) {
      await fs.promises.rm(path.join(userData, LOCK_FILE), { force: true });
    }
  } finally {
    await fs.promises.rm(takeover, { recursive: true, force: true });
  }
}

// Waits out another launch's takeover, and clears one whose launch was cut off in the middle of it. The wait is
// bounded twice: by the takeover's age, and by the number of looks, should the clock be set back meanwhile.
async function takeoverEnded(takeover: string): Promise<void> {
  for (let waitedMs = 0; waitedMs < LIMITS.takeoverMs; waitedMs += LIMITS.takeoverPollMs) {
    let startedMs: number;
    try {
      startedMs = (await fs.promises.stat(takeover)).mtimeMs;
    } catch {
      return;
    }
    if (Date.now() - startedMs > LIMITS.takeoverMs) {
      break;
    }
    await pause(LIMITS.takeoverPollMs);
  }
  await fs.promises.rm(takeover, { recursive: true, force: true });
}

const pause = (durationMs: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, durationMs));

function lockOf(userData: string, mine: Instance): InstanceLock {
  const isHeld = (): boolean => {
    try {
      const found = readLock(userData);
      return found.kind === 'held' && found.instance.secret === mine.secret;
    } catch {
      return false;
    }
  };
  return {
    instance: mine,
    isHeld,
    release: () => {
      if (isHeld()) {
        fs.rmSync(path.join(userData, LOCK_FILE), { force: true });
      }
    },
  };
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined;
}

// ───────────────────────────── Is it there? ─────────────────────────────

async function isAlive(instance: Instance, answerMs: number): Promise<boolean> {
  if (!processExists(instance.pid)) {
    return false;
  }
  // The number may have gone to another program since, so the server itself has to say so.
  const nonce = randomBytes(16).toString('hex');
  const answered = await ask(instance, { method: 'GET', query: `?nonce=${nonce}`, timeoutMs: answerMs });
  return answered.ok && isProof(answered.value, proof(instance.secret, 'alive', nonce));
}

function processExists(processId: number): boolean {
  try {
    process.kill(processId, 0);
    return true;
  } catch (error: unknown) {
    // Someone else's process: it exists, and only its answer can tell whether it is a Webstudio.
    return errorCode(error) === 'EPERM';
  }
}

// ───────────────────────────── Handing over ─────────────────────────────

/** What a launch was asked to do, which the running server is to do instead. */
export interface HandOff {
  readonly arguments: readonly string[];
  /** What a relative path among them is relative to. */
  readonly workingDirectory: string;
}

/** `refused`: it answered, and did not take it. `unreachable`: it did not answer; claiming the lock again will find out why. */
export type HandOffFailure = 'refused' | 'unreachable';

export async function handOff(instance: Instance, given: HandOff, timeoutMs: number = LIMITS.answerMs): Promise<Result<undefined, HandOffFailure>> {
  const nonce = randomBytes(16).toString('hex');
  const body = JSON.stringify({ nonce, ...given });
  const answered = await ask(instance, { method: 'POST', query: '', body, timeoutMs });
  if (!answered.ok) {
    return answered;
  }
  return isProof(answered.value, proof(instance.secret, 'taken', nonce)) ? ok(undefined) : err('refused');
}

interface Question {
  readonly method: 'GET' | 'POST';
  readonly query: string;
  readonly body?: string;
  readonly timeoutMs: number;
}

/** The proof in the server's answer. */
function ask(instance: Instance, question: Question): Promise<Result<string, HandOffFailure>> {
  return new Promise((resolve) => {
    const headers =
      question.body === undefined ? {} : { 'content-type': 'application/json', [PROOF_HEADER]: proof(instance.secret, 'hand-off', question.body) };
    // No agent: a kept-alive connection would keep this process, which is about to end, from ending.
    const request = http.request(`${instance.address}${INSTANCE_PATH}${question.query}`, { method: question.method, headers, agent: false }, (response) => {
      let answer = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => {
        answer += chunk;
        if (answer.length > LIMITS.answerCharsMax) {
          request.destroy();
        }
      });
      response.on('end', () => settle(response.statusCode === 200 ? answeredProof(answer) : err('refused')));
      response.on('error', () => settle(err('unreachable')));
      response.on('close', () => settle(err('unreachable')));
    });
    // The whole exchange, not the silence between two bytes.
    const timer = setTimeout(() => request.destroy(new Error('No answer in time')), question.timeoutMs);
    const settle = (result: Result<string, HandOffFailure>): void => {
      clearTimeout(timer);
      resolve(result);
    };
    request.on('error', () => settle(err('unreachable')));
    request.end(question.body);
  });
}

function answeredProof(answer: string): Result<string, HandOffFailure> {
  try {
    return ok(text(record(JSON.parse(answer))['proof']));
  } catch {
    return err('refused');
  }
}

function proof(secret: string, purpose: 'alive' | 'hand-off' | 'taken', about: string): string {
  return createHmac('sha256', Buffer.from(secret, 'hex')).update(`${purpose}:${about}`).digest('hex');
}

function isProof(given: string, expected: string): boolean {
  const left = Buffer.from(given);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

// ───────────────────────────── The server's half ─────────────────────────────

/** A request at INSTANCE_PATH, as the server's listener has it once the body is read. */
export interface InstanceRequest {
  readonly method: string;
  /** The value of `nonce` in the query. */
  readonly nonce: string | undefined;
  /** The `x-webstudio-proof` header. */
  readonly proof: string | undefined;
  readonly body: string;
}

export interface InstanceAnswer {
  readonly status: 200 | 400 | 403;
  /** JSON. */
  readonly body: string;
  /** Set when another launch handed over: what this server should now do. */
  readonly handOff: HandOff | undefined;
}

const NONCE = /^[0-9a-f]{32}$/;
const refusal = (status: 400 | 403): InstanceAnswer => ({ status, body: '{}', handOff: undefined });

/**
 * What the holder of the lock answers. Pure, so that any listener can serve it. It needs no session cookie or token of
 * the app's: a proof is one, and only a program that can read the person's own files can make it.
 */
export function answerInstanceRequest(instance: Instance, request: InstanceRequest): InstanceAnswer {
  if (request.method === 'GET') {
    return request.nonce !== undefined && NONCE.test(request.nonce) ? proven(instance, 'alive', request.nonce, undefined) : refusal(400);
  }
  if (request.method !== 'POST') {
    return refusal(400);
  }
  if (request.proof === undefined || !isProof(request.proof, proof(instance.secret, 'hand-off', request.body))) {
    return refusal(403);
  }
  try {
    const source = record(JSON.parse(request.body));
    const nonce = text(source['nonce']);
    const given = toArray(source['arguments']);
    assert(NONCE.test(nonce), 'singleInstance: a hand-off carries a nonce');
    assert(given !== undefined, 'singleInstance: a hand-off carries arguments');
    return proven(instance, 'taken', nonce, { arguments: given.map(text), workingDirectory: text(source['workingDirectory']) });
  } catch {
    return refusal(400);
  }
}

function proven(instance: Instance, purpose: 'alive' | 'taken', nonce: string, given: HandOff | undefined): InstanceAnswer {
  return { status: 200, body: JSON.stringify({ proof: proof(instance.secret, purpose, nonce) }), handOff: given };
}
