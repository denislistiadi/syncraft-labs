import { produceWithPatches, type Patch } from "../produce/index.js";
import { compactOutbox as compactOutboxFn } from "../compact.js";
import { isDevMode, deepFreeze, assertNoCycles, validateStateShape } from "../guards/index.js";
import type { DraftUpdater, OutboxEntry, ArchivedOutboxEntry, SyncListener, SyncStore, SyncStoreConfig, Unsubscribe } from "../types/index.js";
import { closeDB, countOutbox, deleteSyncDB, openSyncDB, readOutbox, readState, writeState, readCollectionState, writeCollectionState, clearOutbox as clearOutboxStorage, archiveOutbox, readArchivedOutbox, clearArchivedOutbox as clearArchivedOutboxStorage, readSchemaVersion, writeSchemaVersion } from "../storage.js";
import { SyncraftError } from "../errors.js";
import { createMonotonicClock, generateId } from "../utils/id.js";
import { enforceOutboxLimit } from "./outboxGuard.js";
import * as persistence from "./persistence.js";
import { createStoreContext } from "./context.js";
import { createBroadcaster } from "./broadcast.js";
import { withQuotaGuard } from "../storage/withQuotaGuard.js";
import type { IDBPDatabase } from "idb";
import { resolveCryptoKey } from "../crypto/index.js";
import type { StorageCodec } from "../types/codec.js";
import { createCryptoKeyCodec } from "../storage/state.js";


export function createSyncStore<T extends Record<string, unknown>>(config: SyncStoreConfig<T>): SyncStore<T> {
  const { storageKey } = config;
  if (config.initialState !== undefined && isDevMode()) {
    assertNoCycles(config.initialState, `initialState for store "${storageKey}"`);
    validateStateShape(config.initialState, `initialState for store "${storageKey}"`, [], new WeakSet(), config.logger ?? console);
  }
  let processedInitialState: T | undefined = config.initialState;
  if (processedInitialState !== undefined && isDevMode()) {
    processedInitialState = deepFreeze(processedInitialState);
  }
  const ctx = createStoreContext<T>(config, createMonotonicClock());
  ctx.initialState = processedInitialState;

  if (config.codec && config.encryptionKey) {
    ctx.logger.warn(
      `[Syncraft Labs] Both "codec" and "encryptionKey" were provided for store "${storageKey}". The "codec" option takes precedence and "encryptionKey" will be ignored.`,
    );
  }

  let activeCodec: StorageCodec | null = null;
  const resolveActiveCodec = async (): Promise<StorageCodec | null> => {
    if (activeCodec) return activeCodec;
    if (config.codec) {
      activeCodec = config.codec;
      return activeCodec;
    }
    if (config.encryptionKey) {
      const cryptoKey =
        ctx.cryptoKey ?? (await resolveCryptoKey(config.encryptionKey, storageKey));
      ctx.cryptoKey = cryptoKey;
      activeCodec = createCryptoKeyCodec(cryptoKey);
      return activeCodec;
    }
    return null;
  };

  if (ctx.storageMode === "collection" && !ctx.idField) throw new Error(`[Syncraft Labs] idField is required when storageMode is "collection" for store "${storageKey}".`);

  // Broadcast channel
  ctx.channel = createBroadcaster<T>(
    storageKey,
    (s) => {
      ctx.memoryState = s;
      notifyOutboxListeners();
    },
    (s) => notifyListeners(s),
    handlePurgeRequest,
    () => ctx.isPurging,
  );

  function notifyListeners(state: T | undefined): void {
    ctx.listeners.forEach((listener) => listener(state as T));
  }
  function notifyOutboxListeners(): void {
    ctx.outboxListeners.forEach((listener) => listener());
  }
  function notifyPurgeListeners(): void {
    ctx.purgeListeners.forEach((listener) => listener());
  }
  function handlePurgeRequest(): void {
    if (ctx.isDestroyed) return;
    ctx.purgeEpoch++;
    if (ctx.db !== null) {
      closeDB(ctx.db);
      ctx.db = null;
    }
    ctx.memoryState = undefined;
    ctx.cryptoKey = null;
    activeCodec = null;
    ctx.isHydrated = false;
    ctx.hasWarnedPreHydration = false;
    notifyListeners(undefined);
    notifyOutboxListeners();
    notifyPurgeListeners();
  }
  function assertNotDestroyed(): void {
    if (ctx.isDestroyed) throw new Error(`[Syncraft Labs] Store "${storageKey}" has been destroyed. Create a new store instance if you need to continue using this key.`);
  }
  function assertDB(): IDBPDatabase<unknown> {
    if (ctx.db === null) throw new Error(`[Syncraft Labs] Store "${storageKey}" database is not initialized. Call hydrate() before performing operations.`);
    return ctx.db;
  }

  const acquireLock = (): Promise<() => void> => {
    let resolver: () => void;
    const next = new Promise<void>((r) => { resolver = r; });
    const current = ctx.writeMutex;
    ctx.writeMutex = ctx.writeMutex.then(() => next);
    return current.then(() => resolver);
  };

  // set() invokes onOverflow while it owns the write lock, and the documented
  // "forceFlush" callback calls clearOutbox(). That nested call must not wait
  // on the lock it is already inside, so allow it only while the forceFlush
  // callback runs. Every re-entrant clear is tracked so set() waits for it
  // before verifying the limit and persisting the next state.
  let forceFlushBypassActive = false;
  const pendingForceFlushClears = new Set<Promise<void>>();

  const runWithForceFlushBypass = async (
    fn: () => void | Promise<void>,
  ): Promise<void> => {
    forceFlushBypassActive = true;
    try {
      await fn();
    } finally {
      // Close the bypass before waiting for tracked clears so external
      // clearOutbox() calls made while settlement is pending still queue on
      // the write lock.
      forceFlushBypassActive = false;
      await Promise.allSettled(Array.from(pendingForceFlushClears));
    }
  };

  const clearOutboxStorageForIds = async (
    currentDB: IDBPDatabase<unknown>,
    ids: readonly string[],
  ): Promise<void> => {
    if (ctx.retainSyncedEntries) {
      await archiveOutbox(currentDB, ids, activeCodec);
    } else {
      await clearOutboxStorage(currentDB, ids);
    }
    notifyOutboxListeners();
  };

  const store: SyncStore<T> = {
    async get(): Promise<T | undefined> {
      assertNotDestroyed();
      if (ctx.memoryState !== undefined) return ctx.memoryState;
      if (ctx.db !== null) {
        const persisted =
          ctx.storageMode === "collection"
            ? await readCollectionState<T>(ctx.db, activeCodec)
            : await readState<T>(ctx.db, activeCodec);
        if (persisted !== undefined) {
          ctx.memoryState = isDevMode() ? deepFreeze(persisted) : persisted;
          return ctx.memoryState;
        }
      }
      return ctx.initialState;
    },
    getSnapshot(): T | undefined {
      if (!ctx.isHydrated && !ctx.isDestroyed && !ctx.hasWarnedPreHydration && isDevMode()) {
        ctx.hasWarnedPreHydration = true;
        ctx.logger.warn(`[Syncraft Labs] getSnapshot() called on store "${storageKey}" before hydrate() completed. This usually means the store hasn't finished loading from IndexedDB yet. Did you forget to await store.hydrate() or use the isHydrating state in your UI?`);
      }
      return ctx.memoryState;
    },
    async set(updater: DraftUpdater<T>): Promise<void> {
      assertNotDestroyed();
      const release = await acquireLock();
      try {
        const epoch = ctx.purgeEpoch;
        const currentDB = assertDB();
        const baseState = ctx.memoryState ?? ctx.initialState;
        let nextState: T;
        let patches: Patch[];
        let inversePatches: Patch[];
        if (baseState === undefined) {
          try {
            const result = updater(undefined as unknown as T);
            if (result === undefined) throw new Error("No replacement state returned");
            nextState = result;
          } catch {
            throw new Error(`[Syncraft Labs] Cannot call set() on store "${storageKey}" - no state exists. Either provide an initialState in the config, call hydrate() first, or ensure the store has been populated via a fetcher.`);
          }
          patches = [{ op: "replace", path: [], value: nextState }];
          inversePatches = [{ op: "replace", path: [], value: undefined }];
        } else {
          const [producedState, producedPatches, producedInverse] = produceWithPatches(baseState, updater) as [T, Patch[], Patch[]];
          nextState = producedState;
          patches = producedPatches;
          inversePatches = producedInverse;
        }
        if (nextState === baseState) return;
        await enforceOutboxLimit(
          currentDB,
          storageKey,
          ctx.maxOutboxSize,
          ctx.overflowStrategy,
          ctx.onOverflow,
          ctx.logger,
          runWithForceFlushBypass,
        );
        if (ctx.purgeEpoch !== epoch || ctx.db === null) return;
        const previousState = baseState;
        const nextMemoryState = isDevMode() ? deepFreeze(nextState) : nextState;
        ctx.memoryState = nextMemoryState;
        notifyListeners(ctx.memoryState);
        if (ctx.channel) ctx.channel.postMessage({ type: "SYNCRAFT_STATE_UPDATE", snapshot: ctx.memoryState });
        try {
          const outboxEntry: OutboxEntry<T> = { id: generateId(), timestamp: ctx.getMonotonicTimestamp(), patches, inversePatches };
          await persistence.persistState(
            currentDB,
            ctx.storageMode,
            nextState,
            patches,
            storageKey,
            ctx.onQuotaExceeded,
            outboxEntry,
            activeCodec,
          );
          if (ctx.purgeEpoch !== epoch || ctx.db === null) {
            if (ctx.memoryState === nextMemoryState) ctx.memoryState = undefined;
            return;
          }
          notifyOutboxListeners();
        } catch (error) {
          if (ctx.purgeEpoch !== epoch || ctx.db === null) {
            if (ctx.memoryState === nextMemoryState) ctx.memoryState = undefined;
            throw error;
          }
          ctx.memoryState = previousState;
          if (previousState !== undefined) notifyListeners(previousState);
          else ctx.listeners.forEach((listener) => listener(undefined as unknown as T));
          if (ctx.channel) ctx.channel.postMessage({ type: "SYNCRAFT_STATE_UPDATE", snapshot: ctx.memoryState });
          ctx.logger.error(`[Syncraft Labs] Persistence failed for store "${storageKey}". Optimistic update has been rolled back.`, error);
          ctx.onRollback?.(error instanceof Error ? error : new Error(String(error)), previousState);
          throw error;
        }
      } finally {
        release();
      }
    },
    async setServerState(newState: T): Promise<void> {
      assertNotDestroyed();
      const release = await acquireLock();
      try {
        const epoch = ctx.purgeEpoch;
        const currentDB = assertDB();
        const writtenState = isDevMode() ? deepFreeze(newState) : newState;
        ctx.memoryState = writtenState;
        notifyListeners(ctx.memoryState);
        if (ctx.channel) ctx.channel.postMessage({ type: "SYNCRAFT_STATE_UPDATE", snapshot: ctx.memoryState });

        try {
          await persistence.persistState(
            currentDB,
            ctx.storageMode,
            writtenState,
            [],
            storageKey,
            ctx.onQuotaExceeded,
            undefined,
            activeCodec,
            { fullRewrite: true },
          );
        } catch (error) {
          if ((ctx.purgeEpoch !== epoch || ctx.db === null) && ctx.memoryState === writtenState) {
            ctx.memoryState = undefined;
          }
          throw error;
        }
        if ((ctx.purgeEpoch !== epoch || ctx.db === null) && ctx.memoryState === writtenState) {
          ctx.memoryState = undefined;
        }
      } finally {
        release();
      }
    },
    subscribe(listener: SyncListener<T>): Unsubscribe {
      assertNotDestroyed();
      ctx.listeners.add(listener);
      return () => ctx.listeners.delete(listener);
    },
    async getOutbox(limit?: number): Promise<readonly OutboxEntry<T>[]> {
      assertNotDestroyed();
      const currentDB = assertDB();
      return readOutbox<T>(currentDB, limit, activeCodec);
    },
    async getPendingCount(): Promise<number> {
      assertNotDestroyed();
      if (ctx.db === null) return 0;
      return countOutbox(ctx.db);
    },
    subscribeOutbox(listener: () => void): Unsubscribe {
      assertNotDestroyed();
      ctx.outboxListeners.add(listener);
      return () => ctx.outboxListeners.delete(listener);
    },
    subscribePurge(listener: () => void): Unsubscribe {
      assertNotDestroyed();
      ctx.purgeListeners.add(listener);
      return () => ctx.purgeListeners.delete(listener);
    },
    async clearOutbox(ids: readonly string[]): Promise<void> {
      assertNotDestroyed();
      if (forceFlushBypassActive) {
        const operation = clearOutboxStorageForIds(assertDB(), ids);
        pendingForceFlushClears.add(operation);
        void operation.catch(() => {});
        try {
          await operation;
        } finally {
          pendingForceFlushClears.delete(operation);
        }
        return;
      }
      const release = await acquireLock();
      try {
        assertNotDestroyed();
        await clearOutboxStorageForIds(assertDB(), ids);
      } finally {
        release();
      }
    },
    async compactOutbox(): Promise<readonly OutboxEntry<T>[]> {
      assertNotDestroyed();
      const currentDB = assertDB();
      const entries = await readOutbox<T>(currentDB, undefined, activeCodec);
      const result = compactOutboxFn(entries);
      return result ? [result.compacted] : [];
    },
    async getArchivedOutbox(limit?: number): Promise<readonly ArchivedOutboxEntry<T>[]> {
      assertNotDestroyed();
      const currentDB = assertDB();
      return readArchivedOutbox<T>(currentDB, limit, activeCodec);
    },
    async clearArchivedOutbox(options?: { olderThan?: number }): Promise<number> {
      assertNotDestroyed();
      const currentDB = assertDB();
      return clearArchivedOutboxStorage(currentDB, options);
    },
    async hydrate(): Promise<T | undefined> {
      assertNotDestroyed();
      if (ctx.isHydrated && ctx.db !== null) return ctx.memoryState;
      if (ctx.hydrationPromise !== null) return ctx.hydrationPromise;
      ctx.hydrationPromise = (async () => {
        const codec = await resolveActiveCodec();
        ctx.db = await openSyncDB(storageKey);
        const persisted =
          ctx.storageMode === "collection"
            ? await readCollectionState<T>(ctx.db, codec)
            : await readState<T>(ctx.db, codec);
        const targetSchemaVersion = config.schemaVersion ?? 1;
        const storedSchemaVersion = await readSchemaVersion(ctx.db);

        const persistHydratedState = async (state: T): Promise<void> => {
          if (ctx.storageMode === "collection") {
            await withQuotaGuard(
              () => writeCollectionState(ctx.db!, state, codec),
              { storageKey, operation: "writeCollectionState" },
              ctx.onQuotaExceeded,
              ctx.logger
            );
          } else {
            await withQuotaGuard(
              () => writeState(ctx.db!, state, codec),
              { storageKey, operation: "writeState" },
              ctx.onQuotaExceeded,
              ctx.logger
            );
          }
        };

        if (persisted !== undefined) {
          if (isDevMode()) {
            assertNoCycles(persisted, `hydrate() for store "${storageKey}"`);
            validateStateShape(persisted, `hydrate() for store "${storageKey}"`, [], new WeakSet(), ctx.logger);
          }

          if (storedSchemaVersion !== undefined && storedSchemaVersion !== targetSchemaVersion) {
            if (typeof config.migrate !== "function") {
              throw new SyncraftError(
                `[Syncraft Labs] Store "${storageKey}" was persisted with schema version ${storedSchemaVersion}, but this build expects version ${targetSchemaVersion}. Provide a migrate(persisted, fromVersion) function in the store config to upgrade the data.`,
                { source: "hydration", retryable: false },
              );
            }

            let migrated: T;
            try {
              migrated = config.migrate(persisted, storedSchemaVersion);
            } catch (migrationErr) {
              throw new SyncraftError(
                `[Syncraft Labs] Migration for store "${storageKey}" from schema version ${storedSchemaVersion} to ${targetSchemaVersion} failed: ${migrationErr instanceof Error ? migrationErr.message : String(migrationErr)}`,
                { source: "hydration", retryable: false, cause: migrationErr },
              );
            }

            if (isDevMode()) {
              assertNoCycles(migrated, `migrate() for store "${storageKey}"`);
              validateStateShape(migrated, `migrate() for store "${storageKey}"`, [], new WeakSet(), ctx.logger);
            }

            const staleOutbox = await readOutbox<T>(ctx.db, undefined, codec);
            if (staleOutbox.length > 0) {
              await clearOutboxStorage(ctx.db, staleOutbox.map((entry) => entry.id));
              notifyOutboxListeners();
            }

            ctx.memoryState = isDevMode() ? deepFreeze(migrated) : migrated;
            await persistHydratedState(migrated);
            await writeSchemaVersion(ctx.db, targetSchemaVersion);
          } else {
            ctx.memoryState = isDevMode() ? deepFreeze(persisted) : persisted;
            if (storedSchemaVersion === undefined) {
              await writeSchemaVersion(ctx.db, targetSchemaVersion);
            }
          }
        } else if (ctx.initialState !== undefined) {
          if (isDevMode()) {
            assertNoCycles(ctx.initialState, `initialState for store "${storageKey}"`);
            validateStateShape(ctx.initialState, `initialState for store "${storageKey}"`, [], new WeakSet(), ctx.logger);
          }
          ctx.memoryState = isDevMode() ? deepFreeze(ctx.initialState) : ctx.initialState;
          await persistHydratedState(ctx.initialState);
          if (storedSchemaVersion === undefined) {
            await writeSchemaVersion(ctx.db, targetSchemaVersion);
          }
        } else if (storedSchemaVersion === undefined) {
          await writeSchemaVersion(ctx.db, targetSchemaVersion);
        }
        ctx.isHydrated = true;
        if (ctx.memoryState !== undefined) notifyListeners(ctx.memoryState);
        return ctx.memoryState;
      })();

      try {
        return await ctx.hydrationPromise;
      } finally {
        ctx.hydrationPromise = null;
      }
    },
    get isHydrating(): boolean {
      return !ctx.isHydrated && !ctx.isDestroyed;
    },
    async purge(): Promise<void> {
      assertNotDestroyed();
      const release = await acquireLock();
      ctx.isPurging = true;
      try {
        ctx.purgeEpoch++;
        if (ctx.db !== null) {
          closeDB(ctx.db);
          ctx.db = null;
        }
        // Other tabs keep their own IndexedDB connection open, which blocks
        // deleteDB. Ask them to release it before deleting.
        if (ctx.channel) {
          ctx.channel.postMessage({ type: "SYNCRAFT_PURGE_REQUEST" });
        }
        await deleteSyncDB(storageKey);
        ctx.memoryState = undefined;
        ctx.cryptoKey = null;
        activeCodec = null;
        ctx.isHydrated = false;
        ctx.hasWarnedPreHydration = false;
        ctx.listeners.forEach((listener) => listener(undefined as unknown as T));
        notifyOutboxListeners();
        notifyPurgeListeners();
        if (ctx.channel) {
          ctx.channel.postMessage({ type: "SYNCRAFT_STATE_UPDATE", snapshot: undefined });
        }
      } finally {
        ctx.isPurging = false;
        release();
      }
    },
    destroy(): void {
      if (ctx.isDestroyed) return;
      if (ctx.db !== null) {
        closeDB(ctx.db);
        ctx.db = null;
      }
      ctx.listeners.clear();
      ctx.outboxListeners.clear();
      ctx.purgeListeners.clear();
      ctx.memoryState = undefined;
      ctx.cryptoKey = null;
      activeCodec = null;
      ctx.isHydrated = false;
      ctx.isDestroyed = true;
      if (ctx.channel) {
        ctx.channel.close();
        ctx.channel = null;
      }
      if (typeof window !== "undefined") {
        const win = window as any;
        if (win.__SYNCRAFT_DEVTOOLS__?.stores) {
          win.__SYNCRAFT_DEVTOOLS__.stores.delete(storageKey);
        }
      }
    },
  };
  if (typeof window !== "undefined") {
    const win = window as any;
    if (!win.__SYNCRAFT_DEVTOOLS__) {
      win.__SYNCRAFT_DEVTOOLS__ = { stores: new Map() };
    }
    win.__SYNCRAFT_DEVTOOLS__.stores.set(storageKey, store);
  }

  return store;
}
