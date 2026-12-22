import type { SyncDB } from "./db.js";
import { STATE_ENTITIES_STORE } from "./db.js";
import { isEncryptedPayload } from "../crypto/index.js";
import { SyncraftError } from "../errors.js";
import { normalizeStorageCodec, type StorageCodecInput } from "./state.js";

export async function encryptEntities(
  entities: Record<string, unknown>,
  codecInput?: StorageCodecInput,
): Promise<[string, unknown][]> {
  const codec = normalizeStorageCodec(codecInput);
  if (!codec) return Object.entries(entities);
  return Promise.all(
    Object.entries(entities).map(async ([key, value]): Promise<[string, unknown]> => [
      key,
      await codec.encode(value),
    ]),
  );
}

export async function readCollectionState<T>(
  db: SyncDB,
  codecInput?: StorageCodecInput,
): Promise<T | undefined> {
  const keys = await db.getAllKeys(STATE_ENTITIES_STORE);
  if (keys.length === 0) return undefined;
  const values = await db.getAll(STATE_ENTITIES_STORE);
  const codec = normalizeStorageCodec(codecInput);
  const result: Record<string, unknown> = {};

  if (codec) {
    const decodedValues = await Promise.all(
      values.map((value) => codec.decode<unknown>(value)),
    );
    keys.forEach((key, i) => {
      result[String(key)] = decodedValues[i];
    });
  } else {
    for (let i = 0; i < keys.length; i++) {
      const val = values[i];
      if (isEncryptedPayload(val)) {
        throw new SyncraftError(
          "Store data is encrypted, but no encryptionKey was provided.",
          { source: "store", retryable: false },
        );
      }
      result[String(keys[i])] = val;
    }
  }

  return result as T;
}

export async function writeCollectionEntities(
  db: SyncDB,
  updatedEntities: Record<string, unknown>,
  deletedKeys: readonly string[] = [],
  codecInput?: StorageCodecInput,
): Promise<void> {
  const entriesToPut = await encryptEntities(updatedEntities, codecInput);
  const tx = db.transaction(STATE_ENTITIES_STORE, "readwrite");
  const store = tx.objectStore(STATE_ENTITIES_STORE);
  const promises: Promise<unknown>[] = [];
  for (const [key, value] of entriesToPut) promises.push(store.put(value, key));
  for (const key of deletedKeys) promises.push(store.delete(key));
  promises.push(tx.done);
  await Promise.all(promises);
}

export async function writeCollectionState<T>(
  db: SyncDB,
  value: T,
  codecInput?: StorageCodecInput,
): Promise<void> {
  const entriesToPut =
    value && typeof value === "object"
      ? await encryptEntities(value as Record<string, unknown>, codecInput)
      : [];

  const tx = db.transaction(STATE_ENTITIES_STORE, "readwrite");
  const store = tx.objectStore(STATE_ENTITIES_STORE);
  const promises: Promise<unknown>[] = [store.clear()];
  for (const [key, entity] of entriesToPut) promises.push(store.put(entity, key));
  promises.push(tx.done);
  await Promise.all(promises);
}
