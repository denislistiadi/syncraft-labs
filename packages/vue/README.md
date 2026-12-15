# <p align="center">@syncraft-labs/vue</p>

**<p align="center">The official Vue 3 bindings for Syncraft Labs - local-first state synchronization.</p>**

<p align="center">
  <a href="https://www.npmjs.com/package/@syncraft-labs/vue"><img src="https://img.shields.io/npm/v/@syncraft-labs/vue?style=flat-square&color=42b883" alt="npm version"></a>
  <a href="https://www.npmjs.com/package/@syncraft-labs/vue"><img src="https://img.shields.io/npm/dt/@syncraft-labs/vue?style=flat-square" alt="total downloads"></a>
  <a href="https://bundlephobia.com/package/@syncraft-labs/vue"><img src="https://img.shields.io/bundlephobia/minzip/@syncraft-labs/vue?style=flat-square" alt="size"></a>
  <a href="https://github.com/denislistiadi/syncraft-labs/blob/main/LICENSE"><img src="https://img.shields.io/badge/License-MIT-yellow.svg?style=flat-square" alt="License: MIT"></a>
  <a href="https://www.typescriptlang.org/"><img src="https://img.shields.io/badge/TypeScript-strict-blue.svg?style=flat-square" alt="TypeScript"></a>
</p>

---

## Purpose

`@syncraft-labs/vue` provides the `useSync` composable for Vue 3. It gives your Vue components instant optimistic writes, durable IndexedDB persistence, automatic background outbox sync, and cross-tab synchronization.

Built with Vue 3's `shallowRef` to safely integrate with proxy draft objects, preventing unnecessary deep reactivity proxying overhead while keeping your UI instantly synced. It relies on `createSyncraft()` plugin registration via `provide`/`inject` for complete store isolation in Nuxt 3 and SSR environments.

## Installation

```bash
# npm
npm install @syncraft-labs/core @syncraft-labs/vue

# yarn
yarn add @syncraft-labs/core @syncraft-labs/vue

# pnpm
pnpm add @syncraft-labs/core @syncraft-labs/vue
```
*Peer dependencies: Vue ≥ 3.3.0*

## Documentation

The Syncraft Labs documentation is available at **[syncraft-labs.web.id](https://syncraft-labs.web.id)**.

- [Getting Started with Vue](https://syncraft-labs.web.id/packages/vue)
- [SSR with Nuxt 3](https://syncraft-labs.web.id/guides/ssr-nextjs-nuxt)
- [Production Guides](https://syncraft-labs.web.id/guides/production-checklist)

## Basic Usage

Mount the `createSyncraft()` plugin in your root application (crucial for Nuxt 3 SSR request isolation), then consume state anywhere using `useSync`.

```ts
// main.ts - Install plugin for app-level store isolation
import { createApp } from "vue";
import { createSyncraft } from "@syncraft-labs/vue";
import App from "./App.vue";

const app = createApp(App);
app.use(createSyncraft());
app.mount("#app");
```

```vue
<!-- App.vue -->
<script setup lang="ts">
import { useSync } from "@syncraft-labs/vue";

interface TodoState {
  todos: Array<{ id: string; text: string; done: boolean }>;
}

const { data, update, isHydrating, isOffline, error } = useSync<TodoState>(
  "todos",
  { initialState: { todos: [] } }
);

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
  <p v-if="isHydrating">Loading from cache...</p>

  <div v-else>
    <p v-if="isOffline">You're offline - changes saved locally</p>
    <p v-if="error">Error: {{ error.message }}</p>

    <button @click="addTodo">Add Todo</button>

    <ul>
      <li v-for="t in data?.todos" :key="t.id">
        {{ t.text }}
      </li>
    </ul>
  </div>
</template>
```

## Remote Sync (Background Pushing)

Inject your API calls into the `useSync` options. Syncraft automatically queues mutations offline and drains the outbox using exponential backoff when connectivity is available.

```vue
<script setup lang="ts">
import { useSync } from "@syncraft-labs/vue";

const { data, update, refetch, isSyncing } = useSync<TodoState>("todos", {
  initialState: { todos: [] },

  // Fetch initial data (called once if DB is empty)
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
</script>

<template>
  <button @click="refetch" :disabled="isSyncing">
    {{ isSyncing ? "Syncing..." : "Refresh" }}
  </button>
</template>
```

## Encryption at Rest

Secure sensitive user data persisted to IndexedDB by providing an `encryptionKey` to `useSync`. Data is authenticated and encrypted using AES-GCM (256-bit) via the native Web Crypto API.

```vue
<script setup lang="ts">
import { useSync } from "@syncraft-labs/vue";

const props = defineProps<{ sessionKey: CryptoKey | string }>();

const { data, update, isHydrating } = useSync<NotesState>("user-notes", {
  initialState: { notes: [] },
  // Accepts a Web Crypto CryptoKey, Uint8Array, or user passphrase string
  encryptionKey: props.sessionKey,
});
</script>

<template>
  <p v-if="isHydrating">Decrypting secure vault...</p>
  <!-- ... -->
</template>
```

> [!NOTE]
> Keys are zero-knowledge and never persisted by Syncraft Labs. Retain keys in your authentication session/memory state.

## Performance & Optimization

**Selector-based Reactivity**: Prevent over-rendering by passing a `selector` function. The composable will only trigger reactivity if the selected slice of data changes (using `shallowRef` internally).
```ts
const { data: doneTodos } = useSync("todos", {
  selector: (state) => state?.todos.filter((t) => t.done),
});
```

## Developer Tools

Syncraft Labs exposes a global object `window.__SYNCRAFT_DEVTOOLS__` in the browser. You can inspect all active local stores via `window.__SYNCRAFT_DEVTOOLS__.stores`.

## API Reference

| Export | Type | Description |
|--------|------|-------------|
| `createSyncraft()` | Plugin | Vue plugin guaranteeing app-level store registry isolation across SSR requests |
| `useSync<T>(key, options)` | Composable | Primary Vue 3 composable returning reactive `shallowRef` state and updater |
| `destroyStore(registry, key)` | Function | Destroys a store and removes it from the specified registry |
| `UseSyncOptions<T>` | Interface | Configuration options (`initialState?`, `encryptionKey?`, `fetcher?`, `pusher?`, `compaction?`, `onPushResult?`, `syncInterval?`, `selector?`, `onSyncStart?`, `onSyncSuccess?`, `onSyncError?`, `onRollback?`, `conflictStrategy?`, `resolver?`, `onConflictResolved?`, `onQuotaExceeded?`, `logger?`, `maxOutboxSize?`, `overflowStrategy?`, `onOverflow?`, `storageMode?`, `idField?`, `retainSyncedEntries?`, `schemaVersion?`, `migrate?`) |
| `UseSyncReturn<T>` | Interface | Return values (`data`, `update`, `refetch`, `applyRemoteState`, `isHydrating`, `isSyncing`, `isOffline`, `pendingCount`, `error`, `purge`, `destroyStore`) |

## License

[MIT](https://github.com/denislistiadi/syncraft-labs/blob/main/LICENSE) © Denis Listiadi

