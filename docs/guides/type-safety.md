# Type Safety

typesugar follows the same model as the TypeScript ecosystem: **fast builds, background IDE checking, CI correctness gate.** This guide explains how the three layers work together and how to configure each one.

## The Three-Layer Model

```
┌──────────────────────────────────────────────────────────────┐
│                                                              │
│  Layer 1: BUILD          Fast, no typechecking               │
│  (Vite, esbuild, etc.)   Macros expand, types are stripped   │
│                                                              │
├──────────────────────────────────────────────────────────────┤
│                                                              │
│  Layer 2: IDE            Background typechecking             │
│  (VS Code, Cursor)       Red squiggles as you type           │
│                                                              │
├──────────────────────────────────────────────────────────────┤
│                                                              │
│  Layer 3: CI             Full correctness gate               │
│  (typesugar check)       Broken types don't merge            │
│                                                              │
└──────────────────────────────────────────────────────────────┘
```

### Layer 1: Build (Fast, No Typechecking)

Modern bundlers (Vite, esbuild, Webpack, Rollup) **strip types without checking them.** They parse your TypeScript, remove type annotations, and emit JavaScript — no `tsc` involved. This is why dev servers start in milliseconds.

typesugar fits into this layer: the unplugin runs macro expansion during the build's `transform` hook. Macros expand, extension methods rewrite, specialization inlines — but no typechecking happens unless you opt in.

**What you get:** Fast builds with macro expansion.

**What you don't get:** Type errors. If you pass a `string` where a `number` is expected, the build succeeds silently.

### Layer 2: IDE (Background Typechecking)

Your editor runs `tsserver` in the background. It performs incremental typechecking as you type, showing red squiggles for type errors.

typesugar's language service plugin (`@typesugar/transformer/language-service`) hooks into this to transform your code before the IDE typechecks it. The IDE sees the macro-expanded version and reports errors against that.

**What you get:** Real-time type errors in your editor, including errors in macro-expanded code.

**What you need:** The language service plugin in `tsconfig.json`:

```json
{
  "compilerOptions": {
    "plugins": [{ "name": "@typesugar/transformer/language-service" }]
  }
}
```

### Layer 3: CI (Correctness Gate)

`typesugar check` expands macros across the whole project and type-checks the result, without emitting output. This catches every type error, including ones the IDE might miss (e.g., cross-file issues in large projects). Run this in CI to prevent broken types from merging.

Plain `tsc --noEmit` is not a substitute: it type-checks your pre-macro source, which is type-incomplete (see the next section), so it reports false errors such as TS2339 on `@derive`-generated members.

**What you get:** Complete type safety on the code that actually ships.

**What you need:**

```bash
npx typesugar check && npm run build
```

### tsc with ts-patch

When you build directly with `tsc` (via ts-patch), macros expand during emit and macro diagnostics are reported by `tsc`, which exits non-zero on them. But TypeScript's own type check still runs on the pre-macro source, before the transformer, so it has the same false errors as plain `tsc --noEmit`. Keep `typesugar check` as the type-checking gate.

## Why Pre-Macro Code Is Type-Incomplete

If you've used `@derive(Eq)` on a class, the `.equals()` method doesn't exist in your source code — the macro generates an `Eq` instance, and method syntax (activated by importing `@typesugar/std/syntax/eq`) rewrites `p1.equals(p2)` to a call of it. Before macros run, the code is intentionally type-incomplete:

```typescript
import { Eq } from "typesugar";
import "@typesugar/std/syntax/eq";

/** @derive(Eq) */
class Point {
  constructor(
    public x: number,
    public y: number
  ) {}
}

const p1 = new Point(1, 2);
const p2 = new Point(3, 4);

p1.equals(p2);
// ^ Before macro expansion: "Property 'equals' does not exist on type 'Point'"
// ^ After macro expansion: ✅ Point.Eq.equals(p1, p2)
```

This is expected behavior. The language service plugin runs macros first so the IDE sees the expanded code and doesn't show false errors.

Without the language service plugin, your IDE would flag every macro-generated method as missing. This is the most common "something's broken" report from new users — and the fix is always to add the plugin to `tsconfig.json`.

## How Macros Validate Types

During expansion, type-aware macros use the TypeScript TypeChecker to make decisions:

- `@derive(Eq)` inspects field types to generate correct comparison logic
- `summon<Eq<Point>>()` resolves to a concrete instance by searching the type graph
- Extension methods check receiver types to find matching extension functions

When a macro detects a problem, it reports a diagnostic:

```
src/palette.ts(15,17): error TS9001: [typesugar] [TS9001] No instance found for `Eq<Point>`
  = help: Add @derive(Eq) to Color, or provide an instance: /** @impl Eq<Color> */
```

[Error Messages](./error-messages.md#what-they-look-like) shows the code behind this error
and its full resolution trace.

<!-- remove-in 1.0.0: the sentence on TS9805 in this warning, with TS9805 -->

::: warning `===` without an instance is reference equality
An operator is rewritten only when an instance for the operand's type is in scope. If
`Palette` has no `Eq` instance and no `@derive(Eq)`, `p1 === p2` compares references, with
no diagnostic, even in a file that imports `@typesugar/std/syntax/eq/ops`. Only a type that
has an instance whose typeclass extends `Eq`, such as an `Ord<Palette>`, gets the warning
[TS9805](../errors/TS9805.md). Call
`summon<Eq<Palette>>()` where a missing instance must be an error.
:::

These diagnostics use typesugar's error code range (TS9001–TS9999). They work like regular TypeScript errors in the IDE and CLI.

## When to Use `strict: true`

The `strict` option runs `tsc` on the macro-expanded output at the end of the build. This catches type errors that macros might introduce — for example, a macro generating code with a wrong return type.

```typescript
// vite.config.ts
typesugar({
  strict: true,
});
```

| Scenario                    | `strict: false`                    | `strict: true`                   |
| --------------------------- | ---------------------------------- | -------------------------------- |
| Dev server startup          | Fast                               | Slower (typecheck at build end)  |
| Macro expansion errors      | Reported via `ctx.reportError()`   | Same + post-expansion tsc errors |
| Type errors in macro output | Not caught until `typesugar check` | Caught; the build fails          |
| Recommended for             | Development                        | CI, production builds            |

With `strict: true` (or `strict: "incremental"`, which only re-checks files whose text or macro output changed, and what depends on that output), type errors in the expanded output fail the build: Vite/Rollup report them through the plugin's error, and webpack and esbuild fail the build too.

**Rule of thumb:** Use `strict: false` for development (fast iteration), `strict: true` or `typesugar check` for CI.

## Recommended CI Configuration

### Minimal (works for any project)

```yaml
# .github/workflows/ci.yml
steps:
  - run: npm ci
  - run: npx typesugar check # expand macros and typecheck
  - run: npm run build # build (macros expand here)
  - run: npm test # tests
```

### With strict mode (no separate tsc step)

```yaml
steps:
  - run: npm ci
  - run: npm run build # typesugar({ strict: true }) fails the build on type errors
  - run: npm test
```

### Monorepo with Turborepo

Each package's `package.json` defines `"typecheck": "typesugar check"`; `turbo.json`
then schedules it:

```json
{
  "tasks": {
    "typecheck": {
      "dependsOn": ["^build"]
    },
    "build": {
      "dependsOn": ["^build"],
      "outputs": ["dist/**"]
    },
    "test": {
      "dependsOn": ["build"]
    }
  }
}
```

## Summary

| What           | Where                             | Typechecks?                | Speed                   |
| -------------- | --------------------------------- | -------------------------- | ----------------------- |
| Dev build      | Vite/esbuild/Webpack              | No (unless `strict: true`) | Fast                    |
| IDE            | VS Code/Cursor + language service | Yes (background)           | Incremental             |
| CI gate        | `typesugar check`                 | Yes (full, expanded code)  | Depends on project size |
| tsc build      | ts-patch                          | Pre-macro source only      | Depends on project size |
| `strict: true` | Any build tool                    | Yes (at build end)         | Adds tsc pass           |
