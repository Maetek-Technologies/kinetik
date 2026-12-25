import { KinetikError } from '../errors';

export interface KeysetCursor {
  updatedAt: string;
  id: string;
}

interface TextEncoderLike {
  encode(input: string): Uint8Array;
}

interface TextDecoderLike {
  decode(input?: Uint8Array): string;
}

const runtimeGlobals = globalThis as unknown as {
  TextEncoder?: new () => TextEncoderLike;
  TextDecoder?: new (label?: string, options?: { fatal?: boolean }) => TextDecoderLike;
  btoa?: (data: string) => string;
  atob?: (data: string) => string;
};

const ISO_TIMESTAMP_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))$/;

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+={0,2}$/;

function isValidIsoTimestamp(value: string): boolean {
  const match = ISO_TIMESTAMP_PATTERN.exec(value);
  if (!match) {
    return false;
  }
  const parsedMs = Date.parse(value);
  if (!Number.isFinite(parsedMs)) {
    return false;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);

  let offsetMinutes = 0;
  if (match[8] !== 'Z') {
    const sign = match[9] === '-' ? -1 : 1;
    const offsetHours = Number(match[10]);
    const offsetMins = Number(match[11]);
    if (offsetHours > 23 || offsetMins > 59) {
      return false;
    }
    offsetMinutes = sign * (offsetHours * 60 + offsetMins);
  }

  const localWallClock = new Date(parsedMs + offsetMinutes * 60_000);
  return (
    localWallClock.getUTCFullYear() === year &&
    localWallClock.getUTCMonth() + 1 === month &&
    localWallClock.getUTCDate() === day &&
    localWallClock.getUTCHours() === hour &&
    localWallClock.getUTCMinutes() === minute &&
    localWallClock.getUTCSeconds() === second
  );
}

function invalidCursor(message = 'Malformed or invalid pagination cursor'): never {
  throw new KinetikError('INVALID_CURSOR', message);
}

function encodeBase64Url(input: string): string {
  const Encoder = runtimeGlobals.TextEncoder;
  const btoaFn = runtimeGlobals.btoa;
  if (!Encoder || !btoaFn) {
    throw new Error('TextEncoder and btoa are required for cursor encoding');
  }
  const bytes = new Encoder().encode(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoaFn(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function decodeBase64Url(cursor: string): string {
  if (typeof cursor !== 'string' || cursor.length === 0 || !BASE64URL_PATTERN.test(cursor)) {
    invalidCursor();
  }
  const unpadded = cursor.replace(/=+$/g, '');
  if (unpadded.length === 0 || unpadded.length % 4 === 1) {
    invalidCursor();
  }
  const Decoder = runtimeGlobals.TextDecoder;
  const atobFn = runtimeGlobals.atob;
  if (!Decoder || !atobFn) {
    throw new Error('TextDecoder and atob are required for cursor decoding');
  }
  const padLength = (4 - (unpadded.length % 4)) % 4;
  const base64 = unpadded.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(padLength);
  let binary: string;
  try {
    binary = atobFn(base64);
  } catch {
    invalidCursor();
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  try {
    return new Decoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    invalidCursor();
  }
}

export function encodeKeysetCursor(updatedAt: string, id: string): string {
  if (typeof updatedAt !== 'string' || !isValidIsoTimestamp(updatedAt)) {
    invalidCursor('Cursor updatedAt must be a valid ISO-8601 timestamp');
  }
  if (typeof id !== 'string' || id.trim().length === 0) {
    invalidCursor('Cursor id must be a non-empty string');
  }
  return encodeBase64Url(JSON.stringify({ t: updatedAt, i: id }));
}

export function decodeKeysetCursor(cursor: string): KeysetCursor {
  const json = decodeBase64Url(cursor);
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    invalidCursor();
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    invalidCursor();
  }
  const record = parsed as { t?: unknown; i?: unknown };
  if (typeof record.t !== 'string' || !isValidIsoTimestamp(record.t)) {
    invalidCursor();
  }
  if (typeof record.i !== 'string' || record.i.trim().length === 0) {
    invalidCursor();
  }
  return {
    updatedAt: record.t,
    id: record.i,
  };
}
