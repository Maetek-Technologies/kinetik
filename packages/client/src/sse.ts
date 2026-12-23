import type { KinetixStreamEvent } from '@maetek/kinetik-core';
import { KinetixClientError } from './errors';
import type { FetchLike, SessionSubscription, StreamSessionOptions } from './types';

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

export function subscribeToSessionStream(params: SubscribeStreamParams): SessionSubscription {
  const { url, fetchImpl, buildHeaders, options } = params;
  const initialRetryDelayMs = options.initialRetryDelayMs ?? 250;
  const maxRetryDelayMs = options.maxRetryDelayMs ?? 5000;
  const maxRetries = options.maxRetries;

  const controller = new AbortController();
  let closed = false;
  let lastEventId = options.lastEventId;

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
      options.onStateChange?.(totalReconnects === 0 ? 'connecting' : 'reconnecting');

      try {
        const headers = await buildHeaders();
        headers.Accept = 'text/event-stream';
        if (lastEventId) {
          headers['Last-Event-ID'] = lastEventId;
        }

        const response = await fetchImpl(url, {
          method: 'GET',
          headers,
          signal: controller.signal,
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
          throw new KinetixClientError({ status: response.status, code, message });
        }

        if (!response.body) {
          throw new KinetixClientError({
            status: 0,
            code: 'STREAM_UNSUPPORTED',
            message: 'Response body stream is unavailable',
          });
        }

        retryAttempt = 0;
        options.onStateChange?.('open');

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        try {
          while (!closed && !controller.signal.aborted) {
            const result = await reader.read();
            if (result.done) {
              break;
            }
            const chunk = decoder.decode(result.value, { stream: true });
            const parsed = parseSseChunk(buffer, chunk);
            buffer = parsed.remainder;

            for (const frame of parsed.frames) {
              if (frame.id) {
                lastEventId = frame.id;
              }
              try {
                const event = JSON.parse(frame.data) as KinetixStreamEvent;
                options.onEvent(event);
              } catch (err) {
                options.onError?.(err);
              }
            }
          }
        } finally {
          reader.releaseLock();
        }
      } catch (err) {
        if (closed || controller.signal.aborted || isAbortError(err)) {
          break;
        }
        options.onError?.(err);
      }

      if (closed || controller.signal.aborted) {
        break;
      }

      totalReconnects += 1;
      retryAttempt += 1;
      if (maxRetries !== undefined && totalReconnects > maxRetries) {
        break;
      }

      options.onStateChange?.('reconnecting');
      const delay = Math.min(maxRetryDelayMs, initialRetryDelayMs * 2 ** (retryAttempt - 1));
      await sleep(delay, controller.signal);
    }

    options.signal?.removeEventListener('abort', onExternalAbort);
    options.onStateChange?.('closed');
  };

  return {
    close,
    done: run(),
  };
}
