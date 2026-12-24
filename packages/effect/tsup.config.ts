import { defineConfig } from "tsup";
import { exportLet } from "../../scripts/tsup-export-let.js";

export default defineConfig({
  entry: { index: "src/index.ts", macros: "src/macros.ts", "syntax/do": "src/syntax/do.ts" },
  format: ["cjs", "esm"],
  dts: true,
  sourcemap: true,
  clean: true,
  plugins: [exportLet()],
  external: [
    "typescript",
    "@typesugar/core",
    "@typesugar/std",
    "@typesugar/testing",
    "@typesugar/type-system",
    "effect",
  ],
});
