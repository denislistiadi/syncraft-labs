// @vitest-environment node

/**
 * Server-side rendering tests for the Vue `useSync` composable.
 *
 * These run in a real Node environment (no jsdom) so `navigator.onLine` is
 * `undefined`, matching Node 21+/24 server runtimes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSSRApp, defineComponent, h, inject } from "vue";
import { renderToString } from "vue/server-renderer";
import { createSyncraft, useSync, _resetRegistry } from "../index.js";
import { SyncraftRegistryKey, type StoreRegistry } from "../plugin.js";

type TestState = {
  count: number;
  items: string[];
};

const registries: StoreRegistry[] = [];

beforeEach(() => {
  // The Vue composable reads an in-memory snapshot during setup, which is
  // expected to warn before hydration. Keep the SSR test output clean.
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  for (const registry of registries.splice(0)) {
    _resetRegistry(registry);
  }
  vi.restoreAllMocks();
});

function trackInjectedRegistry(): StoreRegistry | undefined {
  const registry = inject(SyncraftRegistryKey);
  if (registry) registries.push(registry);
  return registry;
}

describe("useSync SSR (Vue)", () => {
  it("renders without a selector and reports online when navigator.onLine is undefined", async () => {
    let observed:
      | { data: TestState | undefined; isOffline: boolean; isHydrating: boolean }
      | undefined;

    const App = defineComponent({
      setup() {
        trackInjectedRegistry();
        const { data, isOffline, isHydrating } = useSync<TestState>(
          "ssr-vue-basic",
          { initialState: { count: 3, items: ["server"] } },
        );

        observed = {
          data: data.value,
          isOffline: isOffline.value,
          isHydrating: isHydrating.value,
        };

        return () =>
          h("div", {
            "data-has-data": String(data.value !== undefined),
            "data-offline": String(isOffline.value),
            "data-hydrating": String(isHydrating.value),
          });
      },
    });

    const app = createSSRApp(App);
    app.use(createSyncraft());
    const html = await renderToString(app);

    expect(html).toContain('data-has-data="false"');
    expect(html).toContain('data-offline="false"');
    expect(html).toContain('data-hydrating="true"');
    expect(observed?.data).toBeUndefined();
    expect(observed?.isOffline).toBe(false);
    expect(observed?.isHydrating).toBe(true);
  });

  it("renders with a selector using selector(undefined) as the server snapshot", async () => {
    const selectorInputs: Array<TestState | undefined> = [];

    const App = defineComponent({
      setup() {
        trackInjectedRegistry();
        const { data, isOffline } = useSync<TestState, number>(
          "ssr-vue-selector",
          {
            initialState: { count: 42, items: ["server"] },
            selector: (state) => {
              selectorInputs.push(state);
              return state?.count ?? -1;
            },
          },
        );

        return () =>
          h("div", {
            "data-count": String(data.value),
            "data-offline": String(isOffline.value),
          });
      },
    });

    const app = createSSRApp(App);
    app.use(createSyncraft());
    const html = await renderToString(app);

    expect(html).toContain('data-count="-1"');
    expect(html).toContain('data-offline="false"');
    expect(selectorInputs.length).toBeGreaterThan(0);
    expect(selectorInputs.every((state) => state === undefined)).toBe(true);
  });

  it("keeps app registries isolated across independent server renders", async () => {
    const key = "ssr-vue-isolation";

    const renderProbe = async (count: number): Promise<StoreRegistry | undefined> => {
      let registry: StoreRegistry | undefined;

      const App = defineComponent({
        setup() {
          registry = trackInjectedRegistry();
          useSync<TestState>(key, { initialState: { count, items: [] } });
          return () => h("div");
        },
      });

      const app = createSSRApp(App);
      app.use(createSyncraft());
      await renderToString(app);
      return registry;
    };

    const firstRegistry = await renderProbe(1);
    const secondRegistry = await renderProbe(2);

    expect(firstRegistry).not.toBe(secondRegistry);
    expect(firstRegistry!.get(key)).not.toBe(secondRegistry!.get(key));
  });
});
