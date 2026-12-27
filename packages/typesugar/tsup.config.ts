import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    core: "src/core.ts",
    instances: "src/instances.ts",
    transformer: "src/transformer.ts",
    vite: "src/vite.ts",
    webpack: "src/webpack.ts",
    esbuild: "src/esbuild.ts",
    rollup: "src/rollup.ts",
    rolldown: "src/rolldown.ts",
    tsup: "src/tsup.ts",
    cli: "src/cli.ts",
    register: "src/register.ts",
  },
  format: ["cjs", "esm"],
  dts: true,
  sourcemap: true,
  clean: true,
  external: [
    "typescript",
    "@typesugar/core",
    "@typesugar/macros",
    "@typesugar/transformer",
    "unplugin-typesugar",
    // Type-only: the derive markers' typeclass aliases (src/derive-markers.ts).
    // src/instances.ts loads it at run time, with the project's other copy of it if there is one.
    "@typesugar/std",
    "tsup",
  ],
});
