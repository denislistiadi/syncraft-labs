// @vitest-environment node

/**
 * Server-side rendering tests for the React `useSync` hook.
 *
 * These run in a real Node environment (no jsdom) so `navigator.onLine` is
 * `undefined`, matching Node 21+/24 server runtimes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import { useSync, SyncraftProvider, _resetRegistry } from "../index.js";
import { useStoreRegistry, type StoreRegistry } from "../provider.js";

type TestState = {
  count: number;
  items: string[];
};

const registries: StoreRegistry[] = [];

function trackRegistry(): StoreRegistry {
  const registry = useStoreRegistry();
  registries.push(registry);
  return registry;
}

beforeEach(() => {
  // The controller constructor reads an in-memory snapshot during setup, which
  // is expected to warn before hydration. Keep the SSR test output clean.
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  for (const registry of registries.splice(0)) {
    _resetRegistry(registry);
  }
  vi.restoreAllMocks();
});

describe("useSync SSR", () => {
  it("renders without a selector on the server", () => {
    function Probe() {
      trackRegistry();
      const { data, isOffline, isHydrating, isSyncing } = useSync<TestState>(
        "ssr-react-basic",
        { initialState: { count: 7, items: ["server"] } },
      );

      return (
        <div
          data-has-data={String(data !== undefined)}
          data-offline={String(isOffline)}
          data-hydrating={String(isHydrating)}
          data-syncing={String(isSyncing)}
        />
      );
    }

    const html = renderToString(
      <SyncraftProvider>
        <Probe />
      </SyncraftProvider>,
    );

    expect(html).toContain('data-has-data="false"');
    expect(html).toContain('data-offline="false"');
    expect(html).toContain('data-hydrating="true"');
    expect(html).toContain('data-syncing="false"');
  });

  it("renders with a selector using selector(undefined) as the server snapshot", () => {
    const selectorInputs: Array<TestState | undefined> = [];

    function Probe() {
      trackRegistry();
      const { data, isOffline } = useSync<TestState, number>(
        "ssr-react-selector",
        {
          initialState: { count: 99, items: ["server"] },
          selector: (state) => {
            selectorInputs.push(state);
            return state?.count ?? -1;
          },
        },
      );

      return <div data-count={data} data-offline={String(isOffline)} />;
    }

    const html = renderToString(
      <SyncraftProvider>
        <Probe />
      </SyncraftProvider>,
    );

    expect(html).toContain('data-count="-1"');
    expect(html).toContain('data-offline="false"');
    expect(selectorInputs.length).toBeGreaterThan(0);
    expect(selectorInputs.every((state) => state === undefined)).toBe(true);
  });

  it("keeps provider registries isolated across independent server renders", () => {
    function Probe({ count }: { count: number }) {
      trackRegistry();
      useSync<TestState>("ssr-react-isolation", {
        initialState: { count, items: [] },
      });
      return <div />;
    }

    renderToString(
      <SyncraftProvider>
        <Probe count={1} />
      </SyncraftProvider>,
    );
    renderToString(
      <SyncraftProvider>
        <Probe count={2} />
      </SyncraftProvider>,
    );

    expect(registries).toHaveLength(2);
    const firstRegistry = registries[0];
    const secondRegistry = registries[1];

    expect(firstRegistry).not.toBe(secondRegistry);
    expect(firstRegistry!.get("ssr-react-isolation")).not.toBe(
      secondRegistry!.get("ssr-react-isolation"),
    );
  });
});
