import type { KinetixClient, PublishTelemetryRequest } from '@maetek/kinetik-client';
import { invoke } from '@tauri-apps/api/core';

export interface QueuedOperatorCommand {
  idempotencyKey: string;
  sessionId: string;
  kind: 'transition' | 'telemetry';
  event?: string;
  payload: Record<string, unknown>;
  createdAt: string;
  attempts: number;
}

export interface OfflineCommandQueue {
  enqueue(command: QueuedOperatorCommand): Promise<QueuedOperatorCommand>;
  list(): Promise<QueuedOperatorCommand[]>;
  ack(idempotencyKey: string): Promise<boolean>;
  clear(): Promise<number>;
}

export interface FlushResult {
  flushed: number;
  remaining: number;
  error?: string;
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export function generateIdempotencyKey(): string {
  const globalCrypto = globalThis.crypto;
  if (globalCrypto && typeof globalCrypto.randomUUID === 'function') {
    return globalCrypto.randomUUID();
  }
  return `op_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function createOfflineCommandQueue(
  runtime: 'tauri' | 'web' = isTauriRuntime() ? 'tauri' : 'web',
): OfflineCommandQueue {
  if (runtime === 'tauri') {
    return {
      enqueue: (command) =>
        invoke<QueuedOperatorCommand>('plugin:kinetix|enqueue_command', { command }),
      list: () => invoke<QueuedOperatorCommand[]>('plugin:kinetix|list_commands'),
      ack: (idempotencyKey) => invoke<boolean>('plugin:kinetix|ack_command', { idempotencyKey }),
      clear: () => invoke<number>('plugin:kinetix|clear_commands'),
    };
  }

  let items: QueuedOperatorCommand[] = [];

  return {
    enqueue: async (command) => {
      const existing = items.find((entry) => entry.idempotencyKey === command.idempotencyKey);
      if (existing) {
        return { ...existing };
      }
      const copy = { ...command, payload: { ...command.payload } };
      items = [...items, copy];
      return { ...copy };
    },
    list: async () => items.map((entry) => ({ ...entry, payload: { ...entry.payload } })),
    ack: async (idempotencyKey) => {
      const before = items.length;
      items = items.filter((entry) => entry.idempotencyKey !== idempotencyKey);
      return items.length !== before;
    },
    clear: async () => {
      const count = items.length;
      items = [];
      return count;
    },
  };
}

export async function flushOfflineQueue(
  queue: OfflineCommandQueue,
  client: KinetixClient,
): Promise<FlushResult> {
  const pending = await queue.list();
  let flushed = 0;

  for (const command of pending) {
    try {
      if (command.kind === 'transition') {
        if (!command.event) {
          await queue.ack(command.idempotencyKey);
          continue;
        }
        await client.dispatchEvent(
          command.sessionId,
          { event: command.event, payload: command.payload },
          { idempotencyKey: command.idempotencyKey },
        );
      } else {
        await client.publishTelemetry(
          command.sessionId,
          command.payload as unknown as PublishTelemetryRequest,
          { idempotencyKey: command.idempotencyKey },
        );
      }
      await queue.ack(command.idempotencyKey);
      flushed += 1;
    } catch (err) {
      const remaining = (await queue.list()).length;
      return {
        flushed,
        remaining,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  return { flushed, remaining: (await queue.list()).length };
}
