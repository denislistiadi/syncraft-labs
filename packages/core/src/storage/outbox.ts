import type { SyncDB } from "./db.js";
import { OUTBOX_STORE, OUTBOX_ARCHIVE_STORE } from "./db.js";
import type { OutboxEntry, ArchivedOutboxEntry } from "../types.js";

const TIMESTAMP_INDEX = "timestamp";

function sortByTimestamp<T extends { timestamp: number }>(entries: T[]): T[] {
  return entries.sort((a, b) => a.timestamp - b.timestamp);
}

export async function pushOutbox<T>(db: SyncDB, entry: OutboxEntry<T>): Promise<void> {
  await db.put(OUTBOX_STORE, entry);
}

export async function readOutbox<T>(db: SyncDB, limit?: number): Promise<readonly OutboxEntry<T>[]> {
  const tx = db.transaction(OUTBOX_STORE, "readonly");
  const store = tx.objectStore(OUTBOX_STORE);

  if (store.indexNames.contains(TIMESTAMP_INDEX)) {
    const entries = (await store.index(TIMESTAMP_INDEX).getAll(undefined, limit)) as OutboxEntry<T>[];
    await tx.done;
    return entries;
  }

  // Fallback for databases/abstractions without the timestamp index.
  const entries = (await store.getAll()) as OutboxEntry<T>[];
  await tx.done;
  const sorted = sortByTimestamp(entries);
  return limit === undefined ? sorted : sorted.slice(0, limit);
}

export async function countOutbox(db: SyncDB): Promise<number> {
  return db.count(OUTBOX_STORE);
}

export async function deleteOldestOutboxEntry<T>(db: SyncDB): Promise<OutboxEntry<T> | undefined> {
  const tx = db.transaction(OUTBOX_STORE, "readwrite");
  const store = tx.objectStore(OUTBOX_STORE);

  if (store.indexNames.contains(TIMESTAMP_INDEX)) {
    const cursor = await store.index(TIMESTAMP_INDEX).openCursor();
    if (!cursor) {
      await tx.done;
      return undefined;
    }
    const oldest = cursor.value as OutboxEntry<T>;
    await cursor.delete();
    await tx.done;
    return oldest;
  }

  // Fallback for databases/abstractions without the timestamp index.
  const entries = (await store.getAll()) as OutboxEntry<T>[];
  if (entries.length === 0) {
    await tx.done;
    return undefined;
  }
  const oldest = sortByTimestamp(entries)[0]!;
  await store.delete(oldest.id);
  await tx.done;
  return oldest;
}

export async function clearOutbox(db: SyncDB, ids: readonly string[]): Promise<void> {
  const tx = db.transaction(OUTBOX_STORE, "readwrite");
  const store = tx.objectStore(OUTBOX_STORE);
  await Promise.all([...ids.map((id) => store.delete(id)), tx.done]);
}

export async function archiveOutbox(db: SyncDB, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  if (!db.objectStoreNames.contains(OUTBOX_ARCHIVE_STORE)) {
    return clearOutbox(db, ids);
  }

  const tx = db.transaction([OUTBOX_STORE, OUTBOX_ARCHIVE_STORE], "readwrite");
  const outboxStore = tx.objectStore(OUTBOX_STORE);
  const archiveStore = tx.objectStore(OUTBOX_ARCHIVE_STORE);
  const now = Date.now();

  for (const id of ids) {
    const entry = (await outboxStore.get(id)) as OutboxEntry<unknown> | undefined;
    if (entry) {
      const archived: ArchivedOutboxEntry<unknown> = {
        ...entry,
        archivedAt: now,
        syncStatus: "synced",
      };
      await archiveStore.put(archived);
      await outboxStore.delete(id);
    }
  }

  await tx.done;
}

export async function readArchivedOutbox<T>(db: SyncDB, limit?: number): Promise<readonly ArchivedOutboxEntry<T>[]> {
  if (!db.objectStoreNames.contains(OUTBOX_ARCHIVE_STORE)) {
    return [];
  }

  const tx = db.transaction(OUTBOX_ARCHIVE_STORE, "readonly");
  const store = tx.objectStore(OUTBOX_ARCHIVE_STORE);

  if (store.indexNames.contains(TIMESTAMP_INDEX)) {
    const entries = (await store.index(TIMESTAMP_INDEX).getAll(undefined, limit)) as ArchivedOutboxEntry<T>[];
    await tx.done;
    return entries;
  }

  // Fallback for databases/abstractions without the timestamp index.
  const entries = (await store.getAll()) as ArchivedOutboxEntry<T>[];
  await tx.done;
  const sorted = sortByTimestamp(entries);
  return limit === undefined ? sorted : sorted.slice(0, limit);
}

export async function countArchivedOutbox(db: SyncDB): Promise<number> {
  if (!db.objectStoreNames.contains(OUTBOX_ARCHIVE_STORE)) {
    return 0;
  }
  return db.count(OUTBOX_ARCHIVE_STORE);
}

export async function clearArchivedOutbox(db: SyncDB, options?: { olderThan?: number }): Promise<number> {
  if (!db.objectStoreNames.contains(OUTBOX_ARCHIVE_STORE)) {
    return 0;
  }

  const tx = db.transaction(OUTBOX_ARCHIVE_STORE, "readwrite");
  const store = tx.objectStore(OUTBOX_ARCHIVE_STORE);
  const olderThan = options?.olderThan;

  if (olderThan === undefined) {
    const totalCount = await store.count();
    await store.clear();
    await tx.done;
    return totalCount;
  }

  const entries = (await store.getAll()) as ArchivedOutboxEntry<unknown>[];
  let deletedCount = 0;
  for (const entry of entries) {
    if (entry.archivedAt < olderThan) {
      await store.delete(entry.id);
      deletedCount++;
    }
  }

  await tx.done;
  return deletedCount;
}


