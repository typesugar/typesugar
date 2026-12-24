# Vitest Setup

This guide covers setting up typesugar with Vitest for testing.

## Installation

```bash
npm install --save-dev vitest unplugin-typesugar @typesugar/transformer
npm install typesugar @typesugar/std
```

## Configuration

### vitest.config.ts

```typescript
import { defineConfig } from "vitest/config";
import typesugar from "unplugin-typesugar/vite";

export default defineConfig({
  plugins: [
    typesugar({
      // Optional, experimental: type-check the expanded output
      // (Vitest doesn't type-check by default)
      strict: false,
    }),
  ],
  test: {
    include: ["src/**/*.test.ts", "tests/**/*.ts"],
  },
});
```

### Typechecking

Vitest uses Vite under the hood, which does NOT type-check. The `strict: true`
option type-checks the expanded macro output (experimental).

For type-checking, run the typesugar CLI alongside Vitest (plain `tsc --noEmit`
doesn't expand macros, so it type-checks the unexpanded source):

```bash
typesugar check && vitest run
```

### Shared Vite Config

If you have a `vite.config.ts`, Vitest will use it by default. You can extend it:

```typescript
// vitest.config.ts
import { defineConfig, mergeConfig } from "vitest/config";
import viteConfig from "./vite.config";

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      include: ["src/**/*.test.ts"],
      coverage: {
        provider: "v8",
      },
    },
  })
);
```

## Writing Tests with Macros

Macros expand before tests run, so you can test both the macro output and the behavior:

```typescript
// src/user.test.ts
import { describe, it, expect } from "vitest";
import { comptime, Eq, Clone } from "typesugar";
// Method syntax is opt-in per file (PEP-052)
import "@typesugar/std/syntax/eq"; // .equals()
import "@typesugar/std/syntax/clone"; // .clone()

describe("comptime", () => {
  it("evaluates at compile time", () => {
    const value = comptime(2 + 2);
    expect(value).toBe(4);
  });
});

/** @derive(Eq, Clone) */
class Point {
  constructor(
    public x: number,
    public y: number
  ) {}
}

describe("derive", () => {
  it("generates equals method", () => {
    const p1 = new Point(1, 2);
    const p2 = new Point(1, 2);
    const p3 = new Point(3, 4);

    expect(p1.equals(p2)).toBe(true);
    expect(p1.equals(p3)).toBe(false);
  });

  it("generates clone method", () => {
    const p1 = new Point(1, 2);
    const p2 = p1.clone();

    expect(p2).not.toBe(p1);
    expect(p2.equals(p1)).toBe(true);
  });
});
```

## Testing Macro Output

To test what macros generate, run code through `transformCode` from
`@typesugar/transformer` and inspect `code` and `diagnostics`:

```typescript
// tests/macros.test.ts
import { describe, it, expect } from "vitest";
import { transformCode } from "@typesugar/transformer";

describe("macro expansion", () => {
  it("expands comptime correctly", () => {
    const result = transformCode(
      `
      import { comptime } from "typesugar";
      const x = comptime(1 + 1);
    `,
      { fileName: "example.ts" }
    );

    expect(result.diagnostics).toEqual([]);
    expect(result.code).toContain("const x = 2");
  });
});
```

Prefer also running the generated code (or importing a module the plugin expanded)
over asserting on the printed text alone. `@typesugar/testing` provides runtime test
helpers (`assert`, `forAll`, `typeAssert`, …), not expansion helpers.

## Coverage

Vitest's coverage works with typesugar. The source maps preserve original line numbers:

```typescript
// vitest.config.ts
export default defineConfig({
  plugins: [typesugar()],
  test: {
    coverage: {
      provider: "v8", // or "istanbul"
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.test.ts"],
    },
  },
});
```

Run with coverage:

```bash
npx vitest --coverage
```

## Workspace Configuration

For monorepos, list the packages in the root config:

```typescript
// vitest.config.ts
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { projects: ["packages/*/vitest.config.ts"] },
});
```

Vitest before 3.2 has no `test.projects`; it reads the same list from a
`vitest.workspace.ts` file, through `defineWorkspace`.

Each package can have its own config with the typesugar plugin.

## Watch Mode

```bash
npx vitest        # Watch mode (default)
npx vitest run    # Single run
npx vitest --ui   # UI mode (needs @vitest/ui)
```

## Troubleshooting

### Macros not expanding in tests

1. Verify `unplugin-typesugar/vite` is in plugins
2. Check test file matches `include` pattern
3. Restart Vitest

### Type errors in test files

Add the language service plugin to `tsconfig.json`:

```json
{
  "compilerOptions": {
    "plugins": [{ "name": "@typesugar/transformer/language-service" }]
  }
}
```

### Slow test startup

Macros are expanded again on every run. Vitest 5 keeps transformed files on disk between runs, but the plugin keeps
the files it transforms out of that cache: an expansion depends on the types of other files, which Vitest doesn't check.
To reuse expansions between runs, turn on typesugar's own cache, which does check them:

```typescript
plugins: [typesugar({ diskCache: true })];
```

### Tests run on an old expansion

Vitest 5 doesn't tell the plugin about two kinds of file, so they can still come from its cache. If one of them uses
macros, set `fsModuleCache: false` under `test`:

- for files that a `globalSetup` loads, in a root config that has `test.projects`: in that root config;
- for a project added with `injectTestProjects`: in that project's own config.

`npx vitest --clearCache` clears old expansions once.

## Next Steps

- [Editor Setup](../editor-setup.md)
- [Troubleshooting](../troubleshooting.md)
