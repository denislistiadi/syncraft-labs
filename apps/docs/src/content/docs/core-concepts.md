---
title: Core Concepts
description: Learn the mental model behind Syncraft Labs — Architecture, Data Flow, Optimistic Updates, and Storage Schema.
head:
  - tag: meta
    attrs:
      name: keywords
      content: syncraft architecture, syncraft data flow, optimistic updates, local-first concepts
---

Syncraft Labs operates heavily on the concept of **Optimistic Updates** and **Eventual Consistency**. To use it effectively, you must understand the mental model behind its data flow.

## Data Flow

Every time you mutate state via `update()`, the data flows through several stages instantly:

```
┌─────────────────────────────────────────────────────────────┐
│  User Action: update(draft => { draft.count++ })            │
└──────────────────────────────┬──────────────────────────────┘
                               │
                               ▼
┌─────────────────────────────────────────────────────────────┐
│  Proxy Draft Generator (produceWithPatches)                 │
│  Generates: nextState, patches, inversePatches              │
└──────┬───────────────────────┬───────────────────────┬──────┘
       │                       │                       │
       ▼                       ▼                       ▼
┌──────────────┐     ┌──────────────────┐     ┌──────────────────┐
│ Memory Cache │     │  IndexedDB State │     │ IndexedDB Outbox │
│  (Optimistic)│     │  (Durable State) │     │ (Mutations Log)  │
└──────┬───────┘     └─────────┬────────┘     └────────┬─────────┘
       │                       │                       │
       ▼                       ▼                       ▼
┌──────────────┐     ┌──────────────────┐     ┌──────────────────┐
│  Subscribers │     │ Revert on Failure│     │ Background Sync  │
│   Notified   │     │   (Auto-Rollback)│     │  (Pusher Loop)   │
└──────────────┘     └──────────────────┘     └──────────────────┘
```

1. **User Action:** You call `update(draft => { draft.count++ })`.
2. **Draft processing:** Our proxy-based `produceWithPatches` generator intercepts draft mutations and produces the `nextState`, as well as `patches` and `inversePatches`.
3. **Optimistic UI:** The in-memory cache is updated instantly. The UI re-renders synchronously.
4. **Persistence:** The `nextState` is written to IndexedDB. A new `OutboxEntry` is appended to the outbox queue in IndexedDB.
5. **Synchronization:** The background loop wakes up, reads the outbox, and attempts to push pending entries to the server.

### Optimistic Updates & Rollback

Because Syncraft Labs updates the memory instantly (before IndexedDB confirms the write), the UI never hangs on slow storage. 

However, if the IndexedDB write fails (e.g., due to strict storage quotas in private browsing), Syncraft Labs performs an **automatic rollback**:
1. The memory is reverted to the previous state using captured `inversePatches`, which are stored in apply-ready (reverse) order.
2. All subscribers are re-notified with the reverted state.
3. The UI gracefully snaps back, and the `error` state is populated for you to render a warning.

## Architecture

Syncraft Labs is structured into three distinct layers to provide flexibility and SSR safety:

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

## Storage Schema

Each `storageKey` you provide creates its own, isolated IndexedDB database prefixed with `syncraft-labs_`.

For example, `useSync("my-cart")` will create a database named `syncraft-labs_my-cart`.

Inside this database, there are object stores configured based on your `storageMode`:
1. **`state` store (`storageMode: "document"`):** Holds exactly one row (`key: "current"`). This contains the full snapshot blob of your data.
2. **`state_entities` store (`storageMode: "collection"`):** Holds individual per-entity records keyed by entity ID. Updating one entity writes only its record rather than rewriting the entire state blob.
3. **`outbox` store:** Holds pending mutations. Each row is an `OutboxEntry` containing the exact patches that were applied, a timestamp, and a UUID.
4. **`outbox_archive` store:** Stores acknowledged entries when `retainSyncedEntries: true`, with `archivedAt` and `syncStatus: "synced"`.
5. **`meta` store:** Stores internal metadata such as the persisted `schemaVersion`.
