// Writes the update feed for the archives of one release, each entry signed (desktop/update/signature.ts). The private
// key is read from WEBSTUDIO_UPDATE_SIGNING_KEY and goes nowhere else.
//
//   node desktop/scripts/signFeed.mts <version> <feed file> <platform>=<archive> [<platform>=<archive> …]
//
// The key pair is made once, and the file kept by whoever releases: `openssl genpkey -algorithm ed25519 -out update-key.pem`.

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { SIGNING_KEY_VARIABLE, signUpdate } from '../update/signature.ts';

async function sha512Of(file: string): Promise<string> {
  const hash = createHash('sha512');
  await pipeline(fs.createReadStream(file), hash);
  return hash.digest('hex');
}

const [version, feedFile, ...entries] = process.argv.slice(2);
const privateKey = process.env[SIGNING_KEY_VARIABLE];
if (version === undefined || feedFile === undefined || entries.length === 0 || privateKey === undefined || privateKey === '') {
  console.error(`usage: ${SIGNING_KEY_VARIABLE}=<PEM> node desktop/scripts/signFeed.mts <version> <feed file> <platform>=<archive>…`);
  process.exit(1);
}

const files: Record<string, { readonly url: string; readonly sha512: string; readonly signature: string }> = {};
for (const entry of entries) {
  const [platform, archive] = entry.split(/=(.*)/s);
  if (platform === undefined || platform === '' || archive === undefined || archive === '') {
    console.error(`not <platform>=<archive>: ${entry}`);
    process.exit(1);
  }
  const sha512 = await sha512Of(archive);
  // The archive is served from beside the feed.
  files[platform] = { url: path.basename(archive), sha512, signature: signUpdate(privateKey, { version, platform, sha512 }) };
}
fs.writeFileSync(feedFile, `${JSON.stringify({ version, files }, null, 2)}\n`);
