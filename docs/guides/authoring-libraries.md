# Authoring & Shipping a typesugar Library

This guide shows how to build and publish a library with typesugar so that it works
for consumers **standalone** (plain `tsc`, no setup) _and_ offers extra ergonomics
(dot-syntax, operator overloading, compile-time macros) when the consumer runs the
typesugar transformer.

> Reference PEPs: [PEP-050](https://github.com/typesugar/typesugar/blob/main/peps/PEP-050-shipping-typesugar-libraries.md)
> (this split), [PEP-055](https://github.com/typesugar/typesugar/blob/main/peps/PEP-055-macro-package-discovery.md) (how a
> `./macros` entry gets **discovered** — required reading if you're shipping
> macros from outside the `@typesugar/` npm scope).
> Worked examples in this repo: **`@typesugar/fp`** (runtime library with zero-cost
> `@opaque` types) and **`@typesugar/strings`** (a macro package).

## The mental model: three kinds of artifact

A typesugar package can ship up to three things, and they have **opposite**
distribution requirements:

| Part                 | Runs…                                                    | Build deps                      | In the app's runtime bundle? | Entry         |
| -------------------- | -------------------------------------------------------- | ------------------------------- | ---------------------------- | ------------- |
| **Macros**           | at the consumer's **build** time, inside the transformer | `typescript`, `@typesugar/core` | **No**                       | `./macros`    |
| **Runtime**          | at the app's **run** time                                | none                            | Yes                          | `.`           |
| **`.d.ts` metadata** | consumer build time (read, not executed)                 | —                               | n/a                          | alongside `.` |

There are two cases, and most real packages are one or the other (some are both).

---

## Case 1 — Shipping macros (a compiler extension)

A macro is a function that runs **inside the consumer's transformer** and rewrites
their code (e.g. `regex\`...\``→`new RegExp("...")`). Macros import `typescript`.

### Rules

1. **Put macro definitions in a dedicated `./macros` entry**, never in `.`.
   `typescript` is multi-MB and must not reach the app bundle.
2. **Register on import.** The transformer loads your `./macros` entry for its side
   effects; call `globalRegistry.register(...)` at module scope.
3. **Declare `typesugar.macros` in your `package.json`** so the compiler can
   actually **find** that entry ([PEP-055](https://github.com/typesugar/typesugar/blob/main/peps/PEP-055-macro-package-discovery.md)):
   ```jsonc
   { "typesugar": { "macros": "./macros" } }
   ```
   Without this field your `./macros` entry exists but is never `require()`'d —
   nothing discovers it. See "Getting discovered" below for what happens next,
   which differs depending on whether you publish under the `@typesugar/` scope.
4. **Keep `typescript` an optional peer dependency** (`"*"`), never a runtime dependency:
   typesugar gives your macros [its own TypeScript 6](../writing-macros/publishing-macros.md#your-macros-typescript).
   `@typesugar/core` is imported only by the `./macros` entry, so it can be a regular
   dependency (as in the strings example below) or a peer dependency; either way, the `.`
   runtime entry must not import it.
5. **Emit references to runtime symbols, don't inline them.** If your macro needs a
   helper at runtime, put the helper in the `.` runtime entry and have the macro emit
   an import to it (use `ctx.ensureImport(symbol, "your-pkg")`, or emit a bare
   identifier the consumer imports).

### Getting discovered

The compiler only ever `require()`s a package's `./macros` entry if that
package's own `package.json` declares `typesugar.macros` — there is no other
discovery path (no name list to get added to, no prefix convention to match).
What happens after it's declared depends on your package's npm scope:

- **Published under `@typesugar/`**: auto-discovered, unconditionally, the
  moment a consumer imports anything from your package. No action required on
  the consumer's part. (This scope is reserved for the typesugar project's own
  packages.)
- **Published under any other name or scope** (the common case for a
  third-party macro package): the first time a consumer's build encounters
  your package declaring `typesugar.macros`, the build **fails** with a
  diagnostic naming your package and pointing at
  `typesugar approve-macros`. Running that command once lists what's new,
  prompts for confirmation, and writes the approval into the consumer's own
  `typesugar.config.ts` (committed to their repo, so every subsequent build —
  local or CI — proceeds without re-prompting). This is by design, not a bug
  to work around: compiling code that imports your package means running your
  package's code at build time, and typesugar requires the consumer to
  explicitly consent to that for anything outside its own first-party scope —
  see [`docs/SECURITY.md`](../SECURITY.md) for the full rationale. Mention this
  one-time step in your own package's README so consumers aren't surprised by
  it.

Approval is by name, for the package an import resolves to as Node resolves
it (from the importing file, so pnpm's per-package `node_modules` work). A
copy of your package vendored into the consumer's repository and imported by a
relative path is the consumer's own code: it loads without approval, as their
other source does (see [`docs/SECURITY.md`](../SECURITY.md#what-typesugar-trusts)).
Its macros entry is the vendored copy's own file (through its `exports` map, or
as a path in its directory), never an npm copy of the same name.

Your package can't approve itself. A consumer's build never reads config inside
`node_modules`, so a `typesugar.config.*` file or a `"typesugar": { "security": … }`
block in your published package has no effect there.

### Worked example: `@typesugar/strings`

`strings` is split into two source files:

```
src/index.ts    →  the `.` runtime entry: regex/html/fmt/raw STUBS (typed, throw if
                   the transformer didn't run) + __typesugar_escapeHtml (the helper
                   the html macro emits calls to). No `typescript` import.
src/macros.ts   →  the `./macros` entry: regexMacro/htmlMacro/fmtMacro/rawMacro +
                   register(); register();  // imports `typescript`
```

`package.json`:

```jsonc
{
  "exports": {
    // types nested under import/require, so CommonJS consumers get .d.cts
    // types (a flat top-level "types" gives them ESM types: TS1479)
    ".": {
      "import": { "types": "./dist/index.d.ts", "default": "./dist/index.js" },
      "require": { "types": "./dist/index.d.cts", "default": "./dist/index.cjs" },
    },
    "./macros": {
      "import": { "types": "./dist/macros.d.ts", "default": "./dist/macros.js" },
      "require": { "types": "./dist/macros.d.cts", "default": "./dist/macros.cjs" },
    },
  },
  // Required for the compiler to find the ./macros entry above — see
  // "Getting discovered" (PEP-055).
  "typesugar": {
    "macros": "./macros",
  },
}
```

`tsup.config.ts`: `entry: ["src/index.ts", "src/macros.ts"]`.

### A lazy `pipe` of your own

If your library has a lazy `pipe(data, ...steps)`, its `./macros` entry can declare the steps
with `defineLazyPipe` from `@typesugar/fusion/macros`, and typesugar compiles each `pipe` call
in your users' code (and your own) into one loop with your `pipe`'s semantics. Each step must
also be callable data-first, `map(data, f)`, with the behaviour of `map(f)(data)` (remeda's
`purry`): the compiled code uses that form where it runs a step on a whole array. See
[Compiling a library's `pipe`](./fusion.md#compiling-a-librarys-pipe).

For a library that publishes only `dist/` today, this `exports` and `files` shape passes
`attw` and `publint` (from the remeda case study), with `@typesugar/fusion` as an optional
peer dependency:

```jsonc
// package.json
{
  "exports": {
    ".": { "import": "./dist/index.js", "require": "./dist/index.cjs" },
    "./macros": { "types": "./macros.d.cts", "default": "./macros.cjs" },
  },
  "files": ["dist/*", "macros.cjs", "macros.d.cts", "macros/package.json"],
  "typesugar": { "macros": "./macros" },
  "peerDependencies": { "@typesugar/fusion": "^0.2.0" },
  "peerDependenciesMeta": { "@typesugar/fusion": { "optional": true } },
}
```

- `macros.cjs` calls `defineLazyPipe(...)`, required from `@typesugar/fusion/macros`. It is
  CommonJS because the macro loader `require()`s the entry (below).
- `macros.d.cts` is `export {};`, so typed resolution of `./macros` succeeds.
- `macros/package.json` (`{ "main": "../macros.cjs", "types": "../macros.d.cts" }`) is for
  node10 resolution, which ignores `exports`.
- `@typesugar/fusion` is an optional peer: only users who build with typesugar load the
  entry.

Your own tests can import your package by name (a tsconfig `paths` entry onto `src/`):
that is your own code, so your macros load without approval there.

### Declarations for a library that uses macros

Your `.d.ts` files must describe the **expanded** code: a consumer's `tsc` never sees
your source. TypeScript computes declarations from the program it type-checked, so
anything that checks the unexpanded source (plain `tsc`, tsup's own `dts` step) gets them
wrong: a pattern-bound name in a `match()` is undeclared, and an exported function that
returns one is typed from the stub types instead of the result. Emit them through
typesugar:

| Build             | Declarations                                                                                                                                                                                   |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| tsup              | `defineConfig(withTypesugar({ …, dts: true }))` from `unplugin-typesugar/tsup` ([esbuild/tsup guide](../getting-started/environments/esbuild.md#with-tsup)); needs TypeScript 6 in the project |
| `tsc` / ts-patch  | `typesugar build` with `declaration: true` ([tsc guide](../getting-started/environments/tsc.md#declarations))                                                                                  |
| any other bundler | `typesugar build --emitDeclarationOnly --declarationDir dist` after it                                                                                                                         |
| a script          | `emitDeclarations({ project, declarationDir })` from `@typesugar/transformer`                                                                                                                  |

An `@opaque` type is erased only in the JavaScript (`Some(3)` is `3`). The expanded code
the declarations come from still has `Some(3)`, so TypeScript infers an exported
declaration's type from the call: `export const a = Some(3)` is `declare const a:
Option<number>`, and `function mk(n: number) { return n > 0 ? Some(n) : None }` returns
`Option<number>`.

Nothing is erased inside the module that declares the `@opaque` type, so `m.value` or
`m.add(n)` there reads a member the number doesn't have. Convert explicitly in that file
(`m as unknown as number`). `typesugar check --check=expanded` reports each such use, and any
other member the expansion left in the code, as [TS9228](../errors/TS9228.md).

tsup bundles the declarations into one `.d.ts` per entry. That works for instances,
derives, extractors and `@opaque` types, as long as each `@opaque` type's companions are
exported under the method names from the entry that declares the type: see rule 1 under
Case 2 below.

Check the result: the `.d.ts` files should import nothing from typesugar packages unless
your public types really use them. Type tests that run plain `tsc` should import the
built declarations (or run under `typesugar check`), not the source.

The transformer's macro-loader `require()`s exactly the specifier your
`typesugar.macros` field names — `"./macros"` resolves to `your-pkg/macros`
through your own `exports` map, so the split above is what actually gets
loaded, no guessing involved. Verify with
`node scripts/check-runtime-purity.mjs` — it loads every CommonJS entry, and fails
if one doesn't load or a runtime entry loads `typescript`.

The field can also name another package's macros (`typesugar` itself has
`"@typesugar/macros"`). List that package in your `dependencies`: it is looked up from
your package, and with pnpm or Yarn Plug'n'Play the project can't see it.

---

## Case 2 — Shipping runtime library code

This is plain, **post-transform** TypeScript: companion functions, zero-cost types,
derived instances as plain objects. It works under plain `tsc` with no typesugar
setup. The `.d.ts` carries `@opaque`/`@derive` annotations that an _optional_
consumer-side transformer reads to enable dot-syntax.

A source file with an `@opaque` tag and no typesugar import is an error (TS9237) where the
transformer does run on it, as in tests that use the Vite plugin. Say that the tag is for
your users with a comment on the declaration's line:
`export interface Money /* @ts-no-typesugar macros */ {`. The `.d.ts` doesn't have it.

### Rules

1. **Export each `@opaque` type's companions, under the method names, from the module
   that declares the type.** A consumer's transformer finds the companions among the
   exports of the `.d.ts` module that declares the `@opaque` type: exported functions
   whose first parameter is the type become its methods (`map(opt, f)` for `opt.map(f)`),
   exported PascalCase functions returning it and constants typed `Option<never>` become
   its constructors. Mark a constructor that only returns its argument with
   `@opaque-identity`, and a consumer's call of it is erased. Without the mark it is called,
   since a `.d.ts` doesn't say what a function does ([what is erased](#what-is-erased)). The
   exports are read through the type checker, so a per-module `.d.ts` (`export declare
function map`) and a bundled one (rollup-plugin-dts, which tsup's `dts` uses:
   `declare function map` with one `export { … }` list, renames included) both work. The
   consumer imports the companions by the specifier that module resolution maps to that
   `.d.ts`: the subpath your `exports` map gives it (`@your-pkg/data/option`), or the
   package entry for a bundled one. The JavaScript at that specifier must export the same
   names. A bundler renames colliding declarations (`map` → `map$1`) and can export only
   one of them as `map`, so two `@opaque` types whose methods share a name need separate
   entries: per-module output (`typesugar build --emitDeclarationOnly`, or
   `tsc --emitDeclarationOnly` if the source has no macros, with `tsup` `bundle:false`
   and a `"./*"` export) or one tsup entry per type. Instances (`@impl`, `@derive`
   companions, `derived<…>()`) and `Destructure` extractors have no such constraint: an
   instance is imported by its exported name even when the bundler renamed its
   declaration. A library can use `withTypesugar({ dts: true })`, as the
   `typesugar create library` template does.
2. **Companions must be importable and collision-free.** Same-named companions for
   different types (Option's `map` vs Either's `map`) can't be one top-level export —
   give each type its own subpath (`@your-pkg/data/option`) or namespace.
3. **Use `.js` extensions on relative imports in your source.** TypeScript copies
   import specifiers verbatim into the emitted `.d.ts`; under NodeNext, extensionless
   relative imports are invalid and the types collapse to `any` for consumers.
4. **Don't leak host globals.** e.g. use `ReturnType<typeof setInterval>` instead of
   `NodeJS.Timer` so the public `.d.ts` doesn't force `@types/node`.
5. **Ship instances next to their types.** An exported instance (`@impl`, `@derive`d,
   or `derived<TC<T>>()`) in the module that declares the type is found by consumers
   who import that module, or an index that re-exports it: their `===`, `summon`,
   `= implicit()` and method syntax use it. A `@derive` companion is declared as a member
   of the type's namespace with an `/** @impl import("@typesugar/std").Eq<Point> */` tag
   (`Point.Eq`), and a `derived<…>()` constant gets an `/** @impl */` tag, so the
   declarations must come from typesugar (the table above), not plain `tsc`. Leave
   `removeComments` off, because it removes the tags too ([TS9013](/errors/TS9013)). A hand-written `@impl` tag names its typeclass by declaration, and
   declaration emit drops an import that only the tag uses: write
   `@impl import("<module>").TC<T>` in a library, or use the typeclass elsewhere in the
   file so its import stays. Re-export
   the type by name as a value (`export { Point } from "./point.js"`), not with
   `export type`: the companion is part of the value `Point`, and `export type` leaves it
   out of the JavaScript. `typesugar check` and `build` accept the value form under
   `verbatimModuleSyntax` and `isolatedModules` too. Extractors for `match` are `Destructure` instances, which
   resolve from the module that declares the constructor, as `@typesugar/fp` ships
   `destructureSome` next to `Some`; give each a `@destructure` tag so consumers'
   patterns are inlined ([Custom Extractors](./pattern-matching.md#custom-extractors)).
6. **Let the declarations say which parameters are filled in.** A `.d.ts` has no default values,
   so `S: Show<A> = implicit()` can't be told there from any other optional parameter.
   `typesugar build` and `withTypesugar({ dts: true })` declare it as
   `S?: import("typesugar").Implicit<Show<A>>`, which says that a call gets its instance. If
   something else makes your declarations (plain `tsc`, a ts-patched `tsc`, tsup's own `dts`,
   `typesugar watch` with TypeScript 6), write the type in the source:
   `S: Implicit<Show<A>> = implicit()`. Without it a user's call leaves the instance out, and
   `implicit()` throws.

7. **Make an old overload generic when you add one for any type.** With
   `connect(pool: Pool): Db` before `connect<C>(c: C, on?: Implicit<Connection<C>>): Db`,
   TypeScript doesn't simply take the first that fits. It first looks for one whose parameter is
   a strict supertype, and only the second is that for a pool whose type lacks an optional member or
   has an `any` in it, so the call is TS9001. `connect<P extends Pool>(pool: P): Db` keeps the calls that it had.

### What is erased

An `@opaque` type is erased only in the JavaScript (`Some(3)` is `3`):

| Written                         | Replaced by       | When                                                                                                      |
| ------------------------------- | ----------------- | --------------------------------------------------------------------------------------------------------- |
| A constructor call, `Meters(5)` | Its argument, `5` | The function's body is one `return` of its only parameter (type assertions allowed), which has no default |
| The same, from a `.d.ts`        | Its argument      | The declaration is marked `@opaque-identity`, on every overload                                           |
| A constant, `None`              | Its value, `null` | Its initializer is a literal; from a `.d.ts`, its type allows one value (`Option<never>` on `A \| null`)  |
| A read of `m.value`             | `m`               | The underlying type has no `value` of its own                                                             |

A constructor that validates, rounds or parses (`if (n < 0) throw …`) is always called, and
a constant made by a call (`const Marathon = Meters(42195)`) is always imported.

#### Marking a constructor for consumers

```ts
/** @opaque-identity */
export function Meters(n: number): Meters {
  return n as unknown as Meters;
}
```

The mark goes into your `.d.ts`, where a consumer's transformer reads it. In a file that
imports `typesugar`, building the library checks the mark: it is an error on a function whose
body does more than return its parameter, on an overload set where only some are marked, and
on a constructor it can't work for (an arrow function in a `const`, a `let`, one that isn't
exported). A library built by plain `tsc` isn't checked. There the mark is your promise, as the
`@opaque` tag is: if it is wrong, consumers skip what the constructor does.

#### An accessor named `value`

Declare `value` with the type in the tag: `readonly value: number` on `@opaque number`. If the
underlying type has a `value` itself (`@opaque { value: number; unit: string }`), `m.value`
reads that field. A `value` that can be neither, such as `value: number` on `@opaque string`, is an
error where it is declared. TypeScript decides what the type in the tag means, so it can be any
type that is in scope at the interface, another `@opaque` type included. Name an `@opaque` type
inside another type as the tag does: `readonly value: Meters[]` on `@opaque Meters[]`, not `number[]`.

If only some of the underlying type's values have a `value`, declaring it with that field's type
is an error too (`readonly value: string` on `@opaque { value: string } | string`, or `readonly
value: A` on `@opaque { value: A } | null`), even if every read is behind a test. Declare the
whole type (`readonly value: { value: string } | string`) and test `x.value`, or replace it with a
method and export its function. Where every value is an object, `readonly value: T | undefined` is
right as well: that is what the read gives.

A description can follow the type: `/** @opaque number - the distance in metres */`.

#### An `@opaque` value as a structural type

TypeScript sees the interface, so it accepts an `@opaque` value wherever an object with those
members is expected. The run-time value doesn't have them. `typesugar check --check=expanded`
reports each such use as [TS9230](../errors/TS9230.md):

```ts
const total = (xs: { value: number }[]) => xs.reduce((sum, x) => sum + x.value, 0);
total([Meters(5)]); // TS9230. NaN: at run time, 5 has no `value`
const copy = { ...Meters(5) }; // TS9230. {}
```

The same goes for a constraint (`T extends { value: number }`) and for a method the constraint
asks for. Pass an object that has the member (`total([{ value: Meters(5).value }])`), or write
the function for the type itself (`(xs: Meters[]) => …`), where `x.value` is erased.

A brand is safe to ask for. `readonly __currency: "USD"` keeps two `@opaque number` types apart,
typesugar rewrites nothing for it, and `<C extends { __currency: string }>` accepts the value.

### Worked example: `@typesugar/fp` Option

`Option<A>` is an `@opaque A | null` interface in `src/data/option.ts`, with companion
functions co-located:

```ts
/** @opaque A | null */
export interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>; /* … */
}
/** @opaque-identity */
export function Some<A>(value: A): Option<A> {
  return value as unknown as Option<A>;
}
export function map<A, B>(opt: Option<A>, f: (a: A) => B): Option<B> {
  /* … */
}
```

`tsup` emits per-module JS (`bundle:false`), `tsc -p tsconfig.build.json` emits
per-module `.d.ts`, and `package.json` exposes every module via a `"./*"` wildcard
export. A consumer can then:

```ts
// Standalone (plain tsc, no transformer): call the companion directly.
import { Some, Option } from "@typesugar/fp";
import { map } from "@typesugar/fp/data/option";
const r: Option<number> = map(Some(42), (x) => x + 1);

// With the transformer: dot-syntax, rewritten to the same companion.
const r2 = Some(42).map((x) => x + 1); // → map(42, (x) => x + 1)
```

---

## One spelling for each job

Give each job one spelling, whether it is a macro, a label, a tag, an option or a function:

- Add a second only for a job the first can't do, and say in the docs which job that is.
- Don't add aliases. Each one is another thing for people and coding agents to choose between, and another path for you to keep correct.
- When you find a better spelling, replace the old one: deprecate it and offer an automatic fix in the same release, and remove it in a
  later one.

typesugar follows [the same rule](https://github.com/typesugar/typesugar/blob/main/peps/PEP-070-one-form-per-feature.md).

## Consumer tiers (what your users get)

|                                                             | Standalone (plain `tsc`)                                    | With the typesugar transformer |
| ----------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------ |
| Companion functions (`map(opt, f)`, `Type.Eq.equals(a, b)`) | ✅ works                                                    | ✅ works                       |
| Dot-syntax (`opt.map(f)`, `a.equals(b)`)                    | ❌ (types check, but throws at runtime for zero-cost types) | ✅ rewritten to companions     |
| Tagged-template / attribute macros                          | ❌ stubs throw                                              | ✅ expanded                    |

**Honest limit:** a _zero-cost_ type can't offer working dot-syntax standalone —
`Some(42)` is literally `42` and has no methods. Make the companion API first-class
and document that dot-syntax requires the transformer.

## Checklist

- [ ] Macros (if any) live in `./macros`; the `.` entry never imports `typescript`
      (run `scripts/check-runtime-purity.mjs`).
- [ ] `package.json` declares `typesugar.macros` pointing at that entry — without
      it, the compiler never discovers your macros at all (PEP-055).
- [ ] If publishing outside the `@typesugar/` scope, your README mentions the
      one-time `typesugar approve-macros` step consumers will hit.
- [ ] `typescript` (optional) and `@typesugar/core` are peer/dev deps, not runtime deps.
- [ ] If you ship `@opaque` types: each type's companions are exported under the
      method names from the entry or subpath that declares the type (per-module output
      when two types' methods share a name).
- [ ] If the source uses macros, the declarations come from the expanded program
      (`withTypesugar` for tsup, `typesugar build` otherwise) and import nothing from
      typesugar.
- [ ] Each job has one spelling; a form you replaced is deprecated with a fix.
- [ ] Relative imports in source use `.js` extensions (NodeNext-safe `.d.ts`).
- [ ] Companions are importable from a collision-free subpath/namespace.
- [ ] No host-global types (`NodeJS.*`) leak into the public `.d.ts`.
- [ ] Verified both tiers: a plain-`tsc` consumer (companions) and a typesugar
      consumer (sugar) both compile and run.
