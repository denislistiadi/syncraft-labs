---
title: "@syncraft-labs/react"
description: React hooks for Syncraft Labs. Add local-first state synchronization, offline persistence, and optimistic updates to your React 18+ apps using useSync.
head:
  - tag: meta
    attrs:
      name: keywords
      content: syncraft react, react local-first, useSync hook, react offline state, react optimistic updates, SyncraftProvider, useSyncSuspense
---

`@syncraft-labs/react` provides the `useSync` and `useSyncSuspense` hooks — giving your React components instant writes, IndexedDB persistence, background sync, and offline support.

Built on `useSyncExternalStore` for tear-free concurrent rendering.

## Install

```bash
npm install @syncraft-labs/core @syncraft-labs/react
```

**Peer dependencies:** React ≥ 18.0.0

## Quick Start

Wrap your app with `<SyncraftProvider>` (required for store registry isolation across requests in SSR):

```tsx
import { SyncraftProvider, useSync } from "@syncraft-labs/react";

interface TodoState {
  todos: Array<{ id: string; text: string; done: boolean }>;
}

function TodoApp() {
  const { data, update, isHydrating, isOffline, error } = useSync<TodoState>(
    "todos",
    {
      initialState: { todos: [] },
    },
  );

  if (isHydrating) return <p>Loading from cache…</p>;

  return (
    <div>
      {isOffline && <p>You're offline — changes saved locally</p>}
      {error && <p>Error: {error.message}</p>}

      <button
        onClick={() =>
          update((draft) => {
            draft.todos.push({
              id: crypto.randomUUID(),
              text: "New todo",
              done: false,
            });
          })
        }
      >
        Add Todo
      </button>

      <ul>
        {data?.todos.map((t) => (
          <li key={t.id}>
            <label>
              <input
                type="checkbox"
                checked={t.done}
                onChange={() =>
                  update((draft) => {
                    const todo = draft.todos.find((x) => x.id === t.id);
                    if (todo) todo.done = !todo.done;
                  })
                }
              />
              {t.text}
            </label>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function App() {
  return (
    <SyncraftProvider>
      <TodoApp />
    </SyncraftProvider>
  );
}
```

---

## API Reference

### `SyncraftProvider`

Context provider that initializes and scopes the Store Registry for your React component tree. **Required** to prevent cross-request state leakage during SSR.

```tsx
<SyncraftProvider>
  <App />
</SyncraftProvider>
```

### `useSync<T>(key, options): UseSyncReturn<T>`

Standard React hook for subscribing to a SyncStore.

| Parameter | Type | Description |
|-----------|------|-------------|
| `key` | `string` | Unique IndexedDB storage key |
| `options` | `UseSyncOptions<T>` | Configuration object |

#### `UseSyncOptions<T>`

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `initialState` | `T` | `undefined` | Default state when IndexedDB is empty |
| `fetcher` | `() => Promise<T>` | `undefined` | Fetch initial data from remote source |
| `pusher` | `PushHandler<T>` | `undefined` | Push pending mutations. Return one `OutboxAck` per entry so uncommitted entries stay queued |
| `compaction` | `"none" \| "merge"` | `"none"` | Outbox compaction before pushing. `"merge"` is only safe when the server applies the merged entry atomically |
| `onPushResult` | `(results: readonly OutboxAck[]) => void` | `undefined` | Called with normalized acknowledgements after every push |
| `syncInterval` | `number` | `5000` | Background sync interval (ms) |
| `selector` | `(state: T \| undefined) => R` | `undefined` | Extract specific slice to prevent over-rendering |
| `onSyncStart` | `() => void` | `undefined` | Fired when background sync starts |
| `onSyncSuccess` | `() => void` | `undefined` | Fired when background sync succeeds |
| `onSyncError` | `(error: Error) => void` | `undefined` | Fired when background sync fails |
| `onRollback` | `(error: Error, previousState: T \| undefined) => void` | `undefined` | Fired when local persistence fails and optimistic state reverts |
| `conflictStrategy` | `"lastWriteWins" \| "custom"` | `"lastWriteWins"` | Strategy when reconciling incoming remote state |
| `resolver` | `ConflictResolver<T>` | `undefined` | Custom three-way merge function (required when `conflictStrategy` is `"custom"`) |
| `onConflictResolved` | `(info: ConflictResolvedInfo) => void` | `undefined` | Fired when incoming remote state is reconciled |
| `onQuotaExceeded` | `(info: QuotaExceededInfo) => void \| Promise<void>` | `undefined` | Callback invoked on storage quota exhaustion |
| `logger` | `SyncraftLogger` | `console` | Injectable logger replacing hardcoded console calls |
| `maxOutboxSize` | `number` | `1000` | Maximum outbox entries before overflow strategy triggers |
| `overflowStrategy` | `"reject" \| "dropOldest" \| "forceFlush"` | `"reject"` | Behavior when `maxOutboxSize` is reached |
| `onOverflow` | `(info: OutboxOverflowInfo) => void \| Promise<void>` | `undefined` | Callback invoked on outbox overflow events |
| `storageMode` | `"document" \| "collection"` | `"document"` | Storage strategy (`"document"` or `"collection"`) |
| `idField` | `string` | `undefined` | Property name of entity ID (required for collection mode) |
| `encryptionKey` | `EncryptionKeyInput` | `undefined` | Encrypt state at rest with AES-GCM |
| `retainSyncedEntries` | `boolean` | `false` | Archive acknowledged outbox entries instead of deleting them |
| `schemaVersion` | `number` | `1` | Version of the persisted state shape |
| `migrate` | `(persisted: unknown, fromVersion: number) => T` | `undefined` | Migrate persisted state when `schemaVersion` changes |

#### `UseSyncReturn<T>`

| Property | Type | Description |
|----------|------|-------------|
| `data` | `T \| undefined` | Current state (`undefined` during hydration) |
| `update` | `(updater: DraftUpdater<T>) => void` | Mutate state with draft (fire-and-forget) |
| `refetch` | `() => Promise<void>` | Pull fresh data via `fetcher` |
| `applyRemoteState` | `(remote: T) => Promise<void>` | Apply server-authoritative state without queueing an outbox entry |
| `isHydrating` | `boolean` | `true` while loading from IndexedDB |
| `isSyncing` | `boolean` | `true` while pusher/refetch is running |
| `isOffline` | `boolean` | `true` when `navigator.onLine` is `false` |
| `pendingCount` | `number` | Number of mutations waiting in the outbox |
| `error` | `Error \| null` | Last error from set/pusher/refetch |
| `purge` | `() => Promise<void>` | Delete local data and reset the merge base. Use on logout or account switch |
| `destroyStore` | `() => void` | Destroy the store for this key |

### `useSyncSuspense<T, R = T>(key, options): Omit<UseSyncReturn<T, R>, "data" | "isHydrating"> & { data: R }`

React Suspense-compatible version of `useSync`. Suspends component rendering while the store hydrates from IndexedDB or initial `fetcher` is executing.

Unlike `useSync`, the returned object exposes `data` as non-optional and omits `isHydrating` because the component suspends until hydration completes.

```tsx
<React.Suspense fallback={<Skeleton />}>
  <TodoAppWithSuspense />
</React.Suspense>
```

### `destroyStore(registry, key): void`

Destroy a store and remove it from the specified registry. Closes IndexedDB connection and clears listeners.
