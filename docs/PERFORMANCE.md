# Performance Architecture

This document describes typesugar's caching architecture, performance optimizations, and recommended configurations for development and CI.

## Overview

typesugar operates through three main execution paths:

1. **Vite/Rollup/esbuild (unplugin)** — Uses `TransformationPipeline` with per-file transforms
2. **CLI (`typesugar build/check/watch`)** — Direct TypeScript compilation with macro expansion
3. **ts-patch** — Direct integration with `tsc` via custom transformer

All paths share core infrastructure for caching and transformation.

## Caching Architecture

A file's expansion is kept in two places, together with a record of what it rested on. Before a
result is used again, everything in the record is compared with how it is now. A build with the
cache therefore gives what a build without it gives, apart from the [known gaps](#what-the-cache-cant-see).

| Cache                                   | Lasts        | Used by                                                                    |
| --------------------------------------- | ------------ | -------------------------------------------------------------------------- |
| In memory                               | One process  | The bundler plugins and the pipeline API                                   |
| On disk, `.typesugar-cache/transforms/` | Between runs | `typesugar run`; the bundler plugins and the pipeline API with `diskCache` |

A result is out of date when

- the file, a file it imports, or a file its macros read has changed;
- one of its imports leads to another file;
- any file of the project declares or imports something new for all files, such as a member of a
  global interface;
- `comptime` asked for an environment variable, looked for a file or listed a folder, and the
  answer is another one now;
- a macro of the project's own, or of a linked package, has been rebuilt;
- the package manager installed, removed or patched something;
- the typesugar config, a `TYPESUGAR_*` variable, the compiler options, typesugar's or Node's
  version, the platform, the time zone or the locale differs.

The last three apply to every file, so the first build after an install expands everything again.

### Files that aren't kept between runs

Some values can't be compared, because they differ each time:

```typescript
const BUILT = comptime(() => new Date().toISOString());
```

A file is expanded again on every run if its macros read the time or a random number, write to
the console, a file or a folder, or run into `comptime`'s time limit. The other files are still
kept. During one run the file keeps its value until it, or something it rests on, changes: Vite's
browser and server builds get the same `BUILT`. `new Date("2020-01-01")` doesn't read the time, so
its file is kept. With `--verbose`, typesugar
says which files it didn't keep, and why.

Expanding even one file means that TypeScript reads the whole program, which is most of the work in
a small project. Put such a value in a file of its own if the rest of the file is slow to expand.

### What the cache can't see

- **A macro that reads something with its own code**, for example with its own `fs` import or its own
  `Date.now()`. Only reads through `comptime` and typesugar's own macros are seen. The macro's
  author can report the read with [`ctx.addDependency` or `ctx.doNotCache`](./reference/macro-context.md#file-dependencies).
- **A file in `node_modules` changed after the install**, by hand or by `patch-package`. A patch made
  with `pnpm patch` or `yarn patch` is seen.

Delete `.typesugar-cache` after such a change, or run with `typesugar run --no-cache`.

### Content Hashing

We use **xxhash64** (via `xxhash-wasm`) for fast, collision-resistant hashing:

```typescript
import { initHasher, hashContent } from "@typesugar/transformer/cache";

// Before the first hash, whose function all later ones use
await initHasher();

// Fast 64-bit hash (16 hex chars)
const hash = hashContent(fileContent);
```

If xxhash hasn't loaded by the first call, the process uses the first 64 bits of SHA-256 instead.

## Disk Cache Configuration

### Enabling Disk Cache

The disk cache saves work where files are transformed one at a time: in the bundler plugins, the
pipeline API and `typesugar run`. `typesugar build`, `check` and `watch` don't use it. They
type-check the whole program, and that takes most of their time, whether the macros' output is on
disk or not. Use `typesugar watch` while you work, and Turborepo or Nx to skip the packages that
didn't change.

**`typesugar run`** uses it without being asked, in `.typesugar-cache/transforms/` of the folder you
run it in:

```bash
# Neither read nor write it
typesugar run examples/showcase.ts --no-cache

# Keep it somewhere else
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

> **ts-patch limitations:** there is no disk cache under ts-patch, and no strict mode. `tsc` type-checks the _original_ source before transformation. To type-check _expanded_ output, use:
>
> - `typesugar build --check=expanded` instead of `tsc`, or
> - `typesugar check --check=expanded` as a validation step after `tsc`

### Cache Directory Structure

```
.typesugar-cache/
├── .gitignore                 # Keeps the folder out of git and npm packages
├── run-<hash>.mjs             # The program that `typesugar run` runs, while it does
└── transforms/
    ├── files.entry            # What each file of the project says to all the others
    └── <hash>.entry           # A file's expansion, and what it rested on
```

Each source file has one entry, which the next one replaces. An entry that no run has used for 30 days,
such as that of a deleted file, goes when a run writes another. Runs at the same time can share the
folder. A run that can't write to it, or finds a damaged entry, goes on without.

A folder that you name with `--cache` or `diskCache` gets a `.gitignore` too, unless it has other
files in it. Then ignore the entries yourself: they can hold a secret that `comptime` read.

### In CI

CI starts from an empty folder, so the cache does nothing there unless a step restores it. It is worth
restoring if the job runs many scripts or builds with `diskCache`: for one short script, the restore
can take longer than the second or so that it saves. For GitHub Actions:

```yaml
- uses: actions/cache@v4
  with:
    path: .typesugar-cache/transforms
    key: typesugar-${{ runner.os }}-${{ github.sha }}
    restore-keys: typesugar-${{ runner.os }}-
```

GitHub never changes a saved cache, so the key has the commit in it, and `restore-keys` takes the
newest one there is. The key needs nothing else: an entry that no longer fits, for example after a
new lockfile, or from another Node version or platform, is expanded again.

- **Don't save a cache that has a secret in it.** The cache holds expanded code, and so every value that
  `comptime` read. After `comptime({ env: "read" }, () => process.env.API_TOKEN)` the token is in it.
  [GitHub lets](https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching)
  anyone who can open a pull request read the caches of the base branch. In a public repository, that
  is everyone. Read secrets when the program runs, or use `--no-cache` in that job.
- **Add `.typesugar-cache/` to your own `.gitignore`** if the job commits or publishes. The step restores
  the entries only, and the folder's own `.gitignore` is there again once typesugar has used the cache.
- **The cache is code that will run.** typesugar checks that an entry is up to date, not who wrote it.
  Restore it only from where you would take the source from. GitHub keeps a pull request's cache away
  from the main branch; a shared folder on your own runner doesn't.
- **The checkout must have the same path.** GitHub's own runners always do. An entry made at another
  path isn't used.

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
      diskCache: true, // if a step restores it: see In CI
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
3. **CI pipelines**: See [In CI](#in-ci)

## Troubleshooting

### Slow First Build

The first build is slower because:

- xxhash-wasm needs initialization
- Disk cache is empty (with `diskCache`)
- No `oldProgram` to reuse

Solutions:

- Turn on `diskCache` in the bundler plugin
- Restore the cache of an earlier run [in CI](#in-ci)

### Cache Invalidation Issues

If a file comes out as it was before a change, delete `.typesugar-cache`:

```bash
rm -rf .typesugar-cache
```

Then see whether the change is one that [the cache can't see](#what-the-cache-cant-see). If it isn't,
please report it: a stale result is a bug.

### Memory Usage

For very large projects, consider reducing the `maxCacheSize` option (default: 1000).

### Debugging Cache Behavior

```bash
# Verbose logging shows the files that came from the disk cache
typesugar run src/app.ts --verbose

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
