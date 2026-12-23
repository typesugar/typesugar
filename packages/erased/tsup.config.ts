import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    macros: "src/macros.ts",
  },
  format: ["cjs", "esm"],
  dts: true,
  sourcemap: true,
  clean: true,
  external: ["typescript", "@typesugar/core", "@typesugar/macros"],
});
