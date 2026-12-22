/**
 * Tests for the `useSync` React hook.
 *
 * Uses @testing-library/react's renderHook + fake-indexeddb
 * to test the full hydration → update → sync lifecycle.
 */
import { describe, it, expect, vi } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { createSyncStore, SyncraftError, type StorageCodec } from "@syncraft-labs/core";
import { useSync, _resetRegistry, SyncraftProvider } from "../index.js";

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
  return `react-test-${keyCounter}-${Date.now()}`;
}

// ─────────────────────────────────────────────────────────────
// Tests
// ─────────────────────────────────────────────────────────────

describe("useSync", () => {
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

      // Now use the hook - should read persisted data from IDB
      const { result } = renderHook(
        () => useSync<TestState>(key, { initialState: INITIAL_STATE }),
        { wrapper: SyncraftProvider },
      );

      // Initially hydrating
      expect(result.current.isHydrating).toBe(true);

      // Wait for hydration to complete
      await waitFor(() => {
        expect(result.current.isHydrating).toBe(false);
      });

      // Should have the persisted data
      expect(result.current.data?.count).toBe(42);
      expect(result.current.data?.items).toEqual(["persisted"]);
    });

    it("should use initialState when IndexedDB is empty", async () => {
      const key = uniqueKey();

      const { result } = renderHook(
        () => useSync<TestState>(key, { initialState: INITIAL_STATE }),
        { wrapper: SyncraftProvider },
      );

      await waitFor(() => {
        expect(result.current.isHydrating).toBe(false);
      });

      expect(result.current.data?.count).toBe(0);
      expect(result.current.data?.items).toEqual([]);
    });
  });

  describe("Fetcher", () => {
    it("should call fetcher when store is empty after hydration", async () => {
      const key = uniqueKey();

      const fetcher = vi.fn().mockResolvedValue({
        count: 99,
        items: ["from-server"],
      } satisfies TestState);

      const { result } = renderHook(
        () => useSync<TestState>(key, { fetcher }),
        { wrapper: SyncraftProvider },
      );

      // Wait for hydration + fetch
      await waitFor(() => {
        expect(result.current.data?.count).toBe(99);
      });

      expect(fetcher).toHaveBeenCalledOnce();
      expect(result.current.data?.items).toEqual(["from-server"]);
    });

    it("should NOT call fetcher when store has persisted data", async () => {
      const key = uniqueKey();

      // Pre-populate IDB
      const directStore = createSyncStore<TestState>({
        storageKey: key,
        initialState: { count: 10, items: ["existing"] },
      });
      await directStore.hydrate();
      directStore.destroy();

      const fetcher = vi.fn().mockResolvedValue({
        count: 99,
        items: ["from-server"],
      } satisfies TestState);

      const { result } = renderHook(
        () => useSync<TestState>(key, { fetcher }),
        { wrapper: SyncraftProvider },
      );

      await waitFor(() => {
        expect(result.current.isHydrating).toBe(false);
      });

      // Fetcher should NOT be called - IDB had data
      expect(fetcher).not.toHaveBeenCalled();
      expect(result.current.data?.count).toBe(10);
    });

    it("should deduplicate fetcher calls when multiple components mount with same key", async () => {
      const key = uniqueKey();

      const fetcher = vi.fn().mockImplementation(async () => {
        await new Promise((r) => setTimeout(r, 20));
        return { count: 777, items: ["shared"] } satisfies TestState;
      });

      const { result } = renderHook(
        () => {
          const comp1 = useSync<TestState>(key, { fetcher });
          const comp2 = useSync<TestState>(key, { fetcher });
          return { comp1, comp2 };
        },
        { wrapper: SyncraftProvider },
      );

      await waitFor(() => {
        expect(result.current.comp1.data?.count).toBe(777);
        expect(result.current.comp2.data?.count).toBe(777);
      });

      // Crucial assertion: exactly 1 fetcher call across both components!
      expect(fetcher).toHaveBeenCalledTimes(1);
    });
  });

  describe("Optimistic Updates", () => {
    it("should update state optimistically via Immer draft", async () => {
      const key = uniqueKey();

      const { result } = renderHook(
        () => useSync<TestState>(key, { initialState: INITIAL_STATE }),
        { wrapper: SyncraftProvider },
      );

      // Wait for hydration
      await waitFor(() => {
        expect(result.current.isHydrating).toBe(false);
      });

      // Perform update
      act(() => {
        result.current.update((draft: TestState) => {
          draft.count = 7;
          draft.items.push("new-item");
        });
      });

      // State should update immediately (optimistic)
      await waitFor(() => {
        expect(result.current.data?.count).toBe(7);
      });

      expect(result.current.data?.items).toEqual(["new-item"]);
    });

    it("should expose error when update fails without throwing", async () => {
      const key = uniqueKey();

      const { result } = renderHook(
        () =>
          useSync<TestState>(key, {
            initialState: INITIAL_STATE,
            maxOutboxSize: 1,
            overflowStrategy: "reject",
          }),
        { wrapper: SyncraftProvider },
      );

      await waitFor(() => {
        expect(result.current.isHydrating).toBe(false);
      });

      // Update once (fills outbox to limit 1)
      act(() => {
        result.current.update((draft) => {
          draft.count = 1;
        });
      });

      await waitFor(() => {
        expect(result.current.data?.count).toBe(1);
      });

      // Update second time (triggers maxOutboxSize overflow reject)
      act(() => {
        result.current.update((draft) => {
          draft.count = 2;
        });
      });

      await waitFor(() => {
        expect(result.current.error).not.toBeNull();
      });

      expect(result.current.error).toBeInstanceOf(SyncraftError);
      expect((result.current.error as SyncraftError).source).toBe("store");
    });
  });

  describe("Error Contract & Refetch", () => {
    it("refetch rethrows on failure and sets error state", async () => {
      const key = uniqueKey();

      const failingFetcher = vi
        .fn()
        .mockRejectedValue(new Error("Network error 500"));

      const { result } = renderHook(
        () =>
          useSync<TestState>(key, {
            initialState: INITIAL_STATE,
            fetcher: failingFetcher,
          }),
        { wrapper: SyncraftProvider },
      );

      await waitFor(() => {
        expect(result.current.isHydrating).toBe(false);
      });

      // refetch should throw
      await expect(result.current.refetch()).rejects.toThrow(
        "Network error 500",
      );

      // error state should also be populated
      expect(result.current.error).not.toBeNull();
      expect(result.current.error?.message).toContain("Network error 500");
      expect((result.current.error as SyncraftError).source).toBe("fetch");
    });

    it("successful sync does not clear unrelated fetch error", async () => {
      const key = uniqueKey();

      const pusher = vi.fn().mockResolvedValue(undefined);
      const failingFetcher = vi
        .fn()
        .mockRejectedValue(new Error("Fetch failed"));

      const { result } = renderHook(
        () =>
          useSync<TestState>(key, {
            initialState: INITIAL_STATE,
            fetcher: failingFetcher,
            pusher,
            syncInterval: 50,
          }),
        { wrapper: SyncraftProvider },
      );

      await waitFor(() => {
        expect(result.current.isHydrating).toBe(false);
      });

      // Trigger fetch error
      await expect(result.current.refetch()).rejects.toThrow("Fetch failed");
      expect(result.current.error?.message).toContain("Fetch failed");

      // Mutate state to trigger sync loop
      act(() => {
        result.current.update((d) => {
          d.count = 10;
        });
      });

      // Wait for pusher to succeed
      await waitFor(() => {
        expect(pusher).toHaveBeenCalled();
      });

      // Error from fetch should NOT have been wiped out by successful push!
      expect(result.current.error?.message).toContain("Fetch failed");
    });
  });

  describe("Singleton Registry & Sync Loop Deduplication", () => {
    it("should share the same store instance across hooks with the same key", async () => {
      const key = uniqueKey();

      // Render two hooks within the same Provider tree
      const { result } = renderHook(
        () => {
          const res1 = useSync<TestState>(key, { initialState: INITIAL_STATE });
          const res2 = useSync<TestState>(key, { initialState: INITIAL_STATE });
          return { res1, res2 };
        },
        { wrapper: SyncraftProvider },
      );

      // Wait for both to hydrate
      await waitFor(() => {
        expect(result.current.res1.isHydrating).toBe(false);
      });
      await waitFor(() => {
        expect(result.current.res2.isHydrating).toBe(false);
      });

      // Update via first hook
      act(() => {
        result.current.res1.update((draft: TestState) => {
          draft.count = 123;
        });
      });

      // Both hooks should see the update
      await waitFor(() => {
        expect(result.current.res1.data?.count).toBe(123);
      });
      await waitFor(() => {
        expect(result.current.res2.data?.count).toBe(123);
      });
    });

    it("should run exactly one sync loop across multiple components with same key", async () => {
      const key = uniqueKey();
      const pusher = vi.fn().mockResolvedValue(undefined);

      const { result } = renderHook(
        () => {
          const res1 = useSync<TestState>(key, {
            initialState: INITIAL_STATE,
            pusher,
            syncInterval: 50,
          });
          const res2 = useSync<TestState>(key, {
            initialState: INITIAL_STATE,
            pusher,
            syncInterval: 50,
          });
          return { res1, res2 };
        },
        { wrapper: SyncraftProvider },
      );

      await waitFor(() => {
        expect(result.current.res1.isHydrating).toBe(false);
        expect(result.current.res2.isHydrating).toBe(false);
      });

      act(() => {
        result.current.res1.update((d) => {
          d.count = 55;
        });
      });

      await waitFor(() => {
        expect(pusher).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe("Adapter option forwarding", () => {
    it("keeps syncing when a reader with empty options mounts after the writer", async () => {
      const key = uniqueKey();
      const pusher = vi.fn().mockResolvedValue(undefined);

      const { result } = renderHook(
        () => {
          const writer = useSync<TestState>(key, {
            initialState: INITIAL_STATE,
            pusher,
            syncInterval: 30,
          });
          const reader = useSync<TestState>(key, {});
          return { writer, reader };
        },
        { wrapper: SyncraftProvider },
      );

      await waitFor(() => {
        expect(result.current.writer.isHydrating).toBe(false);
        expect(result.current.reader.isHydrating).toBe(false);
      });

      act(() => {
        result.current.reader.update((draft) => {
          draft.count = 1;
        });
      });

      await waitFor(() => {
        expect(pusher).toHaveBeenCalledTimes(1);
      });
    });

    it("starts syncing when a later component brings the pusher", async () => {
      const key = uniqueKey();
      const pusher = vi.fn().mockResolvedValue(undefined);

      const { result } = renderHook(
        () => {
          const reader = useSync<TestState>(key, { initialState: INITIAL_STATE });
          const writer = useSync<TestState>(key, { pusher, syncInterval: 30 });
          return { reader, writer };
        },
        { wrapper: SyncraftProvider },
      );

      await waitFor(() => {
        expect(result.current.reader.isHydrating).toBe(false);
        expect(result.current.writer.isHydrating).toBe(false);
      });

      act(() => {
        result.current.reader.update((draft) => {
          draft.count = 1;
        });
      });

      await waitFor(() => {
        expect(pusher).toHaveBeenCalledTimes(1);
      });
    });

    it("forwards logger and onRollback from useSync options to the store", async () => {
      const key = uniqueKey();
      const logger = { warn: vi.fn(), error: vi.fn() };
      const onRollback = vi.fn();

      const { result } = renderHook(
        () =>
          useSync<TestState>(key, {
            initialState: INITIAL_STATE,
            logger,
            onRollback,
          }),
        { wrapper: SyncraftProvider },
      );

      await waitFor(() => {
        expect(result.current.isHydrating).toBe(false);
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
        act(() => {
          result.current.update((draft) => {
            draft.count = 1;
          });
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
      const { result } = renderHook(
        () =>
          useSync<TestState>(key, {
            initialState: { count: 10, items: ["local"] },
          }),
        { wrapper: SyncraftProvider },
      );

      await waitFor(() => {
        expect(result.current.isHydrating).toBe(false);
      });

      await act(async () => {
        await result.current.applyRemoteState({ count: 99, items: ["remote"] });
      });

      expect(result.current.data).toEqual({ count: 99, items: ["remote"] });
    });

    it("should apply custom conflict resolution and fire onConflictResolved", async () => {
      const key = uniqueKey();
      const onConflictResolved = vi.fn();
      const { result } = renderHook(
        () =>
          useSync<TestState>(key, {
            initialState: { count: 1, items: ["a"] },
            conflictStrategy: "custom",
            resolver: ({ local, remote }) => ({
              count: local.count + remote.count,
              items: [...local.items, ...remote.items],
            }),
            onConflictResolved,
          }),
        { wrapper: SyncraftProvider },
      );

      await waitFor(() => {
        expect(result.current.isHydrating).toBe(false);
      });

      await act(async () => {
        await result.current.applyRemoteState({ count: 5, items: ["b"] });
      });

      expect(result.current.data).toEqual({ count: 6, items: ["a", "b"] });
      expect(onConflictResolved).toHaveBeenCalledWith({
        strategy: "custom",
        storageKey: key,
      });
    });
  });


  describe("Storage Quota Handling", () => {
    it("should accept onQuotaExceeded handler and route errors gracefully", async () => {
      const key = uniqueKey();
      const onQuotaExceeded = vi.fn();

      const { result } = renderHook(
        () =>
          useSync<TestState>(key, {
            initialState: INITIAL_STATE,
            onQuotaExceeded,
          }),
        { wrapper: SyncraftProvider },
      );

      await waitFor(() => {
        expect(result.current.isHydrating).toBe(false);
      });

      act(() => {
        result.current.update((d) => {
          d.count = 42;
        });
      });

      await waitFor(() => {
        expect(result.current.data?.count).toBe(42);
      });
      expect(result.current.error).toBeNull();
    });
  });

  describe("Encryption at Rest", () => {
    it("should encrypt state at rest in IndexedDB when encryptionKey is provided", async () => {
      const key = uniqueKey();
      const encryptionKey = "react-test-secret-passphrase";

      const { result } = renderHook(
        () =>
          useSync<TestState>(key, {
            initialState: INITIAL_STATE,
            encryptionKey,
          }),
        { wrapper: SyncraftProvider },
      );

      await waitFor(() => {
        expect(result.current.isHydrating).toBe(false);
      });

      act(() => {
        result.current.update((d) => {
          d.count = 99;
          d.items.push("encrypted-item");
        });
      });

      await waitFor(() => {
        expect(result.current.data?.count).toBe(99);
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
      const initialState: TestState = { count: 5, items: ["encoded-react"] };
      const encode = vi.fn((value: unknown) => `react-codec:${JSON.stringify(value)}`);
      const codec: StorageCodec = {
        id: "react-test-codec",
        encode,
        decode: <T>(raw: unknown): T => {
          if (typeof raw !== "string" || !raw.startsWith("react-codec:")) {
            throw new Error("Invalid React test codec payload");
          }
          return JSON.parse(raw.slice("react-codec:".length)) as T;
        },
      };

      const { result } = renderHook(
        () => useSync<TestState>(key, { initialState, codec }),
        { wrapper: SyncraftProvider },
      );

      await waitFor(() => {
        expect(result.current.isHydrating).toBe(false);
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
      expect(raw).toBe(`react-codec:${JSON.stringify(initialState)}`);
    });
  });

  describe("Outbox status", () => {
    it("exposes pendingCount and resets it after purge", async () => {
      const key = uniqueKey();
      const { result } = renderHook(
        () => useSync<TestState>(key, { initialState: INITIAL_STATE }),
        { wrapper: SyncraftProvider },
      );

      await waitFor(() => {
        expect(result.current.isHydrating).toBe(false);
      });
      expect(result.current.pendingCount).toBe(0);

      act(() => {
        result.current.update((draft) => {
          draft.count = 1;
        });
      });

      await waitFor(() => {
        expect(result.current.pendingCount).toBe(1);
      });

      await act(async () => {
        await result.current.purge();
      });

      expect(result.current.pendingCount).toBe(0);
      expect(result.current.data).toBeUndefined();
    });
  });
});




