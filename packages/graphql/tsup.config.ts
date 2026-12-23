import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts", "src/macros.ts", "src/pull.ts"],
  format: ["cjs", "esm"],
  dts: !process.env.TYPESUGAR_SKIP_DTS,
  sourcemap: true,
  clean: true,
  external: [
    "typescript",
    "graphql",
    "@graphql-typed-document-node/core",
    "@typesugar/core",
    "@typesugar/schema-provider",
  ],
});
