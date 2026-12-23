import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts", "src/macros.ts", "src/syntax.ts", "src/refined.ts"],
  format: ["cjs", "esm"],
  dts: true,
  sourcemap: true,
  clean: true,
  external: ["typescript", "@typesugar/core", "@typesugar/type-system"],
});
