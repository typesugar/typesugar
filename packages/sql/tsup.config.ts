import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    macros: "src/macros.ts",
    pg: "src/drivers/pg.ts",
    mysql2: "src/drivers/mysql2.ts",
    "better-sqlite3": "src/drivers/better-sqlite3.ts",
    "node-sqlite": "src/drivers/node-sqlite.ts",
    pglite: "src/drivers/pglite.ts",
    kysely: "src/query-builders/kysely.ts",
    drizzle: "src/query-builders/drizzle.ts",
  },
  format: ["cjs", "esm"],
  dts: true,
  sourcemap: true,
  clean: true,
  external: ["typescript", "@typesugar/core", "@typesugar/macros"],
});
