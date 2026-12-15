import type { SyncListener } from "../types/index.js";
import type { SyncStoreConfig, SyncraftLogger } from "../types/config.js";
import type { IDBPDatabase } from "idb";

export interface StoreContext<T extends Record<string, unknown>> {
  storageKey: string;
  config: SyncStoreConfig<T>;
  initialState: T | undefined;
  storageMode: "document" | "collection";
  idField?: string | undefined;
  maxOutboxSize: number;
  overflowStrategy: "reject" | "dropOldest" | "forceFlush";
  onOverflow: SyncStoreConfig<T>["onOverflow"];
  onQuotaExceeded: SyncStoreConfig<T>["onQuotaExceeded"];
  onRollback: SyncStoreConfig<T>["onRollback"];
  retainSyncedEntries: boolean;
  logger: SyncraftLogger;
  memoryState: T | undefined;
  listeners: Set<SyncListener<T>>;
  outboxListeners: Set<() => void>;
  db: IDBPDatabase<unknown> | null;
  cryptoKey: CryptoKey | null;
  isHydrated: boolean;
  isDestroyed: boolean;
  hasWarnedPreHydration: boolean;
  hydrationPromise: Promise<T | undefined> | null;
  channel: BroadcastChannel | null;
  getMonotonicTimestamp: () => number;
  writeMutex: Promise<void>;
  purgeEpoch: number;
  isPurging: boolean;
  purgeListeners: Set<() => void>;
}

export function createStoreContext<T extends Record<string, unknown>>(
  config: SyncStoreConfig<T>,
  getMonotonicTimestamp: () => number,
): StoreContext<T> {
  return {
    storageKey: config.storageKey,
    config,
    initialState: config.initialState,
    storageMode: config.storageMode ?? "document",
    idField: config.storageMode === "collection" ? config.idField : undefined,
    maxOutboxSize: config.maxOutboxSize ?? 1000,
    overflowStrategy: config.overflowStrategy ?? "reject",
    onOverflow: config.onOverflow,
    onQuotaExceeded: config.onQuotaExceeded,
    onRollback: config.onRollback,
    retainSyncedEntries: config.retainSyncedEntries ?? false,
    logger: config.logger ?? console,
    memoryState: undefined,
    listeners: new Set(),
    outboxListeners: new Set(),
    db: null,
    cryptoKey: null,
    isHydrated: false,
    isDestroyed: false,
    hasWarnedPreHydration: false,
    hydrationPromise: null,
    channel: null,
    getMonotonicTimestamp,
    writeMutex: Promise.resolve(),
    purgeEpoch: 0,
    isPurging: false,
    purgeListeners: new Set(),
  };
}

