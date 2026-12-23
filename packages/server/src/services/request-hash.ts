function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, entry]) => [key, canonicalize(entry)]);
  }
  return value;
}

/** Fingerprints who sent a request and its body, so a reused idempotency key can be detected. */
export async function hashRequest(userId: string, body: unknown): Promise<string> {
  const data = new TextEncoder().encode(JSON.stringify([userId, canonicalize(body)]));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
