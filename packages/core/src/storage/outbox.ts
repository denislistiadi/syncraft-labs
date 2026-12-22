import type { SyncDB } from "./db.js";
import { OUTBOX_STORE, OUTBOX_ARCHIVE_STORE } from "./db.js";
import type { OutboxEntry, ArchivedOutboxEntry } from "../types.js";
import type { StorageCodec } from "../types/codec.js";
import { SyncraftError } from "../errors.js";
import { normalizeStorageCodec, type StorageCodecInput } from "./state.js";

const TIMESTAMP_INDEX = "timestamp";

function sortByTimestamp<T extends { timestamp: number }>(entries: T[]): T[] {
  return entries.sort((a, b) => a.timestamp - b.timestamp);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function hasOwn(value: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function buildSensitiveOutboxFields(record: Record<string, unknown>): Record<string, unknown> {
  const sensitive: Record<string, unknown> = {
    patches: record.patches,
    inversePatches: record.inversePatches,
  };
  if (record.mutation !== undefined) sensitive.mutation = record.mutation;
  return sensitive;
}

export async function encodeOutboxEntry<T>(
  entry: OutboxEntry<T>,
  codecInput?: StorageCodecInput,
): Promise<unknown> {
  const codec = normalizeStorageCodec(codecInput);
  if (!codec) return entry;
  const record = entry as unknown as Record<string, unknown>;
  return {
    id: entry.id,
    timestamp: entry.timestamp,
    payload: await codec.encode(buildSensitiveOutboxFields(record)),
  };
}

async function encodeRawOutboxRecord(
  rawRecord: Record<string, unknown>,
  codec: StorageCodec,
): Promise<Record<string, unknown>> {
  if (hasOwn(rawRecord, "payload")) {
    return {
      id: rawRecord.id,
      timestamp: rawRecord.timestamp,
      payload: rawRecord.payload,
    };
  }
  const payload = await codec.encode(buildSensitiveOutboxFields(rawRecord));
  return {
    id: rawRecord.id,
    timestamp: rawRecord.timestamp,
    payload,
  };
}

async function decodeRawOutboxRecord<T>(
  rawValue: unknown,
  codec: StorageCodec | null,
  archived: boolean,
): Promise<OutboxEntry<T> | ArchivedOutboxEntry<T>> {
  if (!isRecord(rawValue) || !hasOwn(rawValue, "payload")) {
    return rawValue as unknown as OutboxEntry<T>;
  }
  if (!codec) {
    throw new SyncraftError(
      "Store outbox data is encoded, but no codec or encryptionKey was provided.",
      { source: "store", retryable: false },
    );
  }
  const decoded = await codec.decode<unknown>(rawValue.payload);
  if (!isRecord(decoded) || !Array.isArray(decoded.patches)) {
    throw new SyncraftError(
      "Store outbox payload is invalid: expected a decoded object with a patches array.",
      { source: "store", retryable: false },
    );
  }
  const entry: Record<string, unknown> = {
    id: rawValue.id,
    timestamp: rawValue.timestamp,
    patches: decoded.patches,
    inversePatches: decoded.inversePatches,
  };
  if (decoded.mutation !== undefined) entry.mutation = decoded.mutation;
  if (archived) {
    entry.archivedAt = rawValue.archivedAt;
    entry.syncStatus = rawValue.syncStatus;
  }
  return entry as unknown as OutboxEntry<T> | ArchivedOutboxEntry<T>;
}

async function decodeOutboxEntries<T>(
  rawEntries: readonly unknown[],
  codec: StorageCodec | null,
  archived: boolean,
): Promise<readonly (OutboxEntry<T> | ArchivedOutboxEntry<T>)[]> {
  return Promise.all(rawEntries.map((raw) => decodeRawOutboxRecord<T>(raw, codec, archived)));
}

export async function pushOutbox<T>(
  db: SyncDB,
  entry: OutboxEntry<T>,
  codecInput?: StorageCodecInput,
): Promise<void> {
  const encoded = await encodeOutboxEntry(entry, codecInput);
  await db.put(OUTBOX_STORE, encoded);
}

export async function readOutbox<T>(
  db: SyncDB,
  limit?: number,
  codecInput?: StorageCodecInput,
): Promise<readonly OutboxEntry<T>[]> {
  const tx = db.transaction(OUTBOX_STORE, "readonly");
  const store = tx.objectStore(OUTBOX_STORE);
  let rawEntries: unknown[];

  if (store.indexNames.contains(TIMESTAMP_INDEX)) {
    rawEntries = (await store.index(TIMESTAMP_INDEX).getAll(undefined, limit)) as unknown[];
  } else {
    const entries = (await store.getAll()) as unknown[];
    const sorted = sortByTimestamp(entries as { timestamp: number }[]);
    rawEntries = limit === undefined ? sorted : sorted.slice(0, limit);
  }
  await tx.done;

  const codec = normalizeStorageCodec(codecInput);
  const decoded = await decodeOutboxEntries<T>(rawEntries, codec, false);
  return decoded as readonly OutboxEntry<T>[];
}

export async function countOutbox(db: SyncDB): Promise<number> {
  return db.count(OUTBOX_STORE);
}

export async function deleteOldestOutboxEntry<T>(
  db: SyncDB,
  codecInput?: StorageCodecInput,
): Promise<OutboxEntry<T> | undefined> {
  const tx = db.transaction(OUTBOX_STORE, "readwrite");
  const store = tx.objectStore(OUTBOX_STORE);
  let rawValue: unknown;

  if (store.indexNames.contains(TIMESTAMP_INDEX)) {
    const cursor = await store.index(TIMESTAMP_INDEX).openCursor();
    if (!cursor) {
      await tx.done;
      return undefined;
    }
    rawValue = cursor.value;
    await cursor.delete();
    await tx.done;
  } else {
    const entries = (await store.getAll()) as unknown[];
    if (entries.length === 0) {
      await tx.done;
      return undefined;
    }
    const oldest = sortByTimestamp(entries as { timestamp: number }[])[0]!;
    rawValue = oldest;
    await store.delete((oldest as unknown as { id: string }).id);
    await tx.done;
  }

  if (!isRecord(rawValue)) return undefined;
  const codec = normalizeStorageCodec(codecInput);
  if (codec && hasOwn(rawValue, "payload")) {
    return (await decodeRawOutboxRecord<T>(rawValue, codec, false)) as OutboxEntry<T>;
  }
  return rawValue as unknown as OutboxEntry<T>;
}

export async function clearOutbox(db: SyncDB, ids: readonly string[]): Promise<void> {
  const tx = db.transaction(OUTBOX_STORE, "readwrite");
  const store = tx.objectStore(OUTBOX_STORE);
  await Promise.all([...ids.map((id) => store.delete(id)), tx.done]);
}

export async function archiveOutbox(
  db: SyncDB,
  ids: readonly string[],
  codecInput?: StorageCodecInput,
): Promise<void> {
  if (ids.length === 0) return;
  if (!db.objectStoreNames.contains(OUTBOX_ARCHIVE_STORE)) {
    return clearOutbox(db, ids);
  }

  const codec = normalizeStorageCodec(codecInput);
  const now = Date.now();
  const rawEntries = await Promise.all(ids.map((id) => db.get(OUTBOX_STORE, id)));
  const archivedRecords: { id: string; record: Record<string, unknown> }[] = [];

  for (let i = 0; i < ids.length; i++) {
    const raw = rawEntries[i];
    if (!isRecord(raw)) continue;
    const record = codec ? await encodeRawOutboxRecord(raw, codec) : { ...raw };
    archivedRecords.push({
      id: typeof raw.id === "string" ? raw.id : ids[i]!,
      record: {
        ...record,
        archivedAt: now,
        syncStatus: "synced",
      },
    });
  }

  const tx = db.transaction([OUTBOX_STORE, OUTBOX_ARCHIVE_STORE], "readwrite");
  const outboxStore = tx.objectStore(OUTBOX_STORE);
  const archiveStore = tx.objectStore(OUTBOX_ARCHIVE_STORE);
  const promises: Promise<unknown>[] = [];
  for (const { id, record } of archivedRecords) {
    promises.push(archiveStore.put(record));
    promises.push(outboxStore.delete(id));
  }
  promises.push(tx.done);
  await Promise.all(promises);
}

export async function readArchivedOutbox<T>(
  db: SyncDB,
  limit?: number,
  codecInput?: StorageCodecInput,
): Promise<readonly ArchivedOutboxEntry<T>[]> {
  if (!db.objectStoreNames.contains(OUTBOX_ARCHIVE_STORE)) {
    return [];
  }

  const tx = db.transaction(OUTBOX_ARCHIVE_STORE, "readonly");
  const store = tx.objectStore(OUTBOX_ARCHIVE_STORE);
  let rawEntries: unknown[];

  if (store.indexNames.contains(TIMESTAMP_INDEX)) {
    rawEntries = (await store.index(TIMESTAMP_INDEX).getAll(undefined, limit)) as unknown[];
  } else {
    const entries = (await store.getAll()) as unknown[];
    const sorted = sortByTimestamp(entries as { timestamp: number }[]);
    rawEntries = limit === undefined ? sorted : sorted.slice(0, limit);
  }
  await tx.done;

  const codec = normalizeStorageCodec(codecInput);
  const decoded = await decodeOutboxEntries<T>(rawEntries, codec, true);
  return decoded as readonly ArchivedOutboxEntry<T>[];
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
  const promises: Promise<unknown>[] = [];
  for (const entry of entries) {
    if (entry.archivedAt < olderThan) {
      promises.push(store.delete(entry.id));
      deletedCount++;
    }
  }
  promises.push(tx.done);
  await Promise.all(promises);
  return deletedCount;
}
