import { createHash, randomUUID } from 'node:crypto';
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { count, record, text } from '../../shared/core/boundary';
import type { PublishConfig } from '../../shared/properties/publishConfig';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import { runOrThrow } from '../lib/processRunner';
import { DescribedError } from '../../shared/properties/describedError';
import { gitSentence, publishGit } from './publishGitCommand';
import { parseDestinationId, type Destination, type DestinationId } from '../../shared/properties/publishDestinations';
import { parseDeploymentURL } from '../../shared/properties/publishState';

type ReceiptDestination = 'production' | DestinationId;
const RECEIPT_BYTES_MAX = 1024;

export interface DeploymentReceipt {
  readonly version: 1;
  readonly tree: string;
  readonly configuration: string;
  /** When it was published. Absent from receipts older Webstudio wrote, which ignores both of these. */
  readonly publishedAtMs?: number;
  /** The address the host's tool printed for this deploy, when it printed one. */
  readonly url?: string;
}

export function deploymentConfiguration(config: PublishConfig): string {
  // Account selection affects GitHub authentication, not the deployed website.
  const { hosting, customHosting, buildScript, beforePublish, afterPublish } = config;
  // A custom host's name and address change nothing deployed. Without one, the digest is what 1.4.21 wrote.
  const custom =
    customHosting === undefined
      ? {}
      : { custom: { deploy: customHosting.deploy, ...(customHosting.deploy === 'script' ? { script: customHosting.script } : {}) } };
  return createHash('sha256')
    .update(JSON.stringify({ hosting, buildScript, beforePublish, afterPublish, ...custom }))
    .digest('hex');
}

export function parseDeploymentReceipt(input: unknown): DeploymentReceipt {
  const value = record(input);
  if (value['version'] !== 1) {
    throw new Error('Unsupported deployment receipt version.');
  }
  const tree = text(value['tree']);
  const configuration = text(value['configuration']);
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(tree)) {
    throw new Error('Invalid deployment tree.');
  }
  if (!/^[a-f0-9]{64}$/.test(configuration)) {
    throw new Error('Invalid deployment configuration.');
  }
  const publishedAtMs = value['publishedAtMs'] === undefined ? undefined : count(value['publishedAtMs']);
  const url = value['url'] === undefined ? undefined : parseDeploymentURL(value['url']);
  return {
    version: 1,
    tree,
    configuration,
    ...(publishedAtMs === undefined ? {} : { publishedAtMs }),
    ...(url === undefined ? {} : { url }),
  };
}

/**
 * Each destination keeps a receipt of its own, so publishing one can never mark another as up to date. Its label and
 * address change nothing deployed. A destination with a project of its own does not depend on production's host.
 */
export function destinationConfiguration(config: PublishConfig, destination: Destination): string {
  const { target, buildScript, beforePublish, afterPublish } = destination;
  const borrowed = target.kind === 'host' ? {} : { hosting: config.hosting };
  return createHash('sha256')
    .update(JSON.stringify({ ...borrowed, target, buildScript, beforePublish, afterPublish }))
    .digest('hex');
}

/** A receipt that could not be read or written. `cause` is the error a Promise caller is thrown. */
export class ReceiptFailure extends Data.TaggedError('ReceiptFailure')<{ readonly cause: unknown }> {}

function receiptFailure(cause: unknown): ReceiptFailure {
  return new ReceiptFailure({ cause });
}

export const findReceipt = Effect.fnUntraced(function* (
  root: string,
  destination: ReceiptDestination = 'production',
): Effect.fn.Return<DeploymentReceipt | undefined, ReceiptFailure> {
  const file = yield* receiptPath(root, destination);
  return yield* Effect.tryPromise({ try: () => readReceiptFile(file), catch: receiptFailure });
});

/** Writes the receipt whole. Not interruptible: what was deployed is recorded once the host has it. */
export const keepReceipt = Effect.fnUntraced(function* (
  root: string,
  receipt: DeploymentReceipt,
  destination: ReceiptDestination = 'production',
): Effect.fn.Return<void, ReceiptFailure> {
  const validated = yield* Effect.try({ try: () => parseDeploymentReceipt(receipt), catch: receiptFailure });
  const file = yield* receiptPath(root, destination);
  yield* Effect.tryPromise({ try: () => writeReceiptFile(file, validated), catch: receiptFailure });
}, Effect.uninterruptible);

async function readReceiptFile(file: string): Promise<DeploymentReceipt | undefined> {
  const stats = await stat(file).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return undefined;
    }
    throw error;
  });
  if (stats === undefined) {
    return undefined;
  }
  if (stats.size > RECEIPT_BYTES_MAX) {
    throw new Error('Deployment receipt exceeds 1 KiB.');
  }
  const source = await readFile(file, 'utf8');
  if (source.length > RECEIPT_BYTES_MAX) {
    throw new Error('Deployment receipt exceeds 1 KiB.');
  }
  const input: unknown = JSON.parse(source);
  return parseDeploymentReceipt(input);
}

async function writeReceiptFile(file: string, receipt: DeploymentReceipt): Promise<void> {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(receipt), { flag: 'wx', mode: 0o600 });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

const receiptPath = Effect.fnUntraced(function* (root: string, destination: ReceiptDestination): Effect.fn.Return<string, ReceiptFailure> {
  // Git's private directory survives app restarts without dirtying the published project.
  const directory = (yield* publishGit(root, ['rev-parse', '--absolute-git-dir']).pipe(
    Effect.mapError((failure) => receiptFailure(new DescribedError(gitSentence(failure.problem)))),
  )).trim();
  return yield* Effect.try({
    try: () => {
      if (!path.isAbsolute(directory)) {
        throw new Error('Git directory must be absolute.');
      }
      // The id names a file, so it is held to the destination id rule here too.
      const name = destination === 'production' ? 'webstudio-deployment.json' : `webstudio-deployment-${parseDestinationId(destination)}.json`;
      return path.join(directory, name);
    },
    catch: receiptFailure,
  });
});

// The Promise edges, for callers not yet converted.

function receiptError(failure: ReceiptFailure): Error {
  return failure.cause instanceof Error ? failure.cause : new Error(String(failure.cause));
}

export function readDeploymentReceipt(root: string, destination: ReceiptDestination = 'production'): Promise<DeploymentReceipt | undefined> {
  return runOrThrow(findReceipt(root, destination), receiptError);
}

export function recordDeployment(root: string, receipt: DeploymentReceipt, destination: ReceiptDestination = 'production'): Promise<void> {
  return runOrThrow(keepReceipt(root, receipt, destination), receiptError);
}
