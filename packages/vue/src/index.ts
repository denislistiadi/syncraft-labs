/**
 * @module @syncraft-labs/vue
 *
 * Public API for the Syncraft Labs Vue integration.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * import { useSync } from "@syncraft-labs/vue";
 *
 * const { data, update, isHydrating } = useSync<TodoState>("todos", {
 *   initialState: { todos: [] },
 * });
 * </script>
 * ```
 */

export {
  useSync,
  destroyStore,
  _resetRegistry,
  VueStoreController,
  useNetworkStatus,
} from "./use-sync.js";
export { createSyncraft } from "./plugin.js";
export { SyncraftError, toSyncraftError, isQuotaExceededError } from "@syncraft-labs/core";
export type { UseSyncOptions, UseSyncReturn } from "./types.js";
export type { VueControllerState } from "./controller.js";
export type { UseNetworkStatusReturn } from "./use-network.js";
export type {
  SyncraftErrorSource,
  SyncraftErrorOptions,
  StorageCodec,
  OutboxAck,
  OutboxAckError,
  OutboxAckStatus,
  PushHandler,
  ConflictStrategy,
  ConflictInfo,
  ConflictResolver,
  ConflictResolvedInfo,
  QuotaExceededInfo,
  QuotaExceededHandler,
} from "@syncraft-labs/core";


