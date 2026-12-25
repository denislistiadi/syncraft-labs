import type { SyncDB } from "./db.js";
import { META_STORE } from "./db.js";

const SCHEMA_VERSION_KEY = "schema_version";
const CRYPTO_SALT_KEY = "crypto_salt";

export const CRYPTO_SALT_BYTES = 16;
export const CRYPTO_SALT_ITERATIONS = 600_000;

interface SchemaVersionRecord {
  readonly version: number;
}

export interface CryptoSaltRecord {
  readonly salt: Uint8Array<ArrayBuffer>;
  readonly iterations: number;
}

function copyBytes(view: ArrayBufferView): Uint8Array<ArrayBuffer> {
  const source = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  const copy = new Uint8Array(source.byteLength);
  copy.set(source);
  return copy;
}

export async function readSchemaVersion(db: SyncDB): Promise<number | undefined> {
  const record = (await db.get(META_STORE, SCHEMA_VERSION_KEY)) as
    | SchemaVersionRecord
    | undefined;
  return typeof record?.version === "number" ? record.version : undefined;
}

export async function writeSchemaVersion(db: SyncDB, version: number): Promise<void> {
  await db.put(META_STORE, { version } satisfies SchemaVersionRecord, SCHEMA_VERSION_KEY);
}

export async function clearSchemaVersion(db: SyncDB): Promise<void> {
  await db.delete(META_STORE, SCHEMA_VERSION_KEY);
}

export async function readCryptoSalt(db: SyncDB): Promise<CryptoSaltRecord | undefined> {
  const raw = (await db.get(META_STORE, CRYPTO_SALT_KEY)) as unknown;
  if (typeof raw !== "object" || raw === null) return undefined;
  const candidate = raw as Record<string, unknown>;
  const saltValue = candidate.salt;
  if (!ArrayBuffer.isView(saltValue)) return undefined;
  const salt = copyBytes(saltValue);
  if (salt.byteLength < CRYPTO_SALT_BYTES) return undefined;
  const iterations = candidate.iterations;
  if (
    typeof iterations !== "number" ||
    !Number.isInteger(iterations) ||
    iterations <= 0
  ) {
    return undefined;
  }
  return { salt, iterations };
}

export async function writeCryptoSalt(
  db: SyncDB,
  salt: Uint8Array,
  iterations: number = CRYPTO_SALT_ITERATIONS,
): Promise<void> {
  const record: CryptoSaltRecord = {
    salt: copyBytes(salt),
    iterations,
  };
  await db.put(META_STORE, record, CRYPTO_SALT_KEY);
}
