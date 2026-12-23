function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, entry]) => [key, canonicalize(entry)]);
  }
  return value;
}

/** Serializes JSON data for comparison: key order and undefined properties make no difference. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}
