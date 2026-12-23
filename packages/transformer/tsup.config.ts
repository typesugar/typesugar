import { defineConfig } from "tsup";
import * as fs from "fs";
import * as path from "path";

/** The published workspace packages' versions, which `typesugar create` installs. */
const packagesDir = path.join(__dirname, "..");
const packageVersions = Object.fromEntries(
  fs
    .readdirSync(packagesDir)
    .map((dir) => path.join(packagesDir, dir, "package.json"))
    .filter((manifest) => fs.existsSync(manifest))
    .map((manifest) => JSON.parse(fs.readFileSync(manifest, "utf-8")))
    .filter((pkg) => !pkg.private)
    .map((pkg) => [pkg.name, pkg.version])
);

export default defineConfig([
  {
    entry: {
      index: "src/index.ts",
      "macro-loader": "src/macro-loader.ts",
      cli: "src/cli.ts",
      init: "src/init.ts",
      doctor: "src/doctor.ts",
      create: "src/create.ts",
      "ai-context": "src/ai-context.ts",
      "language-service": "src/language-service.ts",
      pipeline: "src/pipeline.ts",
      "virtual-host": "src/virtual-host.ts",
      "position-mapper": "src/position-mapper.ts",
      "source-map-utils": "src/source-map-utils.ts",
      cache: "src/cache.ts",
      profiling: "src/profiling.ts",
      "dts-transform": "src/dts-transform.ts",
      "dts-transform-cli": "src/dts-transform-cli.ts",
      // Node loader: `register` and `register-hooks` bundle only the light
      // hook plumbing; `node-loader-compile` (the pipeline) is required lazily.
      register: "src/register.ts",
      "register-hooks": "src/register-hooks.ts",
      "node-loader-compile": "src/node-loader-compile.ts",
    },
    format: ["cjs", "esm"],
    dts: !process.env.TYPESUGAR_SKIP_DTS,
    sourcemap: true,
    clean: true,
    splitting: false,
    external: ["typescript", "@typesugar/core", "@typesugar/macros"],
    define: { TYPESUGAR_PACKAGE_VERSIONS: JSON.stringify(packageVersions) },
    cjsInterop: true,
    shims: true,
  },
  // Fully self-contained CJS bundle for VS Code extension ts-plugin
  {
    entry: { "language-service-bundled": "src/language-service.ts" },
    format: ["cjs"],
    dts: false,
    sourcemap: true,
    clean: false,
    splitting: false,
    external: ["typescript"],
    noExternal: [/.*/],
    cjsInterop: true,
    shims: true,
  },
]);
