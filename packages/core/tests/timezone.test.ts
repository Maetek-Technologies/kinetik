import { describe, expect, it } from 'vitest';
import { isValidTimeZone } from '../src';

describe('isValidTimeZone', () => {
  it('accepts valid IANA time zone identifiers', () => {
    for (const tz of [
      'UTC',
      'America/Los_Angeles',
      'Pacific/Honolulu',
      'Europe/London',
      'Etc/UTC',
    ]) {
      expect(isValidTimeZone(tz), tz).toBe(true);
    }
  });

  it('rejects numeric offsets, empty/oversized values, whitespace, control chars, and unknown zones', () => {
    for (const tz of [
      '+05:00',
      '-08:00',
      '+0500',
      '+05',
      '',
      ' ',
      'America/Los Angeles',
      'UTC\n',
      'UTC\u0000',
      'A'.repeat(101),
      'Mars/Olympus',
    ]) {
      expect(isValidTimeZone(tz), JSON.stringify(tz)).toBe(false);
    }
  });
});
