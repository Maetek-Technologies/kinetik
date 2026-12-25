import {
  type DroppedOfflineCommand,
  type FlushOfflineQueueOptions,
  type FlushResult,
  type OfflineCommandQueue,
  type OfflineQueueBridge,
  type OfflineSyncErrorKind,
  type QueuedCommandKind,
  type QueuedOperatorCommand,
  classifyOfflineSyncError,
  createOfflineCommandQueue as createClientOfflineCommandQueue,
  flushOfflineQueue,
  generateIdempotencyKey,
} from '@maetek/kinetik-client';
import { invoke } from '@tauri-apps/api/core';

export {
  type DroppedOfflineCommand,
  type FlushOfflineQueueOptions,
  type FlushResult,
  type OfflineCommandQueue,
  type OfflineQueueBridge,
  type OfflineSyncErrorKind,
  type QueuedCommandKind,
  type QueuedOperatorCommand,
  classifyOfflineSyncError,
  flushOfflineQueue,
  generateIdempotencyKey,
};

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

const tauriQueueBridge: OfflineQueueBridge = {
  enqueue: (command) =>
    invoke<QueuedOperatorCommand>('plugin:kinetik|enqueue_command', { command }),
  list: () => invoke<QueuedOperatorCommand[]>('plugin:kinetik|list_commands'),
  ack: (idempotencyKey) => invoke<boolean>('plugin:kinetik|ack_command', { idempotencyKey }),
  recordAttempt: (idempotencyKey, lastError) =>
    invoke<QueuedOperatorCommand | null>('plugin:kinetik|record_command_attempt', {
      idempotencyKey,
      lastError: lastError ?? null,
    }),
  clear: () => invoke<number>('plugin:kinetik|clear_commands'),
};

export function createOfflineCommandQueue(
  runtime: 'tauri' | 'web' = isTauriRuntime() ? 'tauri' : 'web',
): OfflineCommandQueue {
  return createClientOfflineCommandQueue(runtime === 'tauri' ? tauriQueueBridge : undefined);
}
