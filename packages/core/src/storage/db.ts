import { deleteDB, openDB, type IDBPDatabase } from "idb";

export const DB_PREFIX = "syncraft-labs_";
export const DB_VERSION = 6;
export const STATE_STORE = "state" as const;
export const STATE_ENTITIES_STORE = "state_entities" as const;
export const OUTBOX_STORE = "outbox" as const;
export const OUTBOX_ARCHIVE_STORE = "outbox_archive" as const;
export const META_STORE = "meta" as const;
export const STATE_KEY = "current" as const;

export type SyncDB = IDBPDatabase<unknown>;

export async function openSyncDB(storageKey: string): Promise<SyncDB> {
  const dbName = `${DB_PREFIX}${storageKey}`;
  return openDB(dbName, DB_VERSION, {
    upgrade(db, _oldVersion, _newVersion, transaction) {
      if (!db.objectStoreNames.contains(STATE_STORE)) db.createObjectStore(STATE_STORE);
      if (!db.objectStoreNames.contains(STATE_ENTITIES_STORE)) db.createObjectStore(STATE_ENTITIES_STORE);
      if (!db.objectStoreNames.contains(OUTBOX_STORE)) {
        const outboxStore = db.createObjectStore(OUTBOX_STORE, { keyPath: "id" });
        outboxStore.createIndex("timestamp", "timestamp");
      } else {
        const outboxStore = transaction.objectStore(OUTBOX_STORE);
        if (!outboxStore.indexNames.contains("timestamp")) {
          outboxStore.createIndex("timestamp", "timestamp");
        }
      }
      if (!db.objectStoreNames.contains(OUTBOX_ARCHIVE_STORE)) {
        const archiveStore = db.createObjectStore(OUTBOX_ARCHIVE_STORE, { keyPath: "id" });
        archiveStore.createIndex("timestamp", "timestamp");
        archiveStore.createIndex("archivedAt", "archivedAt");
      }
      if (!db.objectStoreNames.contains(META_STORE)) db.createObjectStore(META_STORE);
    },
  });
}

export function closeDB(db: SyncDB): void {
  db.close();
}

/**
 * Delete the IndexedDB database backing a store.
 *
 * The caller must close its own connection first. If another tab still holds
 * the database open, deletion waits until that connection closes.
 */
export async function deleteSyncDB(storageKey: string): Promise<void> {
  await deleteDB(`${DB_PREFIX}${storageKey}`);
}
