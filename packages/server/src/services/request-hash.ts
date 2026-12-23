import { canonicalJson } from '@maetek/kinetik-core';

/** Fingerprints who sent a request and its body, so a reused idempotency key can be detected. */
export async function hashRequest(userId: string, body: unknown): Promise<string> {
  const data = new TextEncoder().encode(`[${JSON.stringify(userId)},${canonicalJson(body)}]`);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
