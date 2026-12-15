# Syncraft Kanban — v0.9.0 reference app

A two-framework Kanban board that dogfoods `@syncraft-labs/core`,
`@syncraft-labs/react`, and `@syncraft-labs/vue` against a real HTTP API. React
is served at `/` and Vue at `/vue.html`; both share the same board, IndexedDB
storage key, and sync semantics.

The app is intentionally small, but it exercises the parts of Syncraft that are
hard to trust from unit tests alone: optimistic writes, durable offline queues,
idempotent pushes, SSE fan-out, conflict rebasing, and cross-tab updates.

## Live demo

- React: <https://syncraft-demo-web.onrender.com/>
- Vue: <https://syncraft-demo-web.onrender.com/vue.html>

Append `?board=<id>` to either entry for an isolated board. The free Render API
can take up to a minute to wake. Field-test results are in the
[report](../../docs/field-testing-report.md).

## Stack

| Layer | Technology |
| --- | --- |
| UI | React 19 and Vue 3.5, one shared CSS file |
| Local state | `@syncraft-labs/core` via `useSync` / `useSync` composable |
| API | Hono on Node 24 |
| Database | libSQL/SQLite locally, Turso in production |
| Build | Vite 7 with React and Vue entries |
| Browser tests | Playwright (Chromium locally; Chromium, WebKit, Firefox live) |

## Run locally

From the repository root:

```bash
npm install
npm run demo:dev
```

That starts the API on `http://localhost:8787` and Vite on
`http://localhost:5173`:

- React: <http://localhost:5173/>
- Vue: <http://localhost:5173/vue.html>
- API health: <http://localhost:8787/health>

You can also run the processes separately:

```bash
npm run dev --workspace @syncraft-labs/demo-api
npm run dev --workspace @syncraft-labs/demo-web
```

Vite proxies `/api` and `/health` to port 8787, so the default configuration
needs no environment variables. Set `VITE_API_URL` to an absolute API origin
when the API is not behind the proxy. See `.env.example`.

Each board is addressed with `?board=<id>`; the default is `demo`. Use a fresh
ID when you want an isolated seed board for manual testing.

## What to try

1. Add a card, drag it between columns, or use the arrow controls on touch.
2. Open **Test Lab → Offline**, add a card, then switch back online and watch
   the outbox drain.
3. Open React and Vue in two tabs on the same board and edit from both.
4. Open **Devtools** to inspect pushes, duplicates, failures, latency, and the
   event log.
5. Use **Reset** to restore the server seed, or **Clear local cache** to delete
   this origin's IndexedDB and reload from the API.

## How the sync path works

- State shape: `{ columns: [{ id, title, cardIds }], cards: Record<string, Card> }`.
- Both frameworks use the same `storageKey` (`syncraft-kanban-demo-v1`) and the
  options in `src/shared/store.ts`.
- Each tab gets a client ID in `sessionStorage`, so SSE updates from other tabs
  are not filtered out.
- The client sends an `X-Idempotency-Key` derived from the outbox timestamp and
  patches. A duplicate retry returns the current board with `duplicate: true`.
- The sync endpoint returns per-entry `results` acknowledgements. The pusher
  returns them to the store, so rejected entries are handled by the ack loop
  instead of failing the whole push.
- A stale `baseVersion` returns `409` with `currentVersion` and `state`; the
  pusher adopts the server version and returns `retry` acknowledgements for the
  batch.
- Push requests use no automatic transport retries; pull requests keep two
  retries to tolerate Render wakeups.
- Remote updates are rebased on top of pending outbox patches with the custom
  resolver. Replayed adds are normalized so a card cannot appear twice.
- SSE events update the client's known version, with reset events forcing the
  version back to the server value even when it decreases. `pendingCount` from
  `useSync` is shown in the header and Devtools panel while the outbox is
  non-empty.
- SSE events carry `updatedBy`; clients ignore their own events to avoid echo
  duplicates.

## Tests

```bash
npm run demo:typecheck
npm run demo:build
npm run demo:test      # API integration tests
npm run demo:e2e       # Playwright: React, Vue, sync, recovery
```

Against a deployed environment:

```bash
E2E_WEB_URL=https://... E2E_API_URL=https://... npm run demo:e2e:live
WEB_URL=https://... API_URL=https://... npm run demo:smoke:live
```

`demo:e2e:live` reuses the same Playwright specs with a live config. Add
`E2E_BROWSERS=chromium,webkit,firefox` to run all three desktop engines.
`demo:smoke:live` checks health, seed, idempotent sync, stats, SSE, CORS, and
both HTML entries, then prints the board stats.

The local Playwright suite starts the API and Vite automatically, uses a
temporary SQLite database, and covers:

- create/edit/move/delete parity for React and Vue
- mobile reorder and column-crossing controls
- offline queue and reconnect
- SSE between separate React and Vue contexts
- duplicate prevention when two tabs share IndexedDB
- reset and clear-local-cache recovery

## Layout

```text
apps/demo-web/
  src/react/       React entry and components
  src/vue/         Vue entry and SFCs
  src/shared/      board model, API client, SSE, log, config
  src/styles.css   shared responsive styling
  e2e/             Playwright specs and helpers
```

## Constraints

This is a demo, not a production service. There is no auth or per-user board
ownership, every visitor to a board ID sees the same state, and the free Render
API sleeps after inactivity. See the [runbook](../../docs/demo-runbook.md) for
deployment and the [field-testing plan](../../docs/field-testing-plan.md) for
the browser matrix.
