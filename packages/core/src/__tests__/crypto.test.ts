import { describe, it, expect, vi } from "vitest";
import {
  createSyncStore,
  resolveCryptoKey,
  encryptData,
  decryptData,
  isEncryptedPayload,
  generateEncryptionKey,
  exportEncryptionKey,
  importEncryptionKey,
  SyncraftError,
  createAesGcmCodec,
  type StorageCodec,
} from "../index.js";
import { openSyncDB, STATE_STORE, STATE_ENTITIES_STORE, STATE_KEY, OUTBOX_STORE, OUTBOX_ARCHIVE_STORE, META_STORE } from "../storage/db.js";
import { readCryptoSalt, writeCryptoSalt } from "../storage/meta.js";

describe("Web Crypto primitives", () => {
  it("resolves raw 16, 24, and 32-byte Uint8Array keys into AES-GCM CryptoKey", async () => {
    const key16 = new Uint8Array(16);
    const key24 = new Uint8Array(24);
    const key32 = new Uint8Array(32);
    crypto.getRandomValues(key16);
    crypto.getRandomValues(key24);
    crypto.getRandomValues(key32);

    const ck16 = await resolveCryptoKey(key16, "store-1");
    const ck24 = await resolveCryptoKey(key24, "store-2");
    const ck32 = await resolveCryptoKey(key32, "store-3");

    expect(ck16.algorithm.name).toBe("AES-GCM");
    expect(ck24.algorithm.name).toBe("AES-GCM");
    expect(ck32.algorithm.name).toBe("AES-GCM");
  });

  it("throws on invalid Uint8Array key lengths", async () => {
    const invalidKey = new Uint8Array(10);
    await expect(resolveCryptoKey(invalidKey, "store-1")).rejects.toThrow(
      /Invalid key length/,
    );
  });

  it("derives AES-GCM 256-bit key from passphrase using PBKDF2 with deterministic salt", async () => {
    const pass = "super-secret-passphrase";
    const keyA = await resolveCryptoKey(pass, "store-user");
    const keyB = await resolveCryptoKey(pass, "store-user");
    const keyDifferentStore = await resolveCryptoKey(pass, "store-other");

    const payload = await encryptData({ hello: "world" }, keyA);
    const decrypted = await decryptData(payload, keyB);
    expect(decrypted).toEqual({ hello: "world" });

    await expect(decryptData(payload, keyDifferentStore)).rejects.toThrow(
      /Failed to decrypt data/,
    );
  });

  it("throws on empty string passphrase", async () => {
    await expect(resolveCryptoKey("", "store-1")).rejects.toThrow(
      /passphrase cannot be empty/,
    );
  });

  it("validates CryptoKey inputs", async () => {
    const validKey = await generateEncryptionKey(256);
    const resolved = await resolveCryptoKey(validKey, "store-1");
    expect(resolved).toBe(validKey);

    const hmacKey = (await crypto.subtle.generateKey(
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign", "verify"],
    )) as CryptoKey;
    await expect(resolveCryptoKey(hmacKey, "store-1")).rejects.toThrow(
      /algorithm must be "AES-GCM"/,
    );
  });

  it("supports key generation, export, and import roundtrip", async () => {
    const originalKey = await generateEncryptionKey(256);
    const base64 = await exportEncryptionKey(originalKey);
    expect(typeof base64).toBe("string");
    expect(base64.length).toBeGreaterThan(0);

    const importedKey = await importEncryptionKey(base64);
    const payload = await encryptData({ test: 123 }, originalKey);
    const decrypted = await decryptData(payload, importedKey);
    expect(decrypted).toEqual({ test: 123 });
  });

  it("encrypts with fresh random 12-byte IV for every write", async () => {
    const key = await generateEncryptionKey(256);
    const data = { counter: 42 };

    const payload1 = await encryptData(data, key);
    const payload2 = await encryptData(data, key);

    expect(payload1.__syncraft_encrypted).toBe(true);
    expect(payload1.iv.byteLength).toBe(12);
    expect(payload2.iv.byteLength).toBe(12);
    expect(payload1.iv).not.toEqual(payload2.iv);
    expect(new Uint8Array(payload1.data)).not.toEqual(new Uint8Array(payload2.data));
  });

  it("detects tampered ciphertext and throws SyncraftError", async () => {
    const key = await generateEncryptionKey(256);
    const payload = await encryptData({ secret: "data" }, key);

    const tamperedData = new Uint8Array(payload.data.slice(0));
    tamperedData[0] = (tamperedData[0] ?? 0) ^ 0xff;

    const tamperedPayload = {
      ...payload,
      data: tamperedData.buffer,
    };

    await expect(decryptData(tamperedPayload, key)).rejects.toThrow(
      SyncraftError,
    );
    await expect(decryptData(tamperedPayload, key)).rejects.toThrow(
      /tampered ciphertext/,
    );
  });

  it("detects tampered IV and throws SyncraftError", async () => {
    const key = await generateEncryptionKey(256);
    const payload = await encryptData({ secret: "data" }, key);

    const tamperedIV = new Uint8Array(payload.iv);
    tamperedIV[0] = (tamperedIV[0] ?? 0) ^ 0xff;

    const tamperedPayload = {
      ...payload,
      iv: tamperedIV,
    };

    await expect(decryptData(tamperedPayload, key)).rejects.toThrow(
      /tampered ciphertext/,
    );
  });

  it("correctly identifies EncryptedPayload", async () => {
    const key = await generateEncryptionKey(256);
    const payload = await encryptData({ a: 1 }, key);

    expect(isEncryptedPayload(payload)).toBe(true);
    expect(isEncryptedPayload(null)).toBe(false);
    expect(isEncryptedPayload({})).toBe(false);
    expect(isEncryptedPayload({ __syncraft_encrypted: true })).toBe(false);
    expect(isEncryptedPayload({ a: 1, b: 2 })).toBe(false);
  });
});

describe("Encrypted Document Store integration", () => {
  const storageKey = "encrypted-doc-test";

  it("persists encrypted payload to IndexedDB and decrypts transparently on read", async () => {
    const key = await generateEncryptionKey(256);
    const store = createSyncStore<{ message: string; count: number }>({
      storageKey,
      encryptionKey: key,
      initialState: { message: "confidential", count: 1 },
    });

    await store.hydrate();
    expect(await store.get()).toEqual({ message: "confidential", count: 1 });

    // Inspect underlying IndexedDB content directly
    const db = await openSyncDB(storageKey);
    const rawStored = await db.get(STATE_STORE, STATE_KEY);
    db.close();

    expect(isEncryptedPayload(rawStored)).toBe(true);
    expect((rawStored as Record<string, unknown>).message).toBeUndefined();

    // Mutate state and ensure new encrypted record is persisted
    await store.set((draft) => {
      draft.count = 2;
    });
    expect(await store.get()).toEqual({ message: "confidential", count: 2 });

    const db2 = await openSyncDB(storageKey);
    const rawStored2 = await db2.get(STATE_STORE, STATE_KEY);
    db2.close();
    expect(isEncryptedPayload(rawStored2)).toBe(true);
    expect(rawStored2.iv).not.toEqual(rawStored.iv);

    store.destroy();
  });

  it("re-hydrates persisted state in a new store instance with the same key", async () => {
    const passphrase = "my-master-password";
    const store1 = createSyncStore<{ user: string }>({
      storageKey: "rehydrate-encrypted-doc",
      encryptionKey: passphrase,
      initialState: { user: "Alice" },
    });
    await store1.hydrate();
    await store1.set((draft) => {
      draft.user = "Bob";
    });
    store1.destroy();

    const store2 = createSyncStore<{ user: string }>({
      storageKey: "rehydrate-encrypted-doc",
      encryptionKey: passphrase,
    });
    await store2.hydrate();
    expect(await store2.get()).toEqual({ user: "Bob" });
    store2.destroy();
  });

  it("throws when re-hydrated with the wrong encryption key", async () => {
    const store1 = createSyncStore<{ data: string }>({
      storageKey: "wrong-key-test",
      encryptionKey: "passphrase-one",
      initialState: { data: "secret" },
    });
    await store1.hydrate();
    store1.destroy();

    const store2 = createSyncStore<{ data: string }>({
      storageKey: "wrong-key-test",
      encryptionKey: "passphrase-two",
    });
    await expect(store2.hydrate()).rejects.toThrow(SyncraftError);
    await expect(store2.hydrate()).rejects.toThrow(/invalid key or tampered/);
    store2.destroy();
  });

  it("throws when opening encrypted store without encryptionKey", async () => {
    const store1 = createSyncStore<{ data: string }>({
      storageKey: "missing-key-test",
      encryptionKey: "some-key",
      initialState: { data: "top-secret" },
    });
    await store1.hydrate();
    store1.destroy();

    const storePlain = createSyncStore<{ data: string }>({
      storageKey: "missing-key-test",
    });
    await expect(storePlain.hydrate()).rejects.toThrow(
      /no encryptionKey was provided/,
    );
    storePlain.destroy();
  });

  it("throws when opening unencrypted store with an encryptionKey", async () => {
    const storePlain = createSyncStore<{ data: string }>({
      storageKey: "unencrypted-to-encrypted-test",
      initialState: { data: "plaintext" },
    });
    await storePlain.hydrate();
    storePlain.destroy();

    const storeEncrypted = createSyncStore<{ data: string }>({
      storageKey: "unencrypted-to-encrypted-test",
      encryptionKey: "my-key",
    });
    await expect(storeEncrypted.hydrate()).rejects.toThrow(
      /Store data is not encrypted, but an encryptionKey was configured/,
    );
    storeEncrypted.destroy();
  });
});

describe("Encrypted Collection Store integration", () => {
  const storageKey = "encrypted-collection-test";

  it("encrypts individual entities with unique IVs in collection mode", async () => {
    const key = await generateEncryptionKey(256);
    const store = createSyncStore<Record<string, { id: string; name: string }>>({
      storageKey,
      storageMode: "collection",
      idField: "id",
      encryptionKey: key,
      initialState: {
        "1": { id: "1", name: "Doc 1" },
        "2": { id: "2", name: "Doc 2" },
      },
    });

    await store.hydrate();
    const state = await store.get();
    expect(state).toEqual({
      "1": { id: "1", name: "Doc 1" },
      "2": { id: "2", name: "Doc 2" },
    });

    // Check raw IndexedDB entries
    const db = await openSyncDB(storageKey);
    const raw1 = await db.get(STATE_ENTITIES_STORE, "1");
    const raw2 = await db.get(STATE_ENTITIES_STORE, "2");
    db.close();

    expect(isEncryptedPayload(raw1)).toBe(true);
    expect(isEncryptedPayload(raw2)).toBe(true);
    expect(raw1.iv).not.toEqual(raw2.iv);

    // Incremental mutation
    await store.set((draft) => {
      draft["3"] = { id: "3", name: "Doc 3" };
      delete draft["1"];
    });

    const updatedState = await store.get();
    expect(updatedState).toEqual({
      "2": { id: "2", name: "Doc 2" },
      "3": { id: "3", name: "Doc 3" },
    });

    const db2 = await openSyncDB(storageKey);
    const deleted1 = await db2.get(STATE_ENTITIES_STORE, "1");
    const raw3 = await db2.get(STATE_ENTITIES_STORE, "3");
    db2.close();

    expect(deleted1).toBeUndefined();
    expect(isEncryptedPayload(raw3)).toBe(true);

    store.destroy();
  });
});

function createDelayedCodec(delayMs = 4): StorageCodec {
  const prefix = "syncraft-custom-codec:";
  return {
    id: "delayed-reverse-json",
    async encode(value: unknown): Promise<unknown> {
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
      const json = JSON.stringify(value);
      return prefix + Array.from(json).reverse().join("");
    },
    async decode<T>(raw: unknown): Promise<T> {
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
      if (typeof raw !== "string" || !raw.startsWith(prefix)) {
        throw new Error("Invalid custom codec payload");
      }
      const json = Array.from(raw.slice(prefix.length)).reverse().join("");
      return JSON.parse(json) as T;
    },
  };
}

describe("StorageCodec integration", () => {
  it("encodes document state and outbox/archive with a custom codec and keeps metadata top-level", async () => {
    const key = "custom-codec-document-test";
    const codec = createDelayedCodec();
    const store = createSyncStore<{ secret: string; count: number }>({
      storageKey: key,
      codec,
      retainSyncedEntries: true,
      initialState: { secret: "initial-custom-codec-secret", count: 0 },
    });
    await store.hydrate();
    await store.set((draft) => {
      draft.secret = "updated-custom-codec-secret";
      draft.count = 1;
    });
    const outbox = await store.getOutbox();
    expect(outbox).toHaveLength(1);
    expect(outbox[0]!.patches.length).toBeGreaterThan(0);

    const db = await openSyncDB(key);
    const rawState = await db.get(STATE_STORE, STATE_KEY);
    const rawOutbox = (await db.getAll(OUTBOX_STORE)) as Record<string, unknown>[];
    db.close();

    expect(typeof rawState).toBe("string");
    expect(JSON.stringify(rawState)).not.toContain("updated-custom-codec-secret");
    expect(rawOutbox).toHaveLength(1);
    const rawEntry = rawOutbox[0]!;
    expect(rawEntry.id).toBe(outbox[0]!.id);
    expect(rawEntry.timestamp).toBe(outbox[0]!.timestamp);
    expect(rawEntry.payload).toBeDefined();
    expect(rawEntry).not.toHaveProperty("patches");
    expect(rawEntry).not.toHaveProperty("inversePatches");
    expect(JSON.stringify(rawOutbox)).not.toContain("updated-custom-codec-secret");

    await store.clearOutbox([outbox[0]!.id]);
    const archived = await store.getArchivedOutbox();
    expect(archived).toHaveLength(1);
    expect(archived[0]!.syncStatus).toBe("synced");
    expect(archived[0]!.patches).toEqual(outbox[0]!.patches);

    const db2 = await openSyncDB(key);
    const rawArchive = (await db2.getAll(OUTBOX_ARCHIVE_STORE)) as Record<string, unknown>[];
    db2.close();
    expect(rawArchive).toHaveLength(1);
    const rawArchived = rawArchive[0]!;
    expect(rawArchived.id).toBe(outbox[0]!.id);
    expect(rawArchived.timestamp).toBe(outbox[0]!.timestamp);
    expect(typeof rawArchived.archivedAt).toBe("number");
    expect(rawArchived.syncStatus).toBe("synced");
    expect(rawArchived.payload).toBeDefined();
    expect(rawArchived).not.toHaveProperty("patches");
    expect(JSON.stringify(rawArchive)).not.toContain("custom-codec-secret");

    const reopened = createSyncStore<{ secret: string; count: number }>({
      storageKey: key,
      codec,
      retainSyncedEntries: true,
    });
    await reopened.hydrate();
    expect(await reopened.get()).toEqual({ secret: "updated-custom-codec-secret", count: 1 });
    expect(await reopened.getArchivedOutbox()).toHaveLength(1);
    reopened.destroy();
    store.destroy();
  });

  it("encodes collection entities and outbox with a custom codec through full rewrites", async () => {
    const key = "custom-codec-collection-test";
    const codec = createDelayedCodec();
    const store = createSyncStore<Record<string, { id: string; name: string }>>({
      storageKey: key,
      storageMode: "collection",
      idField: "id",
      codec,
      initialState: {
        a: { id: "a", name: "collection-secret-a" },
        b: { id: "b", name: "collection-secret-b" },
      },
    });
    await store.hydrate();
    await store.set((draft) => {
      draft.c = { id: "c", name: "collection-secret-c" };
    });
    await store.setServerState({
      d: { id: "d", name: "collection-server-secret-d" },
    });
    expect(await store.get()).toEqual({
      d: { id: "d", name: "collection-server-secret-d" },
    });

    const db = await openSyncDB(key);
    const rawEntities = (await db.getAll(STATE_ENTITIES_STORE)) as unknown[];
    const rawOutbox = (await db.getAll(OUTBOX_STORE)) as unknown[];
    db.close();
    expect(rawEntities).toHaveLength(1);
    expect(typeof rawEntities[0]).toBe("string");
    expect(JSON.stringify(rawEntities)).not.toContain("collection-server-secret-d");
    expect(JSON.stringify(rawOutbox)).not.toContain("collection-secret-c");
    expect(JSON.stringify(rawOutbox)).not.toContain("collection-server-secret-d");

    const reopened = createSyncStore<Record<string, { id: string; name: string }>>({
      storageKey: key,
      storageMode: "collection",
      idField: "id",
      codec,
    });
    await reopened.hydrate();
    expect(await reopened.get()).toEqual({
      d: { id: "d", name: "collection-server-secret-d" },
    });
    expect((await reopened.getOutbox()).length).toBeGreaterThanOrEqual(1);
    reopened.destroy();
    store.destroy();
  });

  it("encrypts outbox and archive payloads with encryptionKey and preserves chronological reads", async () => {
    const key = "encrypted-outbox-archive-test";
    const store = createSyncStore<{ secret: string; step: number }>({
      storageKey: key,
      encryptionKey: "outbox-archive-passphrase",
      retainSyncedEntries: true,
      initialState: { secret: "initial-encrypted-outbox-secret", step: 0 },
    });
    await store.hydrate();
    for (const step of [1, 2, 3]) {
      await store.set((draft) => {
        draft.step = step;
        draft.secret = `encrypted-outbox-secret-${step}`;
      });
    }
    const all = await store.getOutbox();
    expect(all).toHaveLength(3);
    expect(all.map((entry) => entry.timestamp)).toEqual(
      [...all.map((entry) => entry.timestamp)].sort((a, b) => a - b),
    );
    const limited = await store.getOutbox(2);
    expect(limited.map((entry) => entry.id)).toEqual(all.slice(0, 2).map((entry) => entry.id));

    const db = await openSyncDB(key);
    const rawOutbox = (await db.getAll(OUTBOX_STORE)) as Record<string, unknown>[];
    const rawState = await db.get(STATE_STORE, STATE_KEY);
    db.close();
    expect(isEncryptedPayload(rawState)).toBe(true);
    expect(rawOutbox).toHaveLength(3);
    const rawById = new Map(rawOutbox.map((raw) => [raw.id, raw]));
    for (const entry of all) {
      const raw = rawById.get(entry.id);
      expect(raw).toBeDefined();
      expect(raw!.timestamp).toBe(entry.timestamp);
      expect(raw).not.toHaveProperty("patches");
      expect(raw).not.toHaveProperty("inversePatches");
      expect(isEncryptedPayload(raw!.payload)).toBe(true);
    }
    expect(JSON.stringify(rawOutbox)).not.toContain("encrypted-outbox-secret");

    await store.clearOutbox([all[0]!.id, all[1]!.id]);
    const archivedLimited = await store.getArchivedOutbox(1);
    expect(archivedLimited).toHaveLength(1);
    expect(archivedLimited[0]!.id).toBe(all[0]!.id);
    expect(archivedLimited[0]!.syncStatus).toBe("synced");
    expect(archivedLimited[0]!.patches).toEqual(all[0]!.patches);

    const db2 = await openSyncDB(key);
    const rawArchive = (await db2.getAll(OUTBOX_ARCHIVE_STORE)) as Record<string, unknown>[];
    db2.close();
    expect(rawArchive).toHaveLength(2);
    for (const raw of rawArchive) {
      expect(typeof raw.archivedAt).toBe("number");
      expect(raw.syncStatus).toBe("synced");
      expect(isEncryptedPayload(raw.payload)).toBe(true);
      expect(raw).not.toHaveProperty("patches");
    }
    expect(JSON.stringify(rawArchive)).not.toContain("encrypted-outbox-secret");

    expect(await store.clearArchivedOutbox({ olderThan: 0 })).toBe(0);
    expect(await store.getArchivedOutbox()).toHaveLength(2);
    expect(await store.clearArchivedOutbox({ olderThan: Date.now() + 60_000 })).toBe(2);
    expect(await store.getArchivedOutbox()).toHaveLength(0);
    expect(await store.getOutbox()).toHaveLength(1);
    store.destroy();
  });

  it("handles delayed async codec writes and reads in document mode", async () => {
    const key = "delayed-codec-document-test";
    const codec = createDelayedCodec(5);
    const store = createSyncStore<{ value: string }>({
      storageKey: key,
      codec,
      retainSyncedEntries: true,
      initialState: { value: "delayed-initial" },
    });
    await store.hydrate();
    await store.set((draft) => {
      draft.value = "delayed-updated";
    });
    await store.setServerState({ value: "delayed-server" });
    expect(await store.get()).toEqual({ value: "delayed-server" });
    const outbox = await store.getOutbox();
    expect(outbox).toHaveLength(1);
    await store.clearOutbox([outbox[0]!.id]);

    const reopened = createSyncStore<{ value: string }>({
      storageKey: key,
      codec,
      retainSyncedEntries: true,
    });
    expect(await reopened.hydrate()).toEqual({ value: "delayed-server" });
    expect(await reopened.getOutbox()).toHaveLength(0);
    const archived = await reopened.getArchivedOutbox();
    expect(archived).toHaveLength(1);
    expect(archived[0]!.patches.length).toBeGreaterThan(0);
    store.destroy();
    reopened.destroy();
  });

  it("handles delayed async codec writes and reads in collection mode", async () => {
    const key = "delayed-codec-collection-test";
    const codec = createDelayedCodec(5);
    const store = createSyncStore<Record<string, { id: string; name: string }>>({
      storageKey: key,
      storageMode: "collection",
      idField: "id",
      codec,
      retainSyncedEntries: true,
      initialState: {
        a: { id: "a", name: "delayed-collection-a" },
      },
    });
    await store.hydrate();
    await store.set((draft) => {
      draft.b = { id: "b", name: "delayed-collection-b" };
    });
    await store.setServerState({
      c: { id: "c", name: "delayed-collection-c" },
    });
    const outbox = await store.getOutbox();
    expect(outbox).toHaveLength(1);
    await store.clearOutbox([outbox[0]!.id]);

    const reopened = createSyncStore<Record<string, { id: string; name: string }>>({
      storageKey: key,
      storageMode: "collection",
      idField: "id",
      codec,
      retainSyncedEntries: true,
    });
    expect(await reopened.hydrate()).toEqual({
      c: { id: "c", name: "delayed-collection-c" },
    });
    expect(await reopened.getArchivedOutbox()).toHaveLength(1);
    store.destroy();
    reopened.destroy();
  });

  it("supports dropOldest overflow on encoded outbox entries", async () => {
    const key = "encoded-outbox-drop-oldest-test";
    const codec = createDelayedCodec(0);
    const store = createSyncStore<{ value: number }>({
      storageKey: key,
      codec,
      maxOutboxSize: 2,
      overflowStrategy: "dropOldest",
      initialState: { value: 0 },
    });
    await store.hydrate();
    for (const value of [1, 2, 3]) {
      await store.set((draft) => {
        draft.value = value;
      });
    }
    const outbox = await store.getOutbox();
    expect(outbox).toHaveLength(2);
    expect(outbox.map((entry) => entry.patches[0]?.value)).toEqual([2, 3]);
    store.destroy();
  });

  it("reads legacy plaintext outbox entries and re-encodes them when archiving", async () => {
    const key = "legacy-plaintext-outbox-codec-test";
    const codec = createDelayedCodec(0);
    const store = createSyncStore<{ value: string }>({
      storageKey: key,
      codec,
      retainSyncedEntries: true,
      initialState: { value: "legacy-outbox-initial" },
    });
    await store.hydrate();
    const legacyEntry = {
      id: "legacy-plaintext-entry",
      timestamp: 1,
      patches: [{ op: "replace", path: ["value"], value: "legacy-plaintext-secret" }],
      inversePatches: [],
    };
    const db = await openSyncDB(key);
    await db.put(OUTBOX_STORE, legacyEntry);
    db.close();

    const outbox = await store.getOutbox();
    expect(outbox).toHaveLength(1);
    expect(outbox[0]!.id).toBe("legacy-plaintext-entry");
    expect(outbox[0]!.patches).toEqual(legacyEntry.patches);

    await store.clearOutbox([legacyEntry.id]);
    const db2 = await openSyncDB(key);
    const rawArchive = (await db2.getAll(OUTBOX_ARCHIVE_STORE)) as Record<string, unknown>[];
    db2.close();
    expect(rawArchive).toHaveLength(1);
    expect(rawArchive[0]).not.toHaveProperty("patches");
    expect(rawArchive[0]!.payload).toBeDefined();
    expect(JSON.stringify(rawArchive)).not.toContain("legacy-plaintext-secret");
    const archived = await store.getArchivedOutbox();
    expect(archived).toHaveLength(1);
    expect(archived[0]!.patches).toEqual(legacyEntry.patches);
    store.destroy();
  });

  it("rejects with SyncraftError when an encrypted outbox payload is corrupted", async () => {
    const key = "corrupt-encrypted-outbox-test";
    const passphrase = "corrupt-outbox-passphrase";
    const store = createSyncStore<{ value: string }>({
      storageKey: key,
      encryptionKey: passphrase,
      initialState: { value: "corrupt-secret-initial" },
    });
    await store.hydrate();
    await store.set((draft) => {
      draft.value = "corrupt-secret-updated";
    });
    store.destroy();

    const db = await openSyncDB(key);
    const rawEntries = (await db.getAll(OUTBOX_STORE)) as Record<string, unknown>[];
    expect(rawEntries).toHaveLength(1);
    const rawEntry = rawEntries[0]!;
    const payload = rawEntry.payload as {
      __syncraft_encrypted: true;
      iv: Uint8Array;
      data: ArrayBuffer | Uint8Array;
    };
    const dataBytes = ArrayBuffer.isView(payload.data)
      ? new Uint8Array(payload.data.buffer, payload.data.byteOffset, payload.data.byteLength)
      : new Uint8Array(payload.data);
    const tampered = new Uint8Array(dataBytes);
    tampered[0] = (tampered[0] ?? 0) ^ 0xff;
    await db.put(OUTBOX_STORE, {
      ...rawEntry,
      payload: { ...payload, data: tampered },
    });
    db.close();

    const reopened = createSyncStore<{ value: string }>({
      storageKey: key,
      encryptionKey: passphrase,
    });
    await reopened.hydrate();
    await expect(reopened.getOutbox()).rejects.toThrow(SyncraftError);
    await expect(reopened.getOutbox()).rejects.toThrow(/invalid key or tampered/);
    reopened.destroy();
  });

  it("propagates custom codec decode errors for corrupt outbox payloads", async () => {
    const key = "corrupt-custom-codec-outbox-test";
    const codec = createDelayedCodec(0);
    const store = createSyncStore<{ value: string }>({
      storageKey: key,
      codec,
      initialState: { value: "custom-corrupt-initial" },
    });
    await store.hydrate();
    await store.set((draft) => {
      draft.value = "custom-corrupt-updated";
    });
    store.destroy();

    const db = await openSyncDB(key);
    const rawEntries = (await db.getAll(OUTBOX_STORE)) as Record<string, unknown>[];
    expect(rawEntries).toHaveLength(1);
    await db.put(OUTBOX_STORE, { ...rawEntries[0]!, payload: "not-a-valid-payload" });
    db.close();

    const reopened = createSyncStore<{ value: string }>({
      storageKey: key,
      codec,
    });
    await reopened.hydrate();
    await expect(reopened.getOutbox()).rejects.toThrow("Invalid custom codec payload");
    reopened.destroy();
  });

  it("clears sensitive state on purge and destroy", async () => {
    const key = "purge-destroy-codec-test";
    const codec = createDelayedCodec(0);
    const store = createSyncStore<{ secret: string }>({
      storageKey: key,
      codec,
      initialState: { secret: "sensitive-purge-secret" },
    });
    await store.hydrate();
    await store.set((draft) => {
      draft.secret = "sensitive-after-set";
    });
    expect(store.getSnapshot()).toEqual({ secret: "sensitive-after-set" });

    await store.purge();
    expect(store.getSnapshot()).toBeUndefined();
    await expect(store.getOutbox()).rejects.toThrow(/database is not initialized/);
    await store.hydrate();
    expect(await store.get()).toEqual({ secret: "sensitive-purge-secret" });
    store.destroy();
    expect(store.getSnapshot()).toBeUndefined();
    await expect(store.get()).rejects.toThrow(/destroyed/);
  });

  it("rejects malformed decoded outbox payloads and warns when codec overrides encryptionKey", async () => {
    const key = "malformed-decoded-outbox-test";
    const warn = vi.fn();
    const logger = { warn, error: vi.fn() };
    const codec: StorageCodec = {
      id: "malformed-payload-test",
      encode: (value) => `encoded:${JSON.stringify(value)}`,
      decode: <T>(raw: unknown): T => {
        if (raw === "not-an-object") return null as unknown as T;
        if (raw === "missing-patches") return { inversePatches: [] } as unknown as T;
        if (typeof raw !== "string" || !raw.startsWith("encoded:")) {
          throw new Error("Unexpected malformed test payload");
        }
        return JSON.parse(raw.slice("encoded:".length)) as T;
      },
    };

    const store = createSyncStore<{ value: string }>({
      storageKey: key,
      codec,
      encryptionKey: "ignored-encryption-key",
      logger,
      initialState: { value: "warn-secret" },
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toMatch(/codec.*precedence.*encryptionKey/i);

    await store.hydrate();
    await store.set((draft) => {
      draft.value = "warn-secret-updated";
    });
    store.destroy();

    const db = await openSyncDB(key);
    const rawEntries = (await db.getAll(OUTBOX_STORE)) as Record<string, unknown>[];
    db.close();
    expect(rawEntries).toHaveLength(1);

    for (const payload of ["not-an-object", "missing-patches"]) {
      const writeDb = await openSyncDB(key);
      await writeDb.put(OUTBOX_STORE, { ...rawEntries[0]!, payload });
      writeDb.close();

      const reopened = createSyncStore<{ value: string }>({
        storageKey: key,
        codec,
      });
      await reopened.hydrate();
      await expect(reopened.getOutbox()).rejects.toThrow(SyncraftError);
      await expect(reopened.getOutbox()).rejects.toThrow(/invalid/i);
      reopened.destroy();
    }
  });
});

async function derivePassphraseKey(
  passphrase: string,
  salt: Uint8Array,
  iterations: number,
): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(passphrase),
    { name: "PBKDF2" },
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: salt as unknown as BufferSource, iterations, hash: "SHA-256" },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

describe("AES-GCM codec hardening", () => {
  it("creates a persisted 16-byte random salt with 600_000 iterations for new passphrase databases", async () => {
    const key = "aes-gcm-random-salt-test";
    const passphrase = "random-salt-passphrase";
    const store = createSyncStore<{ secret: string }>({
      storageKey: key,
      encryptionKey: passphrase,
      initialState: { secret: "new-salt-secret" },
    });
    await store.hydrate();
    await store.set((draft) => {
      draft.secret = "new-salt-secret-updated";
    });

    const db = await openSyncDB(key);
    const rawState = await db.get(STATE_STORE, STATE_KEY);
    const saltRecord = await readCryptoSalt(db);
    db.close();

    expect(isEncryptedPayload(rawState)).toBe(true);
    expect(saltRecord).toBeDefined();
    expect(saltRecord!.salt).toBeInstanceOf(Uint8Array);
    expect(saltRecord!.salt.byteLength).toBe(16);
    expect(saltRecord!.iterations).toBe(600_000);
    expect(Array.from(saltRecord!.salt)).not.toEqual(
      Array.from(new TextEncoder().encode(`syncraft-salt:${key}`).slice(0, 16)),
    );
    expect(JSON.stringify(rawState)).not.toContain("new-salt-secret");

    const expectedKey = await derivePassphraseKey(
      passphrase,
      saltRecord!.salt,
      saltRecord!.iterations,
    );
    expect(await decryptData(rawState, expectedKey)).toEqual({
      secret: "new-salt-secret-updated",
    });

    store.destroy();

    const reopened = createSyncStore<{ secret: string }>({
      storageKey: key,
      encryptionKey: passphrase,
    });
    expect(await reopened.hydrate()).toEqual({ secret: "new-salt-secret-updated" });

    const db2 = await openSyncDB(key);
    const saltAfterReopen = await readCryptoSalt(db2);
    db2.close();
    expect(Array.from(saltAfterReopen!.salt)).toEqual(Array.from(saltRecord!.salt));
    reopened.destroy();
  });

  it("generates different salts for different databases", async () => {
    const passphrase = "shared-passphrase";
    const storeA = createSyncStore<{ value: string }>({
      storageKey: "aes-gcm-salt-db-a",
      encryptionKey: passphrase,
      initialState: { value: "a" },
    });
    const storeB = createSyncStore<{ value: string }>({
      storageKey: "aes-gcm-salt-db-b",
      encryptionKey: passphrase,
      initialState: { value: "b" },
    });
    await storeA.hydrate();
    await storeB.hydrate();

    const dbA = await openSyncDB("aes-gcm-salt-db-a");
    const dbB = await openSyncDB("aes-gcm-salt-db-b");
    const saltA = await readCryptoSalt(dbA);
    const saltB = await readCryptoSalt(dbB);
    dbA.close();
    dbB.close();

    expect(saltA).toBeDefined();
    expect(saltB).toBeDefined();
    expect(Array.from(saltA!.salt)).not.toEqual(Array.from(saltB!.salt));
    storeA.destroy();
    storeB.destroy();
  });

  it("falls back to the legacy v0.8 salt without writing crypto_salt when encrypted data already exists", async () => {
    const key = "legacy-v08-fallback-test";
    const passphrase = "legacy-v08-passphrase";
    const legacyKey = await resolveCryptoKey(passphrase, key);

    const db = await openSyncDB(key);
    await db.put(STATE_STORE, await encryptData({ message: "legacy-state-secret" }, legacyKey), STATE_KEY);
    const outboxPatches = [{ op: "replace", path: ["message"], value: "legacy-outbox-secret" }];
    await db.put(OUTBOX_STORE, {
      id: "legacy-outbox-entry",
      timestamp: 1,
      payload: await encryptData({ patches: outboxPatches, inversePatches: [] }, legacyKey),
    });
    await db.put(OUTBOX_ARCHIVE_STORE, {
      id: "legacy-archive-entry",
      timestamp: 2,
      archivedAt: Date.now(),
      syncStatus: "synced",
      payload: await encryptData({ patches: outboxPatches, inversePatches: [] }, legacyKey),
    });
    db.close();

    const store = createSyncStore<{ message: string }>({
      storageKey: key,
      encryptionKey: passphrase,
      retainSyncedEntries: true,
    });
    expect(await store.hydrate()).toEqual({ message: "legacy-state-secret" });
    const outbox = await store.getOutbox();
    expect(outbox).toHaveLength(1);
    expect(outbox[0]!.patches).toEqual(outboxPatches);
    const archived = await store.getArchivedOutbox();
    expect(archived).toHaveLength(1);
    expect(archived[0]!.patches).toEqual(outboxPatches);

    const inspectDb = await openSyncDB(key);
    expect(await readCryptoSalt(inspectDb)).toBeUndefined();
    inspectDb.close();

    await store.set((draft) => {
      draft.message = "legacy-state-updated";
    });
    store.destroy();

    const reopened = createSyncStore<{ message: string }>({
      storageKey: key,
      encryptionKey: passphrase,
      retainSyncedEntries: true,
    });
    expect(await reopened.hydrate()).toEqual({ message: "legacy-state-updated" });
    const reopenedDb = await openSyncDB(key);
    expect(await readCryptoSalt(reopenedDb)).toBeUndefined();
    reopenedDb.close();
    reopened.destroy();
  });

  it("does not treat non-encrypted payload properties in outbox/archive as legacy ciphertext", async () => {
    const key = "non-encrypted-payload-scan-test";
    const passphrase = "non-encrypted-scan-passphrase";
    const db = await openSyncDB(key);
    await db.put(OUTBOX_STORE, { id: "plain-outbox", timestamp: 1, payload: "plain-string" });
    await db.put(OUTBOX_ARCHIVE_STORE, {
      id: "plain-archive",
      timestamp: 2,
      archivedAt: Date.now(),
      syncStatus: "synced",
      payload: { notEncrypted: true },
    });
    db.close();

    const store = createSyncStore<{ secret: string }>({
      storageKey: key,
      encryptionKey: passphrase,
      initialState: { secret: "fresh-secret" },
    });
    await store.hydrate();

    const inspectDb = await openSyncDB(key);
    const salt = await readCryptoSalt(inspectDb);
    const rawState = await inspectDb.get(STATE_STORE, STATE_KEY);
    inspectDb.close();

    expect(salt).toBeDefined();
    expect(salt!.salt.byteLength).toBe(16);
    expect(salt!.iterations).toBe(600_000);
    const derivedKey = await derivePassphraseKey(passphrase, salt!.salt, salt!.iterations);
    expect(await decryptData(rawState, derivedKey)).toEqual({ secret: "fresh-secret" });
    store.destroy();
  });

  it("rejects plaintext payloads on decode before deriving or writing a salt", async () => {
    const key = "decode-plaintext-no-salt-test";
    const codec = createAesGcmCodec("plaintext-reject-passphrase", key);
    await expect(codec.decode({ plaintext: true })).rejects.toThrow(SyncraftError);
    await expect(codec.decode({ plaintext: true })).rejects.toThrow(
      /Store data is not encrypted, but an encryptionKey was configured/,
    );

    const db = await openSyncDB(key);
    expect(await readCryptoSalt(db)).toBeUndefined();
    db.close();
  });

  it("supports CryptoKey and Uint8Array inputs without persisting a passphrase salt", async () => {
    const cryptoKey = await generateEncryptionKey(256);
    const rawBytes = new Uint8Array(32);
    crypto.getRandomValues(rawBytes);

    for (const [storageKey, keyInput] of [
      ["aes-gcm-codec-cryptokey-test", cryptoKey],
      ["aes-gcm-codec-rawbytes-test", rawBytes],
    ] as const) {
      const codec = createAesGcmCodec(keyInput, storageKey);
      const encoded = await codec.encode({ secret: "key-input-secret" });
      expect(isEncryptedPayload(encoded)).toBe(true);
      await expect(codec.decode(encoded)).resolves.toEqual({ secret: "key-input-secret" });

      const db = await openSyncDB(storageKey);
      expect(await readCryptoSalt(db)).toBeUndefined();
      db.close();
    }
  });

  it("shares a single salt across concurrent first encodes and caches it consistently", async () => {
    const key = "aes-gcm-concurrent-salt-test";
    const passphrase = "concurrent-salt-passphrase";
    const codec = createAesGcmCodec(passphrase, key);
    const payloads = await Promise.all([
      codec.encode({ step: 1 }),
      codec.encode({ step: 2 }),
      codec.encode({ step: 3 }),
    ]);

    const db = await openSyncDB(key);
    const salt = await readCryptoSalt(db);
    db.close();
    expect(salt).toBeDefined();
    expect(salt!.salt.byteLength).toBe(16);
    expect(salt!.iterations).toBe(600_000);

    const derivedKey = await derivePassphraseKey(passphrase, salt!.salt, salt!.iterations);
    for (let i = 0; i < payloads.length; i++) {
      await expect(decryptData(payloads[i], derivedKey)).resolves.toEqual({ step: i + 1 });
    }

    const reopenedCodec = createAesGcmCodec(passphrase, key);
    await expect(reopenedCodec.decode(payloads[0])).resolves.toEqual({ step: 1 });
  });

  it("recovers from failed key derivation instead of caching a rejected promise", async () => {
    const key = "aes-gcm-failed-derivation-recovery-test";
    const passphrase = "recovery-passphrase";
    const codec = createAesGcmCodec(passphrase, key);
    const deriveSpy = vi
      .spyOn(globalThis.crypto.subtle, "deriveKey")
      .mockRejectedValueOnce(new Error("transient derivation failure"));

    await expect(codec.encode({ step: 1 })).rejects.toThrow("transient derivation failure");
    deriveSpy.mockRestore();

    const encoded = await codec.encode({ step: 2 });
    expect(isEncryptedPayload(encoded)).toBe(true);
    await expect(codec.decode(encoded)).resolves.toEqual({ step: 2 });
  });

  it("rotates crypto_salt after purge and re-hydrate and decrypts on reopen", async () => {
    const key = "aes-gcm-purge-salt-rotation-test";
    const passphrase = "purge-salt-passphrase";
    const store = createSyncStore<{ secret: string }>({
      storageKey: key,
      encryptionKey: passphrase,
      initialState: { secret: "pre-purge-secret" },
    });
    await store.hydrate();
    await store.set((draft) => {
      draft.secret = "pre-purge-updated";
    });

    const dbBefore = await openSyncDB(key);
    const saltBefore = await readCryptoSalt(dbBefore);
    dbBefore.close();
    expect(saltBefore).toBeDefined();

    await store.purge();
    expect(await store.hydrate()).toEqual({ secret: "pre-purge-secret" });

    const dbAfter = await openSyncDB(key);
    const saltAfter = await readCryptoSalt(dbAfter);
    const rawState = await dbAfter.get(STATE_STORE, STATE_KEY);
    dbAfter.close();

    expect(saltAfter).toBeDefined();
    expect(saltAfter!.salt.byteLength).toBe(16);
    expect(saltAfter!.iterations).toBe(600_000);
    expect(Array.from(saltAfter!.salt)).not.toEqual(Array.from(saltBefore!.salt));
    expect(isEncryptedPayload(rawState)).toBe(true);
    expect(JSON.stringify(rawState)).not.toContain("pre-purge");

    const derivedKey = await derivePassphraseKey(passphrase, saltAfter!.salt, saltAfter!.iterations);
    expect(await decryptData(rawState, derivedKey)).toEqual({ secret: "pre-purge-secret" });
    store.destroy();

    const reopened = createSyncStore<{ secret: string }>({
      storageKey: key,
      encryptionKey: passphrase,
    });
    expect(await reopened.hydrate()).toEqual({ secret: "pre-purge-secret" });
    reopened.destroy();
  });

  it("reads, writes, and validates crypto salt metadata records", async () => {
    const key = "meta-crypto-salt-test";
    const db = await openSyncDB(key);
    expect(await readCryptoSalt(db)).toBeUndefined();

    const salt = new Uint8Array(16);
    crypto.getRandomValues(salt);
    await writeCryptoSalt(db, salt);
    const stored = await readCryptoSalt(db);
    expect(stored).toBeDefined();
    expect(stored!.salt).toBeInstanceOf(Uint8Array);
    expect(Array.from(stored!.salt)).toEqual(Array.from(salt));
    expect(stored!.iterations).toBe(600_000);
    db.close();

    const reopened = await openSyncDB(key);
    const persisted = await readCryptoSalt(reopened);
    expect(Array.from(persisted!.salt)).toEqual(Array.from(salt));
    await reopened.put(META_STORE, { salt: new Uint8Array(8), iterations: 600_000 }, "crypto_salt");
    expect(await readCryptoSalt(reopened)).toBeUndefined();
    await reopened.put(META_STORE, { salt: new Uint8Array(16), iterations: 0 }, "crypto_salt");
    expect(await readCryptoSalt(reopened)).toBeUndefined();
    await reopened.put(META_STORE, { salt: new Uint8Array(16), iterations: 1.5 }, "crypto_salt");
    expect(await readCryptoSalt(reopened)).toBeUndefined();
    await reopened.put(META_STORE, { salt: "not-bytes", iterations: 600_000 }, "crypto_salt");
    expect(await readCryptoSalt(reopened)).toBeUndefined();

    const backing = new Uint8Array(20);
    crypto.getRandomValues(backing);
    const view = backing.subarray(2, 18);
    await reopened.put(META_STORE, { salt: view, iterations: 600_000 }, "crypto_salt");
    const copied = await readCryptoSalt(reopened);
    expect(copied!.salt.byteLength).toBe(16);
    expect(Array.from(copied!.salt)).toEqual(Array.from(view));
    reopened.close();
  });

  it("exposes createAesGcmCodec through the root and crypto barrel entry points", async () => {
    expect(typeof createAesGcmCodec).toBe("function");
    const cryptoBarrel = await import("../crypto/index.js");
    expect(typeof cryptoBarrel.createAesGcmCodec).toBe("function");
  });

  it("rejects Map and Set values in encryptData with a clear SyncraftError in dev mode", async () => {
    const key = await generateEncryptionKey(256);
    await expect(encryptData({ nested: new Map([["a", 1]]) }, key)).rejects.toThrow(SyncraftError);
    await expect(encryptData({ nested: new Map([["a", 1]]) }, key)).rejects.toThrow(/Map/);
    await expect(encryptData({ items: [new Set([1, 2])] }, key)).rejects.toThrow(SyncraftError);
    await expect(encryptData({ items: [new Set([1, 2])] }, key)).rejects.toThrow(/Set/);

    const cyclic: Record<string, unknown> = { ok: true };
    cyclic.self = cyclic;
    cyclic.bad = new Map([["k", "v"]]);
    await expect(encryptData(cyclic, key)).rejects.toThrow(SyncraftError);
    await expect(encryptData(cyclic, key)).rejects.toThrow(/Map/);

    const valid = await encryptData({ ok: true, items: [1, 2] }, key);
    expect(isEncryptedPayload(valid)).toBe(true);
    await expect(decryptData(valid, key)).resolves.toEqual({ ok: true, items: [1, 2] });
  });

  it("resets an explicitly provided createAesGcmCodec instance across purge and re-hydrate", async () => {
    const key = "aes-gcm-explicit-codec-purge-salt-test";
    const passphrase = "explicit-codec-purge-passphrase";
    const store = createSyncStore<{ secret: string }>({
      storageKey: key,
      codec: createAesGcmCodec(passphrase, key),
      initialState: { secret: "explicit-codec-secret" },
    });
    await store.hydrate();
    await store.set((draft) => {
      draft.secret = "explicit-codec-updated";
    });

    const dbBefore = await openSyncDB(key);
    const saltBefore = await readCryptoSalt(dbBefore);
    dbBefore.close();
    expect(saltBefore).toBeDefined();

    await store.purge();
    expect(await store.hydrate()).toEqual({ secret: "explicit-codec-secret" });

    const dbAfter = await openSyncDB(key);
    const saltAfter = await readCryptoSalt(dbAfter);
    dbAfter.close();
    expect(saltAfter).toBeDefined();
    expect(saltAfter!.salt.byteLength).toBe(16);
    expect(saltAfter!.iterations).toBe(600_000);
    expect(Array.from(saltAfter!.salt)).not.toEqual(Array.from(saltBefore!.salt));

    store.destroy();

    const reopened = createSyncStore<{ secret: string }>({
      storageKey: key,
      codec: createAesGcmCodec(passphrase, key),
    });
    expect(await reopened.hydrate()).toEqual({ secret: "explicit-codec-secret" });
    reopened.destroy();
  });

  it("fails fast on an empty passphrase without writing crypto_salt", async () => {
    const key = "aes-gcm-empty-passphrase-test";
    const codec = createAesGcmCodec("", key);
    await expect(codec.encode({ a: 1 })).rejects.toThrow(SyncraftError);
    await expect(codec.encode({ a: 1 })).rejects.toThrow(/passphrase cannot be empty/);

    const db = await openSyncDB(key);
    expect(await readCryptoSalt(db)).toBeUndefined();
    db.close();
  });
});
