# <p align="center">@syncraft-labs/react</p>

**<p align="center">The official React bindings for Syncraft Labs - local-first state synchronization.</p>**

<p align="center">
  <a href="https://www.npmjs.com/package/@syncraft-labs/react"><img src="https://img.shields.io/npm/v/@syncraft-labs/react?style=flat-square&color=61dafb" alt="npm version"></a>
  <a href="https://www.npmjs.com/package/@syncraft-labs/react"><img src="https://img.shields.io/npm/dt/@syncraft-labs/react?style=flat-square" alt="total downloads"></a>
  <a href="https://bundlephobia.com/package/@syncraft-labs/react"><img src="https://img.shields.io/bundlephobia/minzip/@syncraft-labs/react?style=flat-square" alt="size"></a>
  <a href="https://github.com/denislistiadi/syncraft-labs/blob/main/LICENSE"><img src="https://img.shields.io/badge/License-MIT-yellow.svg?style=flat-square" alt="License: MIT"></a>
  <a href="https://www.typescriptlang.org/"><img src="https://img.shields.io/badge/TypeScript-strict-blue.svg?style=flat-square" alt="TypeScript"></a>
</p>

---

## Purpose

`@syncraft-labs/react` provides the `useSync` and `useSyncSuspense` hooks for React. It gives your React components instant optimistic writes, durable IndexedDB persistence, automatic background outbox sync, and cross-tab synchronization.

Built natively on `useSyncExternalStore`, it guarantees tear-free concurrent rendering in React 18+ while enforcing context-based store isolation via `<SyncraftProvider>` to eliminate data leaks in Server-Side Rendering (SSR) environments like Next.js and Remix.

## Installation

```bash
# npm
npm install @syncraft-labs/core @syncraft-labs/react

# yarn
yarn add @syncraft-labs/core @syncraft-labs/react

# pnpm
pnpm add @syncraft-labs/core @syncraft-labs/react
```
*Peer dependencies: React ≥ 18.0.0*

## Documentation

The Syncraft Labs documentation is available at **[syncraft-labs.web.id](https://syncraft-labs.web.id)**.

- [Getting Started with React](https://syncraft-labs.web.id/packages/react)
- [SSR with Next.js & Remix](https://syncraft-labs.web.id/guides/ssr-nextjs-nuxt)
- [Production Guides](https://syncraft-labs.web.id/guides/production-checklist)

## Basic Usage

Wrap your application tree in `<SyncraftProvider>` (crucial for SSR safety and request isolation), then consume state anywhere with `useSync`.

```tsx
import { SyncraftProvider, useSync } from "@syncraft-labs/react";

interface TodoState {
  todos: Array<{ id: string; text: string; done: boolean }>;
}

function TodoApp() {
  const { data, update, isHydrating, isOffline, error } = useSync<TodoState>(
    "todos",
    { initialState: { todos: [] } }
  );

  // 1. Wait for IndexedDB hydration
  if (isHydrating) return <p>Loading from cache...</p>;

  // 2. Handle network and errors gracefully
  if (isOffline) console.log("Working offline!");
  if (error) console.error("Mutation failed", error);

  return (
    <div>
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
          <li key={t.id}>{t.text}</li>
        ))}
      </ul>
    </div>
  );
}

export function App() {
  return (
    <SyncraftProvider>
      <TodoApp />
    </SyncraftProvider>
  );
}
```

## React Suspense (`useSyncSuspense`)

For seamless integration with React Suspense boundaries, use `useSyncSuspense`. It throws a promise during cold-start IndexedDB hydration so components can rely on direct `data` access. The returned object exposes `data` as non-optional and omits `isHydrating`:

```tsx
import { Suspense } from "react";
import { SyncraftProvider, useSyncSuspense } from "@syncraft-labs/react";

function TodoList() {
  const { data, update } = useSyncSuspense<TodoState>("todos", {
    initialState: { todos: [] },
  });

  return (
    <ul>
      {data.todos.map((t) => (
        <li key={t.id}>{t.text}</li>
      ))}
    </ul>
  );
}

export function App() {
  return (
    <SyncraftProvider>
      <Suspense fallback={<p>Loading from cache...</p>}>
        <TodoList />
      </Suspense>
    </SyncraftProvider>
  );
}
```

## Remote Sync (Background Pushing)

Inject your API calls into the `useSync` options. Syncraft automatically queues mutations offline and drains the outbox using exponential backoff when connectivity is available.

```tsx
const { data, update, refetch, isSyncing } = useSync<TodoState>("todos", {
  initialState: { todos: [] },

  // Fetch initial state (called once if DB is empty)
  fetcher: async () => {
    const response = await fetch("/api/todos");
    if (!response.ok) throw new Error(`Fetch failed: ${response.status}`);
    return response.json();
  },

  // Push pending mutations to your backend
  pusher: async (entries) => {
    const response = await fetch("/api/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(entries),
    });
    if (!response.ok) throw new Error(`Sync failed: ${response.status}`);
    const { results } = await response.json();
    return results; // OutboxAck[]
  },

  // Called with normalized acks after every push
  onPushResult: (results) => {
    const failed = results.filter((result) => result.status !== "applied");
    if (failed.length > 0) console.warn("Not synced:", failed);
  },

  // Polling interval in ms (default: 5000)
  syncInterval: 3000,
});
```

Use `pendingCount` to render queue status and `purge()` on logout:

```tsx
const { pendingCount, purge } = useSync<TodoState>("todos", options);
```

## Encryption at Rest

Secure sensitive user data persisted to IndexedDB by providing an `encryptionKey` to `useSync` or `useSyncSuspense`. Data is encrypted using AES-GCM (256-bit) via the native Web Crypto API.

```tsx
import { useSync } from "@syncraft-labs/react";

function SecureNotesApp({ sessionKey }: { sessionKey: CryptoKey | string }) {
  const { data, update, isHydrating } = useSync<NotesState>("user-notes", {
    initialState: { notes: [] },
    // Accepts a Web Crypto CryptoKey, Uint8Array, or user passphrase string
    encryptionKey: sessionKey,
  });

  if (isHydrating) return <p>Decrypting secure vault...</p>;

  // ...
}
```

> [!NOTE]
> Keys are zero-knowledge and never persisted by Syncraft Labs. Retain keys in your authentication session/memory state.

## Performance & Optimization

**Selector-based Reactivity**: Prevent over-rendering by passing a `selector` function. The hook will only trigger a re-render if the selected slice of data changes.
```tsx
const doneTodos = useSync("todos", {
  selector: (state) => state?.todos.filter((t) => t.done),
});
```

## Developer Tools

Syncraft Labs exposes a global object `window.__SYNCRAFT_DEVTOOLS__` in the browser. You can inspect all active local stores via `window.__SYNCRAFT_DEVTOOLS__.stores`.

## API Reference

| Export | Type | Description |
|--------|------|-------------|
| `<SyncraftProvider>` | Component | App root wrapper guaranteeing store isolation across SSR requests |
| `useSync<T>(key, options)` | Hook | Primary React integration hook returning reactive state and updater |
| `useSyncSuspense<T>(key, options)` | Hook | Suspense-compatible hook throwing promises during hydration |
| `destroyStore(registry, key)` | Function | Destroys a store and removes it from the specified registry |
| `UseSyncOptions<T>` | Interface | Configuration options (`initialState?`, `encryptionKey?`, `fetcher?`, `pusher?`, `compaction?`, `onPushResult?`, `syncInterval?`, `selector?`, `onSyncStart?`, `onSyncSuccess?`, `onSyncError?`, `onRollback?`, `conflictStrategy?`, `resolver?`, `onConflictResolved?`, `onQuotaExceeded?`, `logger?`, `maxOutboxSize?`, `overflowStrategy?`, `onOverflow?`, `storageMode?`, `idField?`, `retainSyncedEntries?`, `schemaVersion?`, `migrate?`) |
| `UseSyncReturn<T>` | Interface | Return values (`data`, `update`, `refetch`, `applyRemoteState`, `isHydrating`, `isSyncing`, `isOffline`, `pendingCount`, `error`, `purge`, `destroyStore`) |

## License

[MIT](https://github.com/denislistiadi/syncraft-labs/blob/main/LICENSE) © Denis Listiadi

