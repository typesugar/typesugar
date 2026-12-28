import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts", "src/macros.ts", "src/graphology.ts"],
  format: ["cjs", "esm"],
  dts: true,
  sourcemap: true,
  clean: true,
  external: [
    "typescript",
    "@typesugar/core",
    "@typesugar/std",
    "@typesugar/collections",
    "@typesugar/typeclass",
    "graphology",
    "graphology-types",
  ],
});
