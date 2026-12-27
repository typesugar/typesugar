import { defineConfig } from "vitest/config";
import typesugar from "unplugin-typesugar/vite";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";
import TimedSequencer from "./scripts/timed-sequencer";
import { oldBuilds } from "./scripts/source-stamp.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// CI tests the build of the same run.
const old = process.env.CI ? [] : oldBuilds();
const stopOnOldBuild = path.resolve(__dirname, "scripts/stop-on-old-build.mjs");
if (old.length > 0) {
  // The test processes and the ones they start inherit this.
  process.env.OLD_BUILDS = old.join(",");
  console.warn(
    `Older than their source, run \`pnpm build\`: ${old.map((name) => `packages/${name}`).join(", ")}`
  );
}

export default defineConfig({
  plugins: [
    typesugar({
      tsconfig: "tsconfig.vitest.json",
      verbose: false,
      // Globs, matched against the absolute module path (relative ones resolve
      // against the repo root). These used to be substring matches, so
      // "packages/transformer" also covered transformer-core and "tests" covered
      // every tests/ and __tests__/ directory; the globs below keep exactly that
      // set (checked against every tracked .ts/.js file). Test files are
      // therefore NOT macro-expanded by this plugin: they call the transformer
      // programmatically, or exercise the runtime stubs on purpose.
      exclude: [
        // Core defines macros, doesn't use them
        "packages/core/**",
        // The transformer packages test the transformer itself
        "packages/transformer*/**",
        "packages/unplugin-typesugar/**",
        // vscode uses the 'vscode' module, which needs special aliasing
        "packages/vscode/**",
        // Test files (root tests/ and every package's tests/ and __tests__/)
        "**/tests/**",
        "**/__tests__/**",
      ],
    }),
    {
      // The first source that the plugin expands takes several seconds. Here that doesn't
      // count against the time limit of the test that asks for it. Only on CI: a local run
      // of one test file may not need it.
      name: "expand-before-tests",
      async configureServer(server) {
        if (process.env.CI)
          await server.transformRequest("/packages/std/src/index.ts", { ssr: true });
      },
    },
  ],
  resolve: {
    alias: {
      // Alias vscode module to mock for testing
      vscode: path.resolve(__dirname, "packages/vscode/test/mocks/vscode-mock.ts"),
    },
  },
  test: {
    server: {
      deps: {
        // Node loads the workspace's built packages. Vitest only leaves files under
        // node_modules to Node, and the links to these lead to packages/*/dist, so it
        // would transform each bundle and run it in every test file's worker.
        external: [/\/packages\/[^/]+\/dist\//],
      },
    },
    projects: [
      // Root-level tests (legacy — will gradually move into packages)
      {
        extends: true,
        test: {
          name: "legacy",
          include: ["tests/**/*.test.ts"],
          globals: true,
        },
      },
      // Package tests
      "packages/*/vitest.config.ts",
    ],

    // Exclude template tests - they're example code, not part of the test suite
    // Also exclude tests that are intentionally excluded in their package configs
    exclude: [
      "**/node_modules/**",
      "**/dist/**",
      "**/templates/**", // scaffolding templates (now shipped inside @typesugar/transformer) — example code, not suite tests
      "sandbox/**",
      "packages/vscode/test/integration/**", // VSCode integration tests use @vscode/test-electron
      "packages/vscode/out/**", // Compiled VS Code integration test artifacts
      "integration/**", // Standalone integration tests — run separately via cd integration && npx vitest
    ],

    pool: "forks",
    env:
      old.length > 0
        ? {
            NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(stopOnOldBuild).href}`,
          }
        : {},

    // Locally: serialize everything to avoid OOM (each fork gets 2GB heap).
    // CI: parallelize across files for speed.
    fileParallelism: !!process.env.CI,

    poolOptions: {
      forks: {
        maxForks: 2,
        minForks: 1,
        execArgv: [
          "--max-old-space-size=2048",
          ...(old.length > 0 ? ["--import", pathToFileURL(stopOnOldBuild).href] : []),
        ],
      },
    },

    // Locally, vitest's own order: the last run's failures first.
    sequence: process.env.CI ? { sequencer: TimedSequencer } : {},

    typecheck: {
      enabled: false,
    },

    reporters: ["default", "json"],
    outputFile: {
      json: ".vitest-results/test-results.json",
    },

    coverage: {
      provider: "v8",
      reporter: ["text", "html"],
      include: ["packages/*/src/**/*.ts"],
      exclude: ["**/*.d.ts", "**/*.test.ts"],
    },

    testTimeout: 30000,
    hookTimeout: 15000,
  },
});
