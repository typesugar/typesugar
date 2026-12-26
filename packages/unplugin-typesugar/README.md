# unplugin-typesugar

> 📖 **Full documentation:** [Getting Started (build tools)](https://typesugar.org/getting-started/). The microsite is the canonical reference; this README is a quickstart.

> Bundler integrations for typesugar macro expansion.

## Overview

`unplugin-typesugar` provides plugins for popular bundlers to process typesugar macros during your build. Powered by [unplugin](https://github.com/unjs/unplugin) for maximum compatibility.

## Installation

```bash
npm install unplugin-typesugar
# or
pnpm add unplugin-typesugar
```

## Vite

```typescript
// vite.config.ts
import typesugar from "unplugin-typesugar/vite";

export default {
  plugins: [typesugar()],
};
```

## Webpack

```typescript
// webpack.config.js
const typesugar = require("unplugin-typesugar/webpack").default;

module.exports = {
  plugins: [typesugar()],
};
```

## esbuild

```typescript
// build.js
import esbuild from "esbuild";
import typesugar from "unplugin-typesugar/esbuild";

await esbuild.build({
  entryPoints: ["src/index.ts"],
  plugins: [typesugar()],
  bundle: true,
  outfile: "dist/index.js",
});
```

## tsup

Wrap the config in `withTypesugar`. It adds the esbuild plugin and, with `dts: true`,
emits the declarations from the expanded program for tsup's `dts` step (which on its own
type-checks the unexpanded source):

```typescript
// tsup.config.ts
import { defineConfig } from "tsup";
import { withTypesugar } from "unplugin-typesugar/tsup"; // or "typesugar/tsup"

export default defineConfig(
  withTypesugar({ entry: ["src/index.ts"], format: ["esm", "cjs"], dts: true })
);
```

The plugin options go in a second argument. For several builds, pass an array of configs. See
[With tsup](https://typesugar.org/getting-started/environments/esbuild#with-tsup).

## Rollup

```typescript
// rollup.config.js
import typesugar from "unplugin-typesugar/rollup";

export default {
  input: "src/index.ts",
  plugins: [typesugar()],
  output: {
    file: "dist/index.js",
    format: "esm",
  },
};
```

The plugin gives Rollup JavaScript for every TypeScript file it transforms, so don't add
`@rollup/plugin-typescript`: it removes the types before a macro can read them. Rollup resolves
imports as written, so name the extension (`./user.ts`, which needs `allowImportingTsExtensions` and
`noEmit` in the tsconfig) or add `@rollup/plugin-node-resolve` with its `extensions` option. JSX is left as it is: set Rollup's `jsx` option.

## Rolldown / tsdown

```typescript
// tsdown.config.ts
import { defineConfig } from "tsdown";
import typesugar from "unplugin-typesugar/rolldown";

export default defineConfig({
  entry: ["src/index.ts"],
  plugins: [typesugar()],
});
```

tsdown runs every output format (ESM, CJS) through the same plugin instance.
When the builds hand typesugar different code for the same file, typesugar
keeps one TypeScript Program for each. A step with `dts: { emitDtsOnly: true }`
discards its JavaScript, so leave typesugar out of that step's `plugins`: there
it only expands code that is thrown away.

## Configuration

All plugins accept the same options:

```typescript
interface TypesugarPluginOptions {
  /** Path to tsconfig.json, relative to the project root (default: searched for upward from it) */
  tsconfig?: string;

  /**
   * Files to transform: a RegExp, a glob, or an array of either (default: /\.[cm]?[jt]sx?$/).
   * Globs (picomatch) match the absolute module path; a relative glob resolves against
   * the project root (Vite's `root`, esbuild's `absWorkingDir`, webpack's `context`, else
   * the working directory); `**`-prefixed globs match anywhere. `include: []` transforms
   * nothing. Declaration files (`.d.ts`) are always skipped, and node_modules unless an
   * `include` pattern names it.
   * Macros in JavaScript files are expanded only when the tsconfig sets `allowJs`.
   */
  include?: RegExp | string | Array<RegExp | string>;

  /**
   * Files to skip, in the same forms as `include`. Files under node_modules are
   * always skipped, unless an `include` pattern names node_modules.
   */
  exclude?: RegExp | string | Array<RegExp | string>;

  /** Enable verbose logging */
  verbose?: boolean;

  /** Keep expanded files on disk between runs; a string sets the folder */
  diskCache?: boolean | string;

  /**
   * Typecheck the expanded output at build end, and fail the build on type errors.
   * `true`: every file, every build. `"incremental"`: only files whose macro output
   * changed (and their dependents). The first build, and one where a file came or went,
   * checks all of them.
   */
  strict?: boolean | "incremental";

  /** Conditions for cfg() / @cfgAttr conditional compilation, e.g. { debug: true } */
  cfgConfig?: Record<string, unknown>;
}
```

### Example with Options

```typescript
// vite.config.ts
import typesugar from "unplugin-typesugar/vite";

export default {
  plugins: [
    typesugar({
      verbose: true,
      include: ["src/**/*.ts", "src/**/*.tsx"],
      exclude: ["**/*.test.ts"],
      diskCache: true, // Enable disk cache for faster rebuilds
      strict: true, // Typecheck expanded output
    }),
  ],
};
```

## How It Works

The integration plugins:

1. **Intercept** TypeScript files during the build
2. **Create a TypeScript program** with the typesugar transformer
3. **Expand macros** at compile time
4. **Emit transformed code** to the bundler

This means macros are fully expanded before your code reaches the bundler's optimization pipeline.

## API Reference

### Exports

- `unplugin-typesugar/vite` — Vite plugin
- `unplugin-typesugar/webpack` — Webpack plugin
- `unplugin-typesugar/esbuild` — esbuild plugin
- `unplugin-typesugar/rollup` — Rollup plugin
- `unplugin-typesugar/rolldown` — Rolldown plugin (also for tsdown)
- `unplugin-typesugar/tsup` — `withTypesugar(options, pluginOptions?)` for tsup configs
- `unplugin-typesugar` — Core unplugin factory

### Types

```typescript
interface TypesugarPluginOptions {
  tsconfig?: string;
  include?: RegExp | string | Array<RegExp | string>;
  exclude?: RegExp | string | Array<RegExp | string>;
  verbose?: boolean;
  diskCache?: boolean | string;
  strict?: boolean | "incremental";
  cfgConfig?: Record<string, unknown>;
}
```

See [`examples/env-check.ts`](examples/env-check.ts) for a complete build that you can run, and
[Performance Architecture](../../docs/PERFORMANCE.md) for details on caching and strict mode.

## License

MIT
