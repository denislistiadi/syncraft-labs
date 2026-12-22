/**
 * Tests for the `useSync` Vue composable.
 *
 * Uses @vue/test-utils with a wrapper component pattern
 * to test composables inside a real Vue component lifecycle.
 */
import { describe, it, expect, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { defineComponent, type ShallowRef, type Ref } from "vue";
import { createSyncStore, SyncraftError, type StorageCodec } from "@syncraft-labs/core";
import { createSyncraft, useSync } from "../index.js";

// ─────────────────────────────────────────────────────────────
// Test State Shape
// ─────────────────────────────────────────────────────────────

type TestState = {
  count: number;
  items: string[];
};

const INITIAL_STATE: TestState = { count: 0, items: [] };

let keyCounter = 0;
function uniqueKey(): string {
  keyCounter++;
  return `vue-test-${keyCounter}-${Date.now()}`;
}

/**
 * Custom waitFor helper for Vue composition tests.
 * Periodically executes the assertion until it passes or times out.
 * Needed because IndexedDB uses macro-tasks that aren't flushed by nextTick/flushPromises.
 */
async function waitFor(assertion: () => void, timeout = 5000): Promise<void> {
  const start = Date.now();
  while (true) {
    try {
      assertion();
      return;
    } catch (err) {
      if (Date.now() - start > timeout) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }
}

// ─────────────────────────────────────────────────────────────
// Helper: Mount a composable inside a real component
// ─────────────────────────────────────────────────────────────

interface ComposableResult<T> {
  data: ShallowRef<T | undefined>;
  update: (updater: (draft: T) => void | T) => void;
  refetch: () => Promise<void>;
  isHydrating: Ref<boolean>;
  isSyncing: Ref<boolean>;
  isOffline: Ref<boolean>;
  pendingCount: Ref<number>;
  error: ShallowRef<Error | null>;
  applyRemoteState: (remote: T) => Promise<void>;
  purge: () => Promise<void>;
  destroyStore: () => void;
}


function mountComposable<T extends Record<string, unknown>>(
  key: string,
  options: Parameters<typeof useSync<T>>[1],
) {
  let result: ComposableResult<T>;

  const TestComponent = defineComponent({
    setup() {
      result = useSync<T>(key, options) as ComposableResult<T>;
      return { result };
    },
    template: "<div></div>",
  });

  const plugin = createSyncraft();
  const wrapper = mount(TestComponent, {
    global: {
      plugins: [plugin],
    },
  });

  return {
    get result() {
      return result;
    },
    wrapper,
    plugin,
  };
}

// ─────────────────────────────────────────────────────────────
// Tests
// ─────────────────────────────────────────────────────────────

describe("useSync (Vue)", () => {
  describe("Hydration", () => {
    it("should hydrate from IndexedDB with persisted data", async () => {
      const key = uniqueKey();

      // Pre-populate IndexedDB via core directly
      const directStore = createSyncStore<TestState>({
        storageKey: key,
        initialState: INITIAL_STATE,
      });
      await directStore.hydrate();
      await directStore.set((draft) => {
        draft.count = 42;
        draft.items.push("persisted");
      });
      directStore.destroy();

      // Mount composable
      const { result } = mountComposable<TestState>(key, {
        initialState: INITIAL_STATE,
      });

      // Wait for hydration
      await waitFor(() => {
        expect(result.isHydrating.value).toBe(false);
      });

      expect(result.data.value?.count).toBe(42);
      expect(result.data.value?.items).toEqual(["persisted"]);
    });

    it("should use initialState when IndexedDB is empty", async () => {
      const key = uniqueKey();

      const { result } = mountComposable<TestState>(key, {
        initialState: INITIAL_STATE,
      });

      // Wait for hydration
      await waitFor(() => {
        expect(result.isHydrating.value).toBe(false);
      });

      expect(result.data.value?.count).toBe(0);
      expect(result.data.value?.items).toEqual([]);
    });
  });

  describe("Fetcher", () => {
    it("should call fetcher when store is empty after hydration", async () => {
      const key = uniqueKey();

      const fetcher = vi.fn().mockResolvedValue({
        count: 99,
        items: ["from-server"],
      } satisfies TestState);

      const { result } = mountComposable<TestState>(key, { fetcher });

      // Wait for fetcher to populate the data
      await waitFor(() => {
        expect(result.data.value?.count).toBe(99);
      });

      expect(fetcher).toHaveBeenCalledOnce();
      expect(result.data.value?.items).toEqual(["from-server"]);
    });

    it("should deduplicate fetcher calls when multiple components mount with same key", async () => {
      const key = uniqueKey();

      const fetcher = vi.fn().mockImplementation(async () => {
        await new Promise((r) => setTimeout(r, 20));
        return { count: 888, items: ["vue-shared"] } satisfies TestState;
      });

      let res1!: ComposableResult<TestState>;
      let res2!: ComposableResult<TestState>;

      const DualComponent = defineComponent({
        setup() {
          res1 = useSync<TestState>(key, { fetcher }) as ComposableResult<TestState>;
          res2 = useSync<TestState>(key, { fetcher }) as ComposableResult<TestState>;
          return () => null;
        },
      });

      mount(DualComponent, {
        global: {
          plugins: [createSyncraft()],
        },
      });

      await waitFor(() => {
        expect(res1.data.value?.count).toBe(888);
        expect(res2.data.value?.count).toBe(888);
      });

      expect(fetcher).toHaveBeenCalledTimes(1);
    });
  });

  describe("Optimistic Updates", () => {
    it("should update state optimistically via draft updater", async () => {
      const key = uniqueKey();

      const { result } = mountComposable<TestState>(key, {
        initialState: INITIAL_STATE,
      });

      // Wait for hydration
      await waitFor(() => {
        expect(result.isHydrating.value).toBe(false);
      });

      // Perform update
      result.update((draft) => {
        draft.count = 7;
        draft.items.push("new-item");
      });

      // Wait for update to reflect in reactive state
      await waitFor(() => {
        expect(result.data.value?.count).toBe(7);
      });

      expect(result.data.value?.items).toEqual(["new-item"]);
    });

    it("should expose error in error ref when update fails without throwing", async () => {
      const key = uniqueKey();

      const { result } = mountComposable<TestState>(key, {
        initialState: INITIAL_STATE,
        maxOutboxSize: 1,
        overflowStrategy: "reject",
      });

      await waitFor(() => {
        expect(result.isHydrating.value).toBe(false);
      });

      result.update((d) => {
        d.count = 1;
      });

      await waitFor(() => {
        expect(result.data.value?.count).toBe(1);
      });

      result.update((d) => {
        d.count = 2;
      });

      await waitFor(() => {
        expect(result.error.value).not.toBeNull();
      });

      expect(result.error.value).toBeInstanceOf(SyncraftError);
      expect((result.error.value as SyncraftError).source).toBe("store");
    });
  });

  describe("Error Contract & Refetch", () => {
    it("refetch rethrows on failure and sets error ref", async () => {
      const key = uniqueKey();
      const failingFetcher = vi.fn().mockRejectedValue(new Error("Vue Network Error"));

      const { result } = mountComposable<TestState>(key, {
        initialState: INITIAL_STATE,
        fetcher: failingFetcher,
      });

      await waitFor(() => {
        expect(result.isHydrating.value).toBe(false);
      });

      await expect(result.refetch()).rejects.toThrow("Vue Network Error");
      expect(result.error.value?.message).toContain("Vue Network Error");
      expect((result.error.value as SyncraftError).source).toBe("fetch");
    });

    it("successful sync does not clear unrelated fetch error", async () => {
      const key = uniqueKey();
      const pusher = vi.fn().mockResolvedValue(undefined);
      const failingFetcher = vi.fn().mockRejectedValue(new Error("Vue Fetch Error"));

      const { result } = mountComposable<TestState>(key, {
        initialState: INITIAL_STATE,
        fetcher: failingFetcher,
        pusher,
        syncInterval: 50,
      });

      await waitFor(() => {
        expect(result.isHydrating.value).toBe(false);
      });

      await expect(result.refetch()).rejects.toThrow("Vue Fetch Error");
      expect(result.error.value?.message).toContain("Vue Fetch Error");

      result.update((d) => {
        d.count = 100;
      });

      await waitFor(() => {
        expect(pusher).toHaveBeenCalled();
      });

      // Fetch error remains intact
      expect(result.error.value?.message).toContain("Vue Fetch Error");
    });
  });

  describe("Adapter option forwarding", () => {
    it("keeps syncing when a reader with empty options mounts after the writer", async () => {
      const key = uniqueKey();
      const pusher = vi.fn().mockResolvedValue(undefined);
      let writer!: ComposableResult<TestState>;
      let reader!: ComposableResult<TestState>;

      const DualComponent = defineComponent({
        setup() {
          writer = useSync<TestState>(key, {
            initialState: INITIAL_STATE,
            pusher,
            syncInterval: 30,
          }) as ComposableResult<TestState>;
          reader = useSync<TestState>(key, {}) as ComposableResult<TestState>;
          return () => null;
        },
      });

      mount(DualComponent, {
        global: {
          plugins: [createSyncraft()],
        },
      });

      await waitFor(() => {
        expect(writer.isHydrating.value).toBe(false);
        expect(reader.isHydrating.value).toBe(false);
      });

      reader.update((draft) => {
        draft.count = 1;
      });

      await waitFor(() => {
        expect(pusher).toHaveBeenCalledTimes(1);
      });
    });

    it("starts syncing when a later component brings the pusher", async () => {
      const key = uniqueKey();
      const pusher = vi.fn().mockResolvedValue(undefined);
      let reader!: ComposableResult<TestState>;
      let writer!: ComposableResult<TestState>;

      const DualComponent = defineComponent({
        setup() {
          reader = useSync<TestState>(key, {
            initialState: INITIAL_STATE,
          }) as ComposableResult<TestState>;
          writer = useSync<TestState>(key, {
            pusher,
            syncInterval: 30,
          }) as ComposableResult<TestState>;
          return () => null;
        },
      });

      mount(DualComponent, {
        global: {
          plugins: [createSyncraft()],
        },
      });

      await waitFor(() => {
        expect(reader.isHydrating.value).toBe(false);
        expect(writer.isHydrating.value).toBe(false);
      });

      reader.update((draft) => {
        draft.count = 1;
      });

      await waitFor(() => {
        expect(pusher).toHaveBeenCalledTimes(1);
      });
    });

    it("forwards logger and onRollback from useSync options to the store", async () => {
      const key = uniqueKey();
      const logger = { warn: vi.fn(), error: vi.fn() };
      const onRollback = vi.fn();

      const { result } = mountComposable<TestState>(key, {
        initialState: INITIAL_STATE,
        logger,
        onRollback,
      });

      await waitFor(() => {
        expect(result.isHydrating.value).toBe(false);
      });

      const originalTransaction = IDBDatabase.prototype.transaction;
      const txSpy = vi
        .spyOn(IDBDatabase.prototype, "transaction")
        .mockImplementation(function (
          this: IDBDatabase,
          storeNames: string | Iterable<string>,
          mode?: IDBTransactionMode,
          options?: IDBTransactionOptions,
        ): IDBTransaction {
          const names = typeof storeNames === "string" ? [storeNames] : Array.from(storeNames);
          if (mode === "readwrite" && names.includes("outbox")) {
            throw new Error("Simulated persistence failure");
          }
          return originalTransaction.call(this, storeNames, mode, options);
        });

      try {
        result.update((draft) => {
          draft.count = 1;
        });

        await waitFor(() => {
          expect(onRollback).toHaveBeenCalledTimes(1);
        });

        expect(logger.error).toHaveBeenCalledWith(
          expect.stringContaining("Persistence failed"),
          expect.any(Error),
        );
      } finally {
        txSpy.mockRestore();
      }
    });
  });

  describe("Conflict Resolution & applyRemoteState", () => {
    it("should apply remote state with lastWriteWins strategy", async () => {
      const key = uniqueKey();
      const { result } = mountComposable<TestState>(key, {
        initialState: { count: 10, items: ["vue-local"] },
      });

      await waitFor(() => {
        expect(result.isHydrating.value).toBe(false);
      });

      await result.applyRemoteState({ count: 99, items: ["vue-remote"] });

      expect(result.data.value).toEqual({ count: 99, items: ["vue-remote"] });
    });

    it("should apply custom conflict resolution and trigger onConflictResolved", async () => {
      const key = uniqueKey();
      const onConflictResolved = vi.fn();

      const { result } = mountComposable<TestState>(key, {
        initialState: { count: 2, items: ["v1"] },
        conflictStrategy: "custom",
        resolver: ({ local, remote }) => ({
          count: local.count + remote.count,
          items: [...local.items, ...remote.items],
        }),
        onConflictResolved,
      });

      await waitFor(() => {
        expect(result.isHydrating.value).toBe(false);
      });

      await result.applyRemoteState({ count: 8, items: ["v2"] });

      expect(result.data.value).toEqual({ count: 10, items: ["v1", "v2"] });
      expect(onConflictResolved).toHaveBeenCalledWith({
        strategy: "custom",
        storageKey: key,
      });
    });
  });


  describe("Storage Quota Handling", () => {
    it("should accept onQuotaExceeded option in useSync composable", async () => {
      const key = uniqueKey();
      const onQuotaExceeded = vi.fn();

      const { result } = mountComposable<TestState>(key, {
        initialState: INITIAL_STATE,
        onQuotaExceeded,
      });

      await waitFor(() => {
        expect(result.isHydrating.value).toBe(false);
      });

      result.update((d) => {
        d.count = 42;
      });

      await waitFor(() => {
        expect(result.data.value?.count).toBe(42);
      });
      expect(result.error.value).toBeNull();
    });
  });

  describe("Encryption at Rest", () => {
    it("should encrypt state at rest in IndexedDB when encryptionKey is provided", async () => {
      const key = uniqueKey();
      const encryptionKey = "vue-test-secret-passphrase";

      const { result } = mountComposable<TestState>(key, {
        initialState: INITIAL_STATE,
        encryptionKey,
      });

      await waitFor(() => {
        expect(result.isHydrating.value).toBe(false);
      });

      result.update((d) => {
        d.count = 88;
        d.items.push("encrypted-vue-item");
      });

      await waitFor(() => {
        expect(result.data.value?.count).toBe(88);
      });

      const raw = await new Promise<any>((resolve, reject) => {
        const req = indexedDB.open(`syncraft-labs_${key}`);
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction("state", "readonly");
          const store = tx.objectStore("state");
          const getReq = store.get("current");
          getReq.onerror = () => reject(getReq.error);
          getReq.onsuccess = () => {
            db.close();
            resolve(getReq.result);
          };
        };
      });

      const { isEncryptedPayload } = await import("@syncraft-labs/core");
      expect(raw).toBeDefined();
      expect(isEncryptedPayload(raw)).toBe(true);
    });

    it("should forward a custom codec option and persist encoded state", async () => {
      const key = uniqueKey();
      const initialState: TestState = { count: 6, items: ["encoded-vue"] };
      const encode = vi.fn((value: unknown) => `vue-codec:${JSON.stringify(value)}`);
      const codec: StorageCodec = {
        id: "vue-test-codec",
        encode,
        decode: <T>(raw: unknown): T => {
          if (typeof raw !== "string" || !raw.startsWith("vue-codec:")) {
            throw new Error("Invalid Vue test codec payload");
          }
          return JSON.parse(raw.slice("vue-codec:".length)) as T;
        },
      };

      const { result } = mountComposable<TestState>(key, {
        initialState,
        codec,
      });

      await waitFor(() => {
        expect(result.isHydrating.value).toBe(false);
      });

      expect(encode).toHaveBeenCalled();
      const raw = await new Promise<unknown>((resolve, reject) => {
        const req = indexedDB.open(`syncraft-labs_${key}`);
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction("state", "readonly");
          const getReq = tx.objectStore("state").get("current");
          getReq.onerror = () => {
            db.close();
            reject(getReq.error);
          };
          getReq.onsuccess = () => {
            db.close();
            resolve(getReq.result);
          };
        };
      });
      expect(raw).toBe(`vue-codec:${JSON.stringify(initialState)}`);
    });
  });

  describe("Outbox status", () => {
    it("exposes pendingCount and resets it after purge", async () => {
      const key = uniqueKey();
      const { result } = mountComposable<TestState>(key, {
        initialState: INITIAL_STATE,
      });

      await waitFor(() => {
        expect(result.isHydrating.value).toBe(false);
      });
      expect(result.pendingCount.value).toBe(0);

      result.update((draft) => {
        draft.count = 1;
      });

      await waitFor(() => {
        expect(result.pendingCount.value).toBe(1);
      });

      await result.purge();

      expect(result.pendingCount.value).toBe(0);
      expect(result.data.value).toBeUndefined();
    });
  });
});



