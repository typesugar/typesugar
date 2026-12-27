# CLI Reference

The `typesugar` CLI compiles TypeScript with macro expansion.

## Installation

The CLI is included with `@typesugar/transformer`:

```bash
npm install --save-dev @typesugar/transformer
```

Run with:

```bash
npx typesugar <command> [options]
```

## Commands

### build

Compile TypeScript with macro expansion.

```bash
typesugar build [options]
```

**Options:**

- `-p, --project <path>` — Path to tsconfig.json (default: tsconfig.json)
- `-v, --verbose` — Enable verbose logging
- `--check=expanded` — Type-check the expanded program (the code the build emits) instead
  of the source as written, and report each error where you wrote it. An error in code a
  macro generated is reported at the macro call, with the expanded code it is in; an error
  a macro's own error caused is not repeated. No diagnostic suppression rule is involved.
  Opt-in; it becomes the default in a later release. Without it (`--check=source`, the
  default), `build` type-checks the source with typesugar's suppression rules and the
  expansion only of the constructs whose bound names the source can't check and of
  `@impl` instances (see `check` below). See [The expanded check](#the-expanded-check).
  In a project on TypeScript 7.1 or later it is always on.
- `--strict`, `--strict=incremental` — Aliases of `--check=expanded`.
- `--emit-expanded <dir>` — Also write every source file's expanded text under `<dir>`,
  at its path relative to the tsconfig, so plain `tsc` or a reviewer can read what was
  checked. It is the type-checked text, not the code that runs: `Some(42)` and `m.value` on
  an `@opaque` type are still there. `typesugar expand` shows what runs.
- `--show-suppressed-diagnostics` — Also print the diagnostics typesugar's
  suppression rules filtered out (audit mode)
- `--json` — Print one JSON document on standard output (see [JSON output](#json-output)).
- `--emitDeclarationOnly` — Write only `.d.ts` files. Use it after a bundler (tsup,
  esbuild, Vite) has built the JavaScript.
- `--declarationDir <dir>` — Directory for the `.d.ts` files, overriding the tsconfig.
  `--emitDeclarationOnly` needs this, `declarationDir` or `outDir`.

`build` emits `.js`/`.d.ts` and exits non-zero if any diagnostics (including macro
errors) are found.

The `.d.ts` files are emitted from the **expanded** program, so they describe what the
macros produce: an exported `function area(s: Shape) { return match(s)… }` is declared
`area(s: Shape): number`, and the declarations import nothing from typesugar. (Plain `tsc`
and tsup's own `dts` step see the unexpanded source instead.) Declaration-emit errors are
reported against the expanded code. `noEmitOnError` is decided on the same diagnostics
`build` reports.

**Examples:**

```bash
# Build with default config
typesugar build

# Build with custom config
typesugar build --project tsconfig.build.json

# Build with verbose output
typesugar build --verbose

# Type-check the expanded program, and keep the expansion for review
typesugar build --check=expanded --emit-expanded expanded

# Only the .d.ts files, into types/
typesugar build --emitDeclarationOnly --declarationDir types
```

### watch

Watch mode — recompile on file changes.

```bash
typesugar watch [options]
```

**Options:**

- `-p, --project <path>` — Path to tsconfig.json
- `-v, --verbose` — Enable verbose logging
- `--check=expanded` — Check the expanded program on every rebuild (see `build`)
- `--show-suppressed-diagnostics` — Show suppressed diagnostics (audit mode)

**Examples:**

```bash
# Watch with default config
typesugar watch

# Watch with verbose output
typesugar watch --verbose
```

Each rebuild reports what `check` would, at the positions as written, and ends with
`Found N errors. Watching for file changes.`, where N counts the errors it printed: macro errors
included, diagnostics the suppression rules hid left out. That includes the type check of the
expansion of the constructs whose bound names the source can't check (see `check` below), so
`user.nme` in a comprehension is reported on every rebuild, as `check` reports it. With
`--check=expanded`, each rebuild reports what `check --check=expanded` would.

An error stays in every report until it is fixed, whether the fix is in its own file or in one that
the file imports, directly or not. So `Found 0 errors` means that `check` would find none either.

- With `noEmitOnError`, watch writes nothing while a rebuild reports an error, a macro's error
  included. The first rebuild without errors writes all that changed since.
- With `noEmit` or `emitDeclarationOnly`, watch still expands the macros, to report their errors.

### check

Type-check with macro expansion, but don't emit files. **Exits non-zero on
diagnostics — use this as your CI gate.**

```bash
typesugar check [options]
```

**Options:**

- `-p, --project <path>` — Path to tsconfig.json
- `-v, --verbose` — Enable verbose logging
- `--check=expanded` — Type-check the expanded program instead of the source as written
  (see `build` and [The expanded check](#the-expanded-check)); `--strict` and
  `--strict=incremental` are aliases.
- `--emit-expanded <dir>` — Also write every source file's expanded text under `<dir>`, as
  type-checked (see `build`).
- `--contracts-report` — List the contract checks the prover removed or
  [guarded](/guides/contracts#what-a-forall-says-of-an-element), with what each one trusts, and the places that make refined values without a check (see
  [What a removed check trusts](/guides/contracts#what-a-removed-check-trusts)). `--verbose` also
  lists the removals that trust nothing. For each `requires:` it counts the calls that are proven to meet it, those that
  [break it](/guides/contracts#calls-that-break-a-precondition), and the others. `--contracts-report=json` prints one JSON document on
  stdout, with every condition in it; diagnostics stay on stderr. The exit code is `check`'s.
- `--show-suppressed-diagnostics` — Show suppressed diagnostics (audit mode)
- `--json` — Print one JSON document on standard output (see [JSON output](#json-output)).

> **`check` vs `build`:** `check` type-checks and emits nothing; `build` emits to
> your `outDir`. Both report the same diagnostics (after typesugar's diagnostic
> suppression filtering removes the phantom errors valid pre-expansion source
> produces) and both exit non-zero when errors are found — so a green `build` means
> "compiled, no errors detected." Where the filter hides the names a construct binds (a
> do-notation comprehension's steps, a fluent `match()` or `match:` case's pattern, an
> `ensures:` block's `result`), their uses can't be checked as written: `check` and `build` type-check that
> construct's expansion and report what is wrong inside it at the line you wrote
> (`fetchAge(user.nme)` in a comprehension). The same goes for an `@impl` instance without a
> type annotation, which meets its typeclass only in the expansion: a missing or misspelled
> member is an error at the instance. A file that uses a value which a derive makes (`Point.Eq`, or a
> constructor from `@derive(Destructure)`), and each file that imports such a file, directly or through
> others, is checked as if you had written that value below its type.
> An extension or an operator on such a value can't be rewritten where typesugar needs its type first
> (`Point(1).norm()`, `Point(1) < Point(2)`): that is an error, and says what to write. It isn't reported for an operator on such a
> value that a comprehension or a `match` arm gives a name (`x << Promise.resolve(Point(1))`, then `x === a`), so give that name to a
> variable with a type. The editor reports all of these too, except a comparison
> or a `-` that can't be rewritten. An
> [extension](../guides/extension-methods.md) called as a method, `x.f(y)`, is checked as the function call `f(x, y)`. Use `typesugar check`, not `tsc --noEmit`, as the
> CI type-check: `tsc --noEmit` never runs the transformer, so it type-checks the
> unexpanded source.
>
> `typesugar doctor` warns when `skipLibCheck` is off, because some typesugar
> package declarations (e.g. `@typesugar/fp`) may produce errors without it.

**Examples:**

```bash
# Type-check only
typesugar check

# Type-check with custom config
typesugar check -p tsconfig.check.json

# Type-check the expanded program instead of the source
typesugar check --check=expanded

# For a tool or an AI assistant
typesugar check --json

# Which contract checks were proven away, and why
typesugar check --contracts-report
```

#### The expanded check

`--check=expanded` type-checks the program the macros produce and reports its errors at the positions you wrote. The default check types the source as
written and hides the errors valid typesugar code produces there with suppression rules;
the expanded check needs no rules, so what it reports is what the emitted code gets wrong.

In a project on TypeScript 7.1 or later, `check`, `build` and `watch` always make this check, with the project's own
TypeScript, which also writes the JavaScript and the `.d.ts` files
([more](/getting-started/troubleshooting#typescript-7)).

- **Errors in your code** are reported at your token, through the expansion's source map
  and the rewrites before it (HKT `F<A>`, comprehensions).
- **Errors only in generated code** are reported at the macro call, with a related note
  quoting the expanded code. A specialised copy of a function counts as generated: an error
  in it is reported at the call it was made for. These are bugs in the macro; report them.
- **An error a macro's own error caused** inside the same call is not repeated.
- **`// @ts-expect-error` and `// @ts-ignore`** apply to the lines you wrote them above,
  even where the expansion moved the code. An unused `@ts-expect-error` is reported there. One above a call that
  [breaks a precondition](/guides/contracts#calls-that-break-a-precondition) (TS9901) is used.
- **Unused bindings**: a binding your code uses as written is not reported unused because
  the expansion stopped using it. An import a JSDoc `@derive` tag activates counts as used. A name
  that only a macro declares isn't reported.
- **Code a macro discarded** (an argument it read at compile time, a decorator on an
  interface) is checked as written.

- **`@opaque` and `@adt` types** are checked as declared: the calls and member reads the
  JavaScript doesn't have (`Some(42)`, `m.value`) are still in the text that is checked. So
  a use of an opaque type's hidden members is an error, and so is an implicit conversion in your own code
  (`const o: Option<number> = maybeNull`): write `fromNullable(maybeNull)` or an
  assertion. The default check still accepts most implicit conversions; inside `match`,
  `seq:` and contracts it reads the expanded code and can report one.
- **What an erased value lacks at run time** is reported too, since the declared types accept it:
  a member that wasn't erased (`const { value } = m`, [TS9228](../errors/TS9228.md)), and an
  `@opaque` value given to a type that requires a member of it (`total([m])` for
  `{ value: number }[]`, [TS9230](../errors/TS9230.md)).

`--verbose` lists every error of the expanded program that was not reported, with the
reason.

#### JSON output

`check --json` and `build --json` print one JSON document on standard output and nothing
else there. The ordinary messages go to standard error, and exit codes don't change. A
project that can't be read (a bad `tsconfig.json`) gives a document too.

A tsconfig that lists only `references` has nothing of its own to check. `check`, `build` and
`fix` then exit 0 with a warning that names the referenced projects; run the command with
`--project` for each.

For this `src/point.ts`:

```typescript
import type { Ord } from "typesugar";

export type Sortable<A> = Ord<A> & Eq<A>;
```

```json
{
  "schemaVersion": 1,
  "command": "check",
  "project": "tsconfig.json",
  "ok": false,
  "summary": {
    "errors": 1,
    "warnings": 0,
    "files": 1,
    "fixable": 1
  },
  "diagnostics": [
    {
      "code": "TS2304",
      "source": "typescript",
      "severity": "error",
      "category": null,
      "message": "Cannot find name 'Eq'.",
      "notes": [],
      "help": null,
      "file": "src/point.ts",
      "start": { "line": 3, "column": 36, "offset": 74 },
      "end": { "line": 3, "column": 38, "offset": 76 },
      "related": [],
      "explanation": null,
      "documentationUrl": null,
      "fixes": [
        {
          "id": "add-import",
          "description": "Import Eq from \"typesugar\"",
          "preferred": true,
          "safe": true,
          "edits": [
            {
              "file": "src/point.ts",
              "start": { "line": 1, "column": 18, "offset": 17 },
              "end": { "line": 1, "column": 18, "offset": 17 },
              "newText": ", Eq"
            }
          ]
        }
      ]
    }
  ]
}
```

- **Positions** are in the source as you wrote it. Lines and columns count from 1, offsets
  from 0 (UTF-16 units, without a byte order mark). Files are relative to the tsconfig's
  directory. `start` and `end` are `null` where the error has no place in your source.
- **Order** is by position, except that a file's [TS9224](/errors/TS9224) warnings come
  first: inactive label syntax causes most of the errors after it.
- **`severity`** is `error` or `warning`. What typesugar reports as information is only in
  [`expand`](#expand) and the editor, such as a call that isn't specialized
  ([TS9602](/errors/TS9602)).
- **`source`** tells typesugar's codes from TypeScript's, which has a few of its own above
  TS9000. `category` and `explanation` are filled in for typesugar's.
- **`fixes`** are alternatives. All `edits` of one fix apply together. `safe` means the fix
  is meant to leave the program's behaviour, public API and other types as they are;
  `typesugar fix` applies fixes that are `preferred` and `safe`. A fix that must wait for
  another in the same file isn't `preferred` until that one is applied.
- **`suppressed`** appears with `--show-suppressed-diagnostics`: TypeScript errors that
  macros make valid.

The format is described by a JSON Schema,
`@typesugar/transformer/schema/diagnostics.schema.json`. Fields may be added;
`schemaVersion` changes when a reader could break.

### fix

Apply the fixes typesugar is sure of, check again, and repeat until none is left.

```bash
typesugar fix [options]
```

**Options:**

- `-p, --project <path>` — Path to tsconfig.json
- `--dry-run` — Print a unified diff and write nothing
- `--code <TS9xxx>` — Fix only this code. Repeat it, or separate codes with commas.
- `--max-rounds <n>` — Stop after `n` rounds of fixing (default: 25)
- `--check=expanded` — Check the expanded program between rounds (see `check`)
- `--json` — Report what was applied and what remains (same schema as `check --json`)

Exits 0 when no errors remain and 1 when some do. With `--dry-run`, the exit code and `ok`
describe the project as the edits would leave it, not the files on disk.

Files are written once, at the end, and only files of the project: never `node_modules`, a
file outside the project, or a `.d.ts`. `fix` writes nothing if one of them can't be written
or has changed since it was checked. If a write still fails, `fix` restores the files it has
written; `changedFiles` lists any it couldn't. A fix is skipped if it overlaps another (the
next round takes it) or would leave a file that doesn't parse. Text outside the edits,
comments included, is left as it is.

If a round adds an error, `fix` takes the round back and carries on without the fix to blame.
That is most likely the one that wrote the text the new error is in. When the error is somewhere
else, `fix` tries the fixes that touched its file (all of the round's, if none did) in halves,
until the one to blame is alone. Uses of one name that isn't imported share a fix, so they are
tried together. Each fix that isn't kept is printed as `Taken back`, with the error, and `--json`
lists it in `rolledBack`. An error counts as new when its place had none with that code, even if
another error went away. So a correct import is taken back too when it reveals an error the
missing name had hidden. The check can't see a change in what the program does, so run your tests
after `fix`.

Each try is a round. If `--max-rounds` stops the search, the fixes left are printed as `Still to
try`, and `--json` lists them in `untried`. One that may have added an error has that error. Run `fix` with
a higher `--max-rounds` to finish the search.

| Diagnostic                                                                                                   | Fix                                                                    | Applied by `fix`                                                                                                   |
| ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| TS2304, TS2552: a typesugar name is not imported                                                             | Import it                                                              | If the file already imports from typesugar and [nothing else could be meant](#when-a-fix-is-only-offered)          |
| TS2339, TS2551: a method is an extension of a typesugar package, and isn't imported                          | Import it                                                              | On the same terms, unless its function [takes any object](#when-a-fix-is-only-offered)                             |
| TS2353: `cacheable` on a macro, or `cacheDir`, options that typesugar no longer has                          | Remove it                                                              | Yes, if its value is a constant                                                                                    |
| [TS9060](/errors/TS9060): JSDoc `@derive` of a name that isn't imported                                      | Import it as a type                                                    | On the same terms, if the file already imports a typeclass                                                         |
| [TS9705](/errors/TS9705): no `import "typesugar/required"`                                                   | Add it, to the leaves of the import graph                              | Yes                                                                                                                |
| [TS9009](/errors/TS9009): `summon`/`implicit()` derived an instance                                          | Declare it with `derived<...>()`, after the imports                    | Unless other code could run before the declaration, or [another type would use it](#when-a-fix-is-only-offered)    |
| [TS9001](/errors/TS9001), [TS9106](/errors/TS9106), [TS9107](/errors/TS9107): a field's type has no instance | Import the instance a package ships, or add `@derive` to your own type | Unless [another type would use it](#when-a-fix-is-only-offered)                                                    |
| [TS9053](/errors/TS9053): a field uses an instance that came with another import                             | Import that instance by name                                           | Yes                                                                                                                |
| [TS9224](/errors/TS9224): a macro's label syntax is not activated                                            | Import its syntax module                                               | Unless the label could be a plain one                                                                              |
| [TS9804](/errors/TS9804): operator syntax is not activated                                                   | Import the operator's syntax module                                    | Arithmetic only, and not if the file also [uses the operator natively](#when-a-fix-is-only-offered) on such values |
| [TS9232](/errors/TS9232): a removed form of a feature                                                        | Write the one that stays                                               | A name or a tag; [the rest is yours](/errors/TS9232#what-fix-leaves-to-you)                                        |
| [TS9226](/errors/TS9226): a `match` misses cases                                                             | Add arms that throw                                                    | No, review them                                                                                                    |

The editor offers the same fixes, including the ones `fix` leaves to you, as quick fixes.

**Examples:**

```bash
# See what would change
typesugar fix --dry-run

# Fix one kind of error
typesugar fix --code TS9705
```

#### When a fix is only offered

`fix` leaves these to you, because they can change what a program that compiles does:

- **An instance another type would use.** Instances are found by a type's structure. After
  `const showA = derived<Show<A>>()`, a `summon<Show<B>>()` in reach uses `showA` too if
  `A` and `B` accept each other's values, and prints `A(x = 1)` for a `B`. An optional field
  is enough of a difference to matter: an `Eq<A>` ignores it.
- **A name with another meaning.** If a project file (a `.d.ts` counts), or a package that one
  imports or re-exports from, exports the name too, each module is offered. So is a name found only
  in a typesugar package the program already loads (`isValid`), since it could be any word. The import
  for a method is applied all the same if the function takes this value and not any object: `n.isEven()`
  of a number, but not `form.valid()` of your own class, where you may have misspelt one of its methods.
- **An operator already used natively.** `value + "text"` and `value += "text"` change
  meaning when `+` becomes a typeclass operator. An operand of type `any` or `unknown`, or
  of an unconstrained type parameter, may be such a value. That includes the names bound in
  a `seq:` block that has not been activated yet.

### explain

Print what a typesugar error code means and how to fix it. Works offline and outside a
project.

```bash
typesugar explain [code] [--json]
```

```bash
typesugar explain TS9001   # or 9001
typesugar explain          # list every code
```

### expand

Show what the macros made of a file. Similar to Rust's `cargo expand`. It prints the
statements they changed or added, each with its place in the source:

```typescript
// added after line 7
export namespace Point {
  /** @impl import("@typesugar/std").Eq<Point> */
  export const Eq = {
    equals(a: Point, b: Point): boolean {
      return a.x === b.x;
    },
    notEquals(a: Point, b: Point): boolean {
      return !(a.x === b.x);
    },
  };
}

// The rest is as written. For the whole file: --full
```

An import the macros removed isn't listed; one they added is. Errors, warnings and information go to
standard error. No other command prints the information, such as why a call isn't specialized
([TS9602](/errors/TS9602)), because it asks for no change.

```bash
typesugar expand <file> [options]
```

**Arguments:**

- `<file>` — Source file to expand (required)

**Options:**

- `-p, --project <path>` — Path to tsconfig.json
- `--full` — Show the whole file as expanded, not only the statements that changed
- `--diff` — Show the changed statements as a diff against the source. Both sides are
  formatted alike, so a line differs only where the code does
- `--ast` — Show expanded AST as JSON
- `--js` — Show the transpiled JavaScript instead of expanded TypeScript
- `-v, --verbose` — Enable verbose logging

**Examples:**

```bash
# Show the statements the macros changed or added
typesugar expand src/main.ts

# Show the whole expanded file
typesugar expand src/main.ts --full

# Show diff
typesugar expand src/main.ts --diff

# Show AST
typesugar expand src/main.ts --ast

# Show the JavaScript that would run
typesugar expand src/main.ts --js
```

### run

Compile and execute a file with macro expansion. Like `ts-node` but with macros.

```bash
typesugar run <file> [options]
```

**Arguments:**

- `<file>` — Source file to run (required)

**Options:**

- `-p, --project <path>` — Path to tsconfig.json
- `-v, --verbose` — Enable verbose logging
- `--cache <dir>` — Where to keep the transformed files, so that the next run is faster (default: `.typesugar-cache/transforms`)
- `--no-cache` — Don't keep them, or use those that are kept. [What the cache can't see, and CI](/PERFORMANCE#what-the-cache-cant-see)

If any macro fails to expand, `run` prints the errors and exits 1 without
executing the file. Otherwise its exit code is the script's own exit code
(`128 + n` if the script is killed by signal `n`).

**Examples:**

```bash
# Run a script
typesugar run examples/showcase.ts

# Expand every file again
typesugar run examples/showcase.ts --no-cache

# Run with verbose output
typesugar run src/script.ts --verbose
```

To run TypeScript through Node itself (tsx, `node --test`, tape, benchmarks, several
entry points, other Node flags), use the module hooks instead:
`node --import typesugar/register src/main.ts`. See
[Node.js, tsx and node:test](/getting-started/environments/node).

### preprocess

Preprocess files for HKT syntax only (`F<A>` → `Kind<F, A>`), with no macro expansion. Useful for debugging.

```bash
typesugar preprocess <files|dirs> [options]
```

**Arguments:**

- `<files|dirs>` — Files or directories to preprocess

**Options:**

- `--outDir <dir>`, `-o <dir>` — Output directory (default: `.typesugar`)
- `--inPlace` — Preprocess files in place (overwrites originals; can't be combined with `--outDir`)
- `-v, --verbose` — Enable verbose logging

**Examples:**

```bash
# Preprocess to .typesugar directory
typesugar preprocess src/

# Preprocess a single file
typesugar preprocess src/main.ts

# Preprocess in place (careful!)
typesugar preprocess src/ --inPlace

# Custom output directory
typesugar preprocess src/ --outDir preprocessed/
```

### init

Interactive project scaffolder.

```bash
typesugar init [options]
```

**Options:**

- `-y, --yes` — Non-interactive: accept the default for every question (required in
  CI, or when an AI assistant runs `init`)
- `--persona <name>` — `end-user`, `app-developer` or `extension-author` (default
  with `--yes`: `app-developer`)
- `--ai` — Write AI-assistant context (`AGENTS.md`) without asking, and install the
  Claude Code skill
- `--no-ai` — Skip AI-assistant context entirely
- `-v, --verbose` — Enable verbose logging

**What it does:**

1. Detects your stack (Vite, Webpack, Next.js, etc.)
2. Installs required packages
3. Configures tsconfig.json
4. Patches build configs
5. Installs ts-patch and adds a `prepare` script for it (only needed if you build with a
   patched `tsc`; `typesugar build` and the bundler plugins don't use it). In a project on
   TypeScript 7 or 5, where ts-patch and the editor plugin can't run typesugar, it sets up neither. On
   7, where ts-patch fails every install, it takes an earlier `init`'s out of the `prepare` script
6. Writes an example file (`src/typesugar-example.ts`)

**Examples:**

```bash
# Interactive setup
typesugar init

# Non-interactive (CI / AI agent)
typesugar init --yes
typesugar init --yes --persona end-user --ai
```

### create

Create a new project from a template.

```bash
typesugar create <template> [name] [options]
```

**Arguments:**

- `<template>` — Template to use (app, library, or macro-plugin)
- `[name]` — Project name (defaults to `my-<template>`)

**Available Templates:**

| Template       | Description                                     |
| -------------- | ----------------------------------------------- |
| `app`          | Vite application with comptime, derive, and sql |
| `library`      | Publishable library with typeclasses            |
| `macro-plugin` | Custom macros package                           |

**Examples:**

```bash
# Create an app project
typesugar create app my-app

# Create a library project
typesugar create library my-lib

# Create a macro plugin
typesugar create macro-plugin my-macros

# Interactive mode (prompts for template and name)
typesugar create
```

**What it does:**

1. Copies template files to new directory
2. Updates package.json with project name
3. Provides next steps instructions

### doctor

Diagnose configuration issues.

```bash
typesugar doctor [options]
```

**Options:**

- `-v, --verbose` — Enable verbose logging (includes macro expansion test)

**Checks performed:**

- package.json exists
- TypeScript version: warns if the project's own is older than 6, or is 7 and something in the
  project needs 6 (the editor plugin in `tsconfig.json`, ts-patch, ts-loader)
- On TypeScript 7, scripts that run ts-patch, which crashes there: the project's, and its
  workspace root's if the TypeScript is installed there
- Macro packages from outside typesugar: warns if this Node.js can't run them next to
  TypeScript 7
- tsconfig.json exists
- Language service plugin configured
- Transformer plugin configured, ts-patch installed, ts-patch active (TypeScript patched) and
  prepare script configured: only for a project that compiles through a patched `tsc`
  (ts-patch installed, or the tsconfig `transform` plugin with a `tsc`/`tspc` script). A
  project that builds with `typesugar build`, runs under `node --import typesugar/register`
  or uses a bundler plugin shows them as skipped.
- `@typesugar/transformer` installed
- `skipLibCheck` enabled (warning only)
- Macro registration
- unplugin installed (for bundlers)
- Package version consistency

`doctor` exits 1 if any check fails; warnings alone exit 0.

**Examples:**

```bash
# Run diagnostics
typesugar doctor

# Verbose diagnostics
typesugar doctor --verbose
```

**Output:**

```
✓ package.json exists
✓ TypeScript version
✓ tsconfig.json exists
✓ Transformer plugin configured
✓ Language service plugin configured
✓ ts-patch installed
✓ ts-patch active
✓ prepare script configured
○ unplugin-typesugar (for bundlers) - skipped: No bundler detected
✓ Package version consistency

All checks passed!
typesugar is properly configured and ready to use.
```

### approve-macros

Review and approve third-party macro packages (PEP-055).

```bash
typesugar approve-macros [options]
```

Packages under `@typesugar/*` (and `typesugar`) are trusted automatically. Any other
package that declares a `typesugar.macros` entry in its `package.json` is refused,
and the build fails with "…have not been approved. Run `typesugar approve-macros`…",
until it is listed in `security.allowedMacroPackages` of your
[`typesugar.config.ts`](./config.md#typesugar-config-ts). This command scans the
project the same way the macro loader does, lists the unapproved packages, and after
confirmation writes them into that list. It creates `typesugar.config.ts` if there is
none, and otherwise edits only the `allowedMacroPackages` value, leaving the rest of
the file as you wrote it. Commit the file.

It uses exactly the build's discovery, so it lists everything the build would refuse:
dependencies (packages inside `node_modules`) that declare macros, reached by a bare import
or by a relative path into `node_modules`, each resolved from the importing file as Node
resolves it. Macro packages reached by a relative path outside `node_modules` (a vendored
directory, a workspace sibling imported by path) are project code: they load without
approval and are never listed (see
[What typesugar trusts](../SECURITY.md#what-typesugar-trusts)).

A package that names another package's macros is listed with that package:
`acme-ui (runs the macros of acme-engine)`. Approving `acme-ui` runs the macros of
`acme-engine`.

**Options:**

- `-p, --project <path>` — Path to tsconfig.json (default: tsconfig.json). The config
  file is read from, and written next to, that directory.
- `-y, --yes` — Skip the confirmation prompt (for CI use)
- `-v, --verbose` — Enable verbose logging

**Examples:**

```bash
typesugar approve-macros
typesugar approve-macros --yes
```

### schema pull

Save a server's schema to a file, which a compile-time schema provider then reads.
Experimental ([PEP-067](https://github.com/typesugar/typesugar/blob/main/peps/PEP-067-schema-providers.md)).

```bash
typesugar schema pull <provider> [options]
```

The provider is a package in your project: `graphql` runs the command that
`@typesugar/graphql` ships. It is the only provider so far and isn't on npm yet; where it
isn't installed, the command says so and exits with 1. See the
[GraphQL guide](../guides/graphql.md#pull) for its options.
This is the only command that contacts a schema server. Builds and the editor read the saved file.

**Example:**

```bash
typesugar schema pull graphql --url https://api.example.com/graphql --out schemas/api.graphql
```

## Exit Codes

| Command          | Exit code                                                                     |
| ---------------- | ----------------------------------------------------------------------------- |
| `build`, `check` | 0 on success; 1 on any diagnostic or macro error                              |
| `run`            | 1 on macro errors (the file is not run); otherwise the script's own exit code |
| `schema pull`    | 0 if the file is written or up to date; 1 otherwise, leaving it as it was     |
| `doctor`         | 0 if every check passes or only warns; 1 if any check fails                   |
| any command      | 1 on an unknown command, unapproved macro packages, or a crash                |

## Environment Variables

**typesugar-specific:**

- `TYPESUGAR_PROFILE=1` — Enable detailed performance profiling (outputs timing reports)
- `TYPESUGAR_SHOW_SUPPRESSED_DIAGNOSTICS=1` — Same as `--show-suppressed-diagnostics`
- `TYPESUGAR_CFG_<NAME>` — Set a `cfg()` condition value (see [Configuration](./config.md#conditional-compilation-cfg))
- `TYPESUGAR_<KEY>` — Override a `typesugar.config.ts` value (see [Configuration](./config.md#environment-variables))

**TypeScript standard:**

- `TSC_NONPOLLING_WATCHER` — Use non-polling file watcher
- `TSC_WATCHFILE` — File watching strategy
- `TSC_WATCHDIRECTORY` — Directory watching strategy

## Integration with npm Scripts

```json
{
  "scripts": {
    "build": "typesugar build",
    "build:prod": "typesugar build -p tsconfig.prod.json",
    "watch": "typesugar watch",
    "check": "typesugar check",
    "expand": "typesugar expand"
  }
}
```

## Comparison with tsc

| Feature                      | typesugar CLI    | tsc                 |
| ---------------------------- | ---------------- | ------------------- |
| Macro expansion              | Yes              | No (needs ts-patch) |
| Watch mode                   | Yes              | Yes                 |
| Project references (`-b`)    | No               | Yes                 |
| Incremental (`.tsbuildinfo`) | No               | Yes                 |
| Expand preview               | Yes (`expand`)   | No                  |
| Diagnostics                  | Yes (`doctor`)   | No                  |
| Strict mode (expanded code)  | Yes (`--strict`) | No                  |
| Run scripts directly         | Yes (`run`)      | No                  |

## Troubleshooting

### "Transform not found"

```bash
typesugar doctor
# Then follow the suggested fixes
```

### Slow builds

The CLI builds the whole program each time (no project references, `--build` mode
or `.tsbuildinfo`), so tsconfig's `incremental` setting has no effect on it. While you
work, `typesugar watch` checks only what a change affects.

To see where the time goes:

```bash
TYPESUGAR_PROFILE=1 typesugar build
```

See [Performance Architecture](../PERFORMANCE.md) for more optimization tips.

### Watch not detecting changes

Try different watcher:

```bash
TSC_WATCHFILE=UseFsEvents typesugar watch
```
