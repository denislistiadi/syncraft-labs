---
title: "@syncraft-labs/core"
description: API Reference for @syncraft-labs/core. The framework-agnostic engine that powers local-first state synchronization.
head:
  - tag: meta
    attrs:
      name: keywords
      content: syncraft core, createSyncStore, OutboxEntry, syncraft API
---

The `@syncraft-labs/core` package provides the underlying engine for Syncraft Labs. It is framework-agnostic and can be used in any JavaScript/TypeScript environment.

## API Reference

### `createSyncStore<T>(config): SyncStore<T>`

Create a new store instance. Each store manages one slice of state identified by `storageKey`.

#### Config: `SyncStoreConfig<T>`

| `storageKey` | `string` | *required* | Unique key for IndexedDB database name |
| `initialState` | `T` | `undefined` | Default state when no persisted data exists |
| `maxOutboxSize` | `number` | `1000` | Maximum outbox entries before overflow strategy triggers |
| `overflowStrategy` | `"reject" \| "dropOldest" \| "forceFlush"` | `"reject"` | Behavior when `maxOutboxSize` is reached: `"reject"` throws Error, `"dropOldest"` drops oldest entry with warning, `"forceFlush"` invokes `onOverflow` callback to attempt sync before write |
| `onOverflow` | `(info: OutboxOverflowInfo) => void \| Promise<void>` | `undefined` | Callback invoked on outbox overflow events |
| `onRollback` | `(error: Error, previousState: T \| undefined) => void` | `undefined` | Callback invoked when local persistence fails and optimistic draft reverts |
| `logger` | `SyncraftLogger` | `console` | Injectable logger replacing hardcoded console calls |
| `conflictStrategy` | `"lastWriteWins" \| "custom"` | `"lastWriteWins"` | Strategy when reconciling incoming remote state |
| `resolver` | `ConflictResolver<T>` | `undefined` | Custom three-way merge function (required when `conflictStrategy` is `"custom"`) |
| `onConflictResolved` | `(info: ConflictResolvedInfo) => void` | `undefined` | Callback invoked when a conflict is resolved |
| `onQuotaExceeded` | `(info: QuotaExceededInfo) => void` | `undefined` | Callback invoked on storage quota exhaustion |
| `storageMode` | `"document" \| "collection"` | `"document"` | Storage strategy: `"document"` (single blob) or `"collection"` (per-entity records) |
| `idField` | `string` | `undefined` | Required when `storageMode` is `"collection"`. Property name of entity unique ID |
| `codec` | `StorageCodec` | `undefined` | Custom storage codec for state and outbox payloads. Takes precedence over `encryptionKey` |
| `encryptionKey` | `EncryptionKeyInput` | `undefined` | Encrypt state at rest with AES-GCM. Accepts a `CryptoKey`, raw bytes, or a passphrase (random per-database salt with PBKDF2 600,000 iterations; legacy v0.8 databases use the 100,000-iteration fallback) |
| `retainSyncedEntries` | `boolean` | `false` | Move acknowledged outbox entries to `outbox_archive` instead of deleting them |
| `schemaVersion` | `number` | `1` | Version of the persisted state shape |
| `migrate` | `(persisted: unknown, fromVersion: number) => T` | `undefined` | Upgrade persisted state when `schemaVersion` changes. Clears the outbox after a successful migration |

#### Returns: `SyncStore<T>`

| Method | Signature | Description |
|--------|-----------|-------------|
| `get()` | `() => Promise<T \| undefined>` | Async read — memory → IndexedDB fallback |
| `getSnapshot()` | `() => T \| undefined` | Synchronous read from memory (fast path) |
| `set(updater)` | `(updater: DraftUpdater<T>) => Promise<void>` | Mutate via draft. Optimistic + durable |
| `setServerState(state)` | `(state: T) => Promise<void>` | Replace state with server-authoritative data without adding an outbox entry |
| `subscribe(listener)` | `(listener: SyncListener<T>) => Unsubscribe` | Listen to state changes |
| `hydrate()` | `() => Promise<T \| undefined>` | Load from IndexedDB (call once on init) |
| `getOutbox(limit?)` | `(limit?: number) => Promise<readonly OutboxEntry<T>[]>` | Read pending mutations, oldest first |
| `getPendingCount()` | `() => Promise<number>` | Number of mutations waiting in the outbox |
| `subscribeOutbox(listener)` | `(listener: () => void) => Unsubscribe` | Notified on local writes, acknowledgements, purge, and cross-tab broadcasts |
| `subscribePurge?(listener)` | `(listener: () => void) => Unsubscribe` | Optional listener notified after a local or cross-tab purge clears the store |
| `compactOutbox()` | `() => Promise<readonly OutboxEntry<T>[]>` | Return compacted view of outbox entries with rollback-safe inverses and deterministic IDs |
| `clearOutbox(ids)` | `(ids: readonly string[]) => Promise<void>` | Remove acknowledged entries by ID |
| `getArchivedOutbox(limit?)` | `(limit?: number) => Promise<readonly ArchivedOutboxEntry<T>[]>` | Read the audit archive when `retainSyncedEntries` is enabled |
| `clearArchivedOutbox(options?)` | `(options?: { olderThan?: number }) => Promise<number>` | Delete archived entries, optionally older than a Unix ms timestamp |
| `purge()` | `() => Promise<void>` | Delete the IndexedDB database, notify other tabs to clear their snapshots, and allow hydration again |
| `destroy()` | `() => void` | Close IndexedDB connection, clear listeners |
| `isHydrating` | `boolean` (getter) | `true` until `hydrate()` completes |

---

### Core Types

#### `DraftUpdater<T>`

```ts
type DraftUpdater<T> = (draft: T) => void | T;
```

Two patterns:
- **Mutate the draft** (most common): `(draft) => { draft.count += 1; }`
- **Replace entirely**: `() => freshDataFromServer`

Returning the draft itself is also valid: `(draft) => { draft.count += 1; return draft; }` behaves like an in-place mutation. Patches stay granular, and draft proxies are unwrapped before they can appear in `nextState` or patch values.

#### `OutboxEntry<T>`

```ts
interface OutboxEntry<T> {
  readonly id: string;           // UUID v4 for raw entries; deterministic for compacted entries
  readonly timestamp: number;    // Unix ms
  readonly patches: Patch[];     // Applied JSON patches
  readonly inversePatches: Patch[]; // Undo patches in apply-ready (reverse) order
}
```

`patches` are ordered for forward application. `inversePatches` are stored in reverse order, ready to apply directly: `applyPatches(nextState, entry.inversePatches)` restores the pre-mutation state without a manual `.reverse()`.

#### `OutboxAck`

Returned by `pusher` to acknowledge each pushed entry.

```ts
type OutboxAckStatus = "applied" | "conflict" | "rejected" | "retry";

interface OutboxAck {
  readonly id: string;           // OutboxEntry.id
  readonly status: OutboxAckStatus;
  readonly error?: {
    readonly code: string;
    readonly message: string;
    readonly retryable?: boolean;
  };
}

type PushHandler<T = unknown> = (
  entries: readonly OutboxEntry<T>[],
) => Promise<void | readonly OutboxAck[]>;
```

| Status | Effect |
|--------|--------|
| `applied` | Entry is removed from the outbox |
| `conflict` | Entry is removed and reported through `onPushResult` |
| `rejected` | Entry is removed and reported through `onPushResult` |
| `retry` | Entry stays queued and the loop backs off |

Pushed entries missing from the response are treated as `retry`. Returning `void` is deprecated: it logs a warning and treats every pushed entry as `applied`.

#### `ArchivedOutboxEntry<T>`

```ts
interface ArchivedOutboxEntry<T> extends OutboxEntry<T> {
  readonly archivedAt: number;
  readonly syncStatus: "synced";
}
```

### Cryptography (`@syncraft-labs/core/crypto`)

Cryptography helpers are available from the package root and from the `@syncraft-labs/core/crypto` subpath. `createAesGcmCodec` creates the built-in AES-GCM `StorageCodec` used by `encryptionKey`:

```ts
import { createSyncStore } from "@syncraft-labs/core";
import { createAesGcmCodec } from "@syncraft-labs/core/crypto";

const storageKey = "secure-store";
const store = createSyncStore({
  storageKey,
  codec: createAesGcmCodec("user-passphrase", storageKey),
});
```

Passphrase behavior:

- New databases generate a random 16-byte salt stored in IndexedDB metadata (`meta.crypto_salt`) with `600,000` PBKDF2-HMAC-SHA-256 iterations.
- Existing v0.8 databases with ciphertext but no `crypto_salt` record fall back to the legacy deterministic salt `syncraft-salt:${storageKey}` with `100,000` iterations, without writing a new salt.
- Empty passphrases reject with `SyncraftError` before IndexedDB is opened or `crypto_salt` is written.
- The codec caches the derived key in memory and exposes `reset()` to clear it; stores call `reset()` on local `purge()`, cross-tab purge requests, and `destroy()`.
- Encrypted state is JSON-serialized, so `Map` and `Set` values are not supported and throw a `SyncraftError` in development mode.

Exports: `createAesGcmCodec`, `resolveCryptoKey`, `generateEncryptionKey`, `exportEncryptionKey`, `importEncryptionKey`, `encryptData`, `decryptData`, `isEncryptedPayload`, and the `StorageCodec` type (with optional `reset?(): void`).

### Utilities

#### `deepFreeze<T>(obj: T): Readonly<T>`

Recursively freeze an object and all nested properties using `Object.freeze()`. Used in development mode (`NODE_ENV !== "production"`) to prevent accidental direct state mutations.

```ts
import { deepFreeze } from "@syncraft-labs/core";

const frozen = deepFreeze({ user: { name: "Alice" } });
// frozen.user.name = "Bob"; // Throws TypeError in strict mode
```

#### `assertNoCycles(obj: unknown, context?: string): void`

Recursively traverse an object tree and throw a descriptive `Error` if a circular reference is detected. Supports DAG (Directed Acyclic Graph) / diamond shared references without false positives.

```ts
import { assertNoCycles } from "@syncraft-labs/core";

assertNoCycles(state, "Initial state");
// Throws Error: [Syncraft Labs] Circular reference detected at path "a.b.self" during Initial state. State must be a plain acyclic object tree.
```

#### `validateStateShape(obj: unknown, context?: string): void`

Recursively traverse a state object tree to validate that all values conform to supported state shapes (plain objects, arrays, primitives, Date leaves, Map, and Set). Emits a dev warning for `Date` instances and throws an `Error` for unsupported types like `RegExp`, functions, or custom class instances.

```ts
import { validateStateShape } from "@syncraft-labs/core";

validateStateShape(state, "hydrate()");
// Warns: [Syncraft Labs] Date detected at path "user.createdAt" during hydrate() — Dates are allowed as leaf values but must be replaced wholesale rather than having their fields mutated.
// Throws: [Syncraft Labs] Unsupported type "RegExp" detected at path "pattern" during hydrate(). State must only contain plain objects, arrays, and primitives. Use a plain object instead.
```

#### `isUnsupportedType(value: unknown): boolean`

Check if a given value is unsupported for state persistence and draft proxying.

```ts
import { isUnsupportedType } from "@syncraft-labs/core";

isUnsupportedType(new Map()); // false (now supported)
isUnsupportedType(new Set()); // false (now supported)
isUnsupportedType(new Date()); // false (allowed as leaf)
isUnsupportedType({ a: 1 });   // false
isUnsupportedType(/test/);     // true (unsupported)
```

#### `compactOutbox<T>(entries: readonly OutboxEntry<T>[]): CompactResult<T> | null`

Compact an array of outbox entries by merging consecutive mutations to the same path (last-write-wins). Returns `{ compacted, originalIds }` or `null` if empty.

Compaction preserves forward replay and rollback semantics:

- Parent and root replacements supersede earlier child patches, folding discarded inverses into the replacement inverse.
- Path-based `add` → `remove` pairs cancel only when the path was absent from the base state; positional array `add`/`remove` operations stay ordered and only cancel when no intervening mutation touched the array.
- Multi-entry results get a deterministic `compact-<count>-<hash>` ID derived from the original entry IDs, while a single entry is returned unchanged.

```ts
import { compactOutbox } from "@syncraft-labs/core";

const result = compactOutbox(outboxEntries);
if (result) {
  await pusher([result.compacted]);
  await store.clearOutbox(result.originalIds);
}
```

#### `purgeSyncDB(storageKey: string): Promise<void>`

Delete the IndexedDB database for a storage key without holding a store instance. Useful in logout flows that run outside the component tree.

```ts
import { purgeSyncDB } from "@syncraft-labs/core";

await purgeSyncDB("activities:c12:u34");
```

#### `applyPatches<T>(baseState: T, patches: readonly Patch[]): T`

Apply an array of patches generated by the proxy draft engine to a base state object. Returns a new state object without mutating the original.

```ts
import { applyPatches } from "@syncraft-labs/core";

const nextState = applyPatches(baseState, entry.patches);
const rolledBack = applyPatches(nextState, entry.inversePatches);
```

#### `Patch`

```ts
interface Patch {
  op: "replace" | "add" | "remove";
  path: (string | number)[];
  value?: unknown;
}
```

Patches reuse standard `replace`/`add`/`remove` ops with path conventions for collections. Map and Set keys/values are restricted to `string | number`:

For Map operations, patches use `$entries` in the path:
- `map.set("key", value)` → `{ op: "add", path: [..., "$entries", "key"], value }` (or `replace` if key existed)
- `map.delete("key")` → `{ op: "remove", path: [..., "$entries", "key"] }`
- `map.clear()` → one `remove` per entry

For Set operations, patches use `$values` in the path:
- `set.add(value)` → `{ op: "add", path: [..., "$values", "value"], value }`
- `set.delete(value)` → `{ op: "remove", path: [..., "$values", "value"] }`
- `set.clear()` → one `remove` per value

#### `SyncListener<T>`

```ts
type SyncListener<T> = (state: T) => void;
```

#### `Unsubscribe`

```ts
type Unsubscribe = () => void;
```

---

### DevTools Inspection

In browser environments (`typeof window !== "undefined"`), active stores are automatically registered into `window.__SYNCRAFT_DEVTOOLS__.stores` (a `Map<string, SyncStore<any>>`).

This allows browser developer extensions or developer console scripts to inspect snapshots, monitor outbox queues, and interact directly with active store instances during debugging. When a store is destroyed via `store.destroy()`, it is automatically unregistered from the DevTools registry to prevent memory leaks.
