# Check corpus

Source cases for PEP-060 item 3 ("check the expanded program"). Each file in `cases/` is code as a
user writes it, with the errors `typesugar check` must report marked where they start:

```ts
export const /*!TS2322*/ wrong: Option<number> = "text";
```

A marker `/*!TS<code>*/` sits immediately before the token the error starts at. Several in a row are
about the token after the last. A file reports
exactly its marked errors (code, line and column as written) and nothing else; an unmarked file
reports nothing. `../../check-corpus.test.ts` puts every case in one project (with
`noUnusedLocals`), runs `typesugar check` on it with each check model and compares what it reports
with the markers.

A marker for one model only is `/*!TS<code>@source*/` (today's check) or `/*!TS<code>@expanded*/`
(`--check=expanded`). Use it only where the two models report the same mistake differently, as
`opaque-missed.ts` does; a case one model gets wrong is listed in that model's known failures in
the test file instead, with the reason, and runs as `it.fails`.

Today's check takes the errors of a file that uses a value which a derive makes (`Point.Eq`, a derived
constructor) from a program that has the value. So the runner also adds such a use to every case, and
then today's check must report exactly what it does without, at the same places. One case has an
error more: where a macro says that it left a call as it is (`typeclass-methods.ts`), TypeScript now
says of that call that the method doesn't exist.

A case whose result depends on the host says so in its first lines:

```ts
// @corpus host-dependent: <reason>
```

`comptime` is unexpanded in the editor unless `comptimeInEditor` is on, and `cfg` reads per-host
configuration until PEP-060 item 14. W5's parity test (CLI, plugin, playground) skips these cases
outside the CLI.

## What the corpus is for

- **Today's check** (A checked and filtered by the suppression rules, B checked in the blind-spot
  regions) passes every case but its known failures: the `@opaque` erasure, operator
  and literal cases (false errors), and `match-switch.ts` (a macro bug).
- **The expanded check** (`--check=expanded`, W1) passes every case but `match-switch.ts` (a macro
  bug). It registers no suppression rule on the corpus, and `build --check=expanded` reports the
  same errors as `check`. Since W2 it reads `@opaque` and `@adt` types as declared: an implicit
  conversion between a type and its representation is an error there (the `@expanded` markers in
  `opaque-conversions.ts`), and what the JavaScript erases is still in the checked text, so
  `opaque-erasures.ts` checks clean. A member the expansion leaves behind is valid to TypeScript, so
  the check reports it itself, as TS9228 (`opaque-missed.ts`).
- **W6:** the rule unit tests are deleted with their rules; their cases live on here.

neverthrow F21 is a separate case in the test file, not here: it needs a macro package in
`node_modules` (a class-based `Result` registered with `registerResultSource`). The expanded check
passes it; today's check fails it (`it.fails` until the expanded check is the default, W6). The
same fixture checks that an error only in a specialised copy is reported at the call.

## Cases and where they came from

| Case                     | Rules it exercises                                         | From                                    |
| ------------------------ | ---------------------------------------------------------- | --------------------------------------- |
| `opaque-conversions.ts`  | TypeRewriteAssignment                                      | `opaque-assignment-suppression.test.ts` |
| `opaque-violations.ts`   | none; misuse of an `@opaque` type                          | W1                                      |
| `opaque-erasures.ts`     | none; every erasure point (helper modules `meters.ts`, `shapes.ts`) | new (W2)                     |
| `opaque-narrowing.ts`    | none; narrowing and optional chains through an erased accessor (helper module `boxes.ts`) | W2 review |
| `opaque-missed.ts`       | none; members the expansion doesn't erase (TS9228), also marked in `boxes.ts` | W2 review |
| `opaque-macro-types.ts`  | none; `@opaque` values of names a macro binds              | W2 review                               |
| `opaque-shadowed-names.ts` | none; `@opaque` values of a macro-bound name that shadows another | W2 review |
| `opaque-literals.ts`     | none; literals and narrowing in `@opaque` values inside a macro | W2 review                          |
| `opaque-imported.ts`, `priced.ts` | none; operator and `match` results that another file exports, in `@opaque` values | W2 review |
| `opaque-operator-values.ts` | none; `@opaque` values of rewritten operators           | W2 review                               |
| `opaque-arguments.ts` | none; what an erased constructor's argument is checked against (helper module `opaque-records.ts`) | W2 review |
| `opaque-nocheck.ts`      | none; a `@ts-nocheck` file gives no TS9228                 | W2 review                               |
| `comprehension-block.ts` | ComprehensionBlock                                         | `check-build-agreement.test.ts`         |
| `match-chain.ts`         | MacroCallChain                                             | `check-build-agreement.test.ts`         |
| `match-switch.ts`        | MatchSwitch                                                | `check-build-agreement.test.ts`         |
| `contract-block.ts`      | ContractBlock                                              | `check-build-agreement.test.ts`         |
| `extension-methods.ts`   | none; TypeScript is given the function calls (helper module `logger.ts`) | `check-build-agreement.test.ts` |
| `extension-objects.ts`   | none; the same                                             | new (PEP-070)                           |
| `deciding-instances.ts`  | DecidingInstance; types that only an instance says         | new (PEP-076)                           |
| `typeclass-methods.ts`   | ExtensionMethodCall, ExtensionImport; calls that TypeScript can't be given as function calls | new |
| `derive-companion.ts`    | none; checked with the companions in the program           | new                                     |
| `operators.ts`           | OperatorOverload, RewrittenOperatorResult                  | `operator-check-diagnostics.test.ts`    |
| `derived-values.ts`      | none; checked with the companions in the program (helper module `derived-values-use.ts`) | `derive-reexports.test.ts`              |
| `derived-made.ts`        | none; checked with the companions in the program           | new                                     |
| `derived-directives.ts`  | none; checked with the companions in the program           | new                                     |
| `unused-imports.ts`      | JSDocDeriveImport                                          | new                                     |
| `hkt.ts`                 | none; errors in a file the HKT rewrite changed             | new                                     |
| `renamed-labels.ts`      | LabelImport, ComprehensionBlock, ContractBlock             | new (PEP-066)                           |
| `test-calls.ts`          | none; the call forms `laws(…)` and `testCases(…)`          | new (PEP-070)                           |
| `assert-conditions.ts`   | none; what the parts of an `assert` condition narrow       | new                                     |
| `derive-private-fields.ts` | none; checked with the companions in the program         | new                                     |
| `either-errors.ts`       | ComprehensionBlock                                         | new                                     |
| `plain-errors.ts`        | none (ordinary errors)                                     | new                                     |
| `placed-errors.ts`       | none; errors easy to lose or misplace in a rewritten file  | new                                     |
| `comptime.ts`            | none; host-dependent                                       | new                                     |

Every rule but `DerivedDeclarationReference` hides something in today's check, and the runner checks
that it does. That one is for a file that only exports a derived type again under
`verbatimModuleSyntax` or `isolatedModules`, which the corpus doesn't set; see
`derive-companion-reexports.test.ts`.

The rest of the suites PEP-060 item 3 lists (the rule unit tests, `diagnostic-suppression-*.test.ts`, `strict-output`, `language-service-generated-diagnostics` and the others) move here in W1, case
by case, as each runs against the new checker. Rule tests that build their input by hand
(`provideTypeRewrite`, a custom `matchesUnderlying`) have no source form; they are rewritten as
source cases or deleted with their rule.
