import type { SyncDB } from "./db.js";
import { STATE_STORE, STATE_KEY } from "./db.js";
import { encryptData, decryptData, isEncryptedPayload } from "../crypto/index.js";
import { SyncraftError } from "../errors.js";
import type { StorageCodec } from "../types/codec.js";

export type StorageCodecInput = StorageCodec | CryptoKey | null | undefined;

export function createCryptoKeyCodec(cryptoKey: CryptoKey): StorageCodec {
  return {
    id: "aes-gcm",
    encode: (value) => encryptData(value, cryptoKey),
    decode: <T>(raw: unknown) => decryptData<T>(raw, cryptoKey),
  };
}

export function normalizeStorageCodec(input: StorageCodecInput): StorageCodec | null {
  if (input === null || input === undefined) return null;
  const candidate = input as unknown as Partial<StorageCodec>;
  if (typeof candidate.encode === "function" && typeof candidate.decode === "function") {
    return input as StorageCodec;
  }
  return createCryptoKeyCodec(input as CryptoKey);
}

export async function readState<T>(
  db: SyncDB,
  codecInput?: StorageCodecInput,
): Promise<T | undefined> {
  const value = await db.get(STATE_STORE, STATE_KEY);
  if (value === undefined) return undefined;
  const codec = normalizeStorageCodec(codecInput);
  if (codec) {
    return await codec.decode<T>(value);
  }
  if (isEncryptedPayload(value)) {
    throw new SyncraftError(
      "Store data is encrypted, but no encryptionKey was provided.",
      { source: "store", retryable: false },
    );
  }
  return value as T | undefined;
}

export async function writeState<T>(
  db: SyncDB,
  value: T,
  codecInput?: StorageCodecInput,
): Promise<void> {
  const codec = normalizeStorageCodec(codecInput);
  const storedValue = codec ? await codec.encode(value) : value;
  await db.put(STATE_STORE, storedValue, STATE_KEY);
}
