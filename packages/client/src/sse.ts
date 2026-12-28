import type { KinetikStreamEvent } from '@maetek/kinetik-core';
import { KinetikClientError } from './errors';
import type {
  FetchLike,
  SessionSubscription,
  StreamConnectionState,
  StreamSessionOptions,
} from './types';

export interface ParsedSseFrame {
  id?: string;
  event?: string;
  data: string;
}

export interface ParseSseChunkResult {
  frames: ParsedSseFrame[];
  remainder: string;
}

/**
 * Pure Web-Standard SSE chunk parser handling CRLF/LF normalization,
 * multi-line data fields, comments, and partial frame buffering.
 */
export function parseSseChunk(buffer: string, chunk: string): ParseSseChunkResult {
  const combined = (buffer + chunk).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const blocks = combined.split('\n\n');
  const remainder = blocks.pop() ?? '';
  const frames: ParsedSseFrame[] = [];

  for (const block of blocks) {
    if (block.length === 0) {
      continue;
    }

    let id: string | undefined;
    let event: string | undefined;
    const dataLines: string[] = [];

    for (const line of block.split('\n')) {
      if (line.length === 0 || line.startsWith(':')) {
        continue;
      }

      const colonIndex = line.indexOf(':');
      const field = colonIndex === -1 ? line : line.slice(0, colonIndex);
      let value = colonIndex === -1 ? '' : line.slice(colonIndex + 1);
      if (value.startsWith(' ')) {
        value = value.slice(1);
      }

      switch (field) {
        case 'id':
          id = value;
          break;
        case 'event':
          event = value;
          break;
        case 'data':
          dataLines.push(value);
          break;
      }
    }

    if (dataLines.length > 0) {
      frames.push({
        id,
        event,
        data: dataLines.join('\n'),
      });
    }
  }

  return { frames, remainder };
}

export interface SubscribeStreamParams {
  url: string;
  fetchImpl: FetchLike;
  buildHeaders: () => Promise<Record<string, string>>;
  options: StreamSessionOptions;
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted || ms <= 0) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };

    signal.addEventListener('abort', onAbort, { once: true });
  });
}

const DEFAULT_IDLE_TIMEOUT_MS = 45_000;

/**
 * A connection that lasted this long worked, even if nothing happened on it. Longer than a server
 * holds a feed open that it could not start (up to 4 s after the failure).
 */
const HEALTHY_CONNECTION_MS = 10_000;

export function subscribeToSessionStream(params: SubscribeStreamParams): SessionSubscription {
  const { url, fetchImpl, buildHeaders, options } = params;
  const initialRetryDelayMs = options.initialRetryDelayMs ?? 250;
  const maxRetryDelayMs = options.maxRetryDelayMs ?? 5000;
  const maxRetries = options.maxRetries;
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const useIdleWatchdog = Number.isFinite(idleTimeoutMs) && idleTimeoutMs > 0;

  const controller = new AbortController();
  let closed = false;
  let lastEventId = options.lastEventId;
  let currentState: StreamConnectionState | null = null;

  const emitState = (next: StreamConnectionState) => {
    if (currentState !== next) {
      currentState = next;
      options.onStateChange?.(next);
    }
  };

  const onExternalAbort = () => {
    closed = true;
    controller.abort();
  };

  if (options.signal) {
    if (options.signal.aborted) {
      closed = true;
      controller.abort();
    } else {
      options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const close = () => {
    if (closed) {
      return;
    }
    closed = true;
    controller.abort();
    options.signal?.removeEventListener('abort', onExternalAbort);
  };

  const run = async () => {
    let retryAttempt = 0;
    let totalReconnects = 0;

    while (!closed && !controller.signal.aborted) {
      emitState(totalReconnects === 0 ? 'connecting' : 'reconnecting');

      const attemptController = new AbortController();
      let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
      let watchdogTimer: ReturnType<typeof setTimeout> | null = null;
      let idleTimedOut = false;
      let openedAt: number | null = null;

      const clearWatchdog = () => {
        if (watchdogTimer !== null) {
          clearTimeout(watchdogTimer);
          watchdogTimer = null;
        }
      };

      const onOuterAbort = () => {
        clearWatchdog();
        attemptController.abort();
        if (activeReader !== null) {
          void activeReader.cancel().catch(() => {});
        }
      };

      if (controller.signal.aborted) {
        attemptController.abort();
      } else {
        controller.signal.addEventListener('abort', onOuterAbort, { once: true });
      }

      const resetWatchdog = () => {
        clearWatchdog();
        if (!useIdleWatchdog || closed || attemptController.signal.aborted) {
          return;
        }
        watchdogTimer = setTimeout(() => {
          watchdogTimer = null;
          if (closed || controller.signal.aborted) {
            return;
          }
          idleTimedOut = true;
          attemptController.abort();
          if (activeReader !== null) {
            void activeReader.cancel().catch(() => {});
          }
        }, idleTimeoutMs);
      };

      try {
        const headers = await buildHeaders();
        headers.Accept = 'text/event-stream';
        if (lastEventId) {
          headers['Last-Event-ID'] = lastEventId;
        }

        const response = await fetchImpl(url, {
          method: 'GET',
          headers,
          signal: attemptController.signal,
        });

        if (!response.ok) {
          let message = `SSE stream failed with status ${response.status}`;
          let code = 'STREAM_ERROR';
          try {
            const body = (await response.json()) as {
              error?: { code?: string; message?: string };
            };
            if (body.error?.message) {
              message = body.error.message;
            }
            if (body.error?.code) {
              code = body.error.code;
            }
          } catch {
            // Ignore non-JSON error body
          }
          throw new KinetikClientError({ status: response.status, code, message });
        }

        if (!response.body) {
          throw new KinetikClientError({
            status: 0,
            code: 'STREAM_UNSUPPORTED',
            message: 'Response body stream is unavailable',
          });
        }

        openedAt = Date.now();
        emitState('open');

        const reader = response.body.getReader();
        activeReader = reader;
        const decoder = new TextDecoder();
        let buffer = '';

        try {
          resetWatchdog();
          while (!closed && !attemptController.signal.aborted) {
            const result = await reader.read();
            if (result.done) {
              clearWatchdog();
              break;
            }
            resetWatchdog();

            const chunk = decoder.decode(result.value, { stream: true });
            const parsed = parseSseChunk(buffer, chunk);
            buffer = parsed.remainder;

            // A server that cannot build the stream answers 200 and then ends it, so a 200 alone does
            // not reset the growing delay: a frame does, or a connection that lasted.
            if (parsed.frames.length > 0) {
              retryAttempt = 0;
            }

            for (const frame of parsed.frames) {
              if (frame.id) {
                lastEventId = frame.id;
              }
              try {
                const event = JSON.parse(frame.data) as KinetikStreamEvent;
                options.onEvent(event);
              } catch (err) {
                options.onError?.(err);
              }
            }
          }
        } finally {
          clearWatchdog();
          activeReader = null;
          reader.releaseLock();
        }
      } catch (err) {
        if (closed || controller.signal.aborted) {
          break;
        }
        if (!idleTimedOut && isAbortError(err)) {
          break;
        }
        if (!idleTimedOut) {
          options.onError?.(err);
        }
        if (
          err instanceof KinetikClientError &&
          (err.status === 403 || err.status === 404) &&
          err.code !== 'STREAM_ERROR' &&
          err.code !== 'INVALID_RESPONSE' &&
          err.code !== 'REQUEST_FAILED'
        ) {
          break;
        }
      } finally {
        clearWatchdog();
        controller.signal.removeEventListener('abort', onOuterAbort);
      }

      if (closed || controller.signal.aborted) {
        break;
      }

      if (openedAt !== null && !idleTimedOut && Date.now() - openedAt >= HEALTHY_CONNECTION_MS) {
        retryAttempt = 0;
      }
      totalReconnects += 1;
      retryAttempt += 1;
      if (maxRetries !== undefined && totalReconnects > maxRetries) {
        break;
      }

      emitState('reconnecting');
      const delay = Math.min(maxRetryDelayMs, initialRetryDelayMs * 2 ** (retryAttempt - 1));
      // Up to a quarter shorter at random, so that clients cut off together do not return together.
      await sleep(delay * (1 - Math.random() / 4), controller.signal);
    }

    options.signal?.removeEventListener('abort', onExternalAbort);
    emitState('closed');
  };

  return {
    close,
    done: run(),
  };
}
