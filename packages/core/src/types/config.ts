import type { Patch } from "../produce/types.js";
import type { EncryptionKeyInput } from "./crypto.js";
import type { StorageCodec } from "./codec.js";

export type { StorageCodec } from "./codec.js";

/**
 * Strategy used to resolve conflicts between local state and incoming remote state.
 *
 * - `"lastWriteWins"`: The latest state unconditionally overwrites older state.
 * - `"custom"`: Delegates resolution to a user-provided `ConflictResolver` function.
 */
export type ConflictStrategy = "lastWriteWins" | "custom";

/**
 * Contextual information provided to a custom conflict resolver function.
 *
 * @template T - The state shape.
 */
export interface ConflictInfo<T> {
  /** The current local state. */
  readonly local: T;
  /** The incoming remote state received from server/peer. */
  readonly remote: T;
  /** The last known common base state successfully synchronized. */
  readonly base: T;
  /** Uncommitted / pending local patches that have not yet been synced. */
  readonly patches: readonly Patch[];
}

/**
 * Custom three-way conflict resolver function.
 *
 * @template T - The state shape.
 * @param info - Conflict context containing local, remote, base states and uncommitted patches.
 * @returns The resolved state to apply to the store.
 */
export type ConflictResolver<T> = (info: ConflictInfo<T>) => T;

/**
 * Details emitted when a conflict is resolved.
 */
export interface ConflictResolvedInfo {
  readonly strategy: ConflictStrategy;
  readonly storageKey: string;
}

import type { QuotaExceededHandler, QuotaExceededInfo } from "../storage/withQuotaGuard.js";

export type { QuotaExceededHandler, QuotaExceededInfo };

export interface SyncraftLogger {
  warn(message: string, ...args: unknown[]): void;
  error(message: string, ...args: unknown[]): void;
  info?(message: string, ...args: unknown[]): void;
  debug?(message: string, ...args: unknown[]): void;
}

export interface BaseSyncStoreConfig<T> {
  readonly storageKey: string;
  readonly initialState?: T | undefined;
  readonly maxOutboxSize?: number | undefined;
  readonly overflowStrategy?: OutboxOverflowStrategy | undefined;
  readonly onOverflow?: ((info: OutboxOverflowInfo) => void | Promise<void>) | undefined;
  /**
   * Optional storage codec used to encode all persisted state and outbox payloads at rest.
   * When provided, it takes precedence over `encryptionKey`.
   * @default undefined
   */
  readonly codec?: StorageCodec | undefined;
  /**
   * Optional Web Crypto encryption key or passphrase used to encrypt state at rest in IndexedDB using AES-GCM.
   * Accepts a CryptoKey (AES-GCM), a raw Uint8Array (16, 24, or 32 bytes), or a passphrase string.
   * @default undefined
   */
  readonly encryptionKey?: EncryptionKeyInput | undefined;
  /**
   * Option to retain outbox history (archive rather than delete) for audit purposes.
   * When enabled, synced entries are moved to a separate `outbox_archive` store.
   * @default false
   */
  readonly retainSyncedEntries?: boolean | undefined;
  /**
   * Conflict resolution strategy when reconciling incoming remote state.
   * @default "lastWriteWins"
   */
  readonly conflictStrategy?: ConflictStrategy | undefined;
  /**
   * Custom conflict resolver function required when `conflictStrategy` is set to `"custom"`.
   */
  readonly resolver?: ConflictResolver<T> | undefined;
  /**
   * Optional callback invoked whenever a state conflict is resolved.
   */
  readonly onConflictResolved?: ((info: ConflictResolvedInfo) => void) | undefined;
  /**
   * Optional callback invoked whenever IndexedDB storage quota is exceeded.
   */
  readonly onQuotaExceeded?: QuotaExceededHandler | undefined;
  /**
   * Optional callback invoked when an optimistic update is rolled back due to local persistence failure.
   */
  readonly onRollback?: ((error: Error, previousState: T | undefined) => void) | undefined;
  /**
   * Version of the persisted state shape. Bump it whenever a release changes
   * the shape in a way that requires a migration.
   * @default 1
   */
  readonly schemaVersion?: number | undefined;
  /**
   * Upgrade persisted state written with a different `schemaVersion`.
   *
   * The outbox is cleared after a successful migration because old patches
   * target the previous state shape.
   */
  readonly migrate?: ((persisted: unknown, fromVersion: number) => T) | undefined;
  /**
   * Injectable logger to replace hardcoded console logs.
   * @default console
   */
  readonly logger?: SyncraftLogger | undefined;
}


export type OutboxOverflowStrategy = "reject" | "dropOldest" | "forceFlush";

export interface OutboxOverflowInfo {
  readonly storageKey: string;
  readonly outboxSize: number;
  readonly maxOutboxSize: number;
  readonly strategy: OutboxOverflowStrategy;
}

export interface DocumentSyncStoreConfig<T> extends BaseSyncStoreConfig<T> {
  readonly storageMode?: "document" | undefined;
  readonly idField?: never | undefined;
}

export interface CollectionSyncStoreConfig<T> extends BaseSyncStoreConfig<T> {
  readonly storageMode: "collection";
  readonly idField: string;
}

export type SyncStoreConfig<T> = DocumentSyncStoreConfig<T> | CollectionSyncStoreConfig<T>;

