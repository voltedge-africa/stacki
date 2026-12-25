// Another origin's public picture for the canvas's drawing of itself (previewProxy.ts `readPicture`): through the app's
// one guarded fetch (docs/safe-fetch.md), so the address, which the previewed site chose, never reaches this computer
// or its network, and what comes back is a picture by its first bytes.
import { SAFE_FETCH_LIMITS, safeFetch } from '../lib/safeFetch/safeFetch';

export async function readRemotePicture(address: string): Promise<{ readonly mediaType: string; readonly body: Uint8Array } | undefined> {
  const reply = await safeFetch({
    url: address,
    expect: 'image',
    redirects: 'follow',
    statuses: 'success',
    body: { mode: 'whole', bytesMax: SAFE_FETCH_LIMITS.bodyBytesMax },
    secretHeaders: [],
    reach: 'public',
    timeoutMs: SAFE_FETCH_LIMITS.totalTimeoutMs,
  });
  return reply.ok && reply.value.mediaType !== undefined ? { mediaType: reply.value.mediaType, body: reply.value.body } : undefined;
}
