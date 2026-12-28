import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts", "src/immutable.ts"],
  format: ["cjs", "esm"],
  dts: true,
  sourcemap: true,
  clean: true,
  external: ["typescript", "@typesugar/std", "@typesugar/typeclass", "immutable"],
});
