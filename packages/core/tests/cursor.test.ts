import { describe, expect, it } from 'vitest';
import { KinetikError, decodeKeysetCursor, encodeKeysetCursor } from '../src';

describe('keyset cursor encoding and decoding', () => {
  it('round-trips ISO timestamps and arbitrary non-empty IDs via URL-safe base64url', () => {
    const cursor = encodeKeysetCursor('2026-12-24T12:34:56.789Z', 'sess_abc-123_🚀');
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeKeysetCursor(cursor)).toEqual({
      updatedAt: '2026-12-24T12:34:56.789Z',
      id: 'sess_abc-123_🚀',
    });

    const offsetCursor = encodeKeysetCursor('2026-12-24T01:30:00+05:30', 'sess_offset');
    expect(decodeKeysetCursor(offsetCursor)).toEqual({
      updatedAt: '2026-12-24T01:30:00+05:30',
      id: 'sess_offset',
    });
  });

  it('throws KinetikError(INVALID_CURSOR) on invalid timestamps, empty IDs, or malformed payloads', () => {
    expect(() => encodeKeysetCursor('not-an-iso-date', 'sess_1')).toThrowError(KinetikError);
    expect(() => encodeKeysetCursor('2026-02-30T12:00:00.000Z', 'sess_1')).toThrowError(
      KinetikError,
    );
    expect(() => encodeKeysetCursor('2026-12-24T12:00:00.000Z', '')).toThrowError(KinetikError);
    expect(() => encodeKeysetCursor('2026-12-24T12:00:00.000Z', '   ')).toThrowError(KinetikError);

    for (const malformed of ['', '%%%bad%%%', 'abcde', 'e30', 'W10']) {
      try {
        decodeKeysetCursor(malformed);
        expect.unreachable(`Expected "${malformed}" to fail`);
      } catch (err) {
        expect(err).toBeInstanceOf(KinetikError);
        expect((err as KinetikError).code).toBe('INVALID_CURSOR');
      }
    }
  });
});
