// The update feed's signature: Ed25519 from Node's own `crypto`. The public key ships in the app (`app.json`), the
// private one stays with whoever releases and is read from an environment variable at that moment
// (`desktop/scripts/signFeed.mts`); it is never written down here.
//
// What is signed is the version, the system and the archive's SHA-512 together, so a signed archive cannot be offered
// as another version or to another system, and the hash check of the download carries the signature over to the bytes.

import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';

/** The variable that holds the private key (PKCS #8, PEM) while releasing. */
export const SIGNING_KEY_VARIABLE = 'WEBSTUDIO_UPDATE_SIGNING_KEY';

export interface SignedFacts {
  readonly version: string;
  /** `linux-x64`, as the feed's `files` names it. */
  readonly platform: string;
  readonly sha512: string;
}

function signedBytes({ version, platform, sha512 }: SignedFacts): Buffer {
  return Buffer.from(`webstudio-update\n${version}\n${platform}\n${sha512}\n`, 'utf8');
}

export function signUpdate(privateKey: string, facts: SignedFacts): string {
  return sign(undefined, signedBytes(facts), createPrivateKey(privateKey)).toString('base64');
}

/** False for a signature of anything else, by any other key, and for a key or signature that cannot be read. */
export function isSignedUpdate(publicKey: string, facts: SignedFacts, signature: string): boolean {
  try {
    const key = createPublicKey(publicKey);
    return key.asymmetricKeyType === 'ed25519' && verify(undefined, signedBytes(facts), key, Buffer.from(signature, 'base64'));
  } catch {
    return false;
  }
}

/** The public half of a private key, as the app carries it (SPKI, PEM). */
export function publicKeyOf(privateKey: string): string {
  return createPublicKey(createPrivateKey(privateKey)).export({ type: 'spki', format: 'pem' }).toString();
}
