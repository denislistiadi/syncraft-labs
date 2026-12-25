import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    crypto: "src/crypto/index.ts",
  },
  format: ["esm", "cjs"],
  dts: true,
  splitting: false,
  sourcemap: true,
  clean: true,
  treeshake: true,
  minify: false,
  // External dependencies (idb) remain external, core modules are bundled for distribution.
  external: [],
});
