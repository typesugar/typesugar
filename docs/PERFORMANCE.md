# Performance Architecture

This document describes typesugar's caching architecture, performance optimizations, and recommended configurations for development and CI.

## Overview

typesugar operates through three main execution paths:

1. **Vite/Rollup/esbuild (unplugin)** — Uses `TransformationPipeline` with per-file transforms
2. **CLI (`typesugar build/check/watch`)** — Direct TypeScript compilation with macro expansion
3. **ts-patch** — Direct integration with `tsc` via custom transformer

All paths share core infrastructure for caching and transformation.

## Caching Architecture

### Four-Layer Cache Hierarchy

```
┌─────────────────────────────────────────────────────────────────┐
│ L1: In-Memory Preprocessor Cache                                │
│     • Caches preprocessed code (HKT F<A> rewriting)             │
│     • Key: file content hash                                    │
│     • Invalidates on file content change                        │
└─────────────────────────────────────────────────────────────────┘
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│ L2: In-Memory Transform Cache                                   │
│     • Caches full transform results with source maps            │
│     • Key: file content hash + dependency hashes                │
│     • Invalidates on file OR dependency change, and when an     │
│       import leads to another file                              │
└─────────────────────────────────────────────────────────────────┘
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│ L3: Disk Transform Cache (.typesugar-cache/transforms/)         │
│     • Content-addressable storage for transform results         │
│     • Persists across process restarts                          │
│     • Key: SHA256(file + deps + version)                        │
│     • Manifest file for fast startup                            │
└─────────────────────────────────────────────────────────────────┘
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│ L4: Macro Expansion Cache (.typesugar-cache/expansions/)        │
│     • Caches individual macro expansion results                 │
│     • Key: SHA256(macro name + source + args)                   │
│     • Reused across files and builds                            │
└─────────────────────────────────────────────────────────────────┘
```

### Cache Hit Flow

```
File Changed? ──No──> L1 Hit? ──Yes──> L2 Hit? ──Yes──> Return cached
     │                  │                │
     │                  │                No
     │                  │                ▼
     │                  │         Check L3 Disk Cache
     │                  │                │
     │                  No               │
     │                  ▼                │
     │            Preprocess ◄───────────┘
     │                  │
     Yes                ▼
     └───────────> Transform
                       │
                       ▼
                  Update L1, L2, L3, L4 Caches
```

### Content Hashing

We use **xxhash64** (via `xxhash-wasm`) for fast, collision-resistant hashing:

```typescript
import { initHasher, hashContent } from "@typesugar/transformer/cache";

// Initialize at startup (async, fallback available)
await initHasher();

// Fast 64-bit hash (16 hex chars)
const hash = hashContent(fileContent);
```

The fallback DJB2 hash is automatically used if xxhash isn't initialized.

## Disk Cache Configuration

### Enabling Disk Cache

The disk cache (L3) saves work where files are transformed one at a time: in the bundler plugins, the
pipeline API and `typesugar run`. `typesugar build`, `check` and `watch` don't use it. They
type-check the whole program, and that takes most of their time, whether the macros' output is on
disk or not. Use `typesugar watch` while you work, and Turborepo or Nx to skip the packages that
didn't change.

**`typesugar run`:**

```bash
# Enable with default path (.typesugar-cache/transforms/)
typesugar run examples/showcase.ts --cache

# Enable with custom path
typesugar run examples/showcase.ts --cache /tmp/typesugar-cache
```

**Vite (unplugin):**

```typescript
// vite.config.ts
import typesugar from "unplugin-typesugar/vite";

export default defineConfig({
  plugins: [
    typesugar({
      diskCache: true, // or custom path string
    }),
  ],
});
```

**TransformationPipeline API:**

```typescript
import { TransformationPipeline } from "@typesugar/transformer";

const pipeline = new TransformationPipeline(compilerOptions, fileNames, {
  diskCache: true, // or ".typesugar-cache/transforms"
});
```

**ts-patch (tsconfig.json):**

```json
{
  "compilerOptions": {
    "plugins": [
      {
        "transform": "@typesugar/transformer",
        "cacheDir": ".typesugar-cache"
      }
    ]
  }
}
```

> **ts-patch limitations:** ts-patch supports `cacheDir` for macro expansion caching. However, full transform caching (`diskCache`) requires unplugin, and strict mode the CLI or unplugin.
>
> This is because `tsc` type-checks the _original_ source before transformation. To type-check _expanded_ output, use:
>
> - `typesugar build --check=expanded` instead of `tsc`, or
> - `typesugar check --check=expanded` as a validation step after `tsc`

### Cache Directory Structure

```
.typesugar-cache/
├── transforms/
│   ├── manifest.json          # File → cache key mapping
│   └── <hash>.json            # Transform result entries
└── expansions/
    └── <hash>.json            # Macro expansion results
```

### Gitignore Configuration

Add to `.gitignore`:

```txt
# typesugar caches
.typesugar-cache/
```

## Incremental Compilation

### ts.Program Reuse

The pipeline uses TypeScript's incremental compilation API:

```typescript
// When program needs recreation after invalidation:
this.program = ts.createProgram(
  fileNames,
  compilerOptions,
  host,
  this.oldProgram // Reuses unchanged ASTs
);
```

This significantly speeds up rebuilds by reusing AST structures for unchanged files.

### Factory State Reuse

The `TransformerState` class preserves expensive setup work across builds:

```typescript
import macroTransformerFactory, { TransformerState } from "@typesugar/transformer";

// Create once, reuse across rebuilds (watch mode)
const state = new TransformerState({ verbose: true });

// Each rebuild reuses cached state
const factory = macroTransformerFactory(program, { verbose }, state);
```

Components preserved across rebuilds:

- `HygieneContext` — identifier conflict tracking
- `MacroExpansionCache` — macro expansion results
- `loadedPrograms` — programs with loaded macro packages

## Checking the Expanded Program

`--check=expanded` type-checks the **expanded** program (after macro transformation) and reports
its errors at the positions you wrote, so bugs in macro-generated code surface too
(`--strict` is an alias; see [The expanded check](./reference/cli.md#the-expanded-check)).

### Why Check the Expansion?

Normal `tsc` type-checks the **original** source code before macro expansion. This means:

| Check                              | Original Source | Expanded Output |
| ---------------------------------- | --------------- | --------------- |
| `tsc` (with ts-patch)              | ✅              | ❌              |
| `typesugar build`                  | ✅ (1)          | Partly (2)      |
| `typesugar build --check=expanded` | Through the map | ✅              |

(1) With the errors only the unexpanded source has hidden by suppression rules.
(2) The expansion of the constructs whose bound names the source can't check (do-notation
comprehensions, fluent `match()` chains, `match:` switches, `ensures:` blocks), reported at the
lines you wrote.

If a macro generates invalid TypeScript elsewhere, you won't know until runtime unless the
expanded program is checked.

### CLI Usage

```bash
# Type-check the expanded program
typesugar build --check=expanded

# List the expanded program's errors that were not reported, with the reason
typesugar build --check=expanded --verbose

# For ts-patch users: run as separate validation
tsc && typesugar check --check=expanded
```

### Vite Usage

```typescript
// vite.config.ts
export default defineConfig({
  plugins: [
    typesugar({
      strict: true,
    }),
  ],
});
```

### API Usage

```typescript
const pipeline = new TransformationPipeline(compilerOptions, fileNames, {
  strict: true,
});

// Manually run strict typecheck
const diagnostics = pipeline.strictTypecheck();
```

### What Checking the Expansion Catches

- Invalid macro expansions that produce malformed TypeScript
- Type errors in generated code (e.g., derive macros)
- Missing imports in macro-generated code
- Incorrect type inference in expanded code

## Performance Profiling

### Enabling Profiling

```bash
# Enable detailed timing output
TYPESUGAR_PROFILE=1 typesugar build
```

### Profile Output

```
=== typesugar Transform Profile ===

Per-operation timing (aggregated):
  cli.build.total       : 12,456.3ms (1 calls, avg 12,456.3ms)
  cli.build.preprocess  :    234.5ms (1 calls, avg 234.5ms)
  cli.build.createProgram:  1,234.5ms (1 calls, avg 1,234.5ms)
  cli.build.emit        :  9,876.5ms (1 calls, avg 9,876.5ms)

Per-file timing (top 10 by total):
  src/app.ts            :    56.3ms (read: 0.1ms, hash: 0.0ms, transform: 45.2ms)
  src/utils.ts          :    34.2ms (read: 0.1ms, hash: 0.0ms, transform: 23.1ms)
  ...
```

### Key Metrics

- `readMs` — File read time
- `hashMs` — Content hash computation
- `cacheCheckMs` — Cache lookup time
- `preprocessMs` — Custom syntax preprocessing
- `transformMs` — Macro transformation
- `printMs` — AST printing (skipped if unchanged)

## Recommended Configurations

### Development (Fast Feedback)

```typescript
// vite.config.ts
export default defineConfig({
  plugins: [
    typesugar({
      diskCache: true, // Persist cache across restarts
      verbose: false, // Quiet unless debugging
    }),
  ],
});
```

### CI (Correctness First)

```yaml
# .github/workflows/ci.yml
- name: Build with strict mode
  run: typesugar build --strict

- name: Run tests
  run: pnpm test
```

```typescript
// vite.config.ts (CI override)
export default defineConfig({
  plugins: [
    typesugar({
      strict: process.env.CI === "true",
      diskCache: true, // CI caches can be restored
    }),
  ],
});
```

### Production Build

```bash
# Build with strict checking
typesugar build --strict
```

### Watch Mode (Maximum Speed)

```bash
# Watch mode automatically reuses state
typesugar watch --verbose
```

The watch mode:

- Reuses `TransformerState` across rebuilds
- Uses TypeScript's `BuilderProgram` for change detection
- Only processes changed files

## Performance Quick Wins

### Already Implemented

1. **Identifier caching in safeRef** — Avoids repeated `ts.factory.createIdentifier()` allocations
2. **Skip printFile for unchanged AST** — Reference equality check skips unnecessary printing
3. **String-based fast-skip for registration scans** — Checks `includes("instance(")` before AST walk
4. **xxhash64 content hashing** — 64-bit collision-resistant hashing
5. **TransformerState reuse** — Preserves expensive setup across rebuilds
6. **Disk transform cache** — Persists transform results across process restarts
7. **Incremental program creation** — Reuses unchanged ASTs

### Profiling Tips

1. **Large projects**: Enable `diskCache` in the bundler plugin to avoid cold start penalty
2. **Many small files**: Factory reuse gives biggest wins
3. **Complex macros**: Expansion cache amortizes macro cost
4. **CI pipelines**: Cache `.typesugar-cache/` between runs, if the bundler plugin has `diskCache` on

## Troubleshooting

### Slow First Build

The first build is slower because:

- xxhash-wasm needs initialization
- Disk cache is empty (with `diskCache`)
- No `oldProgram` to reuse

Solutions:

- Turn on `diskCache` in the bundler plugin
- Restore CI cache from previous run

### Cache Invalidation Issues

If the cache seems stale:

```bash
# Clear all caches
rm -rf .typesugar-cache
```

### Memory Usage

For very large projects, consider reducing the `maxCacheSize` option (default: 1000).

### Debugging Cache Behavior

```bash
# Verbose logging shows the files that came from the disk cache
typesugar run src/app.ts --cache --verbose

# Output includes:
# [typesugar] Disk cache hit for src/app.ts
```

---

## Measured Numbers

Machine-generated from the benchmark suites (`tests/benchmark.test.ts`,
`tests/benchmark-e2e.test.ts`). Reproduce locally with `pnpm bench`.

The benchmarks are skipped in normal CI (their absolute thresholds are
machine-dependent). A weekly scheduled workflow
(`.github/workflows/benchmark.yml`) runs them on a fixed GitHub runner and writes
the numbers to that run's job summary so they stay out of the dark.

> **Headline:** with the TS program and transformer factory cached (the realistic
> editor/watch scenario), per-file macro transformation costs **~4 ms for a
> 50-line file** and **~12 ms for a 200-line file**. The one-time `ts.Program`
> creation (~135 ms) dominates a cold run and is amortized across every file.

**Snapshot — 2026-06-29**, local dev (darwin 25.5, Node 22.20.0). _Indicative;
the weekly CI job is the fixed-runner reference. Treat these as orders of
magnitude, not guarantees._

### Transform-only (program + factory cached — realistic watch/editor cost)

| Input                     | Median  |
| ------------------------- | ------- |
| 50-line file, no macros   | ~4 ms   |
| 200-line file, no macros  | ~12 ms  |
| 1000-line file, no macros | ~54 ms  |
| 50 macro calls            | ~1.6 ms |
| 100 macro calls           | ~3.4 ms |
| 1000 lines + 100 macros   | ~38 ms  |

### Full pipeline (cold — includes one-time `ts.Program` creation)

| Input                  | Total median | program creation | transform |
| ---------------------- | ------------ | ---------------- | --------- |
| 50-line, no macros     | ~185 ms      | ~136 ms          | ~50 ms    |
| 1000-line, no macros   | ~274 ms      | ~137 ms          | ~137 ms   |
| 1000 lines, 100 macros | ~213 ms      | ~132 ms          | ~81 ms    |

Transformer **factory creation** is a one-time ~0.1 ms per program.

### `comptime` AST evaluator & hygiene (throughput)

| Operation                       | ops/sec |
| ------------------------------- | ------- |
| `comptime` numeric literal      | ~6.2M   |
| `comptime` binary arithmetic    | ~530k   |
| `isComptime` literal            | ~9.5M   |
| `safeRef` tier 0 (known global) | ~48M    |
| instance/expression lookup      | ~100M   |
| `ts.factory.createIdentifier`   | ~9.6M   |
