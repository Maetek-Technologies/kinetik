export interface SseFramePayload {
  id: string;
  type: string;
  timestamp: string;
  sessionId: string;
  tenantId: string;
  data: Record<string, unknown>;
}

export interface SseStreamWriter {
  sendEvent: (event: SseFramePayload) => void;
  /** A stream-level frame without an SSE `id:` line, so it never becomes a `Last-Event-ID`. */
  sendNotice: (event: SseFramePayload) => void;
  sendComment: (comment: string) => void;
  close: () => void;
}

function formatSseFrame(event: SseFramePayload, withId = true): string {
  const payload = JSON.stringify(event);
  return `${withId ? `id: ${event.id}\n` : ''}event: ${event.type}\ndata: ${payload}\n\n`;
}

export function createSseResponse(
  reqSignal: AbortSignal,
  keepAliveMs: number,
  subscribe: (writer: SseStreamWriter) => () => void,
): Response {
  const encoder = new TextEncoder();
  let unsubscribe: (() => void) | null = null;
  let keepAliveTimer: ReturnType<typeof setInterval> | null = null;
  let onAbort: (() => void) | null = null;
  let closed = false;

  const cleanup = () => {
    closed = true;
    if (keepAliveTimer !== null) {
      clearInterval(keepAliveTimer);
      keepAliveTimer = null;
    }
    if (onAbort !== null) {
      reqSignal.removeEventListener('abort', onAbort);
      onAbort = null;
    }
    if (unsubscribe !== null) {
      const unsub = unsubscribe;
      unsubscribe = null;
      unsub();
    }
  };

  const stream = new ReadableStream<Uint8Array>({
    start: (controller) => {
      const enqueueRaw = (raw: string) => {
        if (closed) {
          return;
        }
        try {
          controller.enqueue(encoder.encode(raw));
        } catch {
          cleanup();
        }
      };

      const writer: SseStreamWriter = {
        sendEvent: (event) => enqueueRaw(formatSseFrame(event)),
        sendNotice: (event) => enqueueRaw(formatSseFrame(event, false)),
        sendComment: (comment) => enqueueRaw(`: ${comment}\n\n`),
        close: () => {
          cleanup();
          try {
            controller.close();
          } catch {
            // stream already closed
          }
        },
      };

      unsubscribe = subscribe(writer);
      if (closed) {
        cleanup();
        return;
      }

      if (reqSignal.aborted) {
        cleanup();
        try {
          controller.close();
        } catch {
          // stream already closed
        }
        return;
      }

      onAbort = () => {
        cleanup();
        try {
          controller.close();
        } catch {
          // stream already closed
        }
      };
      reqSignal.addEventListener('abort', onAbort, { once: true });

      if (Number.isFinite(keepAliveMs) && keepAliveMs > 0) {
        const timer = setInterval(() => {
          writer.sendComment('keep-alive');
        }, keepAliveMs);
        (timer as unknown as { unref?: () => void }).unref?.();
        keepAliveTimer = timer;
      }
    },
    cancel: () => {
      cleanup();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}
