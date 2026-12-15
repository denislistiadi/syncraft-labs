<div align="center">

# Syncraft Labs

**Local-First State Synchronization Engine for React & Vue**

[![npm version](https://img.shields.io/npm/v/@syncraft-labs/core?color=brightgreen&label=core)](https://www.npmjs.com/package/@syncraft-labs/core)
[![npm version](https://img.shields.io/npm/v/@syncraft-labs/react?color=61dafb&label=react)](https://www.npmjs.com/package/@syncraft-labs/react)
[![npm version](https://img.shields.io/npm/v/@syncraft-labs/vue?color=42b883&label=vue)](https://www.npmjs.com/package/@syncraft-labs/vue)
[![npm downloads](https://img.shields.io/npm/dt/@syncraft-labs/core?color=blue&label=downloads)](https://www.npmjs.com/package/@syncraft-labs/core)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-blue.svg)](https://www.typescriptlang.org/)

*Write instantly. Persist automatically. Sync eventually.*

</div>

---

## What is Syncraft Labs?

Syncraft Labs is a **local-first state management engine** that gives your app instant writes, offline persistence, and background synchronization — all with a simple hook/composable API.

Your users get **zero-latency updates** that survive page refreshes, network outages, and app restarts. When connectivity returns, pending changes sync automatically in the background.

## Features

| Feature | Description |
|---------|-------------|
| **Instant writes** | Optimistic updates via Proxy drafts — UI never waits for persistence |
| **IndexedDB persistence** | State survives page refresh, tab close, and browser restart |
| **Outbox sync** | Mutations queued as patches, drained by a background `pusher` |
| **Per-entry acknowledgements** | `pusher` returns `applied`, `conflict`, `rejected`, or `retry` per mutation — partial failures stay queued |
| **Reactive queue status** | `pendingCount` and `subscribeOutbox` expose what is still waiting to sync |
| **Data lifecycle** | `purge()` for logout, `schemaVersion` + `migrate` for persisted shape upgrades |
| **Auto-hydration** | Seamless cold-start from IndexedDB with loading states |
| **Offline-ready** | Works offline, syncs automatically when back online |
| **Auto-rollback** | Reverts optimistic updates if IndexedDB write fails |
| **Cross-Tab Sync** | State automatically synchronizes across browser tabs via BroadcastChannel |
| **React Suspense** | Dedicated `useSyncSuspense` hook for seamless integration with React Suspense |
| **SSR-Ready (Next.js/Nuxt)** | Provider pattern guarantees isolated state across requests (no data leaks) |
| **Dev-mode immutability** | Automatic deep freezing in development to prevent accidental direct state mutations |
| **Proxy drafts** | Mutate state like plain JS — the proxy draft engine has no extra dependencies |
| **Map & Set support** | Dedicated proxy handlers for `Map` and `Set` with granular patch generation |
| **Tiny footprint** | Tree-shakeable engine with minimal dependency (idb); the proxy draft engine itself adds no extra dependencies |
| **Type-safe** | Full TypeScript with strict mode, generics, and JSDoc (`T extends Record<string, unknown> \| any[]`) |
| **React 18+** | `useSyncExternalStore` for tear-free concurrent rendering |
| **Vue 3.3+** | `shallowRef` composable — no deep reactivity overhead |

## Reference app

The Kanban demo in [`apps/demo-web`](apps/demo-web/README.md) dogfoods the
published packages in a full-stack app: React at `/`, Vue at `/vue.html`, a
Hono + libSQL API, a durable outbox, SSE fan-out, and a Test Lab for offline and
failure scenarios. The root `render.yaml` deploys the static site, API, and
Turso database layout.

```bash
npm run demo:dev        # API :8787 + Vite :5173
npm run demo:e2e        # Playwright smoke suite
```

- [Demo web notes](apps/demo-web/README.md)
- [Deployment runbook](docs/demo-runbook.md)
- [Field-testing plan](docs/field-testing-plan.md)
- [Field-testing report](docs/field-testing-report.md)
- [DX findings](docs/demo-dx-findings.md)

## Quick Start

### React

```bash
npm install @syncraft-labs/core @syncraft-labs/react
```

```tsx
import { SyncraftProvider, useSync } from "@syncraft-labs/react";

interface TodoState {
  todos: Array<{ id: string; text: string; done: boolean }>;
}

function TodoApp() {
  const { data, update, isHydrating, isOffline } = useSync<TodoState>("todos", {
    initialState: { todos: [] },
    fetcher: async () => {
      const response = await fetch("/api/todos");
      if (!response.ok) throw new Error(`Fetch failed: ${response.status}`);
      return response.json();
    },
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
  });

  if (isHydrating) return <p>Loading…</p>;

  const addTodo = () => {
    update((draft) => {
      draft.todos.push({
        id: crypto.randomUUID(),
        text: "New todo",
        done: false,
      });
    });
  };

  return (
    <div>
      {isOffline && <span>Offline — changes will sync later</span>}
      <button onClick={addTodo}>Add Todo</button>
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
    // Wrap your app to isolate state for SSR safety
    <SyncraftProvider>
      <TodoApp />
    </SyncraftProvider>
  );
}
```

#### React Suspense

If you are using React Suspense, you can use `useSyncSuspense`. It throws a promise during hydration, exposes `data` as non-optional, and omits `isHydrating` from the returned object:

```tsx
import { Suspense } from "react";
import { SyncraftProvider, useSyncSuspense } from "@syncraft-labs/react";

function TodoList() {
  const { data, update } = useSyncSuspense<TodoState>("todos", {
    initialState: { todos: [] }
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
      <Suspense fallback={<p>Loading…</p>}>
        <TodoList />
      </Suspense>
    </SyncraftProvider>
  );
}
```

### Vue

```bash
npm install @syncraft-labs/core @syncraft-labs/vue
```

```ts
// main.ts - Install the plugin for SSR safety
import { createApp } from 'vue'
import { createSyncraft } from '@syncraft-labs/vue'
import App from './App.vue'

const app = createApp(App)
app.use(createSyncraft())
app.mount('#app')
```

```vue
<!-- App.vue -->
<script setup lang="ts">
import { useSync } from "@syncraft-labs/vue";

interface TodoState {
  todos: Array<{ id: string; text: string; done: boolean }>;
}

const { data, update, isHydrating, isOffline } = useSync<TodoState>("todos", {
  initialState: { todos: [] },
  fetcher: async () => {
    const response = await fetch("/api/todos");
    if (!response.ok) throw new Error(`Fetch failed: ${response.status}`);
    return response.json();
  },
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
});

function addTodo() {
  update((draft) => {
    draft.todos.push({
      id: crypto.randomUUID(),
      text: "New todo",
      done: false,
    });
  });
}
</script>

<template>
  <p v-if="isHydrating">Loading…</p>
  <div v-else>
    <span v-if="isOffline">Offline — changes will sync later</span>
    <button @click="addTodo">Add Todo</button>
    <ul>
      <li v-for="t in data?.todos" :key="t.id">{{ t.text }}</li>
    </ul>
  </div>
</template>
```

### Core Only (Framework-agnostic)

```bash
npm install @syncraft-labs/core
```

```ts
import { createSyncStore } from "@syncraft-labs/core";

interface AppState {
  count: number;
}

const store = createSyncStore<AppState>({
  storageKey: "my-counter",
  initialState: { count: 0 },
});

// Hydrate from IndexedDB
await store.hydrate();

// Read state (synchronous after hydration)
console.log(store.getSnapshot()); // { count: 0 }

// Mutate with proxy drafts
await store.set((draft) => {
  draft.count += 1;
});

// Subscribe to changes
store.subscribe((state) => {
  console.log("State changed:", state);
});

// Read outbox (pending mutations for sync)
const pending = await store.getOutbox();

// Clean up
store.destroy();
```

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│  Component Layer (React / Vue bindings)                     │
│                                                             │
│  SyncraftProvider / createSyncraft + useSync                │
│       │                                                     │
│       ├──▶ useSyncExternalStore / shallowRef                │
│       └──▶ Network tracking (online/offline)                │
└─────────────────┬───────────────────────────────────────────┘
                  │
┌─────────────────▼───────────────────────────────────────────┐
│  Core Layer (@syncraft-labs/core)                           │
│                                                             │
│  createSyncStore<T>({ storageKey, initialState })           │
│  BaseStoreController                                        │
│       │                                                     │
│       ├──▶ Auto-hydration + initial fetch                   │
│       ├──▶ Background sync loop (pusher + retries)          │
│       ├──▶ Conflict resolution + applyRemoteState           │
│       ├──▶ In-memory cache + subscriber notifications       │
│       ├──▶ Proxy produceWithPatches (immutable mutations)   │
│       └──▶ Optimistic update + rollback on failure          │
└─────────────────┬───────────────────────────────────────────┘
                  │
┌─────────────────▼───────────────────────────────────────────┐
│  Storage Layer (IndexedDB via idb)                          │
│                                                             │
│  Database: "syncraft-labs_{key}"                            │
│  Object stores:                                             │
│    • state           — document snapshot                    │
│    • state_entities  — collection-mode entity rows          │
│    • outbox          — pending OutboxEntry queue            │
│    • outbox_archive  — retained synced entries              │
│    • meta            — schema version metadata              │
└─────────────────────────────────────────────────────────────┘
```

## API Reference

### `@syncraft-labs/core`

| Export | Type | Description |
|--------|------|-------------|
| `createSyncStore<T>(config)` | Function | Create a new SyncStore instance |
| `deepFreeze<T>(obj)` | Function | Recursively freeze an object tree with `Object.freeze()` |
| `assertNoCycles(obj, context?)` | Function | Detect circular references in an object tree with detailed property path |
| `validateStateShape(obj, context?)` | Function | Validate state shape; warns on Date, throws on unsupported types (dev mode only) |
| `isUnsupportedType(val)` | Function | Check if a value is unsupported for state persistence and proxy drafting |
| `applyPatches<T>(base, patches)` | Function | Pure function applying patches generated by the proxy draft engine to a state |
| `compactOutbox(entries)` | Function | Compact outbox entries with rollback-safe inverses and deterministic IDs |
| `purgeSyncDB(storageKey)` | Function | Delete the IndexedDB database for a storage key |
| `SyncStoreConfig<T>` | Type | Config: `storageKey`, `initialState?`, `onRollback?`, `conflictStrategy?` (`"lastWriteWins"` \| `"custom"`), `resolver?`, `onConflictResolved?`, `onQuotaExceeded?`, `logger?`, `maxOutboxSize?`, `overflowStrategy?` (`"reject"` \| `"dropOldest"` \| `"forceFlush"`), `onOverflow?`, `storageMode?` (`"document"` \| `"collection"`), `idField?`, `encryptionKey?`, `retainSyncedEntries?`, `schemaVersion?`, `migrate?` |
| `OutboxOverflowStrategy` | Type | Strategy enum: `"reject"` \| `"dropOldest"` \| `"forceFlush"` |
| `OutboxOverflowInfo` | Type | Event details: `storageKey`, `outboxSize`, `maxOutboxSize`, `strategy` |
| `SyncStore<T>` | Type | Store interface: `get`, `set`, `setServerState`, `getSnapshot`, `subscribe`, `hydrate`, `getOutbox`, `getPendingCount`, `subscribeOutbox`, `subscribePurge?`, `compactOutbox`, `clearOutbox`, `purge`, `destroy` |
| `OutboxEntry<T>` | Type | Pending mutation: `id`, `timestamp`, `patches`, `inversePatches` |
| `OutboxAck` | Type | Push acknowledgement: `id`, `status` (`"applied"` \| `"conflict"` \| `"rejected"` \| `"retry"`), `error?` |
| `PushHandler<T>` | Type | `(entries) => Promise<void \| readonly OutboxAck[]>` |
| `DraftUpdater<T>` | Type | Proxy draft function: `(draft: T) => void \| T` |
| `SyncListener<T>` | Type | Subscriber callback: `(state: T) => void` |
| `Unsubscribe` | Type | Cleanup function: `() => void` |

### `@syncraft-labs/react`

| Export | Type | Description |
|--------|------|-------------|
| `<SyncraftProvider>` | Component | MUST wrap your app to provide isolated state (SSR safe) |
| `useSync<T>(key, options)` | Hook | Primary React integration |
| `useSyncSuspense<T>(key, options)` | Hook | React Suspense integration |
| `destroyStore(registry, key)` | Function | Destroy a store and remove it from the specified registry |
| `UseSyncOptions<T>` | Type | Options: `initialState?`, `fetcher?`, `pusher?`, `compaction?`, `onPushResult?`, `syncInterval?`, `selector?`, `onSyncStart?`, `onSyncSuccess?`, `onSyncError?`, `onRollback?`, `conflictStrategy?`, `resolver?`, `onConflictResolved?`, `onQuotaExceeded?`, `logger?`, `maxOutboxSize?`, `overflowStrategy?`, `onOverflow?`, `storageMode?`, `idField?`, `encryptionKey?`, `retainSyncedEntries?`, `schemaVersion?`, `migrate?` |
| `UseSyncReturn<T>` | Type | Return: `data`, `update`, `refetch`, `applyRemoteState`, `isHydrating`, `isSyncing`, `isOffline`, `pendingCount`, `error`, `purge`, `destroyStore` |

### `@syncraft-labs/vue`

| Export | Type | Description |
|--------|------|-------------|
| `createSyncraft()` | Plugin | MUST be installed via `app.use()` to provide isolated state (SSR safe) |
| `useSync<T>(key, options)` | Composable | Primary Vue 3 integration |
| `destroyStore(registry, key)` | Function | Destroy a store and remove it from the specified registry |
| `UseSyncOptions<T>` | Type | Options: `initialState?`, `fetcher?`, `pusher?`, `compaction?`, `onPushResult?`, `syncInterval?`, `selector?`, `onSyncStart?`, `onSyncSuccess?`, `onSyncError?`, `onRollback?`, `conflictStrategy?`, `resolver?`, `onConflictResolved?`, `onQuotaExceeded?`, `logger?`, `maxOutboxSize?`, `overflowStrategy?`, `onOverflow?`, `storageMode?`, `idField?`, `encryptionKey?`, `retainSyncedEntries?`, `schemaVersion?`, `migrate?` |
| `UseSyncReturn<T>` | Type | Return: `data` (ShallowRef), `update`, `refetch`, `applyRemoteState`, `isHydrating` (Ref), `isSyncing` (Ref), `isOffline` (Ref), `pendingCount` (Ref), `error` (ShallowRef), `purge`, `destroyStore` |

## Packages

| Package | Description | Size |
|---------|-------------|------|
| [`@syncraft-labs/core`](./packages/core) | Framework-agnostic engine + IndexedDB layer | [![core size](https://img.shields.io/bundlephobia/minzip/@syncraft-labs/core?label=gzip)](https://bundlephobia.com/package/@syncraft-labs/core) |
| [`@syncraft-labs/react`](./packages/react) | React hooks (`useSync`) | [![react size](https://img.shields.io/bundlephobia/minzip/@syncraft-labs/react?label=gzip)](https://bundlephobia.com/package/@syncraft-labs/react) |
| [`@syncraft-labs/vue`](./packages/vue) | Vue 3 composables (`useSync`) | [![vue size](https://img.shields.io/bundlephobia/minzip/@syncraft-labs/vue?label=gzip)](https://bundlephobia.com/package/@syncraft-labs/vue) |

## Production Guides

Ready for enterprise scale? Read our production guides at [syncraft-labs.web.id](https://syncraft-labs.web.id):

- [Production Checklist](https://syncraft-labs.web.id/guides/production-checklist) — Pre-deployment checks and storage limits.
- [Multi-Store Architecture](https://syncraft-labs.web.id/guides/multi-store-architecture) — Domain separation and singleton patterns.
- [SSR (Next.js & Nuxt)](https://syncraft-labs.web.id/guides/ssr-nextjs-nuxt) — Hydration safety and data leak prevention.
- [Error Handling](https://syncraft-labs.web.id/guides/error-handling) — Rollback flows and exponential backoff.
- [Sync Strategies](https://syncraft-labs.web.id/guides/sync-strategies) — Designing pusher endpoints and conflict resolution.
- [Reliable Sync](https://syncraft-labs.web.id/guides/reliable-sync) — Per-entry acknowledgements, idempotent pushes, and cursor pulls.
- [Migrating to 0.9](https://syncraft-labs.web.id/reference/migration-09) - Breaking changes and upgrade checklist.
- [Testing](https://syncraft-labs.web.id/guides/testing) — Fake-IndexedDB setup and registry resets.
- [Cross-Tab Sync](https://syncraft-labs.web.id/guides/cross-tab-sync) — BroadcastChannel mechanics and limitations.

## Browser Support

Syncraft Labs requires **IndexedDB** support, which is available in all modern browsers:

| Browser | Version |
|---------|---------|
| Chrome | 24+ |
| Firefox | 16+ |
| Safari | 10+ |
| Edge | 12+ |
| iOS Safari | 10+ |
| Chrome Android | 25+ |

## Security

For vulnerability reporting, responsible disclosure, and past incident post-mortems, please see [SECURITY.md](./SECURITY.md) or read the official advisory on our documentation portal at [Security Advisory SYNCRAFT-SEC-2026-001](https://syncraft-labs.web.id/security/advisory-2026-001/).


## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md) for development setup, code style, and PR guidelines.

## License

[MIT](./LICENSE) © Denis Listiadi

