---
title: "Changelog"
description: Release history, version migration notes, and upgrades for Syncraft Labs.
head:
  - tag: meta
    attrs:
      name: keywords
      content: syncraft changelog, release notes, local-first state, react vue sync, semver
---

All notable changes to Syncraft Labs across core libraries and framework adapters (`@syncraft-labs/core`, `@syncraft-labs/react`, `@syncraft-labs/vue`).

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [0.9.0] — 2026-12-16

> **Stable release.** Focus: per-entry outbox acknowledgements, a cross-tab-safe
> local data lifecycle (`purge` + schema migrations), a server-confirmed merge
> base, SSR-safe adapters, and production hardening across the core engine and
> demo apps. Read the [0.9 migration guide](/reference/migration-09) before
> upgrading.

### Added

- **Core**: Per-entry push acknowledgements via `OutboxAck` (`applied`, `conflict`, `rejected`, `retry`), `OutboxAckStatus`, `OutboxAckError`, and the `PushHandler` type. (#76)
- **Core**: `compaction: "none" | "merge"` (default `"none"`) and `onPushResult` for surfacing conflicts and rejections. (#76)
- **Core**: `SyncStore.getPendingCount()` and `SyncStore.subscribeOutbox()` for reactive outbox status. (#75)
- **Core**: `SyncStore.purge()`, the standalone `purgeSyncDB(storageKey)` export, and `SyncStore.subscribePurge?()` for observing local and cross-tab purge events. (#72, #94)
- **Core**: `schemaVersion` and `migrate(persisted, fromVersion)` store options, a `meta` object store, and IndexedDB schema v6 with a `timestamp` index on `outbox` for chronological reads. (#74, #86)
- **Core**: Cursor-based deletion of the oldest outbox entry for the `dropOldest` overflow strategy. (#86)
- **React & Vue**: `pendingCount` and `purge` on `useSync`; acknowledgement, compaction, and schema options are forwarded to the store. (#72, #74, #75, #76)
- **Docs**: New "Reliable Sync" guide and 0.8 to 0.9 migration guide. (#82)
- **Packaging**: `LICENSE` is now included in the published `@syncraft-labs/core`, `@syncraft-labs/react`, and `@syncraft-labs/vue` tarballs. (#95)

### Changed

- **Core**: The background sync loop pushes entries individually by default and clears only entries the server acknowledged. `retry` and missing acknowledgements stay queued with exponential backoff. (#76)
- **Core**: `lastSyncedBase` tracks server-confirmed state only. It advances after the outbox is empty and is never set to a merged result. (#73, #88)
- **Core**: `navigator.onLine === undefined` (SSR/Node 21+) is treated as online instead of offline. (#84)
- **Core**: Production builds statically replace `isDevMode()`, skip `assertNoCycles()` and other dev-only guards, and the core bundle enables tree-shaking. (#83)
- **Core**: `setServerState()` now fully rewrites collection-mode state and encrypts it when a `StorageCodec` is configured, instead of patching stale entities. (#85)
- **Core**: `updateOptions()` merges option subsets selectively so multiple consumers sharing a controller cannot clobber each other with `undefined`. (#89)
- **Core**: Controllers auto-start the sync loop when a `pusher` is added after mount, and resume background sync after hydration or option updates. (#89, #94)
- **Core**: The proxy engine returns apply-ready `inversePatches` in the correct order and unwraps draft proxies returned from updaters and `Map.set()`. (#87)
- **Core**: `compactOutbox()` aligns inverse patches across multi-patch entries, folds parent/child mutations, preserves array index mutation order, and generates deterministic IDs. (#91)
- **Core**: Cross-tab `purge()` is fully coordinated. In-flight writes cannot restore, roll back, or broadcast stale state; the `forceFlush` write-lock bypass is scoped to the overflow callback; controllers are notified across tabs; and `update`/`refetch`/`applyRemoteState` rehydrate automatically after a purge. (#90, #94)
- **Core**: Legacy `void` pushers keep working with a one-time warning, and the acknowledgement/compaction loop no longer re-pushes accepted entries. (#88)
- **Core**: Non-retryable sync failures are logged accurately without scheduling another exponential-backoff attempt. (#88)
- **React & Vue**: `onRollback` and `logger` are forwarded to the store, and destructive option updates are deferred until hydration/state is ready. (#89)
- **React**: `useSync` caches `getServerSnapshot` by selector identity so React receives a stable server snapshot. (#84)
- **React**: `useSyncSuspense` omits `isHydrating` from its runtime return object to match its declared type. (#94)
- **Docs**: Hardened the Playground against raw HTML injection, corrected `OutboxAck[]` and `response.ok` examples, fixed broken links, and refreshed generated LLM/sitemap output. (#92, #95)
- **Demo**: The demo API returns per-entry sync results and version conflicts; the demo web app consumes acknowledgements, shows pending state, and uses the built-in purge. (#93)

### Fixed

- **Core**: Partial push responses no longer delete unacknowledged mutations. (#76)
- **Core**: Three-way merges no longer treat optimistic local edits as already synchronized. (#73)
- **Core**: `rejected` and `conflict` acknowledgements no longer advance `lastSyncedBase` or loop the outbox. (#88)
- **Core**: Concurrent purges no longer allow in-flight writes to restore stale state, roll back, broadcast, or trigger rollback callbacks. (#94)
- **Core**: `forceFlush` overflow handling now scopes the write-lock bypass to the overflow callback and waits for nested outbox clears before persisting. (#94)
- **Core**: Controllers reset lifecycle state and cancel sync timers on local and remote purges, rehydrate before subsequent updates or refetches, and resume background sync after hydration or option updates. (#94)
- **Core**: The IndexedDB v6 upgrade is non-destructive from v1-v5 and preserves existing state and outbox entries. (#74, #86)
- **Core**: `dropOldest` now deletes the actual oldest entry by timestamp instead of relying on store iteration order. (#86)
- **Core**: `compactOutbox()` no longer breaks patch semantics for multi-patch, parent/child, or array index mutations. (#91)
- **Core**: Collection-mode server state no longer leaves stale entities or plaintext after `setServerState()` with encryption enabled. (#85)
- **React**: SSR renders no longer receive unstable snapshots from `getServerSnapshot`. (#84)
- **React & Vue**: Node 21+ and Node 24 no longer appear offline when `navigator.onLine` is `undefined`. (#84)
- **Demo**: Seed timestamps are computed per board creation, and the API reports the release version instead of `0.0.0`. (#93)

### Breaking

- `pusher` may return `OutboxAck[]`. Returning `void` still works but logs a warning and treats every pushed entry as applied. (#76)
- Automatic compaction is no longer the default. Opt in with `compaction: "merge"`. (#76)
- `lastSyncedBase` no longer contains merged local edits. Custom resolvers that relied on it must compare against the server-confirmed base. (#73)
- IndexedDB upgrades to schema v6. The upgrade is automatic and non-destructive from v1-v5; stores with `schemaVersion` changes must provide `migrate`. (#74)

### Upgrade

```bash
npm install @syncraft-labs/core@0.9.0 @syncraft-labs/react@0.9.0 @syncraft-labs/vue@0.9.0
```

See the [0.9 migration guide](/reference/migration-09) for the full checklist.

---

## [0.8.0] — 2026-11-08

> **Focus**: Client-side authenticated Encryption at Rest (AES-GCM 256-bit), outbox audit trail archive for compliance, real-world Kanban and scaling examples, and multi-language backend integration guides. Zero breaking changes.

### Added

- **Core**: Added optional client-side authenticated Encryption at Rest using Web Crypto AES-GCM (256-bit) via `encryptionKey` configuration on `createSyncStore`. (#23)
- **Core**: Added cryptographic utilities: `generateEncryptionKey`, `exportEncryptionKey`, `importEncryptionKey`, `resolveCryptoKey`, `encryptData`, `decryptData`, and `isEncryptedPayload`. (#23)
- **Core**: Added `EncryptionKeyInput` and `EncryptedPayload` type definitions, supporting native `CryptoKey`, raw `Uint8Array`, and PBKDF2 passphrase derivation. (#23)
- **Core**: Integrated encryption into storage adapters for both `document` and `collection` storage modes with fresh 12-byte random IVs and tamper-detection verification. (#23)
- **React & Vue**: Added `encryptionKey` pass-through to `useSync` hook and composable options. (#23)
- **Docs**: Added comprehensive "Encryption at Rest (AES-GCM)" guide detailing architecture, zero-knowledge threat model, key management guidelines, and performance benchmarks across 1KB–1MB payloads. (#23)
- **Core**: Added outbox audit trail feature enabled via `retainSyncedEntries: true` configuration, automatically moving synced mutations to a dedicated `outbox_archive` IndexedDB object store instead of permanently deleting them. (#24)
- **Core**: Added `getArchivedOutbox(limit?)` and `clearArchivedOutbox(options?)` store methods for inspecting mutation history and enforcing retention policies. (#24)
- **Core**: Added `ArchivedOutboxEntry` type definition and upgraded internal database schema to version 4 with automatic backwards-compatible migration. (#24)
- **React & Vue**: Added `retainSyncedEntries` option pass-through to `useSync` hook and composable controllers. (#24)
- **Docs**: Added real-world Kanban example, scaling & performance guide, and multi-language backend integration guides (Node.js, Go, Python, Java, C#) supporting both traditional REST `PUT` and granular JSON Patch sync. (#65)

### Upgrade

```bash
npm install @syncraft-labs/core@0.8.0 @syncraft-labs/react@0.8.0 @syncraft-labs/vue@0.8.0
```

---

## [0.7.1] — 2026-10-15

> **Focus**: Security hardening against prototype pollution, modular decomposition of React and Vue adapters (< 150 LOC per file), Astro v7 and Starlight v0.42 docs upgrade with Mermaid diagram support. Zero breaking changes.

### Security

- **Core**: Hardened `applyPatches` and proxy object/array handlers against prototype pollution vulnerabilities by strictly validating and rejecting `__proto__`, `constructor`, and `prototype` keys during state mutation.

### Refactored

- **React**: Decomposed `use-sync.ts` into modular, single-responsibility modules: `controller.ts`, `use-network.ts`, `use-sync-suspense.ts`, and streamlined `use-sync.ts` (all source files < 150 LOC).
- **Vue**: Decomposed `use-sync.ts` into modular subcomponents: `controller.ts`, `use-network.ts`, and streamlined `use-sync.ts` (all source files < 150 LOC).
- **Docs**: Modularized `PlaygroundInner.tsx` into isolated subcomponents (`TaskHeader.tsx`, `TaskInput.tsx`, `TaskItem.tsx`, `TaskList.tsx`) with scoped CSS modules.

### Documentation & Infrastructure

- **Docs**: Upgraded documentation framework to Astro v7 and Starlight v0.42.
- **Docs**: Integrated client-side Mermaid diagram rendering via `astro-mermaid` and inline SVG rendering.
- **Chore**: Sanitized typography across documentation, build configs, and test suites (standardized to hyphens and aligned draft updater JSDoc references).

### Upgrade

```bash
npm install @syncraft-labs/core@0.7.1 @syncraft-labs/react@0.7.1 @syncraft-labs/vue@0.7.1
```

---

## [0.7.0] — 2026-10-12

> **Focus**: Observability lifecycle hooks, DevTools inspection hook, selector-based reactivity, atomic IndexedDB persistence, and structured logging. Zero breaking changes.

### Added

- **Core**: Added `onSyncStart`, `onSyncSuccess`, and `onSyncError` lifecycle hooks to track background synchronization events. (#20)
- **Core**: Added `onRollback` callback to track local persistence failures that trigger state rollbacks. (#60)
- **Core**: Exposed `window.__SYNCRAFT_DEVTOOLS__` globally for active store inspection in developer extensions. (#21)
- **Core**: Structured redirectable logging via `logger` in `SyncStoreConfig` and `BaseControllerOptions`, replacing hardcoded console logs. (#22)
- **React & Vue**: Added `selector` parameter to `useSync` configuration for fine-grained reactivity and memoization, resolving over-rendering issues on large state trees. (#59)

### Fixed

- **Core**: Refactored IndexedDB persistence layer (`persistState`) to execute `state` and `outbox` updates within a single atomic transaction, preventing storage race conditions. (#58)
- **Core**: Background sync polling loops now cleanly halt without infinite exponential backoff when receiving non-retryable 4xx Client Errors. (#58)
- **Vue**: Replaced `onUnmounted` with `onScopeDispose` for safer listener cleanup, preventing memory leaks in SSR and suspense boundaries. (#59)

### Upgrade

```bash
npm install @syncraft-labs/core@0.7.0 @syncraft-labs/react@0.7.0 @syncraft-labs/vue@0.7.0
```

---

## [0.6.0] — 2026-09-15

> **Focus**: Pluggable conflict resolution strategies, cross-browser storage quota recovery, and long-term CRDT architectural roadmap. Zero breaking changes.

### Added

- **Core**: Added pluggable conflict resolution engine (`resolveConflict`) supporting `"lastWriteWins"` (default) and `"custom"` three-way merge algorithms. (#17)
- **Core**: Added `applyRemoteState(remote)` method on `BaseStoreController` for applying server push, WebSocket, or polling updates with automatic local patch reconciliation. (#17)
- **Core**: Added conflict resolution types: `ConflictStrategy`, `ConflictInfo<T>`, `ConflictResolver<T>`, and `ConflictResolvedInfo`.
- **Core**: Added `conflictStrategy`, `resolver`, and `onConflictResolved` configuration options to `BaseSyncStoreConfig`.
- **React**: Exposed `conflictStrategy`, `resolver`, and `onConflictResolved` options in `UseSyncOptions<T>`, and exposed `applyRemoteState(remote)` action in `UseSyncReturn<T>`.
- **Vue**: Exposed `conflictStrategy`, `resolver`, and `onConflictResolved` options in `UseSyncOptions<T>`, and exposed `applyRemoteState(remote)` action in `UseSyncReturn<T>`.
- **Docs**: Added dedicated "Conflict Resolution" guide with comprehensive three-way merge, WebSocket, and real-time synchronization patterns.
- **Docs**: Published RFC-001 evaluating CRDTs vs JSON Patches and specifying the post-v1.0 optional plugin architecture. (#18)
- **Core**: Added `onQuotaExceeded` configuration callback option to `BaseSyncStoreConfig` for receiving storage quota exhaustion telemetry. (#19)
- **Core**: Added `isQuotaExceededError()` cross-browser utility and `withQuotaGuard` storage wrapper to automatically detect IndexedDB quota limits and rollback optimistic state. (#19)
- **Core**: Added `QuotaExceededInfo` and `QuotaExceededHandler` type definitions. (#19)
- **React**: Exposed `onQuotaExceeded` option in `UseSyncOptions<T>`, and exported `isQuotaExceededError` utility. (#19)
- **Vue**: Exposed `onQuotaExceeded` option in `UseSyncOptions<T>`, and exported `isQuotaExceededError` utility. (#19)
- **Docs**: Added dedicated "Storage Quota Handling" guide covering browser disk thresholds, error handling, telemetry, and mitigation strategies. (#19)

### Fixed

- **Core**: Raw `QuotaExceededError` DOMExceptions during IndexedDB writes or outbox pushes are now gracefully intercepted, optimistic in-memory state is automatically rolled back, and errors are normalized into typed `SyncraftError` (`source: "store"`, `retryable: false`). (#19)

### Removed

- **Core**: Removed misleading `"crdt"` keyword from `packages/core/package.json` package metadata. (#18)

### Upgrade

```bash
npm install @syncraft-labs/core@0.6.0 @syncraft-labs/react@0.6.0 @syncraft-labs/vue@0.6.0
```

---

## [0.5.0] — 2026-09-08

> **Focus**: Native Map and Set support in draft state, explicit unsupported-type detection, adapter reliability overhaul, and patch-correctness proofs.

### Added

- **Core**: Added Map and Set support in draft state with dedicated proxy handlers. Map operations (`set`, `delete`, `clear`) and Set operations (`add`, `delete`, `clear`) now generate granular patches reusing `replace`/`add`/`remove` with `$entries` and `$values` path conventions (keys/values restricted to `string | number`). Hybrid `structuredClone` + fallback preserves `Date`/`Map`/`Set` for `applyPatches`. (#13)
- **Core**: Added `fast-check` for property-based testing of Map and Set patch reversibility.
- **Core**: Added `SyncraftError` class extending `Error` with structured metadata (`source: "sync" | "fetch" | "hydration" | "store"`, `retryable: boolean`, and `cause`), plus `toSyncraftError()` normalization helper. Exported from `@syncraft-labs/core`, `@syncraft-labs/react`, and `@syncraft-labs/vue`.
- **React & Vue**: Refactored `useSync` lifecycle with singleton `StoreController` per store key. Deduplicates hydration, initial fetch, and background sync loops across multiple components sharing a storage key. (#38)
- **React & Vue**: Added in-flight sync loop mutex and single-snapshot compaction (`compactOutbox(rawOutbox)`) to prevent outbox re-read windows and overlapping reconnect push race conditions. (#39)
- **React & Vue**: Added reactive options support and fixed cross-clearing bug where background sync success previously cleared unrelated fetch or hydration errors. (#40)
- **React & Vue**: Clarified and documented error contracts: `update()` operates as fire-and-forget (swallowing errors into `error` state), while `refetch()` throws on failure for imperative error handling while setting `error` state. (#40)
- **React**: Fixed `useSyncSuspense` infinite throw loop upon hydration rejection by caching errors, throwing directly to Error Boundaries, and guarding against `undefined` data. (#41) Added full `useSyncSuspense` test suite.
- **Core**: Added `validateStateShape()` utility for explicit detection of unsupported types (Date, Map, Set, custom class instances, RegExp, etc.) in state trees. Date objects emit a development-mode warning guiding developers toward ISO strings or timestamps; all other unsupported types throw an explicit Error with the exact property path and constructor name. Integrated into `createSyncStore`, `produceWithPatches`, `hydrate()`, and `BroadcastChannel` synchronization in development mode (zero production overhead).
- **Core**: Added and exported `isUnsupportedType()` utility for querying whether a value is unsupported for state persistence and proxy drafting.
- **Core**: Exported `validateStateShape` and `isUnsupportedType` from `@syncraft-labs/core`.
- **Core**: Added general property-based test suite (`property.test.ts`) asserting `applyPatches(base, patches)` equals `nextState` and inverse-patch reversibility over 1,000 randomized iterations per run. Fixed `markChanged` parent propagation for repeated mutations to the same path. (#15)
- **Core**: Optimized array `shallowCopy` to use `target.slice()` with benchmark coverage and `ADR-001` decision record; added `Map`/`Set` parent-copy guards in `markChanged`. (#16)

---

## [0.4.2] — 2026-08-22

### Security

- **Core**: Evicted PolinRider malware artifacts from all build configurations, core assets, and package entry points.
- **Project**: Conducted a full build integrity audit from an isolated, verified clean environment.
- **Infrastructure**: Hardened account security by rotating all internal NPM publishing tokens and enforcing mandatory Two-Factor Authentication (2FA) for all subsequent package releases.

---

## [0.4.1] — 2026-08-22 (Withdrawn)

> [!CAUTION]
> This version was compromised by a supply-chain attack associated with the PolinRider malware campaign, which injected obfuscated information-stealing code via extensive whitespace padding. It has been deprecated on the npm registry and pulled from active distribution. Do not install or depend on this version.

---

## [0.4.0] — 2026-08-21

### Changed

- **BREAKING (Core)**: `OutboxEntry<T>` no longer includes a `snapshot` field. Outbox entries now store only `patches` and `inversePatches`, reducing storage size by >80% for large state. If your `pusher` function relied on `entry.snapshot`, use `store.getSnapshot()` instead or reconstruct state via the new `applyPatches()` utility.

### Added

- **Core**: Added circular reference detection during state proxy traversal, draft mutations, and store hydration in development mode. Throws an explicit `Error` with the property path (e.g., `Circular reference detected at path "a.b.self"`) to prevent infinite recursion and browser hangs, while preserving full support for acyclic shared DAG (diamond) references.
- **Core**: Exported `assertNoCycles` utility function from `@syncraft-labs/core`.
- **Core**: Added deep-freeze protection for in-memory state in development mode (`NODE_ENV !== "production"`). State returned by `store.getSnapshot()`, `store.get()`, `store.hydrate()`, and subscriber callbacks is recursively frozen via `Object.freeze()` to detect and prevent accidental direct state mutations outside `store.set()`. Production builds incur zero runtime overhead.
- **Core**: Exported `deepFreeze` utility function from `@syncraft-labs/core`.
- **Core**: Added `overflowStrategy: "reject" | "dropOldest" | "forceFlush"` configuration option to `createSyncStore` (default `"reject"`). Configures store behavior when `maxOutboxSize` is reached. `"dropOldest"` drops the oldest entry with a warning; `"forceFlush"` invokes the `onOverflow` callback to attempt a sync before deciding whether to write or reject.
- **Core**: Added `onOverflow` callback option to `createSyncStore` to receive outbox overflow event details (`OutboxOverflowInfo`).
- **Core**: Exported `OutboxOverflowStrategy` and `OutboxOverflowInfo` types from `@syncraft-labs/core`.
- **React**: Exposed `overflowStrategy`, `onOverflow`, and `maxOutboxSize` in `UseSyncOptions`.
- **Vue**: Exposed `overflowStrategy`, `onOverflow`, and `maxOutboxSize` in `UseSyncOptions`.
- **Core**: Added `compactOutbox()` method to `SyncStore` and standalone `compactOutbox()` utility function. Merges consecutive mutations to the same state path into a single outbox entry (last-write-wins), reducing pusher request count and payload size. Called automatically by React/Vue sync hooks before each push.
- **Core**: Added `applyPatches<T>(base, patches)` utility function for applying JSON patches to a state object. Exported from `@syncraft-labs/core`.
- **Core**: Added `storageMode: "document" | "collection"` configuration option to `createSyncStore`. In `"collection"` mode (requires `idField`), state formatted as `Record<string, Entity>` is stored per-entity in IndexedDB. Mutating single entities writes only the updated entity records to IndexedDB rather than rewriting the entire state dataset.
- **React**: Exposed `storageMode` and `idField` in `UseSyncOptions`.
- **Vue**: Exposed `storageMode` and `idField` in `UseSyncOptions`.

---

## [0.3.0] — 2026-08-02

### Changed

- **Core**: Replaced `immer` dependency with a custom, lightweight proxy-based implementation to reduce bundle size and improve enterprise integration.
- **Types**: Changed the generic state constraint in `createSyncStore` and hooks from `T extends object` to `T extends Record<string, unknown> | any[]` (enforced via types vs interfaces for stricter plain-object adherence) to prevent runtime persistence failures with non-serializable objects like `Map` or `Set` in IndexedDB.
- **Docs**: Migrated documentation site from Docusaurus to Astro Starlight to resolve indexing issues with zero-JS static output, and updated all content to reflect v0.3.0 API changes.

---

## [0.2.1] — 2026-07-20

### Changed

- **Docs**: Restructured the Docusaurus documentation site with dedicated *Core Concepts* and *Getting Started* pages.
- **Docs**: Added 7 comprehensive **Production Guides** (SSR, Architecture, Error Handling, Sync Strategies, Cross-Tab Sync, and Testing).
- **Docs**: Revamped `README.md` for all packages with professional layouts, badges, and SEO metadata.

### Fixed

- **Docs**: Resolved broken links on the documentation site during Docusaurus builds.

---

## [0.2.0] — 2026-07-13

### Added

- **React**: Added `<SyncraftProvider>` and `useStoreRegistry()` hooks to enforce a Context-based Store Registry. This guarantees isolated state across requests and completely prevents state/data leaks in Server-Side Rendering (SSR) environments like Next.js and Remix.
- **Vue**: Added `createSyncraft()` plugin to provide a reactive store registry at the application level via `app.provide` and `inject`. This makes the library fully compatible with Nuxt.js and other Vue SSR architectures.
- **Docs**: Added `useSyncSuspense` usage guide and Provider configurations in documentation.

### Changed

- **BREAKING (React)**: `useSync` and `useSyncSuspense` now throw an error if used outside a `<SyncraftProvider>`. You must wrap your application root with `<SyncraftProvider>`.
- **BREAKING (Vue)**: `useSync` now throws an error if the Vue app has not installed the Syncraft plugin. You must run `app.use(createSyncraft())` in your main entry file.
- **Internal**: Refactored the core singleton logic to no longer rely on a global module-level `Map`. The registry is now safely bound to the component tree context.

### Fixed

- Fatal data leakage bug where state from one user could bleed into another user's request during Server-Side Rendering (SSR).

---

## [0.1.1] — 2026-07-11

### Changed

- Refactored documentation structure to simplify content to Intro, React, and Vue guides.
- Merged the standalone Vite playground application directly into the Docusaurus documentation as a custom page (`/playground`).
- Migrated playground styles from Tailwind CSS to CSS Modules for better compatibility with Docusaurus.
- Updated documentation navigation, sidebar, and footer to reflect the new structure.

### Removed

- Removed standalone `apps/playground` workspace.
- Removed unused Docusaurus template components (`HomepageFeatures`, `markdown-page.mdx`).
- Removed `core.md`, `contributing.md`, and `publishing.md` from the documentation sidebar (content is preserved in `intro.md` or root repository files).

---

## [0.1.0] — 2026-06-29

### Added

#### @syncraft-labs/core

- `createSyncStore<T>()` factory — the heart of Syncraft Labs
- IndexedDB persistence layer with `idb` (separate `state` and `outbox` stores)
- Proxy-based mutations via `produceWithPatches` (captures patches + inverse patches)
- Optimistic updates with automatic rollback on persistence failure
- Outbox queue: append-only log of pending mutations for eventual sync
- Outbox size limit (`maxOutboxSize`, default 1000) to prevent unbounded growth
- `hydrate()` for IndexedDB cold-start loading
- `getSnapshot()` synchronous fast-path for `useSyncExternalStore`
- `subscribe()` for listener-based reactivity
- `destroy()` for clean resource cleanup

#### @syncraft-labs/react

- `useSync<T>(key, options)` hook — primary React integration
- `useSyncExternalStore` for tearing-safe subscriptions
- Auto-hydration from IndexedDB on mount
- Background sync loop with exponential backoff (1s → 60s max)
- `fetcher` support for initial remote data loading
- `pusher` support for background outbox draining
- `refetch()` for pull-to-refresh
- `isHydrating`, `isSyncing`, `isOffline`, `error` reactive states
- Network online/offline tracking with immediate sync on reconnect
- Singleton store registry (multiple components share one store per key)
- `destroyStore(key)` for manual cleanup

#### @syncraft-labs/vue

- `useSync<T>(key, options)` composable — primary Vue 3 integration
- `shallowRef` for state (avoids deep reactivity on proxy-managed objects)
- Auto-hydration from IndexedDB on mount via `onMounted`
- Background sync loop with exponential backoff
- `fetcher` / `pusher` support (same as React)
- `refetch()` for pull-to-refresh
- All reactive states as Vue `Ref` / `ShallowRef`
- Network online/offline tracking
- Singleton store registry
- Clean unmount via `onUnmounted`

#### Infrastructure

- Turborepo monorepo with `packages/*` and `apps/*` workspaces
- tsup build (ESM + CJS dual output with `.d.ts` declarations)
- Vitest test suite with `fake-indexeddb`
- Strict TypeScript config (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, etc.)
- Playground app (React + Vite)
