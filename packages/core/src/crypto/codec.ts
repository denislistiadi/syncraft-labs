import type { StorageCodec } from "../types/codec.js";
import type { EncryptionKeyInput } from "../types/crypto.js";
import { SyncraftError } from "../errors.js";
import {
  closeDB,
  openSyncDB,
  OUTBOX_ARCHIVE_STORE,
  OUTBOX_STORE,
  STATE_ENTITIES_STORE,
  STATE_KEY,
  STATE_STORE,
  type SyncDB,
} from "../storage/db.js";
import {
  CRYPTO_SALT_BYTES,
  CRYPTO_SALT_ITERATIONS,
  readCryptoSalt,
  writeCryptoSalt,
} from "../storage/meta.js";
import { deriveKeyFromPassphrase, resolveCryptoKey } from "./keys.js";
import { decryptData, encryptData, isEncryptedPayload } from "./payload.js";

const LEGACY_SALT_ITERATIONS = 100_000;

type KeyResolutionMode = "encode" | "decode";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function hasEncryptedOutboxPayload(record: unknown): boolean {
  return isRecord(record) && isEncryptedPayload(record.payload);
}

async function hasLegacyCiphertext(db: SyncDB): Promise<boolean> {
  const rawState = await db.get(STATE_STORE, STATE_KEY);
  if (isEncryptedPayload(rawState)) return true;

  const entities = (await db.getAll(STATE_ENTITIES_STORE)) as unknown[];
  if (entities.some(isEncryptedPayload)) return true;

  const outbox = (await db.getAll(OUTBOX_STORE)) as unknown[];
  if (outbox.some(hasEncryptedOutboxPayload)) return true;

  if (db.objectStoreNames.contains(OUTBOX_ARCHIVE_STORE)) {
    const archived = (await db.getAll(OUTBOX_ARCHIVE_STORE)) as unknown[];
    if (archived.some(hasEncryptedOutboxPayload)) return true;
  }
  return false;
}

export function createAesGcmCodec(
  keyInput: EncryptionKeyInput,
  storageKey: string,
): StorageCodec {
  let keyPromise: Promise<CryptoKey> | null = null;

  const resolveKey = async (mode: KeyResolutionMode): Promise<CryptoKey> => {
    if (typeof keyInput !== "string") {
      return resolveCryptoKey(keyInput, storageKey);
    }
    const passphrase = keyInput;
    if (passphrase.length === 0) {
      throw new SyncraftError(
        "Encryption passphrase cannot be empty.",
        { source: "store", retryable: false },
      );
    }
    let db: SyncDB | null = null;
    try {
      db = await openSyncDB(storageKey);
      const stored = await readCryptoSalt(db);
      if (stored !== undefined) {
        return await deriveKeyFromPassphrase(
          passphrase,
          stored.salt,
          stored.iterations,
        );
      }
      if (mode === "decode" || (await hasLegacyCiphertext(db))) {
        const legacySalt = new TextEncoder().encode(`syncraft-salt:${storageKey}`);
        return await deriveKeyFromPassphrase(
          passphrase,
          legacySalt,
          LEGACY_SALT_ITERATIONS,
        );
      }
      const randomSalt = new Uint8Array(CRYPTO_SALT_BYTES);
      globalThis.crypto.getRandomValues(randomSalt);
      await writeCryptoSalt(db, randomSalt, CRYPTO_SALT_ITERATIONS);
      return await deriveKeyFromPassphrase(
        passphrase,
        randomSalt,
        CRYPTO_SALT_ITERATIONS,
      );
    } finally {
      if (db !== null) closeDB(db);
    }
  };

  const getKey = (mode: KeyResolutionMode): Promise<CryptoKey> => {
    if (keyPromise !== null) return keyPromise;
    const pending = resolveKey(mode);
    keyPromise = pending;
    pending.catch(() => {
      if (keyPromise === pending) keyPromise = null;
    });
    return pending;
  };

  return {
    id: "aes-gcm",
    reset(): void {
      keyPromise = null;
    },
    async encode(value: unknown): Promise<unknown> {
      const key = await getKey("encode");
      return encryptData(value, key);
    },
    async decode<T>(raw: unknown): Promise<T> {
      if (!isEncryptedPayload(raw)) {
        throw new SyncraftError(
          "Store data is not encrypted, but an encryptionKey was configured.",
          { source: "store", retryable: false },
        );
      }
      const key = await getKey("decode");
      return decryptData<T>(raw, key);
    },
  };
}
