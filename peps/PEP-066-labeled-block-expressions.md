# PEP-066: Labeled-Block Macros in Expression Position

**Status:** Accepted (D1–D4 decided); Waves 0–2 implemented
**Date:** 2026-11-15
**Author:** Claude (with Dean Povey)
**Related:** [PEP-052](PEP-052-import-scoped-macro-activation.md) (`@syntax-labels` activation),
[PEP-065](PEP-065-match-switch-guards-and-tests.md) (`match: switch`, the other labeled-block
macro), docs review 2026-10 A#9/A#10/S#2 (the do-notation expression positions).

## Context

`LabeledBlockMacro` (`packages/core/src/types.ts`) is a general macro kind: any package can
register `foo: { … }`, with aliases, continuation labels (`yield:`), the statement it attaches
to (a block or a switch) and PEP-052 activation. Its `expand` returns statements, because a
labeled statement is a statement: `const x = foo: { … }` does not parse as written.

Do-notation (`let:`/`seq:`, `par:`/`all:`) gets around this, and its values can be used in a
`const` initializer, after `return`, as an arrow body and after `export default`
(`docs/guides/do-notation.md`, "Using the Result"). The mechanism has three parts:

1. **A text rewrite before parsing** (`packages/transformer/src/arrow-comprehension-preprocess.ts`).
   In the broken parse the label is an identifier (`(x) => let`). The rewrite re-parses the
   text from the label on its own, where it is a clean labeled statement plus continuation,
   moves it to statement position with MagicString, and follows it with a statement that
   reads its value through a synthetic tag:

   ```ts
   (x) => let: {…} yield: {…}     →  (x) => { let: {…} yield: {…}; return __letyield_0; }
   const r = let: {…} yield: {…}  →  let: {…} yield: {…}; const r = __letyield_0;
   ```

2. **The macro fills the slot.** std's `findValueSlot`/`emitComprehensionResult`
   (`packages/std/src/macros/comprehension-utils.ts`) see the tag statement after the
   comprehension and emit `const __letyield_0 = <chain>;` instead of an expression statement.
   `let-yield.ts` and `par-yield.ts` call it at each of their return points (seven sites).

3. **The transformer collapses the pair** (`collapseCompValueSlots`,
   `tryExtractCompReturnExpr` in `packages/transformer-core/src/transformer-utils.ts`) back
   to `=> E`, `return E`, `const r = E`, `export default E`. This part is already generic.

Everything outside part 3 names do-notation:

| Where                                                   | What is hard-coded                                                                                                                                                |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `arrow-comprehension-preprocess.ts`                     | `MAIN_LABELS` (`let par seq all`), `CONTINUATION_LABELS` (`yield pure return in`), the prefilter regex                                                            |
| `comprehension-gate.ts`                                 | `mayContainComprehension` regex; `isComprehensionSyntaxActivatedIn` checks only the `let` and `par` macros                                                        |
| `comprehension-utils.ts` (std)                          | the slot helpers, so each macro must know to call them                                                                                                            |
| tag name `__letyield_`                                  | preprocessor, std slot helpers, `transformer-utils.ts` collapse, `diagnostic-suppression-rules.ts` (TS2304 on the tag), `comprehension-gate.ts` diagnostic mapper |
| `transformer.ts` (`const x = let;` merges)              | `"let" \|\| "seq"`, for the error-recovered parse in hosts that cannot rewrite text (ts-patch `tsc`)                                                              |
| `transformer-utils.ts` `isPreprocessedCompWrapperBlock` | `let par seq all`, for a `{ { … } }` wrapper the current preprocessor no longer emits                                                                             |

So a third-party labeled-block macro that produces a value works only as a statement on its
own. And even do-notation works only in those four positions: not as a call argument, an
operand, an array element or a property value.

## Goals

- Any labeled-block macro can produce an expression, and its label works in every position
  do-notation's labels work in today, with no code in the macro about slots or tags.
- The positions extend to most expression positions, with the evaluation order unchanged.
- Do-notation moves onto the general mechanism with identical output.

## Design

### 1. An expression-returning expand

Add to `LabeledBlockMacro`:

```ts
/**
 * Expand to a value. When present, the label may be used in expression position
 * (see PEP-066), and at statement position the transformer emits the expression as
 * a statement and warns that the value is discarded (TS9222).
 */
expandExpression?(
  ctx: MacroContext,
  mainBlock: ts.LabeledStatement,
  continuation: ts.LabeledStatement | undefined
): ts.Expression;
```

The transformer, not the macro, decides what to do with the expression: fill the slot when
the tag statement follows (the logic of `findValueSlot`, moved into transformer-core),
otherwise emit an expression statement with the TS9222 warning that `valueProducing` drives
today. `expandExpression` implies `valueProducing`. A macro may define `expand`,
`expandExpression` or both; with both, `expand` is used at statement position.

On failure the macro reports an error and returns `undefined` (D1); throwing is kept for
bugs. The transformer leaves the source as it was, as it does for `expand` now.

Do-notation migrates to `expandExpression`. Its seven `emitComprehensionResult` calls
become plain returns of the chain expression, and the std slot helpers are deleted.

### 2. Registry-driven rewrite and gate

`preprocessExpressionComprehensions(source, fileName)` gains a parameter:

```ts
interface LabelExpressionSyntax {
  /** Main labels of activated macros that define expandExpression. */
  main: ReadonlySet<string>;
  /** Their continuation labels. */
  continuation: ReadonlySet<string>;
}
```

The prefilter regex is built from `main`. The gate (`comprehension-gate.ts`, renamed
`label-expression-gate.ts`) computes the set: it already loads the file's macro packages and
scans its imports before the rewrite, so the registry and activation are both known at that
point. It returns the labels of every activated macro with `expandExpression`, instead of
checking `let` and `par` by name. `sites` and the TS9224 not-activated hints already look up
each label in the registry and need no change beyond the label set.

The tag becomes `__labelvalue_N`. It is internal (it never appears in user source or in
output), so all five matchers change together with no compatibility path. Wave 1 checks
that the expansion caches (`transformer.ts`, `auto-derive.ts`) cannot serve text cached
with the old tag across an upgrade.

### 3. More positions: the in-place arrow wrapper

Hoisting the block to statement position is safe only when the labeled expression is the
whole value of its statement. In `f(x(), foo: {…})` it would run `foo` before `x()`. For
every other position the rewrite wraps the block where it stands:

```ts
f(x(), foo: {…} yield: …)
→ f(x(), (() => { foo: {…} yield: …; return __labelvalue_0; })())
```

The macro fills the slot inside the arrow as before. The transformer then collapses
`(() => { const __labelvalue_N = E; return __labelvalue_N; })()` to `E`, so no wrapper
reaches the output. An arrow keeps `this`, `arguments`, `super` and `new.target`, so the
only things the wrapper changes before it collapses are `await`, `yield` and jumps out of
the block (below).

**Where a label is rewritten.** The broken parse leaves the label as an identifier. It is a
candidate only where `IDENT: {` cannot be valid JavaScript, which is decided from the
identifier's parent in the broken parse, never from the text:

| Rewritten                                                                             | Not rewritten (valid JavaScript there)                      |
| ------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| arrow body, `return`, `export default`, `const`/`let` initializer (hoisted, as today) | ternary true-branch: `c ? par : { x }`                      |
| call and `new` argument, array element, spread                                        | `case par: {`                                               |
| binary and unary operand, `await` operand                                             | object-literal key: `{ par: { x } }`                        |
| property-assignment value: `{ k: par: {…} }`                                          | parameter, property or variable name with a type annotation |
| parenthesised expression, template span                                               | named tuple member, labeled statement                       |

Parentheses are the escape hatch for the excluded positions: `c ? (par: {…} yield: …) : d`
is a parenthesised expression, so it is rewritten.

**`await` inside the block.** Inside a plain arrow, `await` is TS1308 in the intermediate
program and types oddly. The rewrite emits `async () => …` when the block's tokens contain
`await` (outside nested functions), so the intermediate program type-checks, and the
collapse removes the arrow either way (D2).

**Macros that look at their enclosing function** (to ask "am I in an async function?",
find `this`'s class, or decide where to hoist) would see the wrapper. Add
`enclosingFunction(node)` to `@typesugar/core`, which skips a wrapper recognised by its tag,
and audit the existing labeled-block macros' parent walks to use it.

**Jumps out of the block.** `break`/`continue` to an outer label, or a bare `return`
directly in the block, would target the wrapper. The rewrite rejects them with a new error
(next free code; 9227 unless PEP-065 takes it) naming the position. A `return` inside a
nested function in the block is fine.

**`yield` inside the block** (in a generator) cannot be wrapped. Rejected with the same
error. (`await let:` is already unsupported; the guide says to bind to a `const` first.)

### 4. Hosts that cannot rewrite text

ts-patch's `tsc` hands typesugar an already-parsed program, so none of this runs there; the
do-notation guide already says to use `typesugar build` or a bundler plugin for these
positions. The `const x = let;` merges in `transformer.ts` repair the error-recovered parse
for `const` only, for `let`/`seq` only, and are the reason `const r = let: …` works under
ts-patch. They stay, frozen, while ts-patch is supported (D3).

`isPreprocessedCompWrapperBlock` and the flattening that uses it handle a `{ { … } }` shape
the current preprocessor does not emit. Wave 1 confirms it is unreachable (coverage over the
do-notation suites) and deletes it.

### 5. String-codegen exception

The preprocessor is a documented exception to the AST-only rule (its file header): the
broken parse is too fragile to repair with `factory.update*`. This PEP widens it from four
labels to any registered one, and from four positions to the table above. The file header is
updated with the new positions, and the "Patching a real, human-authored file" section of
`CLAUDE.md` gains an entry for it, since it rewrites user text before parsing. Everything
after the reparse (slot filling, collapse) stays AST-based.

### 6. Labels are imported names (D4, decided)

Dean (2026-12-06): a label is a name the file imports, like any other macro, and the file
may rename it. No central label table decides what `foo:` means.

Today the registry maps each label to one macro for the whole build
(`packages/core/src/registry.ts`, "labels are globally unique"): a second package
registering the same label throws when both load, even if no file uses both, and PEP-052's
`@syntax-labels` marker activates a package's labels under fixed names. Trigger labels
(`requires:`/`ensures:`) take the first registered macro instead of throwing, and
continuation labels are not checked against main labels at all. With third-party
expression labels (§1), generic names (`sum:`, `query:`, `html:`) would collide across
packages.

The design:

- **A label macro is a module export.** The package exports it under its label as the
  export name (`export { letYield as let }`; an export name may be any identifier name,
  reserved words included). The registry keys it by (module, export name), as PEP-060 does
  for every other macro.
- **The binding name is the label.** `import { sum as total } from "pkg"` makes `total:`
  the label in that file. The transformer resolves a label by looking up the file's import
  binding of that name, then its symbol, then the module export, never by label text.
- **Exception: a side-effect import of a syntax module activates its labels under their
  export names** (decided 2026-12-06). `import "@typesugar/std/syntax/do"` keeps working
  and brings in all of that module's labels as themselves. This is the one place a file gets
  names it didn't list, and it is allowed only for modules that exist to provide syntax
  (the `syntax/*` activation modules that carry `@syntax-labels`), because label syntax is
  used as a set (`let:` with `yield:`, `par:` with `pure:`) and because some labels are
  reserved words that can't be imported under their own name (`import { let }` is a syntax
  error in a module). To rename, import the label by name instead
  (`import { let as doLet } from "@typesugar/std/syntax/do"`); a named import beats the
  side-effect one.
- **Conflicts are per file.** Two named imports of one name are already a TypeScript error
  (duplicate identifier). A named import beats a side-effect activation of the same label.
  Two side-effect imports that both provide the same label are an error in that file,
  naming both modules. Nothing is checked across files.
- **Continuation labels** (`yield:`, `pure:`) belong to the main macro and are not imported
  separately. In a file, a continuation label that equals another activated macro's main
  label is an error.
- **Label-only imports.** A binding used only as a label looks unused to TypeScript:
  `typesugar check` suppresses TS6133 for it, the import is elided as any macro import is,
  and go-to-definition on the label goes to the import.
- **Same rule for every label kind:** do-notation, `match: switch` (PEP-065) and the
  contract trigger labels.

#### Wave 0 as built (2026-12-07)

- **What a label export is.** The syntax module exports a small frozen value under the label
  name (`export { letLabel as let }`, `export const par = ...`), not the macro definition:
  the macro lives in the package's compile-time entry (`@typesugar/std/macros`), and the
  syntax module is what user code imports at runtime. A label's identity is (package of the
  macro's `syntaxModule`, export name); `syntaxModule` is now required for every label macro
  (registration throws without it). The registry indexes labels by that key
  (`getLabelMacro`) and by syntax module (`getLabelMacrosForSyntaxModule`, for hosts that
  cannot resolve modules). `findLabelMacros(label)` exists only for the TS9224 hint.
- **Resolution** (`@typesugar/core` `label-scope.ts`): each import is followed along its
  alias chain through the checker, re-exports included, to the first export whose (package,
  name) is a registered label and whose declaring file is a syntax module (carries
  `@syntax-labels`), so `@typesugar/effect/syntax/do` re-exporting std's labels is the same
  macro, and std's `match` expression macro is not the `match:` label. The table the
  resolution scope keeps per file holds import positions, not AST nodes: a node would keep
  its whole program alive for as long as the file name stays in the process-wide scope. A side-effect import brings in every label its module exports when the
  module carries `@syntax-labels`. Without a checker, the exact specifier is matched. The
  table is rebuilt per file scan, with each module's export list cached by module
  SourceFile and registry version.
- **Errors:** TS9227 (new) for a label two side-effect imports offer and for a continuation
  that another bound macro uses as its label; TS9224's text now says the file does not
  import the label.
- **Label-only imports:** removed from the output by `removeLabelImports`
  (`transformer-core`), left as a side-effect import of the module when no specifier
  remains (which `erasableSyntaxModule` may then remove); TS6133/TS6192 suppressed by the
  `LabelImport` rule.
- **Macros reading label text** now ask `MacroContext.labelBinding(label)`: let-yield's
  nested `par:`, par-yield's suggestion text, contracts' `parseContractBlocks` and
  `@invariant`. The diagnostic suppression rules for `match:`, contracts and comprehensions
  read the file's label table.
- **Known limits of the syntax-module check:** it reads the `@syntax-labels` JSDoc tag, so a
  host that skips JSDoc parsing loses labels imported through a re-export (the
  exact-specifier fallback covers only imports from the macro's own `syntaxModule`). And it
  accepts an export from any syntax module of the macro's package, not only the macro's own;
  nothing re-exports a non-label under a label's name from a syntax module today.
- **Left for later waves:** the ESLint processor still recognises contract and `match`
  labels by text; go-to-definition from a label to its import is not built (needs a
  language-service hook); `typesugar watch` does not preprocess an expression-position
  comprehension activated only by `@typesugar/effect/syntax/do` (`build` does), because its
  activation check runs without a program.

#### Wave 1 as built (2026-12-22)

- **Macro API:** `expandExpression` returns `ts.Expression | undefined` (D1). `expand` is now
  optional; registration rejects a labeled-block macro with neither, and `expandExpression`
  with `statement: "switch"`. An `undefined` without a reported error is itself reported.
- **Values** (`transformer-core` `label-value.ts`): `expandLabeledBlock` runs the macro and
  declares the tag the next statement reads; the std slot helpers are deleted and `let:`/`par:`
  return plain expressions. A tag the output still reads, with no error reported for it, is
  an error at the label (a scope with macros off, a block directly in a `case`, or the
  unbraced body of an `if` or loop).
- **Tag:** `__labelvalue_N`, defined once in `@typesugar/core` `label-value.ts`. The caches
  cannot serve an old tag: the expansion cache is keyed by the printed arguments, which
  contain the new one, and the disk transform cache is keyed by typesugar's version.
- **Labels** (`label-expression-gate.ts`): the file's own label table, so a renamed label works
  in every position. The rewrite takes a map from each label to its own continuations, not one
  shared set (as §2 sketched), so one macro's block never takes another's `yield:`.
- **Pre-filter:** the shape (`=>`, `=`, `return` or `default`, a name, `: {`), not a list of
  names: the names are known only after the imports are read.
- **`{ { … } }` wrapper:** removed. The rewrite is the tag's only writer and always puts it
  after a labeled block, never in the `const <tag> = let` shape the flattening looked for.
- **Valid TypeScript stays as it is:** `c ? () => sum : { a: 1 }` and `case () => sum: { … }`
  are not blocks. After a conditional's `?`, a block is one only if the `:` the conditional
  needs comes after it.
- **Fixed on the way:** `later(() => let: {…} yield: f(x), 1000)` lost `1000` (`yield: <expr>`
  now ends at a top-level comma in an arrow body, an initializer and `export default`); a block
  on a later declarator (`const a = f(), r = let: {…}`), or on two of them, was a syntax error, and so was a block in
  the arrow a `yield:` returns; TS9223 fired on
  `yield:` in comments, strings, properties and nested functions, and suggested `return:`, which
  is a reserved word and never parses as a label.

#### Wave 2 as built (2026-12-23)

- **Finding blocks:** the recovered parse is right only up to the first block. So every label
  on a `{` is taken for a block and masked by a name of the same length, and those whose name
  is then not where a value is (an object key, a parameter, a label) are dropped, until the
  rest hold in a clean parse. A search one block at a time then confirms nothing was missed.
  Where a block stands is read from the clean parse, which is what makes several blocks in one
  call, array or declaration work. It replaces the per-pattern code, and costs a few parses a
  file, not one per block.
- **Positions:** the table in §3, plus element-access arguments, JSX expressions, `throw`,
  `typeof`, `void`, `yield` operands, `for…of`/`if`/`while`/`switch` heads, a declaration that is
  an unbraced `if` or loop body or directly in a `case`, and a block followed by an operator
  (`sum: {…} + 1`).
- **Parentheses:** `(sum: {…})` parses as the parameters of an arrow function without `=>`,
  which is how it is recognised.
- **`await` (D2):** the wrapper is `(await (async () => …)())`, not a bare `async` arrow, whose
  value would be a promise in the intermediate program.
- **Collapse:** the wrapper's tag is `__labelvalue_wN`, so an arrow the user called themselves
  (`(() => sum: {…})()`) is left as it is. The value gets parentheses only where its place
  needs them.
- **Errors:** TS9229 for a `yield`, or a `return`/`break`/`continue` that leaves the block.
- **Enclosing function:** no labeled-block macro asks for it today; the diagnostic suppression
  rules did, and skip the wrapper now.
- **Next-line rule:** in code without semicolons, a `(`, `[`, template, `/` or `<` on the line
  after a block starts a new statement, except inside brackets; `+` and `-` continue the
  expression, as in JavaScript.

### 7. Docs

- `docs/macro-triggers.md` §6: `expandExpression`, the positions table, the escape hatch, the
  ts-patch limit, and a worked third-party example.
- `docs/guides/do-notation.md` "Using the Result": the new positions.
- The playground examples and package READMEs that show do-notation results, per the
  whole-package sweep rule.

## No-gos

- Type positions, class members, decorators and parameter defaults are not expression
  positions this PEP touches. (A parameter default is an expression, but it is evaluated
  in the parameter scope; it can be added later if asked.)
- Unparenthesised ternary branches, `case` labels and object keys stay ordinary JavaScript.
- `yield` inside a wrapped block, and jumps out of it.
- ts-patch `tsc` support for the new positions.
- Statement-only macros (`match: switch`, the contract trigger labels) are unchanged.

## Waves

| Wave | Content                                                                                                                                                                                                                                                                                                                                                              | Behaviour change                                                                                       |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 0    | Labels resolved through imports (§6): registry keyed by (module, export name); label lookup via the file's import binding; renaming; side-effect import activates export names; per-file conflict errors; continuation vs main label check; TS6133 suppression and elision for label-only imports; std, PEP-065 and contract labels exported under their label names | Renaming becomes possible; build-wide label conflicts become per-file errors; existing files unchanged |
| 1    | `expandExpression`; slot filling moved into transformer-core; registry-driven label sets and gate; `__labelvalue_N`; do-notation migrated; dead wrapper-block path removed; a test-only third-party label macro (`sum: { … }`) covering the four existing positions                                                                                                  | None for do-notation (same output on every existing test); third-party macros gain the four positions  |
| 2    | The in-place arrow wrapper and its collapse; position detection by parent kind; `async` wrapper (per D2); jump and `yield` errors; `enclosingFunction` and the parent-walk audit                                                                                                                                                                                     | New positions for every expression-producing label                                                     |
| 3    | Docs sweep (§6), playground example                                                                                                                                                                                                                                                                                                                                  | Docs only, plus D3                                                                                     |

Tests per wave: the do-notation suites unchanged and green; the same label used twice in one
scope (siblings, statement and `const` positions), nested through a function, and nested
directly (`y << (let: {…} yield: …)` inside a `let:`, legal once Wave 2 wraps it); two
packages providing the same label, renamed apart in one file and conflicting in another; for the test macro, each row of
the positions table in both columns (rewritten, and left alone); evaluation order
(`f(log(1), sum: {…})` logs before the block runs); `this` and `arguments` inside a wrapped
block; source maps and diagnostic positions in a wrapped block (an error inside it lands on
the user's line); TS9224 when the label is not activated; the CLI (`build`, `check`,
`watch`, `expand`), the unplugin and the language service all running the same rewrite.

## Decisions

- **D1 (decided 2026-12-06). Failure contract for `expandExpression`:** return `undefined`
  after reporting the error; throwing stays for bugs. The transformer can then tell
  "reported and declined" from "crashed", and refuses to emit a file with an unfilled tag.
- **D2 (decided 2026-12-06). `await` in wrapped positions:** emit an `async` wrapper when
  the block contains `await`. The wrapper never reaches the output; the cost is the
  token scan.
- **D3 (decided 2026-12-06). The `const x = let;` merges for ts-patch:** keep them, frozen,
  for `let`/`seq`, for as long as ts-patch is supported. PEP-060 D3 drops ts-patch at
  1.0 unless the Engine lands in 1.0; they go with it.
- **D4 (decided 2026-12-06). Labels are imported names**, renameable per file; no
  build-wide label table (§6). A side-effect import of a syntax module activating its
  labels under their own names is the one documented exception; renaming uses a named
  import.

## Risks

- **False positives in position detection.** A user identifier that matches an activated
  label, followed by `:` in a position the table missed, would be rewritten. Detection runs
  only for activated labels, uses the broken parse's parent kinds rather than text, and the
  clean reparse must produce a labeled block followed by valid continuation, or nothing is
  rewritten. The test macro's suite covers every row of the "not rewritten" column.
- **Wrapper left in output.** If expansion fails, the wrapper and an undeclared tag remain.
  The macro's error is already reported; the transformer additionally refuses to emit a file
  with an unfilled tag (hard error naming the label), so a broken build fails loudly. This
  already happens today: on `main` (2026-12-06), a `let:` block written directly as a
  statement inside another `let:` is reported, but the output keeps the outer block and
  `const r = __letyield_0;` with the tag never declared.
- **Checker on the intermediate program.** The wrapped block is type-checked before
  expansion inside an arrow the user did not write. Inference of the block's binds should be
  unaffected (the arrow is transparent for everything but `await`/`yield`, handled above),
  but contextual typing from the outer position (`f(foo: {…})` against `f`'s parameter
  type) is lost until expansion. Wave 2 tests one contextually typed case and records the
  result.
- **Language-service positions.** Hover and go-to-definition inside a wrapped block go
  through one more source map. PEP-036's source-map tests extend to the new positions.
