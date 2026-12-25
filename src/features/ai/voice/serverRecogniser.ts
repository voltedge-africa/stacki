// The page's side of speech recognised by the server (shared/properties/voice/serverRecogniser.ts says why there are
// two ways and what the routes take): the server's recogniser as a `WhisperHost`, and the host a session really gets,
// which takes the page's own worker or the server's process for each session and keeps what each way cost.
//
// Which way is decided by `chooseRecogniser`, from what this browser measured of each way on this computer, and before
// any measurement from what the page can do (a graphics adapter for the model). No browser is named anywhere: a
// browser that loads the model quickly keeps its own way because it measured so. A way that fails for a reason of its
// own (its runtime, its time bound) is left for the other in the same session, so the person is not told to try
// again for something the app can do itself. A model that is not on the disk fails either way, and is said.
import { err, ok, type Result } from '../../../../shared/core/result';
import { realTimeFactor, type EngineFailure } from '../../../../shared/properties/voice/dictationEngine';
import { DICTATION_LIMITS, msOf } from '../../../../shared/properties/voice/dictationLimits';
import {
  chooseRecogniser,
  DICTATION_ROUTES,
  parseLoadReply,
  parseMeasures,
  parseTranscribeReply,
  type PathMeasure,
  type RecogniserFacts,
  type RecogniserPath,
} from '../../../../shared/properties/voice/serverRecogniser';
import type { DictationLanguage, WhisperModelId } from '../../../../shared/properties/voice/whisperModels';
import type { WorkerFailure } from '../../../../shared/properties/voice/whisperWorkerProtocol';
import type { Transcript, VadHost, WhisperHost } from './whisperEngine';

const FAILURE_OF_REPLY: { readonly [Failure in WorkerFailure]: EngineFailure } = {
  backendUnavailable: 'backendUnavailable',
  modelMissing: 'modelMissing',
  modelCorrupt: 'modelCorrupt',
  outOfMemory: 'engineCrashed',
  failed: 'engineCrashed',
};

/** A request to the server, as little of `fetch` as this needs, so a test can stand in for it. */
export type RecogniserFetch = (
  address: string,
  init: { readonly method: 'GET' | 'POST'; readonly body?: Uint8Array<ArrayBuffer>; readonly signal: AbortSignal },
) => Promise<Response>;

/** The server's recogniser as the live loop sees a worker. The server ends its process by itself; nothing is released here. */
export function createServerHost(send: RecogniserFetch): WhisperHost {
  let loaded: WhisperModelId | undefined;
  // One call with its time bound: a server that does not answer within it is `engineStuck`, as a stuck worker is.
  const call = async (address: string, boundMs: number, body?: Uint8Array<ArrayBuffer>): Promise<Result<unknown, EngineFailure>> => {
    const bound = new AbortController();
    const timer = setTimeout(() => bound.abort(), boundMs);
    try {
      const answer = await send(address, { method: 'POST', signal: bound.signal, ...(body === undefined ? {} : { body }) });
      if (!answer.ok) {
        // 501: this server recognises nothing. Anything else is a server that is not the one this page was built with.
        return err('backendUnavailable');
      }
      const reply: unknown = await answer.json();
      return ok(reply);
    } catch {
      return err(bound.signal.aborted ? 'engineStuck' : 'engineCrashed');
    } finally {
      clearTimeout(timer);
    }
  };
  return {
    isWarm: (model) => loaded === model,
    load: async (model) => {
      const answered = await call(`${DICTATION_ROUTES.load}?model=${model}`, DICTATION_LIMITS.modelLoadMsMax);
      if (!answered.ok) {
        loaded = undefined;
        return answered;
      }
      const reply = parseLoadReply(answered.value);
      loaded = reply.kind === 'loaded' ? model : undefined;
      return reply.kind === 'loaded' ? ok(undefined) : err(FAILURE_OF_REPLY[reply.failure]);
    },
    transcribe: async (audio, language: DictationLanguage): Promise<Result<Transcript, EngineFailure>> => {
      if (loaded === undefined) {
        return err('modelMissing');
      }
      // The samples as they lie in memory: the server is this computer, so its floats have the same byte order. Copied,
      // because a request's body is bytes of its own and the window may be a view of a larger buffer.
      const body = new Uint8Array(audio.byteLength);
      body.set(new Uint8Array(audio.buffer, audio.byteOffset, audio.byteLength));
      const answered = await call(`${DICTATION_ROUTES.transcribe}?model=${loaded}&language=${language}`, DICTATION_LIMITS.decodeMsMax, body);
      if (!answered.ok) {
        return answered;
      }
      const reply = parseTranscribeReply(answered.value);
      return reply.kind === 'transcribed' ? ok({ text: reply.text, language: reply.language, decodeMs: reply.decodeMs }) : err(FAILURE_OF_REPLY[reply.failure]);
    },
    release: () => undefined,
  };
}

export interface ChosenHostDeps {
  readonly page: WhisperHost;
  readonly server: WhisperHost;
  /** What the page and its server can do, asked when the first session starts and never before. */
  readonly facts: () => Promise<Pick<RecogniserFacts, 'server' | 'graphics'>>;
  /** What this browser measured before, and where it keeps what it measures now. */
  readonly measures: { readonly read: () => RecogniserFacts['measured']; readonly write: (measured: RecogniserFacts['measured']) => void };
  readonly nowMs: () => number;
}

/** Failures that are about the model's files, which both ways read from the same disk: the other way would fail the same. */
const SAME_EITHER_WAY: readonly EngineFailure[] = ['modelMissing', 'modelCorrupt'];

export interface ChosenHost extends WhisperHost {
  /** The way the session that is loading, or the last one that loaded, was given: settled as soon as it is chosen. */
  readonly way: () => Promise<RecogniserPath>;
}

/** The host a session gets: the page's worker or the server's process, chosen per session, each measured as it is used. */
export function createChosenHost(deps: ChosenHostDeps): ChosenHost {
  let facts: Promise<Pick<RecogniserFacts, 'server' | 'graphics'>> | undefined;
  let chosen: Promise<RecogniserPath> = Promise.resolve('page');
  let measured = deps.measures.read();
  let path: RecogniserPath | undefined;
  // A way that failed for its own reasons since the page loaded is not tried again until the page is.
  const broken = new Set<RecogniserPath>();
  const hostOf = (way: RecogniserPath): WhisperHost => (way === 'server' ? deps.server : deps.page);
  const other = (way: RecogniserPath): RecogniserPath => (way === 'server' ? 'page' : 'server');
  const note = (way: RecogniserPath, measure: PathMeasure): void => {
    measured = { ...measured, [way]: measure };
    deps.measures.write(measured);
  };

  const choose = async (): Promise<RecogniserPath> => {
    facts ??= deps.facts();
    const known = await facts;
    if (known.server === 'absent' || broken.has('server')) {
      return 'page';
    }
    return broken.has('page') ? 'server' : chooseRecogniser({ ...known, measured });
  };

  const loadOn = async (way: RecogniserPath, model: WhisperModelId): Promise<Result<void, EngineFailure>> => {
    const host = hostOf(way);
    const cold = !host.isWarm(model);
    const startedMs = deps.nowMs();
    const result = await host.load(model);
    if (cold && (result.ok || result.error === 'engineStuck')) {
      // A load that ran out of time is measured too: it is exactly the load nobody should be put through again.
      note(way, { loadMs: Math.round(deps.nowMs() - startedMs), realTimeFactor: measured[way]?.realTimeFactor ?? 0 });
    }
    return result;
  };

  return {
    isWarm: (model) => path !== undefined && hostOf(path).isWarm(model),
    load: async (model) => {
      // A way that holds the model is kept; otherwise each session chooses, by what the last ones measured.
      chosen = path !== undefined && hostOf(path).isWarm(model) ? Promise.resolve(path) : choose();
      const way = await chosen;
      path = way;
      const result = await loadOn(way, model);
      if (result.ok || SAME_EITHER_WAY.includes(result.error)) {
        return result;
      }
      broken.add(way);
      const known = await (facts ??= deps.facts());
      if (broken.has(other(way)) || (other(way) === 'server' && known.server === 'absent')) {
        return result;
      }
      console.warn(`[dictation] recognising in the ${way} failed (${result.error}); trying the ${other(way)}`);
      path = other(way);
      return loadOn(path, model);
    },
    transcribe: async (audio, language) => {
      if (path === undefined) {
        return err('modelMissing');
      }
      const way = path;
      const result = await hostOf(way).transcribe(audio, language);
      if (result.ok) {
        const factor = realTimeFactor(result.value.decodeMs, msOf(audio.length));
        const before = measured[way];
        // Half the last figure, half this one: one slow decode on a busy computer does not decide the next session alone.
        note(way, {
          loadMs: before?.loadMs ?? 0,
          realTimeFactor: before === undefined || before.realTimeFactor === 0 ? factor : (before.realTimeFactor + factor) / 2,
        });
      }
      return result;
    },
    release: () => {
      deps.page.release();
      deps.server.release();
    },
    way: () => chosen,
  };
}

/**
 * The voice detector for the way a session was given. The detector (Silero, vadWorker.ts) runs on the page's
 * WebAssembly runtime, the one the page's own recogniser runs on. A session whose words the server recognises loads
 * nothing of that runtime: it listens by loudness, as a session does whenever the detector cannot load
 * (whisperEngine.ts). The way is the one chosen when the session started: a session that moved to the other way
 * after a failure keeps what it began with.
 *
 * Measured in the desktop shell's webview (WebKitGTK 2.52.6, 2026-12-25), the server recognising a 4 s sentence:
 * with the detector loaded, 54 s from the press to the sentence in the box and 5.5 GB in the page's process; without
 * it, 6.7 s and 230 MB. The detector's answers were right and came on time, so what its presence costs there is not
 * known; running it in the server's recogniser process instead is the work that would give these sessions it back.
 */
export function detectorFor(host: Pick<ChosenHost, 'way'>, detector: VadHost): VadHost {
  return { ...detector, load: async (model) => ((await host.way()) === 'page' ? detector.load(model) : 'unavailable') };
}

const MEASURES_KEY = 'stacki.dictation.recogniser';

/** The measures in this browser's own storage: they are about this browser on this computer, so the server does not keep them. */
export function storedMeasures(storage: () => Pick<Storage, 'getItem' | 'setItem'>): ChosenHostDeps['measures'] {
  return {
    read: () => {
      try {
        const kept = storage().getItem(MEASURES_KEY);
        return kept === null ? {} : parseMeasures(JSON.parse(kept));
      } catch {
        return {}; // No storage, or not JSON: nothing measured.
      }
    },
    write: (measured) => {
      try {
        storage().setItem(MEASURES_KEY, JSON.stringify(measured));
      } catch {
        // A browser that keeps nothing measures again next time.
      }
    },
  };
}

/** What this page and its server can do. Asks the server one small question; a page with no server (Electron's window) asks nothing. */
export async function recogniserFacts(page: {
  readonly served: boolean;
  readonly fetch: RecogniserFetch;
  readonly navigator: object;
}): Promise<Pick<RecogniserFacts, 'server' | 'graphics'>> {
  const [server, graphics] = await Promise.all([page.served ? serverOffers(page.fetch) : 'absent', hasGraphicsAdapter(page.navigator)] as const);
  return { server, graphics };
}

async function serverOffers(send: RecogniserFetch): Promise<'offered' | 'absent'> {
  try {
    return (await send(DICTATION_ROUTES.offer, { method: 'GET', signal: AbortSignal.timeout(DICTATION_LIMITS.connectMsMax) })).ok ? 'offered' : 'absent';
  } catch {
    return 'absent';
  }
}

/** Whether the browser has WebGPU and an adapter for it: some offer the interface and have no graphics card they trust. */
async function hasGraphicsAdapter(navigator: object): Promise<'present' | 'absent'> {
  const graphics: unknown = Reflect.get(navigator, 'gpu');
  const request: unknown = typeof graphics === 'object' && graphics !== null ? Reflect.get(graphics, 'requestAdapter') : undefined;
  try {
    const adapter: unknown = typeof request === 'function' ? await Reflect.apply(request, graphics, []) : undefined;
    return adapter === undefined || adapter === null ? 'absent' : 'present';
  } catch {
    return 'absent';
  }
}
