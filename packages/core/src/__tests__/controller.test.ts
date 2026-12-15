import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { BaseStoreController, type BaseControllerOptions } from "../controller/base.js";
import { createSyncStore } from "../store/index.js";
import type { SyncStore } from "../types/store.js";
import type { OutboxAck } from "../types/outbox.js";
import { SyncraftError } from "../errors.js";

class TestStoreController<T extends Record<string, unknown>> extends BaseStoreController<T> {
  notifyCount = 0;

  protected override notify(): void {
    this.notifyCount++;
    this.notifyListeners();
  }
}

describe("BaseStoreController integration", () => {
  interface AppState extends Record<string, unknown> {
    text: string;
    count: number;
  }

  let store: SyncStore<AppState>;
  let controller: TestStoreController<AppState>;
  let key: string;

  beforeEach(async () => {
    key = `test-controller-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    store = createSyncStore<AppState>({
      storageKey: key,
      initialState: { text: "Initial", count: 0 },
    });
    await store.hydrate();
  });

  afterEach(() => {
    controller?.destroy();
    store?.destroy();
  });

  it("applies remote state directly using lastWriteWins by default", async () => {
    controller = new TestStoreController(key, store, {});

    await controller.applyRemoteState({ text: "From Server", count: 42 });

    expect(store.getSnapshot()).toEqual({ text: "From Server", count: 42 });
    expect(controller.lastSyncedBase).toEqual({ text: "From Server", count: 42 });
  });

  it("applies custom conflict resolution and triggers onConflictResolved callback", async () => {
    const onConflictResolved = vi.fn();
    const customResolver = vi.fn(({ local, remote, base }: { local: AppState; remote: AppState; base: AppState }) => ({
      text: local.text !== base.text ? local.text : remote.text,
      count: remote.count,
    }));

    controller = new TestStoreController(key, store, {
      conflictStrategy: "custom",
      resolver: customResolver,
      onConflictResolved,
    });

    // Make a local edit
    await store.set((draft) => {
      draft.text = "Local Draft";
    });

    // Server sends an updated state
    await controller.applyRemoteState({ text: "Server Update", count: 100 });

    expect(customResolver).toHaveBeenCalledTimes(1);
    expect(onConflictResolved).toHaveBeenCalledWith({
      strategy: "custom",
      storageKey: key,
    });
    expect(store.getSnapshot()).toEqual({
      text: "Local Draft",
      count: 100,
    });
    // The merge base stays server-authoritative; the merged local edit is not
    // marked as synchronized.
    expect(controller.lastSyncedBase).toEqual({
      text: "Server Update",
      count: 100,
    });
  });

  it("keeps the server-confirmed base across consecutive remote updates", async () => {
    const customResolver = vi.fn(
      ({ local, remote, base }: { local: AppState; remote: AppState; base: AppState }) => ({
        text: local.text !== base.text ? local.text : remote.text,
        count: remote.count,
      }),
    );

    controller = new TestStoreController(key, store, {
      conflictStrategy: "custom",
      resolver: customResolver,
    });

    await store.set((draft) => {
      draft.text = "Local Draft";
    });

    await controller.applyRemoteState({ text: "Remote One", count: 1 });
    expect(store.getSnapshot()).toEqual({ text: "Local Draft", count: 1 });
    expect(controller.lastSyncedBase).toEqual({ text: "Remote One", count: 1 });

    await controller.applyRemoteState({ text: "Remote Two", count: 2 });
    expect(store.getSnapshot()).toEqual({ text: "Local Draft", count: 2 });
    expect(controller.lastSyncedBase).toEqual({ text: "Remote Two", count: 2 });

    // Both merges compared local edits against the server base, not against a
    // previously merged snapshot.
    expect(customResolver).toHaveBeenCalledTimes(2);
    expect(customResolver.mock.calls[1]![0].base).toEqual({ text: "Remote One", count: 1 });
  });

  it("captures and wraps resolver failures in controller error state", async () => {
    controller = new TestStoreController(key, store, {
      conflictStrategy: "custom",
      resolver: () => {
        throw new Error("Resolver panic");
      },
    });

    await expect(controller.applyRemoteState({ text: "Remote", count: 1 })).rejects.toThrow(SyncraftError);
    expect(controller.error).toBeInstanceOf(SyncraftError);
    expect((controller.error as SyncraftError).source).toBe("sync");
  });

  describe("consumer registration and option merging", () => {
    it("keeps pusher and callbacks when another consumer passes partial options", () => {
      const pusher = vi.fn(async () => []);
      const logger = { warn: vi.fn(), error: vi.fn() };
      controller = new TestStoreController(key, store, { pusher, logger });

      controller.updateOptions({});

      expect(controller.latestOptions.pusher).toBe(pusher);
      expect(controller.latestOptions.logger).toBe(logger);

      controller.updateOptions({ syncInterval: 123 });

      expect(controller.latestOptions.syncInterval).toBe(123);
      expect(controller.latestOptions.pusher).toBe(pusher);
      expect(controller.latestOptions.logger).toBe(logger);
    });

    it("starts the sync loop when a later consumer is the first to provide a pusher", () => {
      controller = new TestStoreController(key, store, { syncInterval: 1000 });
      const releaseReader = controller.registerConsumer({});
      const scheduleSpy = vi.spyOn(controller, "scheduleNextSync");
      const pusher = vi.fn(async () => []);
      const releaseWriter = controller.registerConsumer({ pusher, syncInterval: 1000 });

      expect(scheduleSpy).toHaveBeenCalledTimes(1);
      expect(scheduleSpy).toHaveBeenCalledWith(1000);

      releaseWriter();
      releaseReader();
    });

    it("keeps the pusher when a later consumer passes empty options", () => {
      const pusher = vi.fn(async () => []);
      controller = new TestStoreController(key, store, { pusher, syncInterval: 1000 });
      const releaseWriter = controller.registerConsumer({ pusher, syncInterval: 1000 });
      const scheduleSpy = vi.spyOn(controller, "scheduleNextSync");
      const releaseReader = controller.registerConsumer({});

      expect(controller.latestOptions.pusher).toBe(pusher);
      expect(scheduleSpy).not.toHaveBeenCalled();

      releaseReader();
      releaseWriter();
    });

    it("starts the sync loop when updateOptions adds a pusher to an existing consumer", () => {
      controller = new TestStoreController(key, store, { syncInterval: 1000 });
      const release = controller.registerConsumer({});
      const scheduleSpy = vi.spyOn(controller, "scheduleNextSync");
      const pusher = vi.fn(async () => []);

      controller.updateOptions({ pusher, syncInterval: 1000 });

      expect(scheduleSpy).toHaveBeenCalledTimes(1);
      expect(scheduleSpy).toHaveBeenCalledWith(1000);

      release();
    });
  });

  describe("push acknowledgements", () => {
    const registerSync = async (options: BaseControllerOptions<AppState>): Promise<() => void> => {
      const resolved = { syncInterval: 1_000_000, ...options };
      controller = new TestStoreController(key, store, resolved);
      await controller.ensureHydrated();
      return controller.registerConsumer(resolved);
    };

    const seedTwoEntries = async (): Promise<[string, string]> => {
      await store.set((draft) => {
        draft.count = 1;
      });
      await store.set((draft) => {
        draft.text = "second";
      });
      const outbox = await store.getOutbox();
      return [outbox[0]!.id, outbox[1]!.id];
    };

    it("clears only acknowledged entries and keeps retry entries", async () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const [firstId, secondId] = await seedTwoEntries();
      const pusher = vi.fn(async (entries: readonly { id: string }[]): Promise<OutboxAck[]> => [
        { id: entries[0]!.id, status: "applied" },
        { id: entries[1]!.id, status: "retry" },
      ]);
      const release = await registerSync({ pusher });
      const baseBefore = controller.lastSyncedBase;

      await controller.runSyncLoop();

      const remaining = await store.getOutbox();
      expect(remaining.map((entry) => entry.id)).toEqual([secondId]);
      expect(firstId).not.toEqual(secondId);
      // A partially acknowledged push must not advance the server base.
      expect(controller.lastSyncedBase).toBe(baseBefore);
      warnSpy.mockRestore();
      release();
    });

    it("treats pushed entries missing from the acknowledgement list as retry", async () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const [firstId, secondId] = await seedTwoEntries();
      const pusher = vi.fn(async (): Promise<OutboxAck[]> => [
        { id: firstId, status: "applied" },
      ]);
      const release = await registerSync({ pusher });

      await controller.runSyncLoop();

      const remaining = await store.getOutbox();
      expect(remaining.map((entry) => entry.id)).toEqual([secondId]);
      warnSpy.mockRestore();
      release();
    });

    it("removes rejected entries and reports them through onPushResult", async () => {
      await store.set((draft) => {
        draft.count = 1;
      });
      const firstId = (await store.getOutbox())[0]!.id;
      const error = { code: "validation_failed", message: "Invalid activity" };
      const onPushResult = vi.fn();
      const pusher = vi.fn(async (): Promise<OutboxAck[]> => [
        { id: firstId, status: "rejected", error },
      ]);
      const release = await registerSync({ pusher, onPushResult });

      await controller.runSyncLoop();

      expect(await store.getOutbox()).toHaveLength(0);
      expect(onPushResult).toHaveBeenCalledWith([
        expect.objectContaining({ id: firstId, status: "rejected", error }),
      ]);
      release();
    });

    it("maps a single acknowledgement to every compacted entry", async () => {
      const [firstId, secondId] = await seedTwoEntries();
      const onPushResult = vi.fn();
      const pusher = vi.fn(async (entries: readonly { id: string }[]): Promise<OutboxAck[]> => [
        { id: entries[0]!.id, status: "applied" },
      ]);
      const release = await registerSync({ pusher, compaction: "merge", onPushResult });

      await controller.runSyncLoop();

      expect(pusher).toHaveBeenCalledTimes(1);
      expect((pusher.mock.calls[0]![0] as readonly unknown[]).length).toBe(1);
      expect(await store.getOutbox()).toHaveLength(0);
      expect(onPushResult.mock.calls[0]![0].map((ack: OutboxAck) => ack.id)).toEqual([
        firstId,
        secondId,
      ]);
      release();
    });

    it("advances lastSyncedBase once the outbox has drained", async () => {
      const pusher = vi.fn(async (entries: readonly { id: string }[]): Promise<OutboxAck[]> =>
        entries.map((entry) => ({ id: entry.id, status: "applied" as const })),
      );
      const release = await registerSync({ pusher });

      await store.set((draft) => {
        draft.count = 7;
      });
      await controller.runSyncLoop();

      expect(await store.getOutbox()).toHaveLength(0);
      expect(controller.lastSyncedBase).toEqual(store.getSnapshot());
      release();
    });

    it("tracks pendingCount across updates and acknowledgements", async () => {
      const pusher = vi.fn(async (entries: readonly { id: string }[]): Promise<OutboxAck[]> =>
        entries.map((entry) => ({ id: entry.id, status: "applied" as const })),
      );
      const release = await registerSync({ pusher });
      expect(controller.pendingCount).toBe(0);

      await store.set((draft) => {
        draft.count = 3;
      });
      await vi.waitFor(() => {
        expect(controller.pendingCount).toBe(1);
      });

      await controller.runSyncLoop();
      await vi.waitFor(() => {
        expect(controller.pendingCount).toBe(0);
      });
      release();
    });

    it("treats a void pusher response as applied for backwards compatibility", async () => {
      await seedTwoEntries();
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const pusher = vi.fn(async (): Promise<void> => {});
      const release = await registerSync({ pusher });

      await controller.runSyncLoop();

      expect(await store.getOutbox()).toHaveLength(0);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("no acknowledgements"));
      warnSpy.mockRestore();
      release();
    });

    it("clears every original entry after a compacted push with a void pusher", async () => {
      const [firstId, secondId] = await seedTwoEntries();
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const onPushResult = vi.fn();
      const pusher = vi.fn(async (): Promise<void> => {});
      const release = await registerSync({ pusher, compaction: "merge", onPushResult });

      await controller.runSyncLoop();

      expect(pusher).toHaveBeenCalledTimes(1);
      expect(await store.getOutbox()).toHaveLength(0);
      expect(onPushResult).toHaveBeenCalledTimes(1);
      const acknowledgedIds = (onPushResult.mock.calls[0]![0] as OutboxAck[]).map((ack) => ack.id);
      expect(acknowledgedIds).toEqual([firstId, secondId]);
      warnSpy.mockRestore();
      release();
    });

    it.each(["rejected", "conflict"] as const)(
      "clears a %s entry without advancing lastSyncedBase to the local snapshot",
      async (status) => {
        const pusher = vi.fn(async (entries: readonly { id: string }[]): Promise<OutboxAck[]> => [
          { id: entries[0]!.id, status },
        ]);
        const release = await registerSync({ pusher });
        const baseBefore = controller.lastSyncedBase;

        await store.set((draft) => {
          draft.count = 9;
        });
        const localSnapshot = store.getSnapshot();

        await controller.runSyncLoop();

        expect(await store.getOutbox()).toHaveLength(0);
        expect(controller.lastSyncedBase).toEqual(baseBefore);
        expect(controller.lastSyncedBase).not.toEqual(localSnapshot);
        release();
      },
    );

    it("halts the sync queue on a non-retryable error without logging a retry", async () => {
      await store.set((draft) => {
        draft.count = 5;
      });
      const logger = { warn: vi.fn(), error: vi.fn() };
      const syncError = new SyncraftError("Forbidden", { source: "sync", retryable: false });
      const pusher = vi.fn(async (): Promise<void> => {
        throw syncError;
      });
      const release = await registerSync({ pusher, logger });
      const scheduleSpy = vi.spyOn(controller, "scheduleNextSync");

      await controller.runSyncLoop();

      const retryWarnings = logger.warn.mock.calls.filter(
        ([message]) => typeof message === "string" && message.includes("retrying in"),
      );
      expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("non-retryable"));
      expect(retryWarnings).toHaveLength(0);
      expect(scheduleSpy).not.toHaveBeenCalled();
      expect(controller.error).toBe(syncError);
      release();
    });
  });

  describe("purge lifecycle", () => {
    it("can hydrate the store and controller again after purge()", async () => {
      controller = new TestStoreController(key, store, {});
      await controller.ensureHydrated();

      await store.set((draft) => {
        draft.text = "Offline edit";
      });
      controller.hydrationError = new Error("stale hydration error");

      await controller.purge();

      expect(controller.hydrationError).toBeNull();
      expect(controller.lastSyncedBase).toBeUndefined();
      expect(controller.pendingCount).toBe(0);

      const rehydrated = await controller.ensureHydrated();
      expect(rehydrated).toEqual({ text: "Initial", count: 0 });
      expect(store.getSnapshot()).toEqual({ text: "Initial", count: 0 });
      expect(controller.error).toBeNull();
    });

    it("resets lifecycle state and cancels the sync timer on local purge()", async () => {
      const pusher = vi.fn(async () => []);
      controller = new TestStoreController(key, store, {
        pusher,
        syncInterval: 150,
      });
      await controller.ensureHydrated();
      const release = controller.registerConsumer({ pusher, syncInterval: 150 });
      controller.error = new Error("stale error");
      controller.pendingCount = 3;
      controller.hydrationError = new Error("stale hydration error");
      controller.lastSyncedBase = { text: "stale base", count: 1 };
      const notifyBefore = controller.notifyCount;

      try {
        await controller.purge();

        expect(controller.error).toBeNull();
        expect(controller.pendingCount).toBe(0);
        expect(controller.hydrationError).toBeNull();
        expect(controller.lastSyncedBase).toBeUndefined();
        expect(controller.notifyCount).toBeGreaterThan(notifyBefore);

        await new Promise((resolve) => setTimeout(resolve, 200));
        expect(pusher).not.toHaveBeenCalled();
        expect(controller.error).toBeNull();
      } finally {
        release();
      }
    });

    it("is notified on remote purge, cancels the timer, and does not rehydrate automatically", async () => {
      const sharedKey = `test-controller-remote-purge-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const config = {
        storageKey: sharedKey,
        initialState: { text: "Initial", count: 0 },
      };
      const storeA = createSyncStore<AppState>(config);
      const storeB = createSyncStore<AppState>(config);
      await storeA.hydrate();
      await storeB.hydrate();

      const pusher = vi.fn(async () => []);
      controller = new TestStoreController(sharedKey, storeB, {
        pusher,
        syncInterval: 150,
      });
      await controller.ensureHydrated();
      const release = controller.registerConsumer({ pusher, syncInterval: 150 });
      controller.error = new Error("stale error");
      controller.pendingCount = 4;
      controller.hydrationError = new Error("stale hydration error");
      controller.lastSyncedBase = { text: "stale base", count: 1 };
      const ensureSpy = vi.spyOn(controller, "ensureHydrated");
      const notifyBefore = controller.notifyCount;

      try {
        await storeA.purge();
        await vi.waitFor(() => {
          expect(controller.error).toBeNull();
          expect(controller.pendingCount).toBe(0);
          expect(controller.hydrationError).toBeNull();
          expect(controller.lastSyncedBase).toBeUndefined();
        });

        expect(controller.notifyCount).toBeGreaterThan(notifyBefore);
        expect(ensureSpy).not.toHaveBeenCalled();
        expect(storeB.getSnapshot()).toBeUndefined();

        await new Promise((resolve) => setTimeout(resolve, 200));
        expect(pusher).not.toHaveBeenCalled();
        expect(controller.error).toBeNull();
      } finally {
        release();
        storeA.destroy();
        storeB.destroy();
      }
    });

    it("rehydrates before update() after a remote purge", async () => {
      const sharedKey = `test-controller-remote-update-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const config = {
        storageKey: sharedKey,
        initialState: { text: "Initial", count: 0 },
      };
      const storeA = createSyncStore<AppState>(config);
      const storeB = createSyncStore<AppState>(config);
      await storeA.hydrate();
      await storeB.hydrate();

      controller = new TestStoreController(sharedKey, storeB, {});
      await controller.ensureHydrated();

      try {
        await storeA.purge();
        await vi.waitFor(() => {
          expect(storeB.getSnapshot()).toBeUndefined();
        });

        controller.update((draft) => {
          draft.text = "After purge";
          draft.count = 9;
        });

        await vi.waitFor(() => {
          expect(storeB.getSnapshot()).toEqual({ text: "After purge", count: 9 });
        });
        expect(controller.error).toBeNull();
      } finally {
        storeA.destroy();
        storeB.destroy();
      }
    });

    it("rehydrates before refetch() after a remote purge", async () => {
      const sharedKey = `test-controller-remote-refetch-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const config = {
        storageKey: sharedKey,
        initialState: { text: "Initial", count: 0 },
      };
      const storeA = createSyncStore<AppState>(config);
      const storeB = createSyncStore<AppState>(config);
      await storeA.hydrate();
      await storeB.hydrate();

      const fetcher = vi.fn(async () => ({ text: "Fetched", count: 7 }));
      controller = new TestStoreController(sharedKey, storeB, { fetcher });
      await controller.ensureHydrated();

      try {
        await storeA.purge();
        await vi.waitFor(() => {
          expect(storeB.getSnapshot()).toBeUndefined();
        });

        await controller.refetch();

        expect(fetcher).toHaveBeenCalledTimes(1);
        expect(storeB.getSnapshot()).toEqual({ text: "Fetched", count: 7 });
        expect(controller.lastSyncedBase).toEqual({ text: "Fetched", count: 7 });
      } finally {
        storeA.destroy();
        storeB.destroy();
      }
    });

    it("rehydrates before applyRemoteState() after a remote purge", async () => {
      const sharedKey = `test-controller-remote-apply-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const config = {
        storageKey: sharedKey,
        initialState: { text: "Initial", count: 0 },
      };
      const storeA = createSyncStore<AppState>(config);
      const storeB = createSyncStore<AppState>(config);
      await storeA.hydrate();
      await storeB.hydrate();

      controller = new TestStoreController(sharedKey, storeB, {});
      await controller.ensureHydrated();

      try {
        await storeA.purge();
        await vi.waitFor(() => {
          expect(storeB.getSnapshot()).toBeUndefined();
        });

        await controller.applyRemoteState({ text: "Remote", count: 3 });

        expect(storeB.getSnapshot()).toEqual({ text: "Remote", count: 3 });
        expect(controller.lastSyncedBase).toEqual({ text: "Remote", count: 3 });
      } finally {
        storeA.destroy();
        storeB.destroy();
      }
    });

    it("resumes background sync after purge() followed by update() without remounting", async () => {
      const localKey = `test-controller-resume-sync-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const localStore = createSyncStore<AppState>({
        storageKey: localKey,
        initialState: { text: "Initial", count: 0 },
      });
      const pusher = vi.fn(async (entries: readonly { id: string }[]) =>
        entries.map((entry) => ({ id: entry.id, status: "applied" as const })),
      );
      controller = new TestStoreController(localKey, localStore, {
        pusher,
        syncInterval: 20,
      });
      await controller.ensureHydrated();
      const release = controller.registerConsumer({ pusher, syncInterval: 20 });

      try {
        await controller.purge();
        expect(localStore.getSnapshot()).toBeUndefined();

        controller.update((draft) => {
          draft.count = 1;
        });

        await vi.waitFor(() => {
          expect(localStore.getSnapshot()?.count).toBe(1);
        });
        await vi.waitFor(
          () => {
            expect(pusher).toHaveBeenCalled();
          },
          { timeout: 2000 },
        );
        await vi.waitFor(() => {
          expect(controller.pendingCount).toBe(0);
        });
      } finally {
        release();
        localStore.destroy();
      }
    });

    it("does not run the sync loop before the controller has hydrated", async () => {
      const localKey = `test-controller-unhydrated-sync-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const unhydratedStore = createSyncStore<AppState>({
        storageKey: localKey,
        initialState: { text: "Initial", count: 0 },
      });
      const pusher = vi.fn(async () => []);
      controller = new TestStoreController(localKey, unhydratedStore, {
        pusher,
        syncInterval: 1_000_000,
      });
      const release = controller.registerConsumer({
        pusher,
        syncInterval: 1_000_000,
      });

      try {
        await controller.runSyncLoop();

        expect(pusher).not.toHaveBeenCalled();
        expect(controller.error).toBeNull();
      } finally {
        release();
        unhydratedStore.destroy();
      }
    });
  });
});

describe("BaseStoreController construction", () => {
  it("does not warn about getSnapshot() before hydrate()", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const key = `test-controller-unhydrated-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const unhydratedStore = createSyncStore<{ count: number }>({
      storageKey: key,
      initialState: { count: 0 },
    });
    const unhydratedController = new TestStoreController(key, unhydratedStore, {});

    expect(warnSpy).not.toHaveBeenCalledWith(expect.stringContaining("before hydrate()"));

    unhydratedController.destroy();
    unhydratedStore.destroy();
    warnSpy.mockRestore();
  });
});
