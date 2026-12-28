import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    macros: "src/macros.ts",
    typebox: "src/libraries/typebox.ts",
    "sinclair-typebox": "src/libraries/sinclair-typebox.ts",
  },
  format: ["cjs", "esm"],
  dts: true,
  sourcemap: true,
  clean: true,
  external: [
    "typescript",
    "@typesugar/core",
    "@typesugar/fp",
    "@typesugar/macros",
    "@typesugar/macros/runtime",
    "@typesugar/typeclass",
  ],
});
