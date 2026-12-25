import {
  type DroppedOfflineCommand,
  type FlushOfflineQueueOptions,
  type FlushResult,
  type OfflineCommandQueue,
  type OfflineQueueBridge,
  type OfflineSyncErrorKind,
  type QueueRecoveryNotice,
  type QueueStatus,
  type QueuedCommandKind,
  type QueuedOperatorCommand,
  type TauriInvokeFn,
  type TauriOfflineQueueBridge,
  classifyOfflineSyncError,
  createOfflineCommandQueue as createClientOfflineCommandQueue,
  createTauriOfflineQueueBridge,
  flushOfflineQueue,
  generateIdempotencyKey,
  isTauriRuntime,
} from '@maetek/kinetik-client';
import { invoke } from '@tauri-apps/api/core';

export {
  type DroppedOfflineCommand,
  type FlushOfflineQueueOptions,
  type FlushResult,
  type OfflineCommandQueue,
  type OfflineQueueBridge,
  type OfflineSyncErrorKind,
  type QueueRecoveryNotice,
  type QueueStatus,
  type QueuedCommandKind,
  type QueuedOperatorCommand,
  type TauriInvokeFn,
  type TauriOfflineQueueBridge,
  classifyOfflineSyncError,
  createTauriOfflineQueueBridge,
  flushOfflineQueue,
  generateIdempotencyKey,
  isTauriRuntime,
};

export const tauriQueueBridge: TauriOfflineQueueBridge = createTauriOfflineQueueBridge(invoke);

export function createOfflineCommandQueue(
  runtime: 'tauri' | 'web' = isTauriRuntime() ? 'tauri' : 'web',
): OfflineCommandQueue {
  return createClientOfflineCommandQueue(runtime === 'tauri' ? tauriQueueBridge : undefined);
}
