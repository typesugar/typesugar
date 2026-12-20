# Check corpus

Source cases for PEP-060 item 3 ("check the expanded program"). Each file in `cases/` is code as a
user writes it, with the errors `typesugar check` must report marked where they start:

```ts
export const /*!TS2322*/wrong: Option<number> = "text";
```

A marker `/*!TS<code>*/` sits immediately before the token the error starts at. A file reports
exactly its marked errors (code, line and column as written) and nothing else; an unmarked file
reports nothing. `../../check-corpus.test.ts` puts every case in one project, runs
`typesugar check` on it and compares what it reports with the markers.

A case whose result depends on the host says so in its first lines:

```ts
// @corpus host-dependent: <reason>
```

`comptime` is unexpanded in the editor unless `comptimeInEditor` is on, and `cfg` reads per-host
configuration until PEP-060 item 14. W5's parity test (CLI, plugin, playground) skips these cases
outside the CLI.

## What the corpus is for

- **Today (W0):** the corpus passes on today's check model (A checked and filtered by the
  suppression rules, B checked in the blind-spot regions).
- **W1:** the same files run on the expanded-program checker. Every marked error is the floor it
  must meet; every case with no marker must stay clean with no suppression rule registered.
- **W6:** the rule unit tests are deleted with their rules; their cases live on here.

neverthrow F21 is a separate case in the test file, not here: it needs a macro package in
`node_modules` (a class-based `Result` registered with `registerResultSource`). It is `it.fails`
until W1.

## Cases and where they came from

| Case                     | Rules it exercises                                                             | From                                     |
| ------------------------ | ------------------------------------------------------------------------------ | ---------------------------------------- |
| `opaque-conversions.ts`  | TypeRewriteAssignment                                                          | `opaque-assignment-suppression.test.ts`  |
| `comprehension-block.ts` | ComprehensionBlock                                                             | `check-build-agreement.test.ts`          |
| `match-chain.ts`         | MacroCallChain                                                                 | `check-build-agreement.test.ts`          |
| `match-switch.ts`        | MatchSwitch                                                                    | `check-build-agreement.test.ts`          |
| `contract-block.ts`      | ContractBlock                                                                  | `check-build-agreement.test.ts`          |
| `extension-methods.ts`   | ExtensionMethodCall (helper module `logger.ts`)                                | `check-build-agreement.test.ts`          |
| `derive-companion.ts`    | DerivedCompanionAccess                                                         | `cli-companion-access.test.ts`           |
| `operators.ts`           | OperatorOverload, RewrittenOperatorResult                                      | `operator-check-diagnostics.test.ts`     |
| `plain-errors.ts`        | none (ordinary errors)                                                         | new                                      |
| `comptime.ts`            | none; host-dependent                                                           | new                                      |

Four of the thirteen rules have no case yet, and the runner checks which rules hid something.
ExtensionImport and JSDocDeriveImport hide unused-import errors, which need `noUnusedLocals`, so
they need a second project. MacroDecorator hides TS1206, a decorator on an interface or type
alias, which no case writes. DerivedDeclarationReference had nothing to hide in
`derive-companion.ts`. W1 adds all four. The rest
of the suites PEP-060 item 3 lists (the rule unit tests, `diagnostic-suppression-*.test.ts`,
`strict-output`, `language-service-generated-diagnostics` and the others) move here in W1, case
by case, as each runs against the new checker. Rule tests that build their input by hand
(`provideTypeRewrite`, a custom `matchesUnderlying`) have no source form; they are rewritten as
source cases or deleted with their rule.
