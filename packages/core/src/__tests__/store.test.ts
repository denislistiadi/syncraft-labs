/**
 * @module @syncraft-labs/core/__tests__/store.test
 *
 * Unit tests for the core SyncStore.
 *
 * Uses `fake-indexeddb` (injected via setup.ts) to simulate IndexedDB
 * in the Node.js test environment. Each test gets a fresh store with
 * a unique key to avoid cross-test contamination.
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { openDB } from "idb";
import { createSyncStore } from "../store.js";
import type { SyncStore } from "../types.js";
import {
  DB_PREFIX,
  DB_VERSION,
  META_STORE,
  OUTBOX_ARCHIVE_STORE,
  OUTBOX_STORE,
  STATE_ENTITIES_STORE,
  STATE_KEY,
  STATE_STORE,
} from "../storage/db.js";
import { isEncryptedPayload } from "../crypto/index.js";
import * as persistence from "../store/persistence.js";
import * as storage from "../storage.js";
import { readArchivedOutbox, readOutbox } from "../storage/outbox.js";

// ─────────────────────────────────────────────────────────────
// Test State Shape
// ─────────────────────────────────────────────────────────────

type TodoState = {
  todos: Array<{
    id: string;
    text: string;
    done: boolean;
  }>;
  lastUpdated: number;
};

const INITIAL_STATE: TodoState = {
  todos: [],
  lastUpdated: 0,
};

// ─────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────

/** Generate a unique storage key to isolate each test's IndexedDB. */
let testCounter = 0;
function uniqueKey(): string {
  testCounter += 1;
  return `test-store-${testCounter}-${Date.now()}`;
}

/** Deferred promise helper for deterministic ordering in race tests. */
function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Create a store, hydrate it, and return it ready to use. */
async function createHydratedStore(
  overrides?: Partial<{ storageKey: string; initialState: TodoState }>,
): Promise<SyncStore<TodoState>> {
  const store = createSyncStore<TodoState>({
    storageKey: overrides?.storageKey ?? uniqueKey(),
    initialState: overrides?.initialState ?? INITIAL_STATE,
  });
  await store.hydrate();
  return store;
}

// ─────────────────────────────────────────────────────────────
// Tests
// ─────────────────────────────────────────────────────────────

describe("createSyncStore", () => {
  // ── Hydration ─────────────────────────────────────────────

  describe("hydration", () => {
    it("should return undefined from getSnapshot() before hydration", () => {
      // Suppress the expected dev warning for this test
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      const store = createSyncStore<TodoState>({
        storageKey: uniqueKey(),
        initialState: INITIAL_STATE,
      });

      // Before hydrate() is called, the in-memory cache is empty
      expect(store.getSnapshot()).toBeUndefined();

      warnSpy.mockRestore();
      store.destroy();
    });

    it("should populate memory with initialState after hydration", async () => {
      const store = await createHydratedStore();

      const state = store.getSnapshot();
      expect(state).toEqual(INITIAL_STATE);
      expect(state?.todos).toHaveLength(0);

      store.destroy();
    });

    it("should return initialState from get() after hydration", async () => {
      const store = await createHydratedStore();

      const state = await store.get();
      expect(state).toEqual(INITIAL_STATE);

      store.destroy();
    });

    it("should persist initialState to IndexedDB on first hydration", async () => {
      const key = uniqueKey();
      const store1 = await createHydratedStore({ storageKey: key });
      store1.destroy();

      // Create a NEW store with the same key but NO initialState.
      // It should read the persisted initialState from IDB.
      const store2 = createSyncStore<TodoState>({
        storageKey: key,
      });
      await store2.hydrate();

      const state = store2.getSnapshot();
      expect(state).toEqual(INITIAL_STATE);

      store2.destroy();
    });

    it("should return undefined if no initialState and no persisted data", async () => {
      const store = createSyncStore<TodoState>({
        storageKey: uniqueKey(),
        // No initialState!
      });
      await store.hydrate();

      expect(store.getSnapshot()).toBeUndefined();
      expect(await store.get()).toBeUndefined();

      store.destroy();
    });

    it("should not double-hydrate", async () => {
      const store = await createHydratedStore();

      // Mutate state
      await store.set((draft) => {
        draft.todos.push({ id: "1", text: "Test", done: false });
      });

      // Hydrate again - should NOT reset to initialState
      await store.hydrate();

      const state = store.getSnapshot();
      expect(state?.todos).toHaveLength(1);

      store.destroy();
    });
  });

  // ── set() & In-Memory State ────────────────────────────────

  describe("set()", () => {
    it("should update in-memory state immediately", async () => {
      const store = await createHydratedStore();

      await store.set((draft) => {
        draft.todos.push({ id: "1", text: "Buy milk", done: false });
        draft.lastUpdated = 1000;
      });

      const state = store.getSnapshot();
      expect(state?.todos).toHaveLength(1);
      expect(state?.todos[0]).toEqual({
        id: "1",
        text: "Buy milk",
        done: false,
      });
      expect(state?.lastUpdated).toBe(1000);

      store.destroy();
    });

    it("should persist state to IndexedDB", async () => {
      const key = uniqueKey();
      const store1 = await createHydratedStore({ storageKey: key });

      await store1.set((draft) => {
        draft.todos.push({ id: "1", text: "Persist me", done: false });
      });
      store1.destroy();

      // Create a new store with the same key - it should read the persisted state
      const store2 = createSyncStore<TodoState>({ storageKey: key });
      await store2.hydrate();

      const state = store2.getSnapshot();
      expect(state?.todos).toHaveLength(1);
      expect(state?.todos[0]?.text).toBe("Persist me");

      store2.destroy();
    });

    it("should create an outbox entry with patches", async () => {
      const store = await createHydratedStore();

      await store.set((draft) => {
        draft.todos.push({ id: "1", text: "Outbox test", done: false });
      });

      const outbox = await store.getOutbox();
      expect(outbox).toHaveLength(1);

      const entry = outbox[0]!;
      expect(entry.id).toBeDefined();
      expect(entry.timestamp).toBeGreaterThan(0);
      expect(entry.patches.length).toBeGreaterThan(0);
      expect(entry.inversePatches.length).toBeGreaterThan(0);
      expect("snapshot" in entry).toBe(false);

      store.destroy();
    });

    it("should accumulate multiple outbox entries", async () => {
      const store = await createHydratedStore();

      await store.set((draft) => {
        draft.todos.push({ id: "1", text: "First", done: false });
      });
      await store.set((draft) => {
        draft.todos.push({ id: "2", text: "Second", done: false });
      });
      await store.set((draft) => {
        draft.todos[0]!.done = true;
      });

      const outbox = await store.getOutbox();
      expect(outbox).toHaveLength(3);

      // Each entry should have a unique ID
      const ids = outbox.map((e) => e.id);
      expect(new Set(ids).size).toBe(3);

      store.destroy();
    });

    it("should skip no-op updates", async () => {
      const store = await createHydratedStore();
      const listener = vi.fn();
      store.subscribe(listener);

      // This updater doesn't actually change anything
      await store.set((_draft) => {
        // intentionally empty - no mutations
      });

      // Listener should NOT have been called (no change)
      expect(listener).not.toHaveBeenCalled();

      // Outbox should be empty (no-op = no entry)
      const outbox = await store.getOutbox();
      expect(outbox).toHaveLength(0);

      store.destroy();
    });

    it("should throw if set() is called without state", async () => {
      const store = createSyncStore<TodoState>({
        storageKey: uniqueKey(),
        // No initialState
      });
      await store.hydrate();

      await expect(
        store.set((draft) => {
          draft.todos.push({ id: "1", text: "Fail", done: false });
        }),
      ).rejects.toThrow("no state exists");

      store.destroy();
    });
  });

  // ── subscribe() ─────────────────────────────────────────────

  describe("subscribe()", () => {
    it("should notify listeners on state change", async () => {
      const store = await createHydratedStore();
      const listener = vi.fn();

      store.subscribe(listener);

      await store.set((draft) => {
        draft.todos.push({ id: "1", text: "Notify me", done: false });
      });

      expect(listener).toHaveBeenCalledTimes(1);
      expect(listener).toHaveBeenCalledWith(
        expect.objectContaining({
          todos: [{ id: "1", text: "Notify me", done: false }],
        }),
      );

      store.destroy();
    });

    it("should support multiple listeners", async () => {
      const store = await createHydratedStore();
      const listener1 = vi.fn();
      const listener2 = vi.fn();

      store.subscribe(listener1);
      store.subscribe(listener2);

      await store.set((draft) => {
        draft.lastUpdated = 42;
      });

      expect(listener1).toHaveBeenCalledTimes(1);
      expect(listener2).toHaveBeenCalledTimes(1);

      store.destroy();
    });

    it("should unsubscribe correctly", async () => {
      const store = await createHydratedStore();
      const listener = vi.fn();

      const unsub = store.subscribe(listener);

      await store.set((draft) => {
        draft.lastUpdated = 1;
      });
      expect(listener).toHaveBeenCalledTimes(1);

      // Unsubscribe
      unsub();

      await store.set((draft) => {
        draft.lastUpdated = 2;
      });
      // Should still be 1 - listener was removed
      expect(listener).toHaveBeenCalledTimes(1);

      store.destroy();
    });
  });

  // ── clearOutbox() ──────────────────────────────────────────

  describe("clearOutbox()", () => {
    it("should remove specific entries by ID", async () => {
      const store = await createHydratedStore();

      await store.set((draft) => {
        draft.todos.push({ id: "1", text: "Entry 1", done: false });
      });
      await store.set((draft) => {
        draft.todos.push({ id: "2", text: "Entry 2", done: false });
      });

      const outbox = await store.getOutbox();
      expect(outbox).toHaveLength(2);

      // Clear only the first entry
      await store.clearOutbox([outbox[0]!.id]);

      const remaining = await store.getOutbox();
      expect(remaining).toHaveLength(1);
      expect(remaining[0]!.id).toBe(outbox[1]!.id);

      store.destroy();
    });

    it("should handle clearing non-existent IDs gracefully", async () => {
      const store = await createHydratedStore();

      // Should not throw
      await store.clearOutbox(["non-existent-id"]);

      store.destroy();
    });

    it("should serialize with a concurrent set() without losing either write", async () => {
      const store = await createHydratedStore();

      await store.set((draft) => {
        draft.todos.push({ id: "1", text: "Entry 1", done: false });
      });
      const ids = (await store.getOutbox()).map((entry) => entry.id);

      const [cleared, written] = await Promise.allSettled([
        store.clearOutbox(ids),
        store.set((draft) => {
          draft.lastUpdated = 7;
        }),
      ]);

      expect(cleared.status).toBe("fulfilled");
      expect(written.status).toBe("fulfilled");
      // The clear ran before the queued set, so only the new mutation remains.
      expect(await store.getOutbox()).toHaveLength(1);
      expect(store.getSnapshot()).toEqual({
        todos: [{ id: "1", text: "Entry 1", done: false }],
        lastUpdated: 7,
      });

      store.destroy();
    });

    it("should run after an in-flight purge() instead of touching the deleted database", async () => {
      const logger = { warn: vi.fn(), error: vi.fn() };
      const store = createSyncStore<TodoState>({
        storageKey: uniqueKey(),
        initialState: INITIAL_STATE,
        logger,
      });
      await store.hydrate();
      await store.set((draft) => {
        draft.lastUpdated = 1;
      });
      const ids = (await store.getOutbox()).map((entry) => entry.id);

      // purge() claims the write lock synchronously; clearOutbox() must wait
      // for it and then fail through assertDB() instead of racing a closed
      // IndexedDB connection.
      const purgePromise = store.purge();
      const clearResult = store.clearOutbox(ids);

      await purgePromise;
      await expect(clearResult).rejects.toThrow("database is not initialized");

      store.destroy();
    });
  });

  // ── retainSyncedEntries ─────────────────────────────────────

  describe("retainSyncedEntries", () => {
    it("should delete entries without archiving when retainSyncedEntries is false (default)", async () => {
      const store = await createHydratedStore();

      await store.set((draft) => {
        draft.todos.push({ id: "1", text: "Entry 1", done: false });
      });

      const outbox = await store.getOutbox();
      expect(outbox).toHaveLength(1);

      await store.clearOutbox([outbox[0]!.id]);

      const remainingOutbox = await store.getOutbox();
      expect(remainingOutbox).toHaveLength(0);

      const archived = await store.getArchivedOutbox();
      expect(archived).toHaveLength(0);

      store.destroy();
    });

    it("should move cleared entries to outbox_archive when retainSyncedEntries is true", async () => {
      const key = uniqueKey();
      const store = createSyncStore<TodoState>({
        storageKey: key,
        initialState: INITIAL_STATE,
        retainSyncedEntries: true,
      });
      await store.hydrate();

      await store.set((draft) => {
        draft.todos.push({ id: "1", text: "Task 1", done: false });
      });
      await store.set((draft) => {
        draft.todos.push({ id: "2", text: "Task 2", done: false });
      });

      const outbox = await store.getOutbox();
      expect(outbox).toHaveLength(2);

      const targetEntry = outbox[0]!;
      await store.clearOutbox([targetEntry.id]);

      // Active outbox now has 1 entry
      const remaining = await store.getOutbox();
      expect(remaining).toHaveLength(1);
      expect(remaining[0]!.id).toBe(outbox[1]!.id);

      // Archive store now has the cleared entry
      const archived = await store.getArchivedOutbox();
      expect(archived).toHaveLength(1);
      expect(archived[0]!.id).toBe(targetEntry.id);
      expect(archived[0]!.patches).toEqual(targetEntry.patches);
      expect(archived[0]!.inversePatches).toEqual(targetEntry.inversePatches);
      expect(archived[0]!.syncStatus).toBe("synced");
      expect(typeof archived[0]!.archivedAt).toBe("number");
      expect(archived[0]!.archivedAt).toBeGreaterThanOrEqual(targetEntry.timestamp);

      store.destroy();
    });

    it("should support limit in getArchivedOutbox(limit)", async () => {
      const key = uniqueKey();
      const store = createSyncStore<TodoState>({
        storageKey: key,
        initialState: INITIAL_STATE,
        retainSyncedEntries: true,
      });
      await store.hydrate();

      for (let i = 1; i <= 3; i++) {
        await store.set((draft) => {
          draft.todos.push({ id: String(i), text: `Task ${i}`, done: false });
        });
      }

      const outbox = await store.getOutbox();
      expect(outbox).toHaveLength(3);

      await store.clearOutbox(outbox.map((e) => e.id));

      const archivedLimited = await store.getArchivedOutbox(2);
      expect(archivedLimited).toHaveLength(2);

      const archivedAll = await store.getArchivedOutbox();
      expect(archivedAll).toHaveLength(3);

      store.destroy();
    });

    it("should clear all archived outbox entries when calling clearArchivedOutbox() without options", async () => {
      const key = uniqueKey();
      const store = createSyncStore<TodoState>({
        storageKey: key,
        initialState: INITIAL_STATE,
        retainSyncedEntries: true,
      });
      await store.hydrate();

      await store.set((draft) => {
        draft.todos.push({ id: "1", text: "Task 1", done: false });
      });
      const outbox = await store.getOutbox();
      await store.clearOutbox([outbox[0]!.id]);

      expect(await store.getArchivedOutbox()).toHaveLength(1);

      const deletedCount = await store.clearArchivedOutbox();
      expect(deletedCount).toBe(1);

      const remainingArchived = await store.getArchivedOutbox();
      expect(remainingArchived).toHaveLength(0);

      store.destroy();
    });

    it("should selectively purge archived entries based on olderThan timestamp", async () => {
      const key = uniqueKey();
      const store = createSyncStore<TodoState>({
        storageKey: key,
        initialState: INITIAL_STATE,
        retainSyncedEntries: true,
      });
      await store.hydrate();

      // Mutation 1
      await store.set((draft) => {
        draft.todos.push({ id: "1", text: "Task 1", done: false });
      });
      const outbox1 = await store.getOutbox();
      await store.clearOutbox([outbox1[0]!.id]);

      const [firstArchived] = await store.getArchivedOutbox();
      const firstArchivedAt = firstArchived!.archivedAt;

      // Small delay to ensure timestamp separation
      await new Promise((resolve) => setTimeout(resolve, 15));

      // Mutation 2
      await store.set((draft) => {
        draft.todos.push({ id: "2", text: "Task 2", done: false });
      });
      const outbox2 = await store.getOutbox();
      await store.clearOutbox([outbox2[0]!.id]);

      const bothArchived = await store.getArchivedOutbox();
      expect(bothArchived).toHaveLength(2);

      // Purge entries older than the second entry's archivedAt (firstArchivedAt + 5ms)
      const deletedCount = await store.clearArchivedOutbox({ olderThan: firstArchivedAt + 5 });
      expect(deletedCount).toBe(1);

      const remainingArchived = await store.getArchivedOutbox();
      expect(remainingArchived).toHaveLength(1);
      expect(remainingArchived[0]!.id).toBe(outbox2[0]!.id);

      store.destroy();
    });

    it("should smoothly upgrade DB from v3 to v4 and retain existing state and outbox", async () => {
      const key = uniqueKey();
      const dbName = `${DB_PREFIX}${key}`;

      // Simulate an older v3 database setup
      const v3Db = await openDB(dbName, 3, {
        upgrade(db) {
          db.createObjectStore("state");
          db.createObjectStore("state_entities");
          db.createObjectStore("outbox", { keyPath: "id" });
        },
      });

      await v3Db.put("state", { todos: [{ id: "legacy-1", text: "Legacy Task", done: false }], lastUpdated: 100 }, "current");
      await v3Db.put("outbox", {
        id: "legacy-outbox-1",
        timestamp: 100,
        patches: [{ op: "add", path: ["todos", 0], value: { id: "legacy-1", text: "Legacy Task", done: false } }],
        inversePatches: [],
      });
      v3Db.close();

      // Open via createSyncStore (upgrades to v4)
      const store = createSyncStore<TodoState>({
        storageKey: key,
        retainSyncedEntries: true,
      });
      const hydrated = await store.hydrate();

      expect(hydrated).toEqual({ todos: [{ id: "legacy-1", text: "Legacy Task", done: false }], lastUpdated: 100 });
      const outbox = await store.getOutbox();
      expect(outbox).toHaveLength(1);
      expect(outbox[0]!.id).toBe("legacy-outbox-1");

      // Clear the legacy outbox entry - it should be moved to the newly created outbox_archive store
      await store.clearOutbox([outbox[0]!.id]);
      expect(await store.getOutbox()).toHaveLength(0);

      const archived = await store.getArchivedOutbox();
      expect(archived).toHaveLength(1);
      expect(archived[0]!.id).toBe("legacy-outbox-1");
      expect(archived[0]!.syncStatus).toBe("synced");

      store.destroy();
    });
  });

  // ── destroy() ──────────────────────────────────────────────

  describe("destroy()", () => {
    it("should throw on operations after destroy", async () => {
      const store = await createHydratedStore();
      store.destroy();

      expect(() => store.subscribe(() => {})).toThrow("destroyed");
      await expect(store.get()).rejects.toThrow("destroyed");
      await expect(
        store.set((draft) => {
          draft.lastUpdated = 1;
        }),
      ).rejects.toThrow("destroyed");
    });

    it("should be idempotent", async () => {
      const store = await createHydratedStore();

      // Multiple destroy calls should not throw
      store.destroy();
      store.destroy();
      store.destroy();
    });
  });

  // ── Cross-session persistence ──────────────────────────────

  describe("cross-session persistence", () => {
    it("should restore state across store instances (simulating page reload)", async () => {
      const key = uniqueKey();

      // Session 1: Create store, add todos
      const store1 = await createHydratedStore({ storageKey: key });
      await store1.set((draft) => {
        draft.todos.push({ id: "1", text: "Survive reload", done: false });
        draft.lastUpdated = 999;
      });
      store1.destroy();

      // Session 2: Create new store with same key - simulates page reload
      const store2 = createSyncStore<TodoState>({ storageKey: key });
      await store2.hydrate();

      const state = store2.getSnapshot();
      expect(state?.todos).toHaveLength(1);
      expect(state?.todos[0]?.text).toBe("Survive reload");
      expect(state?.lastUpdated).toBe(999);

      store2.destroy();
    });

    it("should preserve outbox across store instances", async () => {
      const key = uniqueKey();

      // Session 1: Create entries in outbox
      const store1 = await createHydratedStore({ storageKey: key });
      await store1.set((draft) => {
        draft.todos.push({ id: "1", text: "Pending sync", done: false });
      });
      store1.destroy();

      // Session 2: Outbox should still have the entry
      const store2 = createSyncStore<TodoState>({
        storageKey: key,
        initialState: INITIAL_STATE,
      });
      await store2.hydrate();

      const outbox = await store2.getOutbox();
      expect(outbox).toHaveLength(1);
      expect(outbox[0]?.patches.length).toBeGreaterThan(0);

      store2.destroy();
    });
  });

  describe("outbox size optimization", () => {
    it("should NOT include snapshot field in outbox entries", async () => {
      const store = await createHydratedStore();
      await store.set((draft) => {
        draft.todos.push({ id: "1", text: "No snapshot", done: false });
      });

      const outbox = await store.getOutbox();
      const entry = outbox[0]!;

      expect(entry.patches.length).toBeGreaterThan(0);
      expect(entry.inversePatches.length).toBeGreaterThan(0);
      expect("snapshot" in entry).toBe(false);

      store.destroy();
    });

    it("should reduce outbox entry size by >80% for large state", async () => {
      const largeInitialState: TodoState = {
        todos: Array.from({ length: 1000 }, (_, i) => ({
          id: String(i),
          text: `Todo item ${i} with long description text for benchmark`,
          done: i % 2 === 0,
        })),
        lastUpdated: 0,
      };

      const store = await createHydratedStore({ initialState: largeInitialState });

      await store.set((draft) => {
        draft.todos[0]!.text = "Updated item text";
      });

      const outbox = await store.getOutbox();
      const entry = outbox[0]!;

      const entryJsonSize = JSON.stringify(entry).length;
      const fullStateJsonSize = JSON.stringify(largeInitialState).length;

      // Entry without snapshot should be >80% smaller than full state JSON
      expect(entryJsonSize).toBeLessThan(fullStateJsonSize * 0.2);

      store.destroy();
    });
  });

  // ── Rollback on persistence failure ──────────────────────────

  describe("rollback on persistence failure", () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("should rollback in-memory state when writeState throws", async () => {
      const store = await createHydratedStore();
      const listener = vi.fn();
      store.subscribe(listener);

      // First mutation - succeeds, establishes baseline
      await store.set((draft) => {
        draft.todos.push({ id: "1", text: "Baseline", done: false });
      });
      expect(listener).toHaveBeenCalledTimes(1);
      listener.mockClear();

      // Mock writeState to fail on the NEXT call
      const writeStateSpy = vi.spyOn(persistence, "persistState")
        .mockRejectedValueOnce(new Error("QuotaExceededError"));

      // Suppress console.error noise in test output
      const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});

      // This set() should fail and rollback
      await expect(
        store.set((draft) => {
          draft.todos.push({ id: "2", text: "Should rollback", done: false });
        }),
      ).rejects.toThrow("QuotaExceededError");

      // Listener should have been called TWICE:
      // 1. Optimistic update (with the new todo)
      // 2. Rollback (back to baseline state)
      expect(listener).toHaveBeenCalledTimes(2);

      // Final in-memory state should be the baseline (1 todo, not 2)
      const state = store.getSnapshot();
      expect(state?.todos).toHaveLength(1);
      expect(state?.todos[0]?.text).toBe("Baseline");

      // console.error should have been called with Syncraft Labs prefix
      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining("[Syncraft Labs] Persistence failed"),
        expect.any(Error),
      );

      writeStateSpy.mockRestore();
      consoleSpy.mockRestore();
      store.destroy();
    });

    it("should rollback in-memory state when pushOutbox throws", async () => {
      const store = await createHydratedStore();

      // First mutation - succeeds
      await store.set((draft) => {
        draft.todos.push({ id: "1", text: "Baseline", done: false });
      });

      // Mock pushOutbox to fail (writeState succeeds but outbox write fails)
      const pushOutboxSpy = vi.spyOn(persistence, "persistState")
        .mockRejectedValueOnce(new Error("Outbox write failed"));
      const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});

      await expect(
        store.set((draft) => {
          draft.todos.push({ id: "2", text: "Should rollback", done: false });
        }),
      ).rejects.toThrow("Outbox write failed");

      // State should be rolled back to baseline
      const state = store.getSnapshot();
      expect(state?.todos).toHaveLength(1);
      expect(state?.todos[0]?.text).toBe("Baseline");

      pushOutboxSpy.mockRestore();
      consoleSpy.mockRestore();
      store.destroy();
    });

    it("should allow normal operations after a rollback", async () => {
      const store = await createHydratedStore();

      // First mutation - succeeds
      await store.set((draft) => {
        draft.todos.push({ id: "1", text: "First", done: false });
      });

      // Make writeState fail once
      const writeStateSpy = vi.spyOn(persistence, "persistState")
        .mockRejectedValueOnce(new Error("Temporary failure"));
      const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});

      // This fails and rolls back
      await expect(
        store.set((draft) => {
          draft.todos.push({ id: "2", text: "Fails", done: false });
        }),
      ).rejects.toThrow("Temporary failure");

      writeStateSpy.mockRestore();
      consoleSpy.mockRestore();

      // The store should still be functional - this should succeed
      await store.set((draft) => {
        draft.todos.push({ id: "3", text: "Recovery", done: false });
      });

      const state = store.getSnapshot();
      expect(state?.todos).toHaveLength(2);
      expect(state?.todos[1]?.text).toBe("Recovery");

      store.destroy();
    });
  });

  // ── Dev-mode warnings ──────────────────────────────────────

  describe("dev-mode pre-hydration warning", () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("should warn when getSnapshot() is called before hydration in dev mode", () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      const store = createSyncStore<TodoState>({
        storageKey: uniqueKey(),
        initialState: INITIAL_STATE,
      });

      // Call getSnapshot() before hydrate() - should trigger warning
      store.getSnapshot();

      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("[Syncraft Labs] getSnapshot() called on store"),
      );
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("before hydrate() completed"),
      );

      warnSpy.mockRestore();
      store.destroy();
    });

    it("should only warn once per store instance (throttled)", () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      const store = createSyncStore<TodoState>({
        storageKey: uniqueKey(),
        initialState: INITIAL_STATE,
      });

      // Call getSnapshot() multiple times before hydration
      store.getSnapshot();
      store.getSnapshot();
      store.getSnapshot();

      // Warning should only fire once
      expect(warnSpy).toHaveBeenCalledTimes(1);

      warnSpy.mockRestore();
      store.destroy();
    });

    it("should NOT warn after hydration completes", async () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      const store = await createHydratedStore();

      // Call getSnapshot() after hydration - should NOT warn
      store.getSnapshot();

      expect(warnSpy).not.toHaveBeenCalled();

      warnSpy.mockRestore();
      store.destroy();
    });

    it("should NOT warn in production mode", () => {
      const originalEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = "production";

      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      const store = createSyncStore<TodoState>({
        storageKey: uniqueKey(),
        initialState: INITIAL_STATE,
      });

      store.getSnapshot();

      expect(warnSpy).not.toHaveBeenCalled();

      warnSpy.mockRestore();
      process.env.NODE_ENV = originalEnv;
      store.destroy();
    });
  });

  // ── isHydrating ────────────────────────────────────────────

  describe("isHydrating", () => {
    it("should be true before hydration", () => {
      const store = createSyncStore<TodoState>({
        storageKey: uniqueKey(),
        initialState: INITIAL_STATE,
      });

      expect(store.isHydrating).toBe(true);

      store.destroy();
    });

    it("should be false after hydration completes", async () => {
      const store = await createHydratedStore();

      expect(store.isHydrating).toBe(false);

      store.destroy();
    });

    it("should be false after destroy", () => {
      const store = createSyncStore<TodoState>({
        storageKey: uniqueKey(),
        initialState: INITIAL_STATE,
      });

      expect(store.isHydrating).toBe(true);
      store.destroy();
      expect(store.isHydrating).toBe(false);
    });
  });

  // ── Collection Mode ────────────────────────────────────────

  describe("collection mode", () => {
    type Entity = { id: string; name: string; score: number };
    type CollectionState = Record<string, Entity>;

    it("should throw if storageMode is collection but idField is missing", () => {
      expect(() =>
        // @ts-expect-error missing idField
        createSyncStore<CollectionState>({
          storageKey: uniqueKey(),
          storageMode: "collection",
        }),
      ).toThrow('idField is required when storageMode is "collection"');
    });

    it("should hydrate initialState in collection mode", async () => {
      const initialState: CollectionState = {
        item1: { id: "item1", name: "Item 1", score: 10 },
        item2: { id: "item2", name: "Item 2", score: 20 },
      };

      const store = createSyncStore<CollectionState>({
        storageKey: uniqueKey(),
        storageMode: "collection",
        idField: "id",
        initialState,
      });

      await store.hydrate();

      expect(store.getSnapshot()).toEqual(initialState);
      store.destroy();
    });

    it("should perform partial writes on entity update in collection mode", async () => {
      const key = uniqueKey();
      const initialState: CollectionState = {
        item1: { id: "item1", name: "Item 1", score: 10 },
        item2: { id: "item2", name: "Item 2", score: 20 },
      };

      const store = createSyncStore<CollectionState>({
        storageKey: key,
        storageMode: "collection",
        idField: "id",
        initialState,
      });

      await store.hydrate();

      await store.set((draft) => {
        draft.item1!.score = 99;
      });

      expect(store.getSnapshot()?.item1?.score).toBe(99);
      store.destroy();
    });

    it("should handle entity deletions in collection mode", async () => {
      const key = uniqueKey();
      const initialState: CollectionState = {
        item1: { id: "item1", name: "Item 1", score: 10 },
        item2: { id: "item2", name: "Item 2", score: 20 },
      };

      const store = createSyncStore<CollectionState>({
        storageKey: key,
        storageMode: "collection",
        idField: "id",
        initialState,
      });

      await store.hydrate();

      await store.set((draft) => {
        delete draft.item1;
      });

      expect(store.getSnapshot()?.item1).toBeUndefined();
      expect(store.getSnapshot()?.item2).toBeDefined();
      store.destroy();
    });

    it("should restore collection state across store instances", async () => {
      const key = uniqueKey();
      const initialState: CollectionState = {
        item1: { id: "item1", name: "Item 1", score: 10 },
      };

      const store1 = createSyncStore<CollectionState>({
        storageKey: key,
        storageMode: "collection",
        idField: "id",
        initialState,
      });
      await store1.hydrate();

      await store1.set((draft) => {
        draft.item2 = { id: "item2", name: "Item 2", score: 50 };
      });
      store1.destroy();

      // Second session
      const store2 = createSyncStore<CollectionState>({
        storageKey: key,
        storageMode: "collection",
        idField: "id",
      });
      await store2.hydrate();

      expect(store2.getSnapshot()).toEqual({
        item1: { id: "item1", name: "Item 1", score: 10 },
        item2: { id: "item2", name: "Item 2", score: 50 },
      });

      store2.destroy();
    });

    it("should rollback in-memory state when writeCollectionEntities throws", async () => {
      const store = createSyncStore<CollectionState>({
        storageKey: uniqueKey(),
        storageMode: "collection",
        idField: "id",
        initialState: { item1: { id: "item1", name: "Original", score: 1 } },
      });
      await store.hydrate();

      const spy = vi
        .spyOn(persistence, "persistState")
        .mockRejectedValueOnce(new Error("IDB failure"));
      const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});

      await expect(
        store.set((draft) => {
          draft.item1!.name = "Changed";
        }),
      ).rejects.toThrow("IDB failure");

      expect(store.getSnapshot()?.item1?.name).toBe("Original");

      spy.mockRestore();
      consoleSpy.mockRestore();
      store.destroy();
    });

    it("should persist server state to IndexedDB and restore it across instances", async () => {
      const key = uniqueKey();

      const store1 = createSyncStore<CollectionState>({
        storageKey: key,
        storageMode: "collection",
        idField: "id",
      });
      await store1.hydrate();

      await store1.setServerState({
        a: { id: "a", name: "Entity A", score: 1 },
        b: { id: "b", name: "Entity B", score: 2 },
      });
      store1.destroy();

      const store2 = createSyncStore<CollectionState>({
        storageKey: key,
        storageMode: "collection",
        idField: "id",
      });
      await store2.hydrate();

      expect(store2.getSnapshot()).toEqual({
        a: { id: "a", name: "Entity A", score: 1 },
        b: { id: "b", name: "Entity B", score: 2 },
      });

      store2.destroy();
    });

    it("should replace the persisted collection when server state omits entities", async () => {
      const key = uniqueKey();

      const store1 = createSyncStore<CollectionState>({
        storageKey: key,
        storageMode: "collection",
        idField: "id",
      });
      await store1.hydrate();

      await store1.setServerState({
        a: { id: "a", name: "Entity A", score: 1 },
        b: { id: "b", name: "Entity B", score: 2 },
      });
      await store1.setServerState({
        b: { id: "b", name: "Entity B updated", score: 3 },
      });
      store1.destroy();

      const store2 = createSyncStore<CollectionState>({
        storageKey: key,
        storageMode: "collection",
        idField: "id",
      });
      await store2.hydrate();

      expect(store2.getSnapshot()).toEqual({
        b: { id: "b", name: "Entity B updated", score: 3 },
      });

      store2.destroy();
    });

    it("should clear the persisted collection when server state is empty", async () => {
      const key = uniqueKey();

      const store1 = createSyncStore<CollectionState>({
        storageKey: key,
        storageMode: "collection",
        idField: "id",
      });
      await store1.hydrate();

      await store1.setServerState({
        a: { id: "a", name: "Entity A", score: 1 },
        b: { id: "b", name: "Entity B", score: 2 },
      });
      await store1.setServerState({});
      store1.destroy();

      const db = await openDB(`${DB_PREFIX}${key}`, DB_VERSION);
      const keys = await db.getAllKeys(STATE_ENTITIES_STORE);
      db.close();
      expect(keys).toHaveLength(0);

      const store2 = createSyncStore<CollectionState>({
        storageKey: key,
        storageMode: "collection",
        idField: "id",
      });
      await store2.hydrate();

      expect(store2.getSnapshot()).toBeUndefined();

      store2.destroy();
    });

    it("should persist encrypted server state in collection mode", async () => {
      const key = uniqueKey();
      const encryptionKey = "collection-server-state-passphrase";

      const store1 = createSyncStore<CollectionState>({
        storageKey: key,
        storageMode: "collection",
        idField: "id",
        encryptionKey,
      });
      await store1.hydrate();

      await store1.setServerState({
        a: { id: "a", name: "Entity A", score: 1 },
        b: { id: "b", name: "Entity B", score: 2 },
      });
      store1.destroy();

      const db = await openDB(`${DB_PREFIX}${key}`, DB_VERSION);
      const values = await db.getAll(STATE_ENTITIES_STORE);
      db.close();

      expect(values).toHaveLength(2);
      for (const value of values) {
        expect(isEncryptedPayload(value)).toBe(true);
      }
      expect(JSON.stringify(values)).not.toContain("Entity A");

      const store2 = createSyncStore<CollectionState>({
        storageKey: key,
        storageMode: "collection",
        idField: "id",
        encryptionKey,
      });
      await store2.hydrate();

      expect(store2.getSnapshot()).toEqual({
        a: { id: "a", name: "Entity A", score: 1 },
        b: { id: "b", name: "Entity B", score: 2 },
      });

      store2.destroy();
    });
  });

  // ── compactOutbox() ─────────────────────────────────────────

  describe("compactOutbox()", () => {
    it("should return empty array when outbox is empty", async () => {
      const store = await createHydratedStore();

      const compacted = await store.compactOutbox();
      expect(compacted).toHaveLength(0);

      store.destroy();
    });

    it("should compact 10 mutations to the same field into 1 outbox entry", async () => {
      const store = await createHydratedStore();

      // Perform 10 consecutive mutations to the same field
      for (let i = 1; i <= 10; i++) {
        await store.set((draft) => {
          draft.lastUpdated = i * 100;
        });
      }

      // Raw outbox has 10 entries
      const rawOutbox = await store.getOutbox();
      expect(rawOutbox).toHaveLength(10);

      // Compacted outbox has 1 entry
      const compactedOutbox = await store.compactOutbox();
      expect(compactedOutbox).toHaveLength(1);

      const entry = compactedOutbox[0]!;
      expect(entry.patches).toHaveLength(1);
      expect(entry.patches[0]).toEqual({
        op: "replace",
        path: ["lastUpdated"],
        value: 1000,
      });

      // Clear all raw outbox entries
      await store.clearOutbox(rawOutbox.map((e) => e.id));

      const remaining = await store.getOutbox();
      expect(remaining).toHaveLength(0);

      store.destroy();
    });
  });

  describe("outbox overflow strategy", () => {
    it('should throw error when maxOutboxSize is reached with default strategy ("reject")', async () => {
      const store = createSyncStore<TodoState>({
        storageKey: uniqueKey(),
        initialState: INITIAL_STATE,
        maxOutboxSize: 2,
      });
      await store.hydrate();

      await store.set((draft) => {
        draft.lastUpdated = 1;
      });
      await store.set((draft) => {
        draft.lastUpdated = 2;
      });

      // 3rd mutation should throw
      await expect(
        store.set((draft) => {
          draft.lastUpdated = 3;
        }),
      ).rejects.toThrow("Outbox size limit reached");

      store.destroy();
    });

    it('should fire onOverflow callback before throwing when strategy is "reject"', async () => {
      const onOverflow = vi.fn();
      const storageKey = uniqueKey();
      const store = createSyncStore<TodoState>({
        storageKey,
        initialState: INITIAL_STATE,
        maxOutboxSize: 1,
        overflowStrategy: "reject",
        onOverflow,
      });
      await store.hydrate();

      await store.set((draft) => {
        draft.lastUpdated = 1;
      });

      await expect(
        store.set((draft) => {
          draft.lastUpdated = 2;
        }),
      ).rejects.toThrow("Outbox size limit reached");

      expect(onOverflow).toHaveBeenCalledTimes(1);
      expect(onOverflow).toHaveBeenCalledWith({
        storageKey,
        outboxSize: 1,
        maxOutboxSize: 1,
        strategy: "reject",
      });

      store.destroy();
    });

    it('should drop oldest outbox entry and allow write when strategy is "dropOldest"', async () => {
      const onOverflow = vi.fn();
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const storageKey = uniqueKey();

      const store = createSyncStore<TodoState>({
        storageKey,
        initialState: INITIAL_STATE,
        maxOutboxSize: 2,
        overflowStrategy: "dropOldest",
        onOverflow,
      });
      await store.hydrate();

      await store.set((draft) => {
        draft.lastUpdated = 100;
      });
      await store.set((draft) => {
        draft.lastUpdated = 200;
      });

      const initialOutbox = await store.getOutbox();
      expect(initialOutbox).toHaveLength(2);
      const firstEntryId = initialOutbox[0]!.id;

      // 3rd mutation - should drop oldest (firstEntryId) and succeed
      await store.set((draft) => {
        draft.lastUpdated = 300;
      });

      const updatedOutbox = await store.getOutbox();
      expect(updatedOutbox).toHaveLength(2);
      expect(updatedOutbox.some((e) => e.id === firstEntryId)).toBe(false);
      expect(updatedOutbox[1]!.patches[0]).toEqual({
        op: "replace",
        path: ["lastUpdated"],
        value: 300,
      });

      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('Oldest outbox entry dropped per "dropOldest" strategy'),
      );
      expect(onOverflow).toHaveBeenCalledWith({
        storageKey,
        outboxSize: 2,
        maxOutboxSize: 2,
        strategy: "dropOldest",
      });

      warnSpy.mockRestore();
      store.destroy();
    });

    it('should allow write if forceFlush callback frees outbox space', async () => {
      const storageKey = uniqueKey();
      let storeHandle: SyncStore<TodoState> | null = null;

      const onOverflow = vi.fn(async () => {
        if (storeHandle) {
          const entries = await storeHandle.getOutbox();
          await storeHandle.clearOutbox(entries.map((e) => e.id));
        }
      });

      const store = createSyncStore<TodoState>({
        storageKey,
        initialState: INITIAL_STATE,
        maxOutboxSize: 2,
        overflowStrategy: "forceFlush",
        onOverflow,
      });
      storeHandle = store;
      await store.hydrate();

      await store.set((draft) => {
        draft.lastUpdated = 1;
      });
      await store.set((draft) => {
        draft.lastUpdated = 2;
      });

      // 3rd mutation triggers forceFlush onOverflow callback which clears outbox
      await store.set((draft) => {
        draft.lastUpdated = 3;
      });

      expect(onOverflow).toHaveBeenCalledTimes(1);
      const outbox = await store.getOutbox();
      // Outbox should contain only the 3rd mutation
      expect(outbox).toHaveLength(1);
      expect(outbox[0]!.patches[0]).toEqual({
        op: "replace",
        path: ["lastUpdated"],
        value: 3,
      });

      store.destroy();
    });

    it('should reject write if forceFlush callback fails to free outbox space', async () => {
      const onOverflow = vi.fn();
      const storageKey = uniqueKey();

      const store = createSyncStore<TodoState>({
        storageKey,
        initialState: INITIAL_STATE,
        maxOutboxSize: 2,
        overflowStrategy: "forceFlush",
        onOverflow,
      });
      await store.hydrate();

      await store.set((draft) => {
        draft.lastUpdated = 1;
      });
      await store.set((draft) => {
        draft.lastUpdated = 2;
      });

      await expect(
        store.set((draft) => {
          draft.lastUpdated = 3;
        }),
      ).rejects.toThrow("Force flush did not free enough space");

      expect(onOverflow).toHaveBeenCalledTimes(1);

      store.destroy();
    });

    it("awaits fire-and-forget clearOutbox calls from forceFlush onOverflow before persisting", async () => {
      const storageKey = uniqueKey();
      let storeHandle: SyncStore<TodoState> | null = null;
      let pendingIds: string[] = [];
      const clearGate = deferred<void>();
      const originalClear = storage.clearOutbox;
      const clearSpy = vi.spyOn(storage, "clearOutbox").mockImplementation(async (db, ids) => {
        await clearGate.promise;
        return originalClear(db, ids);
      });

      try {
        const store = createSyncStore<TodoState>({
          storageKey,
          initialState: INITIAL_STATE,
          maxOutboxSize: 2,
          overflowStrategy: "forceFlush",
          onOverflow: () => {
            void storeHandle?.clearOutbox(pendingIds);
          },
        });
        storeHandle = store;
        await store.hydrate();
        await store.set((draft) => {
          draft.lastUpdated = 1;
        });
        await store.set((draft) => {
          draft.lastUpdated = 2;
        });
        pendingIds = (await store.getOutbox()).map((entry) => entry.id);

        const setPromise = store.set((draft) => {
          draft.lastUpdated = 3;
        });

        await vi.waitFor(() => {
          expect(clearSpy).toHaveBeenCalledTimes(1);
        });

        let settled = false;
        void setPromise.then(
          () => {
            settled = true;
          },
          () => {
            settled = true;
          },
        );
        await new Promise((resolve) => setTimeout(resolve, 25));
        expect(settled).toBe(false);

        clearGate.resolve();
        await setPromise;

        expect(store.getSnapshot()?.lastUpdated).toBe(3);
        const outbox = await store.getOutbox();
        expect(outbox).toHaveLength(1);
        expect(outbox[0]!.patches[0]).toEqual({
          op: "replace",
          path: ["lastUpdated"],
          value: 3,
        });
        store.destroy();
      } finally {
        clearSpy.mockRestore();
      }
    });

    it("does not bypass the write lock for clearOutbox calls outside the forceFlush callback", async () => {
      const storageKey = uniqueKey();
      let storeHandle: SyncStore<TodoState> | null = null;
      const countGate = deferred<number>();
      const persistGate = deferred<void>();

      const store = createSyncStore<TodoState>({
        storageKey,
        initialState: INITIAL_STATE,
        maxOutboxSize: 1,
        overflowStrategy: "forceFlush",
        onOverflow: async () => {
          if (!storeHandle) return;
          const entries = await storeHandle.getOutbox();
          await storeHandle.clearOutbox(entries.map((entry) => entry.id));
        },
      });
      storeHandle = store;
      await store.hydrate();
      await store.set((draft) => {
        draft.lastUpdated = 1;
      });
      const ids = (await store.getOutbox()).map((entry) => entry.id);
      const countSpy = vi
        .spyOn(storage, "countOutbox")
        .mockImplementationOnce(() => countGate.promise);
      const persistSpy = vi
        .spyOn(persistence, "persistState")
        .mockImplementationOnce(() => persistGate.promise);

      try {
        const setPromise = store.set((draft) => {
          draft.lastUpdated = 2;
        });
        await vi.waitFor(() => {
          expect(countSpy).toHaveBeenCalledTimes(1);
        });

        let externalClearSettled = false;
        const externalClear = store.clearOutbox(ids).then(() => {
          externalClearSettled = true;
        });
        await new Promise((resolve) => setTimeout(resolve, 25));
        expect(externalClearSettled).toBe(false);

        countGate.resolve(1);
        await vi.waitFor(() => {
          expect(persistSpy).toHaveBeenCalledTimes(1);
        });
        expect(externalClearSettled).toBe(false);

        persistGate.resolve();
        await setPromise;
        await externalClear;
        expect(externalClearSettled).toBe(true);
      } finally {
        countSpy.mockRestore();
        persistSpy.mockRestore();
        store.destroy();
      }
    });

    it("closes the forceFlush bypass before awaiting pending clearOutbox calls", async () => {
      const storageKey = uniqueKey();
      let storeHandle: SyncStore<TodoState> | null = null;
      let pendingIds: string[] = [];
      const clearGate = deferred<void>();
      const store = createSyncStore<TodoState>({
        storageKey,
        initialState: INITIAL_STATE,
        maxOutboxSize: 1,
        overflowStrategy: "forceFlush",
        onOverflow: () => {
          if (!storeHandle) return;
          void storeHandle.clearOutbox(pendingIds);
        },
      });
      storeHandle = store;
      await store.hydrate();
      await store.set((draft) => {
        draft.lastUpdated = 1;
      });
      pendingIds = (await store.getOutbox()).map((entry) => entry.id);

      const originalClear = storage.clearOutbox;
      const clearSpy = vi.spyOn(storage, "clearOutbox").mockImplementation(async (db, ids) => {
        await clearGate.promise;
        return originalClear(db, ids);
      });

      try {
        const setPromise = store.set((draft) => {
          draft.lastUpdated = 2;
        });
        await vi.waitFor(() => {
          expect(clearSpy).toHaveBeenCalledTimes(1);
        });

        let externalClearSettled = false;
        const externalClear = store.clearOutbox(pendingIds).then(() => {
          externalClearSettled = true;
        });
        await new Promise((resolve) => setTimeout(resolve, 25));
        // The callback has returned and the wrapper is awaiting the tracked
        // clear, so an external clear must queue on the write lock instead of
        // joining the forceFlush bypass.
        expect(clearSpy).toHaveBeenCalledTimes(1);
        expect(externalClearSettled).toBe(false);

        clearGate.resolve();
        await setPromise;
        await externalClear;
        expect(clearSpy).toHaveBeenCalledTimes(2);
        expect(externalClearSettled).toBe(true);
      } finally {
        clearSpy.mockRestore();
        store.destroy();
      }
    });
  });

  // ── Map & Set support ──────────────────────────────────────

  describe("Map & Set support", () => {
    type MapSetState = {
      counters: Map<string, number>;
      tags: Set<string>;
    };

    const MAP_SET_INITIAL: MapSetState = {
      counters: new Map([["a", 1]]),
      tags: new Set(["hello"]),
    };

    it("should initialize store with Map and Set in initialState", async () => {
      const store = createSyncStore<MapSetState>({
        storageKey: uniqueKey(),
        initialState: MAP_SET_INITIAL,
      });
      await store.hydrate();

      const state = store.getSnapshot();
      expect(state?.counters.get("a")).toBe(1);
      expect(state?.tags.has("hello")).toBe(true);

      store.destroy();
    });

    it("should update Map via store.set()", async () => {
      const store = createSyncStore<MapSetState>({
        storageKey: uniqueKey(),
        initialState: MAP_SET_INITIAL,
      });
      await store.hydrate();

      await store.set((draft) => {
        draft.counters.set("b", 2);
      });

      const state = store.getSnapshot();
      expect(state?.counters.get("b")).toBe(2);
      expect(state?.counters.get("a")).toBe(1);

      store.destroy();
    });

    it("should update Set via store.set()", async () => {
      const store = createSyncStore<MapSetState>({
        storageKey: uniqueKey(),
        initialState: MAP_SET_INITIAL,
      });
      await store.hydrate();

      await store.set((draft) => {
        draft.tags.add("world");
      });

      const state = store.getSnapshot();
      expect(state?.tags.has("world")).toBe(true);

      store.destroy();
    });

    it("should persist Map and Set to IndexedDB", async () => {
      const key = uniqueKey();
      const store1 = createSyncStore<MapSetState>({
        storageKey: key,
        initialState: MAP_SET_INITIAL,
      });
      await store1.hydrate();

      await store1.set((draft) => {
        draft.counters.set("x", 99);
        draft.tags.add("persisted");
      });
      store1.destroy();

      const store2 = createSyncStore<MapSetState>({ storageKey: key });
      await store2.hydrate();

      const state = store2.getSnapshot();
      expect(state?.counters.get("x")).toBe(99);
      expect(state?.tags.has("persisted")).toBe(true);

      store2.destroy();
    });

    it("should create outbox entries for Map mutations", async () => {
      const store = createSyncStore<MapSetState>({
        storageKey: uniqueKey(),
        initialState: MAP_SET_INITIAL,
      });
      await store.hydrate();

      await store.set((draft) => {
        draft.counters.set("new", 42);
      });

      const outbox = await store.getOutbox();
      expect(outbox).toHaveLength(1);
      expect(outbox[0]?.patches.length).toBeGreaterThan(0);

      store.destroy();
    });

    it("should create outbox entries for Set mutations", async () => {
      const store = createSyncStore<MapSetState>({
        storageKey: uniqueKey(),
        initialState: MAP_SET_INITIAL,
      });
      await store.hydrate();

      await store.set((draft) => {
        draft.tags.add("new-tag");
      });

      const outbox = await store.getOutbox();
      expect(outbox).toHaveLength(1);
      expect(outbox[0]?.patches.length).toBeGreaterThan(0);

      store.destroy();
    });

    it("should notify listeners on Map mutations", async () => {
      const store = createSyncStore<MapSetState>({
        storageKey: uniqueKey(),
        initialState: MAP_SET_INITIAL,
      });
      await store.hydrate();
      const listener = vi.fn();
      store.subscribe(listener);

      await store.set((draft) => {
        draft.counters.set("notified", 1);
      });

      expect(listener).toHaveBeenCalledTimes(1);
      expect(listener).toHaveBeenCalledWith(
        expect.objectContaining({
          counters: expect.any(Map),
        }),
      );

      store.destroy();
    });

    it("should notify listeners on Set mutations", async () => {
      const store = createSyncStore<MapSetState>({
        storageKey: uniqueKey(),
        initialState: MAP_SET_INITIAL,
      });
      await store.hydrate();
      const listener = vi.fn();
      store.subscribe(listener);

      await store.set((draft) => {
        draft.tags.add("notified");
      });

      expect(listener).toHaveBeenCalledTimes(1);

      store.destroy();
    });
  });
});

describe("outbox chronological ordering", () => {
  function patchValue(entry: { patches: readonly { value?: unknown }[] }): unknown {
    return entry.patches[0]?.value;
  }

  it("should return the earliest 50 of 120 pending mutations in order", async () => {
    const store = await createHydratedStore();

    for (let i = 1; i <= 120; i++) {
      await store.set((draft) => {
        draft.lastUpdated = i;
      });
    }

    const outbox = await store.getOutbox(50);
    expect(outbox).toHaveLength(50);
    expect(outbox.map(patchValue)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));

    for (let i = 1; i < outbox.length; i++) {
      expect(outbox[i]!.timestamp).toBeGreaterThan(outbox[i - 1]!.timestamp);
    }

    store.destroy();
  });

  it("should return the earliest archived entries when a limit is applied", async () => {
    const store = createSyncStore<TodoState>({
      storageKey: uniqueKey(),
      initialState: INITIAL_STATE,
      retainSyncedEntries: true,
    });
    await store.hydrate();

    for (let i = 1; i <= 20; i++) {
      await store.set((draft) => {
        draft.lastUpdated = i;
      });
    }

    const pending = await store.getOutbox();
    expect(pending).toHaveLength(20);
    await store.clearOutbox(pending.map((entry) => entry.id));

    const archived = await store.getArchivedOutbox(5);
    expect(archived).toHaveLength(5);
    expect(archived.map(patchValue)).toEqual([1, 2, 3, 4, 5]);

    for (let i = 1; i < archived.length; i++) {
      expect(archived[i]!.timestamp).toBeGreaterThan(archived[i - 1]!.timestamp);
    }

    store.destroy();
  });

  it("should fall back to sorting all entries when the timestamp index is unavailable", async () => {
    const key = uniqueKey();
    const db = await openDB(`${DB_PREFIX}${key}`, 5, {
      upgrade(upgradeDb) {
        upgradeDb.createObjectStore(OUTBOX_STORE, { keyPath: "id" });
        upgradeDb.createObjectStore(OUTBOX_ARCHIVE_STORE, { keyPath: "id" });
      },
    });

    const entries = [3, 1, 2].map((position) => ({
      id: `id-${position}`,
      timestamp: position,
      patches: [{ op: "replace", path: ["lastUpdated"], value: position }],
      inversePatches: [],
    }));
    for (const entry of entries) {
      await db.put(OUTBOX_STORE, entry);
      await db.put(OUTBOX_ARCHIVE_STORE, {
        ...entry,
        archivedAt: entry.timestamp,
        syncStatus: "synced",
      });
    }

    expect((await readOutbox(db, 2)).map(patchValue)).toEqual([1, 2]);
    expect((await readArchivedOutbox(db, 2)).map(patchValue)).toEqual([1, 2]);

    db.close();
  });

  it("should upgrade a populated v5 database to v6 without losing data or outbox order", async () => {
    const key = uniqueKey();
    const dbName = `${DB_PREFIX}${key}`;
    const legacyState: TodoState = {
      todos: [{ id: "legacy-1", text: "Legacy Task", done: false }],
      lastUpdated: 500,
    };
    // IDs are intentionally reverse-alphabetical vs. chronological order so a
    // key-ordered read would return the newest entries instead of the oldest.
    const legacyEntries = Array.from({ length: 10 }, (_, index) => ({
      id: `${String.fromCharCode(122 - index)}-legacy-${index + 1}`,
      timestamp: index + 1,
      patches: [{ op: "replace", path: ["lastUpdated"], value: index + 1 }],
      inversePatches: [],
    }));

    const v5Db = await openDB(dbName, 5, {
      upgrade(db) {
        db.createObjectStore(STATE_STORE);
        db.createObjectStore(STATE_ENTITIES_STORE);
        db.createObjectStore(OUTBOX_STORE, { keyPath: "id" });
        const archive = db.createObjectStore(OUTBOX_ARCHIVE_STORE, { keyPath: "id" });
        archive.createIndex("timestamp", "timestamp");
        archive.createIndex("archivedAt", "archivedAt");
        db.createObjectStore(META_STORE);
      },
    });

    await v5Db.put(STATE_STORE, legacyState, STATE_KEY);
    for (const entry of legacyEntries) {
      await v5Db.put(OUTBOX_STORE, entry);
    }
    await v5Db.put(META_STORE, { version: 1 }, "schema_version");
    v5Db.close();

    const store = createSyncStore<TodoState>({ storageKey: key });
    const hydrated = await store.hydrate();

    expect(hydrated).toEqual(legacyState);
    expect(store.getSnapshot()).toEqual(legacyState);

    const allOutbox = await store.getOutbox();
    expect(allOutbox.map((entry) => entry.id)).toEqual(legacyEntries.map((entry) => entry.id));

    const earliest = await store.getOutbox(5);
    expect(earliest.map((entry) => entry.id)).toEqual(
      legacyEntries.slice(0, 5).map((entry) => entry.id),
    );
    expect(earliest.map(patchValue)).toEqual([1, 2, 3, 4, 5]);

    const upgraded = await openDB(dbName, DB_VERSION);
    expect(upgraded.version).toBe(6);
    expect(upgraded.transaction(OUTBOX_STORE).store.indexNames.contains("timestamp")).toBe(true);
    expect(await upgraded.get(META_STORE, "schema_version")).toEqual({ version: 1 });
    upgraded.close();

    store.destroy();
  });
});

describe("purge", () => {
  it("deletes the backing database and can be hydrated again", async () => {
    const key = uniqueKey();
    const store = createSyncStore<TodoState>({
      storageKey: key,
      initialState: INITIAL_STATE,
    });
    await store.hydrate();
    await store.set((draft) => {
      draft.lastUpdated = 99;
      draft.todos.push({ id: "1", text: "offline", done: false });
    });

    expect((await store.getOutbox()).length).toBe(1);

    const listener = vi.fn();
    store.subscribe(listener);

    await store.purge();

    // The store is intentionally un-hydrated after purge; silence the dev warning.
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(store.getSnapshot()).toBeUndefined();
    warnSpy.mockRestore();
    expect(listener).toHaveBeenCalledWith(undefined);

    // The database is gone: a fresh store with the same key starts clean.
    const reopened = createSyncStore<TodoState>({
      storageKey: key,
      initialState: INITIAL_STATE,
    });
    await reopened.hydrate();
    expect(reopened.getSnapshot()).toEqual(INITIAL_STATE);

    // The purged store is still usable.
    await store.hydrate();
    expect(store.getSnapshot()).toEqual(INITIAL_STATE);

    reopened.destroy();
    store.destroy();
  });

  it("tracks the pending count and notifies outbox subscribers", async () => {
    const key = uniqueKey();
    const store = createSyncStore<TodoState>({
      storageKey: key,
      initialState: INITIAL_STATE,
    });
    await store.hydrate();
    expect(await store.getPendingCount()).toBe(0);

    const listener = vi.fn();
    const unsubscribe = store.subscribeOutbox(listener);

    await store.set((draft) => {
      draft.lastUpdated = 1;
    });
    expect(await store.getPendingCount()).toBe(1);
    expect(listener).toHaveBeenCalledTimes(1);

    const ids = (await store.getOutbox()).map((entry) => entry.id);
    await store.clearOutbox(ids);
    expect(await store.getPendingCount()).toBe(0);
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    store.destroy();
  });

  it("resets the pending count after purge", async () => {
    const key = uniqueKey();
    const store = createSyncStore<TodoState>({
      storageKey: key,
      initialState: INITIAL_STATE,
    });
    await store.hydrate();
    await store.set((draft) => {
      draft.lastUpdated = 1;
    });
    expect(await store.getPendingCount()).toBe(1);

    await store.purge();
    expect(await store.getPendingCount()).toBe(0);

    store.destroy();
  });

  it("waits for another open connection before deleting", async () => {
    const key = uniqueKey();
    const store = createSyncStore<TodoState>({
      storageKey: key,
      initialState: INITIAL_STATE,
    });
    await store.hydrate();

    // Simulate a second tab holding the database open.
    const otherTab = await openDB(`${DB_PREFIX}${key}`, DB_VERSION);
    let resolved = false;
    const purgePromise = store.purge().then(() => {
      resolved = true;
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(resolved).toBe(false);

    otherTab.close();
    await purgePromise;

    expect(resolved).toBe(true);
    store.destroy();
  });

  it("notifies other tabs and releases their connection before deleting", async () => {
    const key = uniqueKey();
    const logger = { warn: vi.fn(), error: vi.fn() };
    const config = { storageKey: key, initialState: INITIAL_STATE, logger };
    const storeA = createSyncStore<TodoState>(config);
    const storeB = createSyncStore<TodoState>(config);
    await storeA.hydrate();
    await storeB.hydrate();

    await storeB.set((draft) => {
      draft.lastUpdated = 42;
      draft.todos.push({ id: "1", text: "Pending", done: false });
    });

    const listenerB = vi.fn();
    storeB.subscribe(listenerB);

    try {
      // Before the cross-tab handshake the deletion waits forever on Tab B's
      // open connection. A resolved purge proves both tabs released their DB.
      const outcome = await Promise.race([
        storeA.purge().then(() => "resolved" as const),
        new Promise<"blocked">((resolve) => setTimeout(() => resolve("blocked"), 1000)),
      ]);
      expect(outcome).toBe("resolved");

      await vi.waitFor(() => {
        expect(storeB.getSnapshot()).toBeUndefined();
      });
      expect(listenerB).toHaveBeenCalledWith(undefined);
      expect(storeB.isHydrating).toBe(true);

      // A fresh instance must start from the initial state: Tab B's pending
      // mutation did not survive the cross-tab deletion.
      const reopened = createSyncStore<TodoState>(config);
      await reopened.hydrate();
      expect(reopened.getSnapshot()).toEqual(INITIAL_STATE);
      expect(await reopened.getPendingCount()).toBe(0);
      reopened.destroy();
    } finally {
      storeA.destroy();
      storeB.destroy();
    }
  });
});

describe("purge race safety", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("does not roll back, notify, broadcast, or invoke onRollback when a remote purge lands during a failing set()", async () => {
    const key = uniqueKey();
    const logger = { warn: vi.fn(), error: vi.fn() };
    const onRollback = vi.fn();
    const config = { storageKey: key, initialState: INITIAL_STATE, logger, onRollback };
    const storeA = createSyncStore<TodoState>(config);
    const storeB = createSyncStore<TodoState>(config);
    await storeA.hydrate();
    await storeB.hydrate();

    const listenerA = vi.fn();
    storeA.subscribe(listenerA);

    const observer = new BroadcastChannel(`syncraft-${key}`);
    const stateUpdates: unknown[] = [];
    observer.onmessage = (event) => {
      if (event.data?.type === "SYNCRAFT_STATE_UPDATE" && event.data.snapshot !== undefined) {
        stateUpdates.push(event.data.snapshot);
      }
    };

    const writeGate = deferred<void>();
    const persistSpy = vi
      .spyOn(persistence, "persistState")
      .mockImplementationOnce(() => writeGate.promise);

    try {
      const setPromise = storeA.set((draft) => {
        draft.lastUpdated = 5;
      });
      await vi.waitFor(() => {
        expect(persistSpy).toHaveBeenCalledTimes(1);
      });

      await storeB.purge();
      await vi.waitFor(() => {
        expect(storeA.getSnapshot()).toBeUndefined();
      });

      listenerA.mockClear();
      stateUpdates.length = 0;

      writeGate.reject(new Error("write aborted after purge"));
      await expect(setPromise).rejects.toThrow("write aborted after purge");

      expect(storeA.getSnapshot()).toBeUndefined();
      expect(listenerA).not.toHaveBeenCalled();
      expect(onRollback).not.toHaveBeenCalled();
      expect(stateUpdates).toEqual([]);
      expect(logger.error).not.toHaveBeenCalledWith(
        expect.stringContaining("rolled back"),
        expect.any(Error),
      );
    } finally {
      observer.close();
      storeA.destroy();
      storeB.destroy();
    }
  });

  it("discards an in-flight write when a remote purge lands before the optimistic update", async () => {
    const key = uniqueKey();
    const config = { storageKey: key, initialState: INITIAL_STATE };
    const storeA = createSyncStore<TodoState>(config);
    const storeB = createSyncStore<TodoState>(config);
    await storeA.hydrate();
    await storeB.hydrate();

    const listenerA = vi.fn();
    storeA.subscribe(listenerA);
    const observer = new BroadcastChannel(`syncraft-${key}`);
    const stateUpdates: unknown[] = [];
    observer.onmessage = (event) => {
      if (event.data?.type === "SYNCRAFT_STATE_UPDATE" && event.data.snapshot !== undefined) {
        stateUpdates.push(event.data.snapshot);
      }
    };

    const countGate = deferred<number>();
    const countSpy = vi
      .spyOn(storage, "countOutbox")
      .mockImplementationOnce(() => countGate.promise);
    const persistSpy = vi.spyOn(persistence, "persistState");

    try {
      const setPromise = storeA.set((draft) => {
        draft.lastUpdated = 5;
      });
      await vi.waitFor(() => {
        expect(countSpy).toHaveBeenCalledTimes(1);
      });

      await storeB.purge();
      await vi.waitFor(() => {
        expect(storeA.getSnapshot()).toBeUndefined();
      });

      listenerA.mockClear();
      stateUpdates.length = 0;

      countGate.resolve(0);
      const outcome = await setPromise.then(
        () => "resolved" as const,
        () => "rejected" as const,
      );

      expect(outcome).toBe("resolved");
      expect(storeA.getSnapshot()).toBeUndefined();
      expect(persistSpy).not.toHaveBeenCalled();
      expect(listenerA).not.toHaveBeenCalled();
      expect(stateUpdates).toEqual([]);
    } finally {
      observer.close();
      storeA.destroy();
      storeB.destroy();
    }
  });

  it("keeps memory cleared when persistState resolves after a remote purge", async () => {
    const key = uniqueKey();
    const config = { storageKey: key, initialState: INITIAL_STATE };
    const storeA = createSyncStore<TodoState>(config);
    const storeB = createSyncStore<TodoState>(config);
    await storeA.hydrate();
    await storeB.hydrate();

    const listenerA = vi.fn();
    storeA.subscribe(listenerA);
    const writeGate = deferred<void>();
    const persistSpy = vi
      .spyOn(persistence, "persistState")
      .mockImplementationOnce(() => writeGate.promise);

    try {
      const setPromise = storeA.set((draft) => {
        draft.lastUpdated = 5;
      });
      await vi.waitFor(() => {
        expect(persistSpy).toHaveBeenCalledTimes(1);
      });

      await storeB.purge();
      await vi.waitFor(() => {
        expect(storeA.getSnapshot()).toBeUndefined();
      });

      listenerA.mockClear();
      writeGate.resolve();
      await setPromise;

      expect(storeA.getSnapshot()).toBeUndefined();
      expect(listenerA).not.toHaveBeenCalled();
    } finally {
      storeA.destroy();
      storeB.destroy();
    }
  });

  it("does not resurrect memory when setServerState resolves after a remote purge", async () => {
    const key = uniqueKey();
    const config = { storageKey: key, initialState: INITIAL_STATE };
    const storeA = createSyncStore<TodoState>(config);
    const storeB = createSyncStore<TodoState>(config);
    await storeA.hydrate();
    await storeB.hydrate();

    const listenerA = vi.fn();
    storeA.subscribe(listenerA);
    const writeGate = deferred<void>();
    const persistSpy = vi
      .spyOn(persistence, "persistState")
      .mockImplementationOnce(() => writeGate.promise);

    try {
      const writePromise = storeA.setServerState({ todos: [], lastUpdated: 42 });
      await vi.waitFor(() => {
        expect(persistSpy).toHaveBeenCalledTimes(1);
      });

      await storeB.purge();
      await vi.waitFor(() => {
        expect(storeA.getSnapshot()).toBeUndefined();
      });

      listenerA.mockClear();
      writeGate.resolve();
      await writePromise;

      expect(storeA.getSnapshot()).toBeUndefined();
      expect(listenerA).not.toHaveBeenCalled();
    } finally {
      storeA.destroy();
      storeB.destroy();
    }
  });

  it("ignores incoming state updates while a purge is in progress", async () => {
    const key = uniqueKey();
    const store = createSyncStore<TodoState>({
      storageKey: key,
      initialState: INITIAL_STATE,
    });
    await store.hydrate();
    await store.set((draft) => {
      draft.lastUpdated = 1;
    });
    const listener = vi.fn();
    store.subscribe(listener);

    // Hold an extra connection so deleteDB() stays blocked while the purge
    // window is open and cross-tab updates can arrive.
    const blocker = await openDB(`${DB_PREFIX}${key}`, DB_VERSION);
    const sender = new BroadcastChannel(`syncraft-${key}`);
    const purgePromise = store.purge();
    try {
      await new Promise((resolve) => setTimeout(resolve, 25));
      listener.mockClear();
      sender.postMessage({
        type: "SYNCRAFT_STATE_UPDATE",
        snapshot: { todos: [], lastUpdated: 999 },
      });
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(store.getSnapshot()).toEqual({ todos: [], lastUpdated: 1 });
      expect(listener).not.toHaveBeenCalled();
    } finally {
      blocker.close();
      await purgePromise;
      sender.close();
      store.destroy();
    }
  });
});

describe("schema migration", () => {
  async function readStoredVersion(storageKey: string): Promise<number | undefined> {
    const db = await openDB(`${DB_PREFIX}${storageKey}`, DB_VERSION);
    const record = (await db.get(META_STORE, "schema_version")) as
      | { version?: number }
      | undefined;
    db.close();
    return record?.version;
  }

  it("writes the schema version on first hydrate", async () => {
    const key = uniqueKey();
    const store = createSyncStore<TodoState>({
      storageKey: key,
      initialState: INITIAL_STATE,
      schemaVersion: 3,
    });
    await store.hydrate();

    expect(await readStoredVersion(key)).toBe(3);
    store.destroy();
  });

  it("skips migration when the stored version matches", async () => {
    const key = uniqueKey();
    const first = createSyncStore<TodoState>({
      storageKey: key,
      initialState: INITIAL_STATE,
      schemaVersion: 2,
    });
    await first.hydrate();
    await first.set((draft) => {
      draft.lastUpdated = 5;
    });
    first.destroy();

    const migrate = vi.fn();
    const second = createSyncStore<TodoState>({
      storageKey: key,
      initialState: INITIAL_STATE,
      schemaVersion: 2,
      migrate,
    });
    await second.hydrate();

    expect(migrate).not.toHaveBeenCalled();
    expect(second.getSnapshot()?.lastUpdated).toBe(5);
    expect(await second.getPendingCount()).toBe(1);
    second.destroy();
  });

  it("runs migrate, clears the outbox, and persists the new version", async () => {
    const key = uniqueKey();
    const first = createSyncStore<TodoState>({
      storageKey: key,
      initialState: INITIAL_STATE,
      schemaVersion: 1,
    });
    await first.hydrate();
    await first.set((draft) => {
      draft.lastUpdated = 1;
    });
    first.destroy();

    const migrate = vi.fn(
      (persisted: unknown, fromVersion: number): TodoState => ({
        ...(persisted as TodoState),
        lastUpdated: fromVersion + 41,
      }),
    );
    const second = createSyncStore<TodoState>({
      storageKey: key,
      initialState: INITIAL_STATE,
      schemaVersion: 2,
      migrate,
    });
    await second.hydrate();

    expect(migrate).toHaveBeenCalledWith(expect.objectContaining({ lastUpdated: 1 }), 1);
    expect(second.getSnapshot()?.lastUpdated).toBe(42);
    expect(await second.getPendingCount()).toBe(0);
    expect(await readStoredVersion(key)).toBe(2);
    second.destroy();

    // The migrated state is persisted, so the next boot skips migration.
    const migrateAgain = vi.fn();
    const third = createSyncStore<TodoState>({
      storageKey: key,
      initialState: INITIAL_STATE,
      schemaVersion: 2,
      migrate: migrateAgain,
    });
    await third.hydrate();
    expect(migrateAgain).not.toHaveBeenCalled();
    expect(third.getSnapshot()?.lastUpdated).toBe(42);
    third.destroy();
  });

  it("throws an actionable error when the version changes without migrate", async () => {
    const key = uniqueKey();
    const first = createSyncStore<TodoState>({
      storageKey: key,
      initialState: INITIAL_STATE,
      schemaVersion: 1,
    });
    await first.hydrate();
    first.destroy();

    const second = createSyncStore<TodoState>({
      storageKey: key,
      initialState: INITIAL_STATE,
      schemaVersion: 2,
    });

    await expect(second.hydrate()).rejects.toThrow(/migrate\(persisted, fromVersion\)/);
    second.destroy();
  });

  it("migrates collection-mode stores", async () => {
    type Entity = { id: string; name: string };
    type CollectionState = Record<string, Entity>;
    const key = uniqueKey();

    const first = createSyncStore<CollectionState>({
      storageKey: key,
      initialState: { a: { id: "a", name: "Old" } },
      storageMode: "collection",
      idField: "id",
      schemaVersion: 1,
    });
    await first.hydrate();
    first.destroy();

    const second = createSyncStore<CollectionState>({
      storageKey: key,
      initialState: { a: { id: "a", name: "Old" } },
      storageMode: "collection",
      idField: "id",
      schemaVersion: 2,
      migrate: (persisted) => {
        const state = persisted as CollectionState;
        return {
          a: { ...state.a!, name: "Renamed" },
          b: { id: "b", name: "Added" },
        };
      },
    });
    await second.hydrate();

    expect(second.getSnapshot()).toEqual({
      a: { id: "a", name: "Renamed" },
      b: { id: "b", name: "Added" },
    });
    second.destroy();
  });

  it("migrates encrypted stores through the decrypted state", async () => {
    const key = uniqueKey();
    const encryptionKey = "schema-migration-passphrase";

    const first = createSyncStore<TodoState>({
      storageKey: key,
      initialState: INITIAL_STATE,
      encryptionKey,
      schemaVersion: 1,
    });
    await first.hydrate();
    await first.set((draft) => {
      draft.lastUpdated = 7;
    });
    first.destroy();

    const second = createSyncStore<TodoState>({
      storageKey: key,
      initialState: INITIAL_STATE,
      encryptionKey,
      schemaVersion: 2,
      migrate: (persisted) => ({
        ...(persisted as TodoState),
        lastUpdated: 70,
      }),
    });
    await second.hydrate();

    expect(second.getSnapshot()?.lastUpdated).toBe(70);
    expect(await second.getPendingCount()).toBe(0);
    second.destroy();
  });
});

