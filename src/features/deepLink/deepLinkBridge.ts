// The renderer's calls about `webstudio://` links (shared/ipc/deepLinkChannel.ts). Every reply is parsed before it
// reaches a component; a reply that is not the contract's shape is a failure, never trusted.
// What the start screen asks on its own passes its payload as it is (typed by the contract, checked by the server):
// reading the parsers for it would cost every start (src/ipc/payloads.ts).
import { parsedPayload } from '../../ipc/payloads';
import type { Parser } from '../../../shared/core/boundary';
import type { Result } from '../../../shared/core/result';
import {
  parseDeepLinkMessage,
  parseDeepLinkMessages,
  parseDeepLinkOutcome,
  parseProjectOpenLink,
  type DeepLinkAnswer,
  type DeepLinkMessage,
} from '../../../shared/ipc/deepLinkChannel';
import { failureOf } from '../../lib/cleanError';

async function deepLinkRequest<Value>(parse: Parser<Value>, invoke: () => Promise<unknown>): Promise<Result<Value, string>> {
  try {
    return { ok: true, value: parse(await invoke()) };
  } catch (error: unknown) {
    return failureOf(error);
  }
}

/** What waited while no page listened: the offer still up, and the newest notice. */
export function takeDeepLinks() {
  return deepLinkRequest(parseDeepLinkMessages, () => window.avb.takeDeepLinks(undefined));
}

/** A message main sends while the page listens. */
export function subscribeDeepLinks(receive: (message: DeepLinkMessage) => void): () => void {
  return window.avb.onDeepLink((input) => receive(parseDeepLinkMessage(input)));
}

/** Open or Cancel for the offer main made; what happened. */
export function answerDeepLink(id: string, answer: DeepLinkAnswer) {
  return deepLinkRequest(parseDeepLinkOutcome, async () => window.avb.answerDeepLink(await parsedPayload('deepLink:answer', { id, answer })));
}

/** The open project's own link, landing on `page` when it is a page a link may name. */
export function readProjectOpenLink(page: string | undefined) {
  return deepLinkRequest(parseProjectOpenLink, async () =>
    window.avb.projectOpenLink(await parsedPayload('deepLink:projectLink', page === undefined ? {} : { page })),
  );
}
