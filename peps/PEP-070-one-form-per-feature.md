# PEP-070: One Form per Feature

**Status:** Implemented (D1–D8 decided on 23 December 2026, Waves 0 to 4 done)
**Date:** 2026-12-22
**Author:** Claude (with Dean Povey)
**Related:** [PEP-025](PEP-025-match-api-consolidation.md) (match API consolidation),
[PEP-047](PEP-047-remove-sts.md) (source files are plain TypeScript),
[PEP-064](PEP-064-extension-import-opt-in.md) (extension objects),
[PEP-065](PEP-065-match-switch-guards-and-tests.md) (`match: switch`),
[PEP-066](PEP-066-labeled-block-expressions.md) (labels are imported names)
**Diagram:** [flow](PEP-070-one-form-per-feature-flow.html) (open in a browser; click a step)

## Summary

Keep one spelling for each job, move every doc and example to it, and remove the others before 1.0:

| Job                                     | Keep                                                       | Retire                                                       |
| --------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------ |
| Choose a value by shape                 | `match(x).case(…).then(…)`                                 | `match(x, { … })`                                            |
| Choose statements by shape              | `match: switch (x) { … }` (same TS9226 check)              | none                                                         |
| Attach a macro to a declaration         | `/** @derive(Eq) */`, `/** @cfgAttr("debug") */`           | `@derive(Eq)` on anything, `@deriving`                       |
| Attach a macro that takes an expression | a decorator on a class or its member, else a function call | decorators on interfaces, types, functions and `const`s      |
| Register an instance                    | `/** @impl Show<Point> */`                                 | `@instance`                                                  |
| Comprehension                           | `seq: { … } yield: …`, `par: { … } yield: …`               | `let:`, `all:`                                               |
| Use a function as a method              | import it; `/** @extension */` on the import for an object | `"use extension"`, `registerExtension`, `registerExtensions` |
| Contract conditions                     | `requires:` / `ensures:` blocks                            | the optional `@contract` marker                              |
| Read a file at build time               | `includeStr`                                               | `includeText`                                                |

Three of the retired forms are worse than redundant. In 0.4.0 `match(x, { … })` doesn't check that the handlers cover the type. A
decorator on an interface isn't valid TypeScript, and it was the first code example in the README. `let:` isn't valid in an ES module at all.

## Problem

Checked on `main` at `c0b096dc` and on the published 0.4.0 packages, 22 December 2026. Counts cover the guides, reference
pages, READMEs, examples and shipped agent files (286 files; `docs/plans`, `docs/vision` and `docs/design` left out). Wave 0 has fixed
what this section calls a fault, except the first one it lists for `match: switch`.

### The unchecked `match` is the one that looks most ordinary

With a union of `circle`, `rect` and `tri` and no arm for `tri`:

| Form                                                                  | `typesugar check`               | At run time                                         |
| --------------------------------------------------------------------- | ------------------------------- | --------------------------------------------------- |
| `match(s).case({ kind: "circle", r }).then(r).case({ kind: "rect", …` | TS9226, missing variants: "tri" | not reached                                         |
| `match: switch (s) { case { kind: "circle", r }: … }`                 | TS9226, missing variants: "tri" | not reached                                         |
| `match(s, { circle: …, rect: … })`                                    | **no error**                    | throws `Non-exhaustive match: no handler for 'tri'` |

The guide and the TS9226 page say so. The places people copy from don't: the `AGENTS.md` that `typesugar init` writes shows the
handler form with no warning, and the hello-world README says "a missing variant is a compile error" beside
`match(shape, { circle, square })`, which is false. Code in the docs and examples uses the form 12 times, in 9 files.

### The chain has faults too

The chain is the form D1 keeps, and some of its patterns are accepted but not tested, so the wrong arm runs. Found in a review of
`std` on 22 December 2026:

| Chain                                                                                  | Should give      | Gives                   |
| -------------------------------------------------------------------------------------- | ---------------- | ----------------------- |
| `.case({ name: /^a/ }).then("yes").else("no")` on `"zed"`; also `[/^a/]`, `Some(/^a/)` | `"no"`           | `"yes"`                 |
| `.case(/^a/).or(/^b/)` on `"zed"`                                                      | no match         | a match                 |
| `[...init, last]` on `[1, 2, 3]`                                                       | `[1, 2]` and `3` | `[2, 3]` and `1`        |
| `Email("admin", d)`, `Email` being a hand-written extractor, on `bob@x.com`            | no match         | a match                 |
| `match(find(x)).case(None).then("none").case(Some(x)).then(x)`                         | the value        | throws `ReferenceError` |

`typesugar check` reported the last and passed the first three; the extractor wasn't tried. [#167](https://github.com/typesugar/typesugar/pull/167) fixed all five.

`match: switch` and the chain also read five patterns differently:

| Pattern                                  | `match: switch`                                            | Chain                                       | After this PEP                                                            |
| ---------------------------------------- | ---------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------- |
| A regex inside a pattern                 | tested                                                     | not tested                                  | tested in both (Wave 0)                                                   |
| `[a, b, ...[]]` inside an object pattern | exactly two elements                                       | two or more                                 | exactly two in both (Wave 0)                                              |
| `[a, b]` inside an object pattern        | reads two, whatever the length, as `const [a, b] = …` does | exactly two elements                        | unchanged: [the guide](../docs/guides/pattern-matching.md) documents both |
| A plain template literal                 | compared                                                   | rejected                                    | compared in both (Wave 1)                                                 |
| A constant's name, `FOO`                 | compared with `FOO`                                        | binds a new `FOO`, so it matches everything | unchanged, but the chain warns (D8, Wave 1)                               |

The last difference stays because `case FOO:` already means a comparison in JavaScript, and a chain needs bare names to bind values.
An array as the whole case, `case [a, b]:`, is an error in `match: switch` ("can't test an array's shape"); the chain accepts it.

`match: switch` has three faults of its own, all confirmed on 0.4.0:

- **`if (c) match: switch (x) { … }`, without braces, runs as an ordinary `switch`.** It takes the wrong branch or throws, and `typesugar check`
  says nothing. The same goes for a label after `else`, as the body of a loop, directly in a `case` clause, or under another label, and
  for `seq:` and `par:` as well as `match:`. Fixed in [#243](https://github.com/typesugar/typesugar/pull/243).
- A rest that isn't last, `case { xs: [a, ...mid, z] }:`, compiles to a syntax error. Fixed in [#195](https://github.com/typesugar/typesugar/pull/195).
- A case that binds a variable named `_ext` from a hand-written extractor throws `ReferenceError`. Fixed in [#195](https://github.com/typesugar/typesugar/pull/195).

### Decorators on interfaces aren't TypeScript

`AGENTS.md` tells agents that "source files are valid TypeScript", and
[the guide](../docs/guides/jsdoc-vs-decorators.md) recommends JSDoc for interfaces, types and functions. The docs have 83
decorators on interfaces, types, functions and `const`s, in 26 files, among them the first example in `README.md`. Each is TS1206 in
plain `tsc`, in an editor without the plugin, and in any other tool that reads the file. `typesugar check` hides it.

A JSDoc tag has a limit too: only `@typeclass`, `@impl`, `@instance` and `@derive` pass their arguments to the macro
(`parseJSDocMacroArgs` in `transformer-core/src/macro-helpers.ts`; `@adt` and `@opaque` read their own). So `@layer(UserRepo, { requires: [Database] })`,
always written on a `const`, has no valid TypeScript spelling at all. Neither has `@cfgAttr("debug")` on a function, its main documented use:
as a JSDoc tag it reports "expects exactly one argument".

### Some spellings are exact synonyms, and some do nothing

- `let:` and `seq:` are one macro with two labels, as are `par:` and `all:` (`label: ["let", "seq"]`, `["par", "all"]`). Code in the docs
  uses them 43, 3, 15 and 1 times.
- `let` is a reserved word in ES modules, so the most used of the four isn't valid there: `let: { … }` is TS1214 in `tsc`, a syntax error in Node, and
  an error in esbuild. `seq:` and `par:` are ordinary labels to all three.
- `"use extension"` sets a flag that no code reads (`hasUseExtension` in `core/src/resolution-scope.ts`). The guide has a section
  recommending it for libraries.
- `@instance` is `@impl` under another name: 2 tags against 120.
- `includeText` is an alias of `includeStr`, and no doc uses it.
- `@contract` is an optional marker: a function with a `requires:` or `ensures:` block is treated as if it had one.
- `registerExtension`, `registerExtensions` and `@deriving` are already deprecated, and still work.

### What it costs

Each extra form is another thing to read, remember and choose between, for people and for coding agents, whose copy of the
instructions is loaded in every session. It is also another path to keep correct in the transformer, the type-check filters, the editor
plugin and the ESLint plugin. No measurement yet says how often agents pick a worse form; the agent benchmark can compare 0.4.0
with a one-form build (Wave 3).

## The rule

> Each job has one spelling. A second is added only for a job the first can't do, and the docs say which job. A new spelling for
> an existing job replaces the old one, with a deprecation and an automatic fix, in the same release.

It is in `CLAUDE.md` and [the library authoring guide](../docs/guides/authoring-libraries.md#one-spelling-for-each-job).

These look like duplicates but do different jobs, so they stay: `summon<Eq<Point>>()` (an instance at a call site), `= implicit()` (an
instance the caller supplies), `Point.Eq` (the derived instance by name), `@derive` (your own type) and `derived<Eq<Feature>>()`
(someone else's type). The inline `requires(cond)` call also stays: it checks one precondition in place, where the block form runs before the body.

## Decisions

Dean accepted all eight on 23 December 2026, as recommended.

| #      | Question                                                | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Alternative, and why not                                                                                                                                                                                                                                                                                              |
| ------ | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **D1** | Handler form `match(x, { … })`                          | Make it exhaustive now (TS9226), whatever else is decided. Once Wave 0 has fixed the chain, deprecate the handler form, with an automatic rewrite to the chain, and remove it before 1.0. It stays if the agent benchmark shows that agents do worse with the chain. This reverses PEP-025, which kept it on purpose.                                                                                                                                                                                                                                                                                                                                                     | Keep it, checked. It is the only form that runs without the transformer; the chain throws there. But every other macro needs the transformer too, and the `symbolic` package PEP-025 kept it for is gone. It has no guards, nesting or arrays, so users would still have to learn the chain and choose.               |
| **D2** | JSDoc or decorators                                     | JSDoc everywhere, classes included, with string, number and boolean arguments passed on to the macro. An argument that is an expression needs type checking, so it goes in a decorator on a class or member, or in a function call. A decorator anywhere else becomes an error. The next table says which macro gets which.                                                                                                                                                                                                                                                                                                                                               | JSDoc for all but classes, as the guide says today. It reads better on classes, but then every doc about `@derive` has to show both.                                                                                                                                                                                  |
| **D3** | `@layer` on a `const`                                   | A function with the services as type arguments: `const live = layer<UserRepo, [Database]>(impl)`. Services are interfaces, so they can't be ordinary arguments. An implementation that can fail names its error third: `layer<UserRepo, [Database], DbError>(impl)`. Plain `tsc` checks the names, that `impl` has the service's shape, and that no service or error it has is left out. A `Context.Tag` you wrote is `layer<typeof Clock>(…)`. The class `@service` generates has to identify as its interface (`Context.Tag("UserRepo")<UserRepo, …>`): today it identifies as itself, so Effect would still ask for `UserRepoTag` after `layer<UserRepo>` is provided. | A curried `layer<UserRepo>()(impl)`, which could infer the services and the error. But the macro that wires layers reads the list before the generated service values exist, so it can't rely on inferred types. Or a JSDoc tag with arguments: names inside a comment aren't type-checked and don't follow a rename. |
| **D4** | `let:`/`all:` or `seq:`/`par:`                          | Keep `seq:` and `par:`. Both are valid TypeScript and JavaScript, both can be imported by name, and they say what they do. PEP-066 still needs its rule that one import switches on all of a module's labels; only its reason about reserved words goes.                                                                                                                                                                                                                                                                                                                                                                                                                  | Keep `let:` and `par:`, which nearly every doc uses today. No rewrite, but the main comprehension form stays an error in every tool that reads the file without typesugar.                                                                                                                                            |
| **D5** | `@impl` or `@instance`                                  | Keep `@impl`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Keep `@instance`. The word is clearer, but `@impl` is the one in use.                                                                                                                                                                                                                                                 |
| **D6** | Extension markers                                       | Remove `"use extension"`, `registerExtension` and `registerExtensions`. Keep `/** @extension */` on a function or namespace in the same file, and on an import. First make it work on a `const` object in the same file, which only `registerExtensions("number", Obj)` can do today.                                                                                                                                                                                                                                                                                                                                                                                     | Give `"use extension"` an effect. PEP-064 decided the import is the one place that opts in, because a directive in the source doesn't survive into a published `.d.ts`.                                                                                                                                               |
| **D7** | `@contract` marker, `includeText`, `@deriving`, `@mock` | Deprecate all four with an automatic fix, and remove them with the others. `mock<UserService>()` does what `@mock` does, wherever it is needed. `@contract` also switches the blocks on in a file with no `import "@typesugar/contracts/syntax"`, so its fix adds that import.                                                                                                                                                                                                                                                                                                                                                                                            | Leave them as harmless. Each still needs a doc entry, a type-check filter and a test.                                                                                                                                                                                                                                 |
| **D8** | `.case(FOO)` when `FOO` is a constant                   | Warn when a chain pattern binds the name of a `const` in scope that holds a literal, and suggest a guard, `.case(v).if(v === FOO)`. The code still binds, as today.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Stay silent, as today. The guide says a bare name is always a binding, but the mistake matches every value and looks like a comparison, above all to someone moving code from a `switch`.                                                                                                                             |

D2 for each attribute macro, by what its argument is:

| Argument                                                       | Macros                                                                                                                                                                          | Kept form                             | To build                                                                 |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------ |
| None, or names in scope                                        | `adt`, `opaque`, `extension`, `tailrec`, `service`, `hkt`, `reflect`, `Generic`, `typeclass`, `schema`, `existential`, `phantom`, `pure`, `compiled`, `fused`; `derive`, `impl` | JSDoc tag                             | nothing                                                                  |
| Literals, or an object of them                                 | `cfgAttr`, `effect`, `decidable`, and codec's `codec`, `since`, `removed` and `renamed`                                                                                         | JSDoc tag: `/** @cfgAttr("debug") */` | the tag parser passes literals on; codec reads tags on interface members |
| Literals, dotted name                                          | `config.when`                                                                                                                                                                   | unchanged for now                     | nothing: `cfg` first has to read the typesugar config (below)            |
| None, or a name for the result                                 | `mock`                                                                                                                                                                          | none: `mock<T>()` does its job        | nothing; it joins D7                                                     |
| An expression, on a class                                      | `invariant`                                                                                                                                                                     | decorator                             | nothing                                                                  |
| An expression, on a `const`, a function or an interface member | `layer`, `laws`, `verifyLaws`, `testCases`, codec's `defaultValue` with a non-literal                                                                                           | function call                         | `layer<…>(…)`, and a call form for the others but `verifyLaws` (below)   |

`verifyLaws` gets no call form and goes with the `@laws` decorator: it never checked anything, and `laws(…)` does what it was meant to.

Wave 1 checked the `config.when` row: it and `cfg`/`cfgAttr` accept the same conditions and evaluate them alike, but look
names up in different settings. `config.when` can become an alias only once `cfg` can read the typesugar config, so it isn't in Wave 3.

## Plan

| Wave                           | Size | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Done when                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------ | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **0. Fix what is wrong today** | M    | `match(x, { … })` reports TS9226 for a variant or case with no handler and no `_` handler. That also makes the hello-world README true. [#148](https://github.com/typesugar/typesugar/pull/148). A JSDoc tag no longer leaves a runtime import of `typesugar` in the output under `verbatimModuleSyntax`, which D2 needs. [#151](https://github.com/typesugar/typesugar/pull/151). Docs stop showing decorators on interfaces, types and functions where a JSDoc form exists. [#150](https://github.com/typesugar/typesugar/pull/150). The chain tests every pattern it accepts, or reports it, and its last arm can bind a name the matched expression uses ([#167](https://github.com/typesugar/typesugar/pull/167), on top of #148). `match: switch` accepts a rest that isn't last and any variable name ([#195](https://github.com/typesugar/typesugar/pull/195)), and is expanded wherever a statement can stand, like every other label ([#243](https://github.com/typesugar/typesugar/pull/243)). All of these are independent of D1–D8. | The three-variant example above fails `typesugar check` in all three forms, and a complete handler set stays clean. The JavaScript for a JSDoc-tagged file imports nothing that only the tag named. Each kind of pattern, in each position the chain accepts, has a test with a value that must not match, and one that must, with every name it binds checked. |
| **1. Build the missing forms** | M    | `layer<…>(…)`, literal arguments in JSDoc tags, `/** @extension */` on a `const` object, codec's tags read from interface members, and a call form for `laws`, `testCases` and codec's `defaultValue`. In the chain, a plain template literal pattern, and D8's warning. The tag class of `@service` identifies as its interface. A check that `config.when` and `cfgAttr` read conditions the same way. A tag beside a macro decorator, or on a function with `requires:` or `ensures:`, doesn't run yet ([#270](https://github.com/typesugar/typesugar/pull/270)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Each kept form in the D2 table expands, and passes plain `tsc` with only the types the macro declares missing.                                                                                                                                                                                                                                                  |
| **2. Docs show one form**      | M    | Every guide, reference page, README, example, playground sample and agent file uses the kept forms. The match guides become one page. A script in CI fails on a retired form outside a page that documents its removal.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | The script reports zero, and fails on a seeded example of each retired form.                                                                                                                                                                                                                                                                                    |
| **3. Deprecate, with fixes**   | M    | One warning code, "retired form", naming the replacement. Each carries a structured fix, so `typesugar fix` rewrites it (needs the `check --json` and `fix` commands). Run the agent benchmark on this build against 0.4.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `typesugar fix` converts a fixture project that uses every retired form. The result type-checks, its contract checks still run, and its tests give the same results, apart from the error thrown for an unmatched value.                                                                                                                                        |
| **4. Remove**                  | M    | Delete the retired forms, their type-check filters, their runtime stubs and their tests. Using one is an error that names the replacement. At least one minor release after Wave 3, and not for the handler form if the benchmark shows agents do worse with the chain.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `git grep` finds no code path for a retired form except that error. The Turf, neverthrow, dinero and remeda forks still build. They use no retired form today, so the Wave 3 fixture is what tests the rewrite.                                                                                                                                                 |

What Wave 4 left, and why:

- **The error's own recovery.** After TS9232, `let:`, `all:`, `@deriving` and a decorator that has a tag still
  expand, through the kept form's code, so one old name doesn't cause a page of other errors. `typesugar fix` renames
  them. `@instance`
  makes no instance: one found by its type annotation still resolves, any other gives TS9001 until it is renamed. The stubs `instance` and `deriving` stay for that: without the export, the import couldn't be renamed.
- **The larger rewrites are in 0.5 only.** `typesugar fix` no longer turns `match(x, { … })`, `@layer`, `@mock`, `@testCases`,
  `registerExtension(s)` or `@contract` into the kept form, because each rewrite needed the old form's code. The page of
  [TS9232](../docs/errors/TS9232.md) says to run 0.5's `fix` first.
- **`@defaultValue`** is a tag, or an entry in `codecSchema`'s defaults when it isn't a literal.

No measurement compares the chain with the handler form for agents. The benchmark's first part compared typesugar with
plain TypeScript, so D1's exception never came into play.

Wave 2 waits for Wave 1, because the chosen forms have to exist before the docs show them. It also waits for all of Wave 0, so that no
page moves to a form that can run the wrong code.

## Risks

- **The rewrite of `match(x, { … })` can change meaning.** Handlers can be function references, and can take the whole variant
  (`circle: (c) => area(c)`). The fix is offered only for a destructured parameter or a parameter read by property; otherwise the
  warning says what to do and leaves the code alone. An unmatched value throws `MatchError` from the chain and `Error` from the handler form.
- **Code that runs `match(x, { … })` without the transformer stops working** when the form goes, for instance a test run by plain Node. The
  warning in Wave 3 can't reach it, because it comes from the transformer. Wave 3 also marks the overload `@deprecated`, which editors and linters show
  without the transformer. There is no warning at run time: a library's users would see it, and they can't change the library.
- **New errors on upgrade.** After Wave 0, code that leaves out a variant it never meets at run time stops compiling.
  `_: …` restores the old behaviour and says so in the code.
- **A type annotation that names a service's tag class changes.** `Effect<A, E, UserRepoTag>` becomes `Effect<A, E, UserRepo>` when the class
  identifies as the interface. Code that passes `UserRepoTag` as a value is unaffected.
- **Changing `let:` touches most comprehension code.** The replacement is one word, so the fix is safe, but every existing article and
  example of typesugar's comprehensions uses `let:`.

## Not covered

- Which package to use when several validate data (`validate`, `codec`, `contracts` refinements, Effect Schema). That is a question about
  packages, not spellings.
- Whether `fused` in `fusion` and in `effect` should share a name. Imports decide which one a file means.
