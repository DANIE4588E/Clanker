import { CryptoDigestAlgorithm, digestStringAsync } from 'expo-crypto';
import { sha256Hex } from '@/lib/remote/signing';

/**
 * Hashing for sync, off the JS thread where it pays: the pure-JS SHA-256 is fine for short strings
 * but a whole workspace listing through it holds up the app for a while on a phone. Big texts go to
 * the platform's hasher, which runs off the JS thread — the same split lib/remote/signing's client
 * makes for request bodies.
 */

/** Below this, the pure-JS hash is quicker than the native call. */
const NATIVE_TEXT = 4096;

/** The SHA-256 of some text, hex. Native for big texts, so a big listing doesn't stall the app. */
export async function sha256HexText(text: string): Promise<string> {
  if (text.length < NATIVE_TEXT) return sha256Hex(text);
  return (await digestStringAsync(CryptoDigestAlgorithm.SHA256, text)).toLowerCase();
}
