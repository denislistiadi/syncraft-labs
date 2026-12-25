# <p align="center">@syncraft-labs/core</p>

**<p align="center">The framework-agnostic engine for local-first state synchronization.</p>**

<p align="center">
  <a href="https://www.npmjs.com/package/@syncraft-labs/core"><img src="https://img.shields.io/npm/v/@syncraft-labs/core?style=flat-square&color=brightgreen" alt="npm version"></a>
  <a href="https://www.npmjs.com/package/@syncraft-labs/core"><img src="https://img.shields.io/npm/dt/@syncraft-labs/core?style=flat-square" alt="total downloads"></a>
  <a href="https://bundlephobia.com/package/@syncraft-labs/core"><img src="https://img.shields.io/bundlephobia/minzip/@syncraft-labs/core?style=flat-square" alt="size"></a>
  <a href="https://github.com/denislistiadi/syncraft-labs/blob/main/LICENSE"><img src="https://img.shields.io/badge/License-MIT-yellow.svg?style=flat-square" alt="License: MIT"></a>
  <a href="https://www.typescriptlang.org/"><img src="https://img.shields.io/badge/TypeScript-strict-blue.svg?style=flat-square" alt="TypeScript"></a>
</p>

---

## Purpose

`@syncraft-labs/core` is the state engine behind Syncraft Labs with a **minimal dependency (idb)** footprint: the proxy draft engine adds no extra dependencies, while IndexedDB persistence uses `idb`. It provides a type-safe, framework-agnostic store that combines **in-memory caching** for instant reads, **IndexedDB** for durable persistence, a **custom proxy draft engine** for zero-overhead immutable updates, and an **outbox queue** for eventual background synchronization.

Whether you're building a web app or a PWA, Syncraft guarantees that your UI is never blocked by network latency while seamlessly synchronizing data when connectivity is restored.

## Installation

```bash
# npm
npm install @syncraft-labs/core

# yarn
yarn add @syncraft-labs/core

# pnpm
pnpm add @syncraft-labs/core
```

## Documentation

The Syncraft Labs documentation is available at **[syncraft-labs.web.id](https://syncraft-labs.web.id)**.

For production and enterprise setups, check out our [Production Guides](https://syncraft-labs.web.id/guides/production-checklist).

## Quick Start

```ts
import { createSyncStore } from "@syncraft-labs/core";

interface AppState {
  count: number;
}

// 1. Create a store for your domain
const store = createSyncStore<AppState>({
  storageKey: "my-counter",
  initialState: { count: 0 },
});

// 2. Hydrate from IndexedDB
await store.hydrate();

// 3. Mutate with proxy drafts - optimistic & durable
await store.set((draft) => {
  draft.count += 1;
});

// 4. Subscribe to changes
const unsubscribe = store.subscribe((newState) => {
  console.log("State updated:", newState.count);
});

// 5. Clean up when done
unsubscribe();
store.destroy();
```

### Storage Modes ("document" vs "collection")
- **`document`** (default): Stores the entire state as a single blob under the key `"current"`. Suited for small-to-medium state.
- **`collection`**: Decomposes state per-entity in IndexedDB. State must be shaped as `Record<string, Entity>`. When updating one entity, only that entity's record is rewritten to IndexedDB rather than the entire state dataset. Requires `idField` in store configuration.

```ts
const store = createSyncStore<Record<string, TodoItem>>({
  storageKey: "todos-collection",
  storageMode: "collection",
  idField: "id",
  initialState: {},
});
```

### Optimistic Updates & Rollback
When you call `store.set()`, the memory state updates instantly, ensuring a zero-latency UI. The state is then persisted to IndexedDB asynchronously. If persistence fails (e.g., due to storage quotas), the memory state automatically rolls back to the previous snapshot and subscribers are notified.

### Cross-Tab Synchronization
Stores with the same `storageKey` automatically synchronize state across multiple browser tabs using `BroadcastChannel`. Changes in one tab reflect instantly in another, without hitting the server.

### State Immutability & Dev-Mode Freezing
To prevent accidental direct mutations that silently desynchronize memory state from IndexedDB (e.g. `state.count++` instead of `store.set(draft => { draft.count++ })`), Syncraft automatically freezes state via `Object.freeze()` in development mode (`NODE_ENV !== "production"`). Direct mutations in dev mode produce an immediate `TypeError`. In production builds, this check is eliminated for zero runtime overhead.

### Supported State Shapes & Type Detection
Syncraft Labs stores state in plain serializable structures. In development mode, `validateStateShape()` automatically guards your state:
- **Plain Objects & Arrays**: Full deep drafting and patch generation support.
- **Map & Set**: Supported with dedicated proxy handlers. Map operations (`set`, `delete`, `clear`) and Set operations (`add`, `delete`, `clear`) generate granular patches.
- **Primitives**: Numbers, strings, booleans, null, undefined.
- **Dates**: Allowed as immutable leaf values. Must be replaced wholesale (not mutated via `.setFullYear()`, etc.). Emits a dev warning recommending ISO strings or timestamps.
- **Unsupported Types**: Custom class instances, `RegExp`, `Error`, and functions throw an explicit `Error` with the property path.

### Encryption at Rest (AES-GCM)
Syncraft Labs supports optional, authenticated client-side encryption for data stored in IndexedDB using the native Web Crypto API (`AES-GCM` 256-bit).

```ts
import {
  createSyncStore,
  generateEncryptionKey,
  exportEncryptionKey,
} from "@syncraft-labs/core";

// Option A: Generate a fresh 256-bit AES-GCM CryptoKey
const cryptoKey = await generateEncryptionKey(256);

// Option B: Or pass a user passphrase string. New databases use a random
// 16-byte salt persisted in IndexedDB metadata and PBKDF2-HMAC-SHA-256
// with 600,000 iterations. Legacy v0.8 databases without a stored salt
// keep using the deterministic legacy salt with 100,000 iterations.
// const cryptoKey = "user-provided-passphrase";

const store = createSyncStore<AppState>({
  storageKey: "secure-wallet-state",
  encryptionKey: cryptoKey,
  initialState: { balance: 100 },
});

await store.hydrate();
```

Passphrase-derived keys are cached per codec instance and reset automatically on `purge()` and `destroy()`. For explicit codec control, import `createAesGcmCodec` from the `@syncraft-labs/core/crypto` subpath (it is also re-exported from the package root):

```ts
import { createSyncStore } from "@syncraft-labs/core";
import { createAesGcmCodec } from "@syncraft-labs/core/crypto";

const storageKey = "secure-wallet-state";
const codec = createAesGcmCodec("user-provided-passphrase", storageKey);

const explicitStore = createSyncStore<AppState>({
  storageKey,
  codec,
  initialState: { balance: 100 },
});
```

#### Key Management & Zero-Knowledge Security Policy
> [!IMPORTANT]
> **Zero-Knowledge Key Storage**: Syncraft Labs never stores, caches, or persists your encryption keys or passphrases to IndexedDB, LocalStorage, cookies, or any persistent medium. Only non-secret per-database salt metadata (`crypto_salt`) and its iteration count are persisted to derive passphrase keys.
>
> 1. **Consumer Responsibility**: The host application is strictly responsible for managing encryption keys (e.g., deriving keys from user credentials at login, holding them in ephemeral memory/session state, and wiping them upon logout).
> 2. **Irrecoverable Data Loss**: Because encryption is end-to-end and authenticated (AES-GCM), **if the encryption key or passphrase is lost, state persisted in IndexedDB cannot be recovered or decrypted under any circumstances.**
> 3. **Tamper Detection**: AES-GCM incorporates an authentication tag and a fresh, cryptographically random 12-byte IV for every write operation. Any modification or corruption of persisted ciphertext throws a `SyncraftError`.
> 4. **Passphrase Handling**: Empty passphrases are rejected before IndexedDB is opened or salt metadata is written. Encrypted payloads are JSON-serialized, so `Map` and `Set` values are not supported and throw a `SyncraftError` in development mode.

### The Outbox Queue
Every mutation appends an `OutboxEntry` containing patches and inverse patches to IndexedDB. Inverse patches are stored in apply-ready (reverse) order, so `applyPatches(nextState, entry.inversePatches)` restores the previous state without an extra `.reverse()`. Framework integrations drain this queue using a custom background `pusher` strategy.

Since 0.9, `pusher` returns one `OutboxAck` per entry (`applied`, `conflict`, `rejected`, or `retry`). Entries the server did not confirm stay queued, and missing acknowledgements are treated as `retry`. Automatic compaction is opt-in with `compaction: "merge"`.

Compaction keeps forward and inverse patches aligned, preserves positional array mutation order, and assigns multi-entry results a deterministic ID derived from the original entry IDs.

```ts
const acks = await pusher(await store.getOutbox(100));
const applied = acks
  .filter((ack) => ack.status !== "retry")
  .map((ack) => ack.id);
await store.clearOutbox(applied);
```

Read `getPendingCount()` or subscribe with `subscribeOutbox()` to expose queue status in the UI.

### Local Data Lifecycle
Call `purge()` on logout or account switch. It asks other open tabs to clear their snapshots and close their IndexedDB connections, deletes the database, and allows the store to hydrate again.

```ts
await store.purge();
// or, outside the store instance:
await purgeSyncDB("activities:c12:u34");
```

When a release changes the persisted shape, bump `schemaVersion` and provide `migrate`:

```ts
const store = createSyncStore<AppState>({
  storageKey: "app",
  schemaVersion: 2,
  migrate: (persisted, fromVersion) => {
    if (fromVersion === 1) {
      return { items: (persisted as { todos: Item[] }).todos };
    }
    return persisted as AppState;
  },
});
```

A successful migration clears the outbox because old patches target the previous shape. A version change without `migrate` throws instead of loading incompatible data.

### Outbox Audit Trail
By default, synced outbox mutations are removed from IndexedDB after successful synchronization. In environments requiring an audit trail of mutations (e.g. compliance or event logging), set `retainSyncedEntries: true`:

```ts
const store = createSyncStore<AppState>({
  storageKey: "audit-store",
  retainSyncedEntries: true,
});

// Retrieve archived mutations sorted chronologically
const history = await store.getArchivedOutbox();

// Clean up archived entries older than 30 days
await store.clearArchivedOutbox({
  olderThan: Date.now() - 30 * 24 * 60 * 60 * 1000,
});
```

When enabled, calling `store.clearOutbox(ids)` moves records atomically from `outbox` to the `outbox_archive` store, appending `archivedAt` and setting `syncStatus: "synced"`.

## Migrating from Document to Collection Mode

If you are migrating an existing store from `"document"` mode to `"collection"` mode:

1. **Re-shape your state**: Ensure your state type is structured as `Record<string, Entity>` rather than an array or nested document.
2. **Set `storageMode` and `idField`**: Pass `storageMode: "collection"` and `idField: "id"` (or your entity's unique key field) in `SyncStoreConfig`.
3. **Database Migration**: Collection mode uses a dedicated `state_entities` object store. Existing persisted state in `"document"` mode will not be auto-migrated. Clear the existing store or re-hydrate from remote source (`fetcher`).

## API Reference

| Export | Type | Description |
|--------|------|-------------|
| `createSyncStore<T>(config)` | Function | Factory creating a new `SyncStore` instance (`T extends Record<string, unknown> \| any[]`) |
| `generateEncryptionKey(length?)` | Function | Generate a Web Crypto `AES-GCM` key (128, 192, or 256 bits; default: 256) |
| `exportEncryptionKey(key)` | Function | Export a `CryptoKey` to a standard base64 string |
| `importEncryptionKey(base64)` | Function | Import a base64 string into an `AES-GCM` `CryptoKey` |
| `createAesGcmCodec(keyInput, storageKey)` | Function | Create the AES-GCM `StorageCodec` with per-database random salt (600,000 PBKDF2 iterations), legacy v0.8 fallback, and `reset()` cache clearing. Also exported from `@syncraft-labs/core/crypto` |
| `resolveCryptoKey(input, storageKey)` | Function | Resolve a `CryptoKey`, `Uint8Array`, or passphrase string (legacy deterministic salt, 100,000 iterations) into an AES-GCM key |
| `encryptData(data, key)` | Function | Encrypt serializable data using AES-GCM with a fresh 12-byte random IV |
| `decryptData(payload, key)` | Function | Authenticate and decrypt an `EncryptedPayload` back into original state |
| `isEncryptedPayload(val)` | Function | Type guard checking if an unknown value is an `EncryptedPayload` |
| `deepFreeze<T>(obj)` | Function | Recursively freeze an object tree with `Object.freeze()` |
| `assertNoCycles(obj, context?)` | Function | Detect circular references in an object tree with detailed property path |
| `validateStateShape(obj, context?)` | Function | Recursively validate state shape; warns on Date and throws on unsupported types |
| `isUnsupportedType(val)` | Function | Check if a value is an unsupported type for state drafting/persistence |
| `applyPatches<T>(base, patches)` | Function | Pure function applying patches generated by the proxy draft engine to a state |
| `compactOutbox(entries)` | Function | Merges consecutive same-path patches with rollback-safe inverses and deterministic IDs |
| `purgeSyncDB(storageKey)` | Function | Delete the IndexedDB database for a storage key |
| `SyncStoreConfig<T>` | Interface | Configuration options (`storageKey`, `initialState?`, `codec?`, `encryptionKey?`, `retainSyncedEntries?`, `conflictStrategy?`, `resolver?`, `onConflictResolved?`, `onQuotaExceeded?`, `onRollback?`, `logger?`, `maxOutboxSize?`, `overflowStrategy?`, `onOverflow?`, `storageMode?`, `idField?`, `schemaVersion?`, `migrate?`) |
| `StorageCodec` | Interface | Pluggable persistence codec (`id`, `encode`, `decode`, optional `reset?`) |
| `EncryptionKeyInput` | Type | Accepted key inputs: `CryptoKey \| Uint8Array \| string` |
| `EncryptedPayload` | Interface | Encrypted record shape (`__syncraft_encrypted: true`, `iv`, `data`) |
| `OutboxOverflowStrategy` | Type | Strategy enum (`"reject"`, `"dropOldest"`, `"forceFlush"`) |
| `OutboxOverflowInfo` | Interface | Event details (`storageKey`, `outboxSize`, `maxOutboxSize`, `strategy`) |
| `SyncStore<T>` | Interface | Store methods (`get`, `getSnapshot`, `set`, `setServerState`, `subscribe`, `hydrate`, `getOutbox`, `getPendingCount`, `subscribeOutbox`, `subscribePurge?`, `clearOutbox`, `compactOutbox`, `getArchivedOutbox`, `clearArchivedOutbox`, `purge`, `destroy`) |
| `OutboxEntry<T>` | Interface | Outbox entry (`id`, `timestamp`, `patches`, `inversePatches`) |
| `OutboxAck` | Interface | Push acknowledgement (`id`, `status`, `error?`) |
| `OutboxAckStatus` | Type | `"applied" \| "conflict" \| "rejected" \| "retry"` |
| `PushHandler<T>` | Type | `(entries) => Promise<void \| readonly OutboxAck[]>` |
| `ArchivedOutboxEntry<T>` | Interface | Archived outbox entry with `archivedAt` timestamp and `syncStatus: "synced"` |
| `DraftUpdater<T>` | Type | Function updating draft state: `(draft: T) => void \| T` |
| `Patch` | Interface | RFC6902 patch (`op`, `path`, `value?`) - Map uses `$entries/<key>`, Set uses `$values/<value>`, keys/values `string\|number` only |

## Framework Integrations

While you can use `@syncraft-labs/core` directly in vanilla JavaScript, we provide official bindings for popular frameworks:

- [**React**](https://syncraft-labs.web.id/packages/react): [`@syncraft-labs/react`](https://www.npmjs.com/package/@syncraft-labs/react) - `useSync` and `useSyncSuspense` hooks built on `useSyncExternalStore`.
- [**Vue 3**](https://syncraft-labs.web.id/packages/vue): [`@syncraft-labs/vue`](https://www.npmjs.com/package/@syncraft-labs/vue) - `useSync` composable built with `shallowRef`.

## License

[MIT](https://github.com/denislistiadi/syncraft-labs/blob/main/LICENSE) © Denis Listiadi

