import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    "macros/index": "src/macros/index.ts",
  },
  format: ["cjs", "esm"],
  // tsup sets `baseUrl`, which TypeScript 6 reports as deprecated.
  dts: { compilerOptions: { ignoreDeprecations: "6.0" } },
  sourcemap: true,
  clean: true,
  external: ["@typesugar/core", "@typesugar/macros", "typescript"],
});
