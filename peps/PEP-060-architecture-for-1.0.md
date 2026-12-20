# PEP-060: Architecture for 1.0 — What to Settle Before the Freeze

**Status:** Draft (2026-10-19) — proposals and decisions. Implemented on branch
`decisions-1.0`: item 1's packaging part (see its status note), D5 (editor engine), and
item 8's module-qualified macro identity (see its status note). The rest is not.
**Date:** 2026-10-19
**Author:** Claude (with Dean Povey)
**Depends on:** [PEP-059](PEP-059-1.0-readiness.md) (deep review outcome, 1.0 task list),
[PEP-056](PEP-056-transformer-pipeline-unification.md) (dispatcher unification),
[PEP-052](PEP-052-import-scoped-macro-activation.md) (import-scoped activation),
[PEP-050](PEP-050-shipping-typesugar-libraries.md) (runtime/compile-time split),
[PEP-048](PEP-048-package-triage.md) (package triage)

## Context

PEP-059's review hunted defects line by line and deliberately excluded design. This PEP
is the design review that followed it: two read-only reviewers, one on the engine and
every host that drives it, one on package structure and the public surface that 1.0
would freeze. Their full reports, with file:line evidence, are in
[`peps/reviews/2026-10-docs-arch-review/`](reviews/2026-10-docs-arch-review/):
`arch-engine.md` and `arch-surface.md`. The same directory holds the documentation
review (`docs-*.md`), whose examples-run-through-the-real-pipeline method exposed a
further set of code bugs; those are being fixed on branch `docs-arch-1.0` and are not
this PEP's subject.

The question each recommendation answers: **would shipping today's shape as 1.0 force a
breaking change later?** If yes, it must be settled before 1.0. Internal refactors that
users and macro authors cannot observe can follow in 1.x.

## The headline: TypeScript 7 has shipped

`typescript@latest` is **7.0.2** (verified on the registry, 2026-10-19). Its root entry
exports only `version`; the compiler lives under `./unstable/*` as an IPC API with no
transformer hook, no `createProgram`, and no plugin surface. TypeScript 6.0.x (the last
JS-API line) is `6.0.3`.

Every typesugar package, including pure-runtime ones such as `@typesugar/collections`,
peers `typescript ">=5.0.0 <6.0.0"`. So today a new project that runs
`npm i -D typescript` gets 7, and installing typesugar conflicts; 6.0 is excluded although
it still has the JS API (PEP-059's "TS 7 has no JS API" reason conflated 6 and 7); and
under TS 7 `import * as ts from "typescript"` yields only the version object, so the
first `ts.factory` access throws something opaque.

This changes several answers below, most importantly the editor engine (D5), and makes
the compiler strategy the first 1.0 decision.

## Recommendations

Tags: **BLOCKS 1.0** (shape users or macro authors would depend on) or **POST-1.0**
(internal). Sizes S/M/L/XL. "E" refers to `arch-engine.md`, "S" to `arch-surface.md`.

### Compiler and hosts

1. **TypeScript strategy** — BLOCKS 1.0 (decision; packaging S). Widen compiler
   packages to `>=5.0.0 <7` once CI passes on 5.0, 5.9 and 6.0.3; drop the `typescript`
   peer from runtime-only packages; add a startup guard that rejects TS ≥ 7 with an
   actionable message; fix the init templates. Record the post-1.0 direction:
   **typesugar owns a pinned JS TypeScript (6.x) and expands source-to-source**, handing
   expanded TS to whatever compiler the user runs, including tsgo. (S R1)

   _Status (2026-10-19, packaging part landed on `ts-range-1.0`):_
   - Peer range is **`>=5.9.0 <7.0.0`**, not `>=5.0.0 <7`. Measured per version
     (build, `pnpm typecheck`, core/transformer-core/macros/transformer/std/fp suites):
     5.0.4 fails to build (no `checker.isTypeAssignableTo` before 5.4, no
     `Scanner.getTokenStart`/`ImportDeclaration.attributes` before 5.1/5.3, and many
     inference errors in fp/std); 5.4.5 builds partly but every ESM entry dies on
     `ts.ScriptTarget` because TypeScript only ships Node-ESM named exports from 5.5;
     5.5.4 and 5.8.3 build and type-check but `@impl X<unknown>` / `X<object>` never
     resolve (`getUnknownType` arrives in 5.8, `getNonPrimitiveType` in 5.9). 5.9.3
     and 6.0.3 pass, apart from failures that also occur on 5.9.3 and come from
     unrelated work in progress. Supporting 5.0–5.8 would mean replacing those checker
     calls and the `import * as ts` ESM entries; not worth it for 1.0.
   - TypeScript 6 needed only test-harness and repo-config fixes: `types: ["node"]`
     (TS 6 defaults `types` to `[]`), `ignoreDeprecations: "6.0"` for tsup's
     hard-coded `baseUrl` in the repo's own declaration build (CI adds it in the 6.x
     cell only, since 5.x rejects the value), and two tests that evaluated
     `transpileModule` output with `return ${js}` (TS 6 prefixes `"use strict";`).
   - `typescript` is an optional peer of the 13 packages whose `.` entry never loads it
     (codec, collections, contracts, erased, fp, fusion, mapper, parser, strings,
     testing, units, validate, typesugar); `check:runtime-purity` enforces it. effect
     was on the review's list but its root loads `@typesugar/core`, so it stays
     required (item 10).
   - Guard: `assertSupportedTypeScript` in `@typesugar/core`, run first at
     `@typesugar/macros` load and by every host before its first compiler-API access;
     TS 7 (and < 5.9, or a module without `ts.factory`/`ts.createProgram`) gets one
     message linking to `getting-started/troubleshooting#typescript-7`.
   - CI: `typescript-compat` job in `ci.yml` (matrix 5.9.2 / 6.0.3, pnpm override,
     build + typecheck + the suites above), gating nothing.
   - Not done here: the post-1.0 "typesugar owns its TS" direction (b) and the
     MacroContext tiering (c).

2. **One engine, thin hosts** — BLOCKS 1.0 for host parity and for which transformer
   exports are public; L. PEP-056 unified the dispatcher, not the pipeline: there are
   **12 paths** from `.ts` to output, with HKT preprocessing implemented 5×, diagnostic
   conversion 5×, source maps 3×, output type-checking 5×, and two public
   `transformCode`s with different semantics. CLI build/watch and ts-patch have drifted
   (no comprehension preprocessing, unmapped diagnostics). Introduce an `Engine` in
   transformer-core with injected FS/resolver; move all text preprocessing (HKT, then
   comprehension) into the host layer (`VirtualCompilerHost`); make every CLI command,
   unplugin, ESLint, the tsserver plugin and the playground adapters over it. Rebuild
   ts-patch as a program transformer through the Engine host, or drop it (D3). This
   supersedes PEP-059 P0 #8 ("CLI preprocessing parity"), which as a patch would add a
   sixth preprocessing call site. (E R2)
3. **One type-checking and emit model: check the expanded program** — BLOCKS 1.0; XL.
   `typesugar build`/`check` check the pre-expansion program and hide errors with
   suppression heuristics; the editor checks the expanded program. They report different
   errors for the same file by construction, `.d.ts` never contains generated members
   (no `afterDeclarations` anywhere), and the `"start < 0"` synthetic-position crash
   class exists because the checker is queried on transformed files. Make every host
   build user-visible diagnostics, JS and `.d.ts` from a second program over the
   expanded text, mapped back through one composed map. Suppression shrinks to the
   `MacroGenerated` rule; `strict` becomes what `check` means. Cost about 1.5–2× check
   time, which the editor already pays. Supersedes PEP-059 P0 #4. Under TS 7 this is
   also the only type-check that can work (D1). (E R1)

   _Status (2026-12-20):_ more of this exists than the paragraph above says. `.d.ts`
   already comes from the expanded program (`declarations.ts`, Turf case study F5), and
   `check`/`build` already type-check the expansion, but only inside the constructs whose
   bound names a suppression rule hid and inside `@impl` instances (`strict-check.ts`,
   "blind-spot regions"); `--strict` checks it everywhere. Four checkers of expanded code
   exist, with different views and position mapping: `strict-check.ts` (CLI; `@opaque`
   types served as their underlying types), `TransformationPipeline.strictTypecheck`
   (unplugin `strict`; positions not mapped), the tsserver plugin (tsserver's own program;
   the declared `@opaque` interfaces; all 13 suppression rules) and the playground (drops
   TS2304, TS2552 and TS2503 wherever they occur). A `build` creates up to four programs:
   the one the macros query, its rebuild after the comprehension rewrite, the expanded
   check and the declaration program.

   **Decided (Dean, 2026-12-20):** the expanded check is the default for `check` and
   `build` in 1.0, and JS and `.d.ts` are emitted from the program it checks. Suppression
   shrinks to the `MacroGenerated` rule. Test case: neverthrow case study F21. Return-type
   specialisation rewrites `const o: Option<number> = half(4)` (`half` returns a
   neverthrow `Result`) correctly, but the source-level check reports TS2322 there.

   **Plan (2026-12-20).** _Program A_ is the program over the preprocessed source that
   macros query; _program B_ is the program over the expanded text. The flow, today and
   proposed, with a panel for each step: [`PEP-060-item3-flow.html`](PEP-060-item3-flow.html)
   (open it locally or through any HTML preview of the file).

   _What checks what._

   | Host                                                | Today                                                                                                   | Proposed                                                                                                                                                                        |
   | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | `typesugar check`                                   | A fully checked, filtered by 13 rules; B checked inside blind-spot regions (every file with `--strict`) | A: syntax errors and macro diagnostics only. B: every semantic, global and option diagnostic, mapped by the policy below                                                        |
   | `typesugar build`                                   | As `check`; JS from A's emit with `before` transformers; `.d.ts` from a separate declaration program    | As `check`; JS, source maps and `.d.ts` emitted from B                                                                                                                          |
   | `typesugar watch`                                   | Watch program over A, the rules, a blind-spot check each cycle                                          | As `build`; each cycle's B built from the previous B                                                                                                                            |
   | unplugin (Vite, Rollup, esbuild, webpack, Rolldown) | Per-file expansion, no type check; `strict: true` runs `strictTypecheck` at build end                   | The bundler compiles the same expanded text B checks; `typecheck: true` (renamed from `strict`) runs the same checker at build end, off by default as bundlers don't type-check |
   | tsup `withTypesugar`                                | `.d.ts` from the declaration program                                                                    | `.d.ts` from B (the `build` code path)                                                                                                                                          |
   | tsserver plugin                                     | tsserver's program is B; all 13 rules; its own mapping                                                  | Same B; the shared policy; `MacroGenerated` only                                                                                                                                |
   | Playground                                          | Language service over expanded text; three error codes dropped                                          | The shared policy                                                                                                                                                               |
   | ESLint processor, Node loader                       | No type check                                                                                           | Unchanged (typed lint rules build their own program over the source; out of scope)                                                                                              |
   | ts-patch                                            | Program transformer                                                                                     | Dropped at 1.0 (D3)                                                                                                                                                             |

   Plain `tsc --noEmit` checks the unexpanded source and stays unsupported; the docs point
   CI and tools such as `vite-plugin-checker` at `typesugar check`.

   _Diagnostic policy._ One implementation, used by every host; this is item 5's
   documented unmappable-position policy.
   1. **One map.** A B position goes to the source as written through one map per file,
      composed once from the preprocessing layers (HKT rewrite, comprehension rewrite)
      and the expansion. The CLI maps through the HKT layer for the first time.
   2. **Generated code.** A span containing a source token is placed at that token. A
      span that is all generated goes to the nearest enclosing node that came from the
      source (today's `enclosingSourceSite`); with no such node (a `@derive` companion
      appended to the file), to the macro invocation that produced it, from the expansion
      record, with the expanded snippet as related information. Nothing is dropped and
      nothing is placed at offset 0 (today `check` without `--strict` drops these, and
      the comprehension layer sends unmappable positions to offset 0). This is what the
      `MacroGenerated` rule becomes (Q2).
   3. **Cascades.** A B diagnostic in generated code inside a macro call that reported its
      own error is dropped, and the macro's error stands. Diagnostics on the user's own
      tokens inside that call are kept.
   4. **Directives.** `@ts-expect-error`, `@ts-ignore` and `@ts-nocheck` apply to the
      source as written, after mapping. The printer can move a statement to another line,
      so B must not apply them itself (W1 picks the mechanism); unused-directive errors
      (TS2578) are computed on the source.
   5. **Unused bindings.** The expansion removes the import specifiers of the macros and
      markers it consumed (resolved by declaration), so B's unused-import errors (TS6133,
      TS6192) are about the user's imports. A binding whose every use a macro removed (a
      disabled `cfg` branch) is reported unused, as the emitted code has it; W0 counts how
      often that happens.
   6. **Syntax errors** come from A, positioned in the text as written; a file with one
      gets no B diagnostics.
   7. **Duplicates** (same code, same mapped span) collapse to one.

   _Open decisions for Dean._
   - **Q1. Which view of `@opaque` types does B check against?** The expansion erases
     `Some(x)` to `x`, so expanded code holds underlying values where declarations say
     `interface Option<A>`. (a) _Underlying view_, today's `strict-check.ts`: B's host
     rewrites every `@opaque` interface, `node_modules` included, to `type Option<A> =
A | null` (`opaqueTypesAsUnderlying`). It works now, but `.d.ts` then needs a second
     program with the declared view, the editor can't use it (completions after `opt.`
     would list `number`'s members), and under TS 7 typesugar can't rewrite the `.d.ts`
     files tsgo reads. (b) _Declared view_: B sees the real interfaces, and the expansion
     writes an assertion wherever it erases or crosses the type: constructor erasure,
     payload access after narrowing (match already emits `o as unknown as number`), and
     user assignments between an opaque type and its underlying type (what
     `TypeRewriteAssignment` hides today). Each is `(e satisfies U) as unknown as T`, so
     the underlying type is still checked. One B serves check, emit and the editor;
     `TypeRewriteAssignment` and `opaqueTypesAsUnderlying` go; the expanded text
     type-checks under plain `tsc` and tsgo. _Recommended: (b)._ The same question
     applies to `@adt` type rewrites.
   - **Q2. Errors only in generated code.** (a) Report them at the macro invocation
     (policy 2), or (b) drop them, as `check` does today. _Recommended: (a)._ Such an
     error is a macro bug or a user type the generated code can't serve (`@derive(Eq)` on
     a type with a function field); dropping it ships code that doesn't type-check. W0
     counts them across the corpus before W1 lands.
   - **Q3. Keep the source-level check as an opt-out?** (a) No. (b) As `--legacy-check`
     in the one 0.x release that flips the default, removed before the 1.0 release
     candidate. (c) Through 1.x. _Recommended: (b)._ Users get one release with a working
     fallback while they report regressions, and the 13 rules (3,788 lines) and about
     5,400 lines of tests that pin them don't freeze into 1.0. (c) keeps them alive
     although they can't run under TS 7.

   _Waves._ Each wave is one PR into `main` with a changeset, and sweeps the docs,
   examples, READMEs and playground it affects.
   - **W0, baseline and corpus (M).** A measurement script (below) run over the examples
     and the four forks, with a committed report that classifies every difference between
     `check` and `check --strict`: phantom error removed, real error found, error only in
     generated code, mapping failure, `@opaque` view. One fixture corpus collects the
     cases of today's suppression and agreement suites as source plus the diagnostics
     expected as written (code and position), independent of the model. F21 joins it as
     an `it.fails` case: a class-based `Result` registered with `registerResultSource`,
     no neverthrow dependency.
     _Success:_ the report gives per-project time and memory for both modes and a class
     for every difference; the corpus passes on today's model apart from its `it.fails`
     cases.
     _Risks:_ the forks vendor different typesugar commits (re-vendor one commit first);
     timing noise on a shared machine (five runs, median and range, load recorded).
   - **W1, one expanded-program checker, opt-in (L).** `checkExpandedProgram` in
     `@typesugar/transformer` (`@internal`): takes program A, its host and the expansion
     with its map layers; returns B and the mapped diagnostics, applying the policy above.
     A gets no semantic check. Wired into `check`, `build` and `watch` behind
     `--check=expanded`. `strict-check.ts`'s region logic,
     `TransformationPipeline.strictTypecheck` and `strictOutput` become calls to it, their
     flags kept as aliases. B keeps today's underlying view until W2.
     _Success:_ F21 passes with no suppression rule registered; every must-report corpus
     case is reported with the same code at the same source position; every case today's
     rules hide yields no diagnostic; every B diagnostic is reported or counted as a
     cascade drop (listed under `--verbose`); `check` and `build` report the same set; an
     error in an HKT-rewritten file lands where it was written.
     _Risks:_ the cascade rule hiding a real error (limit it to generated positions);
     programs A and B alive at once (peak memory measured against W0).
   - **W2, expanded code typed against the declared types (L).** Q1 (b): the `@opaque`
     and `@adt` expansions write the asserted boundaries; B is served unmodified text;
     `opaqueTypesAsUnderlying` leaves the check path, and `annotateInferredOpaqueTypes`
     goes if inference now gives the opaque type.
     _Success:_ the corpus's `@opaque` cases check with `TypeRewriteAssignment`
     unregistered; fp's and std's `.d.ts` are unchanged; JS is byte-identical; the
     `typesugar expand` output of the corpus, written to a directory and checked by plain
     `tsc --noEmit` with no typesugar in the loop, gives the diagnostics W1 reports (before
     mapping). That last test is the TS 7 readiness check.
     _Risks:_ a missed erasure point shows as a false error (visible, so the safe
     direction); `as unknown as` checks nothing beyond its `satisfies`.
   - **W3, JS, maps and `.d.ts` emitted from B (L).** `build` emits from B: the
     declaration program and A's emit go, and with them `keepMacroReferencedImports` and
     `withoutMacroReferencedImports`. JS source maps are B's emit map composed with the
     W1 map, `sourcesContent` the text as written. `noEmitOnError` reads the mapped
     diagnostics. A test asserts that the unplugin's text for a file equals B's.
     _Success:_ across the corpus and the forks, B's JS differs from today's only in the
     whitespace and comment differences the PR lists; the source-map and positioning
     suites pass; each fork's own tests pass against the new build; a `@derive`
     companion's members appear in the `.d.ts`.
     _Risks:_ comments on synthesized nodes, `/*#__PURE__*/` annotations (core and
     specialisation emit them, and bundlers tree-shake on them), `"use client"`
     directives and shebangs must survive the print; `emitDecoratorMetadata` now reads
     B's types. `incremental` and `composite` builds stay unsupported in 1.0, as today,
     and the docs say so.
   - **W4, watch, incremental and bundlers (M).** B is a builder program built from the
     previous cycle's B; files whose expanded text didn't change keep their SourceFile;
     `build` honours TypeScript's `noCheck` (emit from B without checking it). The
     unplugin's `strict` becomes `typecheck`, running the W1 checker at build end. Needs
     item 19's one-Program-per-build fix first.
     _Success:_ the one-file edit cycle and peak memory meet the W0 budget on every
     project; a test asserts unchanged files keep their SourceFile identity.
     _Risks:_ a dependent whose expansion reads a changed type must re-expand (the
     plugin's dependency versions already track this; the CLI needs the same).
   - **W5, editor and playground on the same policy (M).** The tsserver plugin keeps
     tsserver's program as B, maps through the shared policy and registers only
     `MacroGenerated`; the playground drops its code filter. A parity test runs every
     corpus case through the CLI, the plugin (integration suite) and the playground and
     expects the same diagnostics.
     _Success:_ the parity test passes; no host calls `filterDiagnostics` with any rule
     but `MacroGenerated` (a CI grep).
     _Risks:_ the plugin expands file by file, the CLI the whole program; a difference
     there is order-dependent expansion, an item 6 bug, recorded and fixed there.
   - **W6, flip the default and delete the source check (M).** `check`, `build` and
     `watch` check B by default; `--strict`, `--strict=incremental`, `strictOutput` and
     the unplugin's `strict` warn as deprecated aliases until 1.0; `--legacy-check` per
     Q3. The 13 rules, `registerAllDiagnosticSuppressionRules`, the blind-spot code,
     `--show-suppressed-diagnostics` and audit mode are deleted (if Q3 is (b), the rules
     go in a follow-up S PR before the release candidate); core's suppression API is
     `MacroGenerated` only and `@internal` (item 9). PHILOSOPHY.md's suppression section
     is rewritten and Safety Guarantee 1 becomes true; the macro-author guide says
     expansions must type-check. The changeset carries a **Breaking:** note (errors the
     rules hid now show; `.d.ts` gains members; flags renamed).
     _Success:_ `ALL_DIAGNOSTIC_SUPPRESSION_RULE_NAMES` is `["MacroGenerated"]`; the
     exit-code and check/build agreement suites pass in their rewritten form; each fork
     builds clean, or each new error is one W0 classified as real.

   Order: W0, W1, then W2, W3 and W5 in any order, then W4, then W6. W2 blocks W6
   (`TypeRewriteAssignment`). Item size: XL (W0 M, W1–W3 L, W4–W6 M).

   _Suppression rules: when each goes._ Every rule in `@typesugar/macros` hides an error
   the expansion removes, so B never reports it. Any rule added before W6 joins this
   list.

   | Rule                                                                   | What it hides in A                                                    | Why B doesn't report it                                          | Deleted      |
   | ---------------------------------------------------------------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------- | ------------ |
   | `ExtensionMethodCall`, `ExtensionImport`                               | The missing method (TS2339, TS2551); the import only the rewrite uses | The call is rewritten to a function call that uses the import    | W6           |
   | `DerivedCompanionAccess`, `DerivedDeclarationReference`                | References to generated companions                                    | The companion exists in B                                        | W6           |
   | `MacroDecorator`, `JSDocDeriveImport`                                  | Decorators TypeScript rejects; imports used only by a JSDoc tag       | The expansion removes both (policy 5)                            | W6           |
   | `MacroCallChain`, `MatchSwitch`, `ComprehensionBlock`, `ContractBlock` | "Cannot find name" for names the construct binds                      | The expansion declares them                                      | W6           |
   | `OperatorOverload`, `RewrittenOperatorResult`                          | Operators on non-numeric types and their results                      | The operator is rewritten to the instance call                   | W6           |
   | `TypeRewriteAssignment`                                                | Assignments between an `@opaque` type and its underlying type         | The expansion asserts the boundary (Q1 (b))                      | W6, after W2 |
   | `MacroGenerated` (core)                                                | Errors in generated code                                              | Kept, reporting at the macro invocation instead of dropping (Q2) | Stays        |

   _Test suites._ The rule unit tests (`diagnostic-suppression-rules.test.ts`,
   `diagnostic-suppression-registration.test.ts`, core's `diagnostic-suppression.test.ts`
   apart from `MacroGenerated`, `tests/diagnostic-parity.test.ts`) are deleted with their
   rules in W6; W0 has already moved each case's source into the corpus, where it is
   checked against B. The behaviour suites (`tests/diagnostic-suppression-*.test.ts`,
   `check-build-agreement.test.ts`, `cli-exit-codes.test.ts`, `strict-check.test.ts`,
   `operator-check-diagnostics.test.ts`, `cli-companion-access.test.ts`) become corpus
   cases, run against both models until W6 and against B after it. The must-report suite
   keeps its expectations: it is the floor B must meet. The position suites
   (`tests/diagnostic-positioning.test.ts`, `tests/red-team-source-map.test.ts`) run
   through the composed map from W1 and W3. Tests that register the rules to set up a
   check switch to the W1 checker.

   _Measuring the cost._ The PEP's 1.5–2× is an estimate. A has run a full semantic
   check until now; under this plan macros query its checker only for the nodes they
   expand, so the total may be nearer 1×. A script in the repo
   (`scripts/measure-check-models.mjs`, its report under `peps/reviews/`) runs on
   `examples/basic`, `examples/implicits`, `examples/standalone/hello-world`, the six
   `examples/dry-runs/*` projects, and the consumer projects of the four case-study forks
   (typesugar/turf-typesugar, dinero-typesugar, remeda-typesugar, neverthrow-typesugar)
   at their latest stage branches, re-vendored to one typesugar commit.
   - `check` and `build` in each mode (today's, `--strict`, and from W1
     `--check=expanded`): five cold runs, median and range of wall time; peak memory
     (`/usr/bin/time -l` on macOS, `-v` on Linux); the phase split from
     `TYPESUGAR_PROFILE=1`; the diagnostic set.
   - `watch`: ten rewrites each of a leaf file and of a widely imported file, timed from
     the write to the end-of-cycle report.
   - Editor: the integration suite's time for semantic diagnostics after one edit. The
     plugin already checks B, so this is the reference for "the editor already pays".

   Budget for W6: median `check` time and watch cycle at most 2× today's on every
   project, peak memory at most 1.5×. Above it, W4 optimises until the budget is met or
   Dean accepts the numbers. The report is refreshed at W4 and W6.

   _Item 2 does not need to land first._ D6 moves the Engine and Session to 1.1, so item 3
   can't wait for them, and it needs only one piece: a function from (program A, host,
   expansion) to (program B, mapped diagnostics, emit). W1 builds it `@internal`, so the
   Engine can own it later with no public change. The map is a list of layers, so moving
   preprocessing into `VirtualCompilerHost` (item 2) changes who supplies the layers, not
   the map. At 1.0, W1's checker is item 5's "only producer" of user-visible type
   diagnostics. Item 19's unplugin cold-build fix comes before W4. PEP-066 Wave 1 removes
   the comprehension text layer; W1 doesn't wait for it.

4. **Editor engine** — BLOCKS 1.0 as a decision; M. VS Code runs the LSP server and the
   tsserver plugin together, so every feature is served twice and the two have drifted.
   The reviewers split (see D5). (E R6, S D6)
5. **One diagnostics and position model** — BLOCKS 1.0 for user-visible positions; M.
   The Engine is the only producer, emitting diagnostics in original coordinates plus
   one composed map; one `PositionMapper` with one documented unmappable-position policy;
   one source-map generator. (E R7)
   _Status (2026-10-20, `decisions-1.0`):_ the editor position bugs the integration
   suite recorded as `it.fails` are fixed, and none remain. A file no macro changes is
   no longer reprinted (the statement visitor rebuilt every container from a fresh
   array), so its positions map by identity; the source-map generator finds output
   tokens by parsing rather than with a bare scanner, which lost every mapping after a
   `${...}` template; and the plugin's span translation now has one policy, in
   `@typesugar/lsp-common`: a span that must be the user's text (an edit, a rename
   location, a reference) maps only when the source has the same text there, so code a
   macro generated (which the map attributes to the macro call) is dropped rather than
   mapped onto it; a request span is mapped as a range, so its ends may fall in
   comments; and line/column conversion (`toLineColumnOffset`) runs on the source text.
   The Engine-as-only-producer and composed-map parts of this item are still open.

### State and cross-file semantics

6. **A file's expansion is a pure function of (Program, file, config, macro set)** —
   BLOCKS 1.0 (documented semantics and registration API); M–L. Type rewrites
   (`@opaque`/`@adt`), `@extension`, kind params, generic registries, effect
   layers/services and match extractors are filled while the _defining_ file expands
   and read by later files, so output depends on bundler request order, worker
   assignment and watch history. PHILOSOPHY.md documents this as intended ("global after
   registration … available to all subsequent files"); that sentence is PEP-059 P0 #3.
   Replace each with a lazily built per-Program declaration index (the pattern the
   instance/op/do-instance indexes already use correctly), add `ctx.addFileDependency`,
   keep the permuted-transform-order test as the invariant's regression test, and
   rewrite the CLAUDE.md "Resolving things a macro just generated" rule, which today
   blesses the cross-file registry shape. (E R3)
   **Type rewrites done (2026-12-06, D2):** `@opaque`/`@adt` rewrites come from a
   per-Program index keyed by declaration (`getTypeRewriteForType`), derived by
   providers from the declaration; the name-keyed registry is gone.
   **Kind params and generic registries done (2026-12-06):** `kindParamRegistry` and the
   coverage registry were never read and are deleted. Derivation reads a type's
   structure from its declaration (the per-Program mirror cache), not from
   `@derive(Generic)`'s name-keyed metadata; the runtime `*ViaGeneric` helpers take the
   `Generic` instance by reference; `@typeclass` companions carry their file's
   instances found by identity, with no `globalThis.__typesugar_companions` table. The
   typeclass-name-keyed derivation-strategy table (`registerGenericDerivation`) waits on
   item 13's typeclass identity.
   **`@extension` done (2026-12-06, D2 (b)):** user extensions are import-scoped. A
   file's own `@extension` declarations are read from the declaration and checked by
   symbol identity at the call (`localExtensionDeclarations`); the process-wide
   `standaloneExtensionRegistry` and the runtime self-registration it needed are gone.
   Specialization's instance-method map is keyed by instance declaration only, and Result
   algebras/sources by the declarations they target. The other registries above remain.
7. **Session → ProgramState → FilePass lifetimes** — BLOCKS 1.0 for the API shape and
   `@internal` marking (M); the internal migration can trail (L). One Session per
   tsconfig (config, cfg, approved macro set resolved from the _project_ root,
   suppression rules, caches), a `WeakMap<Program, ProgramState>` for indexes, and
   per-file state for hygiene/diagnostics/expansion records. Nothing else mutable at
   module scope. Add `ctx.programState(key, init)` for third-party authors. This is the
   concrete design for PEP-059 P0 #2. (E R4)

### Contracts users and authors depend on

8. **Macro-author contract v1** — BLOCKS 1.0; M. Today the contract is "all ~289 core
   exports plus raw TS plus unversioned `globalThis` singletons". Remove `hygiene` and
   `expansionCache` from `MacroContext`; promote what authors need (`printer`,
   `valueToExpression`, `programState`, `addFileDependency`, read-only `config`);
   declarative registration keyed `module::exportName`; an `apiVersion` field; core as a
   `peerDependency` of macro packages with a versioned `globalThis` key that fails loudly
   on a second core; one dispatcher re-visit rule. Name the portable, typesugar-owned
   part of the context (`getTypeOf`, `isAssignableTo`, `reportError`, `ensureImport`, …)
   as the stable tier and document raw `ts.*` handles as bound to the engine's TS
   version, which is safe once item 1's "typesugar owns its TS" holds. (E R5, S R1c)

   _Status (2026-10-19, Dean's decision):_ module-qualified identity is implemented —
   the registry keys module-qualified macros by (kind, module, exportName ?? name), so
   same-named macros from different packages coexist and the user's import decides which
   expands (motivating bug: `@typesugar/validate` and `@typesugar/testing` both register
   `assert`; validate also gained `assertType<T>()`). Declarative registration,
   `apiVersion`, the peer dependency and the context cleanup are not done.

9. **Curate and freeze the public surface** — BLOCKS 1.0; L (mechanical). `.` = stable,
   `./internal` = cross-package engine API documented unstable, api-extractor reports in
   CI (extends PEP-059 P0 #5). Delete dead modules (`prelude`, core `manifest`,
   `ResolutionTracer`, `MacroPipeline`, the opt-in expansion cache nobody opts into and
   its CLAUDE.md exception). Give fp an explicit subpath list instead of `"./*"`, and
   record each companion's public module in metadata rather than deriving it from file
   layout. Drop `typesugar/core`. (S R3, E R8)
10. **The runtime/compile-time split leaks** — BLOCKS 1.0 for emitted imports; M. The
    root entries of std, sql, type-system, graph, math, contracts-refined and the three
    facades load `typescript` and the macro engine at runtime (std: 138 MB / 161 ms on
    import), and every `@derive` app imports `@typesugar/macros` at runtime. The purity
    gate greps one file and cannot see it. Build a TS-free runtime kernel, require every
    module named in emitted code to be runtime-pure (tested), and make the gate
    transitive. (S R2)
11. **Register the emitted-code contract** — BLOCKS 1.0; M. Code compiled by 1.0
    references `__typesugar_registerExtension`, `__typesugar_companions`, helper globals
    in strings and graph, and specific module paths forever. Check in one list of emitted
    runtime symbols and modules with a test; choose `.d.ts` metadata for compiled-library
    discovery and stop emitting runtime self-registration. (S R8) _(2026-12-06: extension
    self-registration, `__typesugar_registerExtension`, is no longer emitted.)_
12. **Runtime fallback contract** — BLOCKS 1.0 for the classification; S–M. Without the
    transformer, placeholders throw, no-op, work, or are _silently wrong_ (`let:` runs as
    a label with `<<` as a bit shift; `requires:` checks nothing; operators concatenate
    `"[object Object]"`). Classify every placeholder; one `TypesugarTransformRequiredError`;
    no value-returning stub may return a wrong value. Turning a no-op into a throw after
    1.0 is breaking. (S R7)
13. **One typeclass vocabulary, module-qualified identity** — BLOCKS 1.0 (breaking for
    fp); L. std's `Eq` (`equals`, a `@typeclass`) and fp's `Eq` (`eqv`, not one) coexist,
    derive markers are a third `Eq`, and identity is the bare name in the registry, the
    runtime companions global and the `typesugar` family wildcard. std becomes canonical,
    fp re-exports it; the derive marker becomes the typeclass's companion value; identity
    is (module, name); drop the family wildcard and the `typemacro`/`ttfx`/`macrots`
    aliases. (S R4)

    _Status (2026-12-07):_ fp already re-exports std's `Eq`/`Ord` (`eqv` is gone), and the
    runtime companions global is gone (item 6). What remains is in the wave plan below.

    **Wave plan (2026-12-07).** Inside a program, a typeclass is the declaration a
    reference resolves to through the checker (imports, renames and forwarding type
    aliases followed: `followTypeclassSymbol`), compared by symbol. Two typeclasses named
    `Eq` in different modules are two typeclasses; a renamed import or a re-export is the
    same one. Code registered outside any program (derivation strategies, the built-in
    seeds, marker fallbacks) names a typeclass as `(module, name)`: the package that
    declares it (the nearest `package.json` name; a file outside any package is named by
    its path) and its declared name (`typeclassKeyName`, so a `.d.ts` bundler's `Read$1`
    is `Read`). Such a registration applies to a declaration whose own (module, name) is
    that pair; nothing is looked up by a bare name. Per-program tables keyed by the
    symbol are caches of what declarations say. Each wave is one PR, stacked on the
    previous one, with a changeset; breaking changes are minor bumps with a **Breaking:**
    note, as for the other pre-1.0 registry changes.
    - **Wave 1, instances by identity.** The instance scanner records each instance's
      typeclass by declaration: from its `: TC<T>` annotation, its `derived<TC<T>>()`
      call, an `@impl TC<T>` tag (`TC` resolved in scope at the declaration), or the
      `@derive` annotation of a companion. `summon`, `= implicit()`, `derived`,
      derivation's field lookups and specialization match instances by that identity.
      Implicit propagation is keyed by the typeclass and the type, not by the text
      `"Eq<A>"`, and a fill-in records the declaration it names, which specialization
      reads instead of resolving the name at the call (leftover c). Operator and method
      sugar pass only the activated name until wave 2.
      _Breaks:_ an instance of an unrelated same-named typeclass no longer satisfies
      `summon<Eq<T>>()`, `= implicit()` or a derivation's field lookup; an enclosing
      implicit parameter is not passed on where a local shadows its name (a warning,
      and the instance is resolved from scope). Until wave 3, an instance whose typeclass
      the scanner can't resolve (an `@impl TC<T>` tag naming a type that is not in scope
      at the declaration, as in the playground) still matches by name.
      _Migration:_ none for code whose typeclass names resolve; give a same-named
      typeclass's instances distinct imports.
    - **Wave 2, activation and operators by identity.** The typeclass index (operators,
      methods, HKT-ness, definitions) is keyed by declaration, so same-named typeclasses
      are no longer merged. A marker's `@syntax-operators`/`@syntax-methods <TC>` name
      resolves in the marker module's scope (std's and fp's markers re-export their
      typeclass). Operator, method and `extend` dispatch and the TS9804 hint carry the
      typeclass's identity, as do the typeclass-shaped lookups beside them: std's
      do-notation instances (`FlatMap`, `ParCombine`, today matched by name although fp
      also declares a `FlatMap`), match's `Destructure`, extension imports' "is this a
      typeclass", specialization's declaration-only-instance check and the diagnostic
      suppression rules' activation sets. The built-in seeds (`STANDARD_TYPECLASS_DEFS`) and
      `registerSyntaxMarkerFallback` name `{ module, name }`; both remain only for hosts
      without module resolution (the playground).
      _Breaks:_ a third-party marker module whose tag names a typeclass it neither
      declares, imports nor re-exports activates nothing (with a warning).
      _Migration:_ re-export the typeclass from the marker module
      (`export type { Eq } from "./typeclasses"`).
    - **Wave 3, derivation by identity; the marker is the companion.**
      `registerGenericDerivation({ module, name }, strategy)` (leftover a). `@derive(X)`
      resolves `X` through the checker (decorator form) or in the annotated declaration's
      scope (JSDoc form), then picks a derive macro by (module, export) or a strategy by
      the typeclass. std exports a companion value for every derivable typeclass (`Eq`,
      `Ord`, `Hash`, `Show` (moved from fp), `Clone`, `Debug`, `Json`, `Default`,
      `TypeGuard`, `Semigroup`, `Monoid`), so `import { Eq } from "@typesugar/std"` serves
      `@derive(Eq)`, `Eq<A>` and `Eq.number`; `typesugar`'s markers re-export them.
      macros' marker values and its duplicate primitive instances go (PEP-059 P1 #10), as
      do `companionPathFallback` and `PRIMITIVE_TYPES` (leftover b): a field's instance is
      resolved by identity (scope, then the typeclass's home package) and imported, and a
      missing one is reported, never emitted as an unchecked `Eq.null`. The other tables
      that map a typeclass name to behaviour go the same way: `@verifyLaws`'s law
      generators, `@typesugar/erased`'s capability-to-typeclass map, the TS9101
      function-field check's typeclass list and the derive-order dependencies, and every
      "does this type derive `TC`" check that compares `@derive` argument names.
      _Breaks:_ `registerGenericDerivation("Eq", …)`; `Eq`/`Ord`/… from
      `@typesugar/macros` or `@typesugar/derive`; a derive whose name doesn't resolve in
      the file is an error; an `@impl TC<T>` tag whose `TC` is not a type in scope at the
      declaration is skipped, with a warning. _Migration:_
      `registerGenericDerivation({ module: "<your package>", name: "Eq" }, …)`; import
      markers from `@typesugar/std` or `typesugar`; import (or `import type`) the
      typeclass an `@impl` tag names.
    - **Wave 4, no name aliases; fp re-exports std.** Drop the `typesugar` family wildcard
      and the `typemacro`/`ttfx`/`macrots` aliases (macro fallback lookup, `typemacro.X`
      type references, eslint-plugin's import filter). fp re-exports std's `Show`,
      `Semigroup` and `Monoid`. The transformer manifest's method-to-typeclass table
      (editor metadata, with stale method names) is derived from the declarations or
      removed; the dead name-based helpers the inventory found
      (`getFieldInstanceRef`, the transitive-derivation planner) are deleted. _Breaks:_ a macro reached only through the wildcard (a
      synthetic node, or a JSDoc tag in a file that imports a different typesugar
      package) is no longer found; fp's `Monoid` changes shape (open decision below).
      _Migration:_ import a macro from the package that declares it, or from
      `typesugar`, whose re-exports the checker follows.

    Left keyed by name on purpose: `@typesugar/core`'s import suggestions (help text for
    a name the file does not bind, so a name is all there is), and do-notation's brand
    conventions (`OptionF`, a type constructor's spelling, not a typeclass).

    Every wave sweeps the docs, examples, READMEs and playground for the vocabulary it
    retires, and adds tests that fail on `main`: two unrelated typeclasses of one name in
    different modules, a renamed import, a re-export.

    _Open decision (wave 4):_ fp's `Monoid.empty` is a value (`empty: A`), std's a thunk
    (`empty(): A`); one must change. fp's `Show` is a property (`readonly show`), std has
    no `Show` until wave 3 adds one.

14. **One config schema, one reader, closed** — BLOCKS 1.0; M. Four surfaces exist
    (config file + `TYPESUGAR_*`, tsconfig plugin entry read only by ts-patch, unplugin
    options, `TYPESUGAR_CFG_*`), so `cfg()` evaluates differently per host. Make
    `typesugar.config.*` the only project config with a closed schema extended by
    declaration merging; put cfg conditions in it; package.json `"typesugar"` = library
    manifest only; the tsconfig entry carries only the transformer name. (S R5, E R9)

### Packaging and release

15. **Lockstep versions and explicit tiers** — BLOCKS 1.0; S. Internal deps are already
    exact pins while changesets `fixed` is empty, so every core patch forces dependents
    to republish and mixed installs duplicate core. One `fixed` group for stable +
    experimental packages; frozen packages stay 0.x outside it; the tier recorded in each
    `package.json` and README banner (the tier table is in `arch-surface.md` §3). (S R6)
16. **Package boundaries** — BLOCKS 1.0 where they are removals; M. Retire the derive,
    reflect and typeclass facades (they load TS and duplicate the umbrella); fold
    contracts-refined into `@typesugar/contracts/refined`; move fp's law re-exports to
    `@typesugar/fp/laws`; one language-service plugin name; one owner for the
    `typesugar` bin; rename fp's runtime `syntax` subpath, which clashes with the
    activation-marker meaning elsewhere. (S R9)
17. **Node floor** — BLOCKS 1.0 as a decision; S. Config loading needs
    `process.getBuiltinModule` (≥ 20.16); propose `>=22.12`, which also brings unflagged
    `require(esm)`. (S R10)
18. **Release candidate soak** — process. The review branches changed about 46k / 16k
    lines in `packages/`. Ship 0.2/0.3 with the API reports as the release candidate
    rather than freezing the first release after that churn. (S R11)

### After 1.0

19. Performance: `invalidate()` marks dirty instead of rebuilding (today a cold unplugin
    build rebuilds the Program once per file — fix that one before 1.0, S); one factory
    per Session; cached dependency hashes; tsserver plugin rebuilds once per sync, not
    once per dependent. (E R10)
20. Layering: move typeclass resolution, instance scanning, specialization and
    suppression rules from `@typesugar/macros` into the engine, so macros contains only
    macro definitions (mark the involved exports `@internal` at 1.0). (E R11)
21. Hygiene from the checker (`resolveName` at the use site) instead of a top-level
    binding scan; one root cause behind six review findings. (E R12)
22. TypeScript 7 host prototype: prototype one host against the TS 7.1 API when its beta
    ships (overlay + `createProgram` + checker over IPC); measure per-call checker cost —
    the key risk, since macros make many checker calls per file. Feeds the separate TS 7
    PEP that D4 calls for.

### Deprecations scheduled for removal

- **`summon` / `= implicit()` deriving in place** (deprecated on
  `case-study-fixes`, PR #83). With no instance in scope they still derive one
  from the type's structure at the call site, a new copy per call that no
  other file can find, and warn TS9009 once per (typeclass, type) per file.
  The replacement is a declared instance: `@derive(TC)` on a type you own,
  `export const x = derived<TC<T>>()` for one you don't (Turf case study F10,
  "option B"). **Removal:** a later release (1.x minor or 2.0, Dean's call)
  makes `summon` and `implicit()` find-only: the `tryDeriveViaGeneric` steps
  in `summonInstanceExpression` and `transformImplicitsCall` go, a derivable
  type with no instance becomes TS9001 (whose help already suggests
  `derived<...>()` for a type declared outside the project), and the tests
  that pin the fallback (`external-type-instances.test.ts`, "no instance
  anywhere") flip to expect TS9001. Expanded-program emit (item 3) is
  already accounted for: the expansion annotates the `derived` const with its
  instance type, so its `.d.ts` stays `x: TC<T>`.

## Decisions for Dean

- **D1. Type-checking model.** (a) Check the expanded program everywhere (≈2× check
  cost; honest errors; correct `.d.ts`; suppression mostly retired) or (b) keep
  pre-expansion checking with suppression (fast; unsound; `.d.ts` wrong).
  _Recommended: (a)._ PHILOSOPHY.md's "Safety Guarantee 1" already promises it, and under
  TS 7 (b) cannot work at all because suppression can't run inside tsgo.
  **Decided (Dean, 2026-12-06):** checking the expanded program ships in 1.0, at least as an
  option (a strict check mode). Whether it becomes the default is open.
  **Decided (Dean, 2026-12-20):** it is the default for `check` and `build` in 1.0, and JS
  and `.d.ts` are emitted from the checked program; the plan is under item 3.
- **D2. Scoping of `@extension` and `@opaque`.** (a) keep "no import needed" via a
  Program-wide declaration index, or (b) make user `@extension` import-scoped like
  PEP-052 typeclasses. _Recommended: (b) for `@extension`, (a) for `@opaque`._
  **Decided (Dean, 2026-12-06):** `@extension` is import-scoped, under the rule that a file's
  imports decide what a name means (CLAUDE.md). `@opaque` methods come from the type's own
  declaration: a value's type is resolved through the checker to the module export that
  declared it `@opaque`, so the file needs no import of the name, and two packages'
  `@opaque Option` never collide. No name-keyed registry; a table is allowed only as a
  cache keyed by declaration identity (item 6).
- **D3. ts-patch at 1.0.** Rebuild as a program transformer through the Engine (full
  parity), support as "no HKT, no comprehensions", or drop from `init` and the docs.
  _Recommended: rebuild if item 2 lands in 1.0, otherwise drop._
  **Decided (Dean, 2026-12-06):** as recommended. D6 leaves the Engine and Session to 1.1, so
  ts-patch is dropped from `init` and the docs at 1.0 unless the Engine lands first.
- **D4. TypeScript strategy.** _Recommended:_ typesugar owns a pinned JS TS 6.x and
  expands source-to-source; widen to `<7` now with a TS 7 guard; freeze MacroContext v1 on
  the 5.x/6.x API; open a separate PEP for TS 7.
- **D5. Editor engine — the reviewers disagree.** The engine reviewer recommends the
  **tsserver plugin** (workspace TS version, project references, multi-project, works in
  every tsserver-based editor; the LSP is single-project with no references or file
  watching). The surface reviewer recommends the **LSP server** as the long-term engine,
  because tsserver plugins do not exist in TS 7 while an LSP that bundles its own TS
  keeps working. Both agree the double-engine setup must end. _Synthesis:_ pick the
  plugin for 1.0 only if D4 keeps users on TS ≤ 6 for the 1.x line; if 1.x must support
  TS 7 projects, the LSP is the only engine that can, and it needs multi-project and
  project references before 1.0.
  **Decided (Dean, 2026-10-19): the tsserver plugin is the single editor engine for
  1.0; TS 7 via TypeScript 7.1's content mappers; the LSP server is deprecated**
  (and then removed from the repo).
  Implemented on `decisions-1.0`: the VS Code extension no longer starts
  `@typesugar/lsp-server` and keeps only UI (Expand Macro / Show Transformed, answered
  by the plugin through the custom tsserver requests `_typesugar.expandMacro` and
  `_typesugar.showTransformed`); the plugin gained macro-expansion inlay hints, the
  trusted `comptimeInEditor` setting via `configurePlugin`, and a guard against loading
  twice per project. CodeLens, macro semantic tokens, the status bar and the
  manifest commands were dropped. `@typesugar/lsp-server` is removed from the repo
  (0.1.1 stays on npm, with no further releases). The editor integration suite
  (`integration/`) now drives tsserver with the plugin loaded from `tsconfig.json`; it
  found that tsserver couldn't load the plugin by its documented name (fixed) and
  several position-mapping bugs, kept as `it.fails` tests under item 5 (since fixed).
  Editor docs
  are plugin-first for every editor (`docs/getting-started/editor-setup.md`). TS 7 has no tsserver
  plugins; the TS 7 editor path is a follow-up PEP on 7.1 content mappers, not the
  LSP.
- **D6. Is the Engine/Session refactor (items 2, 7) in 1.0 or 1.1?** _Recommended:_ in
  1.0 ship the `@internal` marking, one public entry-point name (so
  `TransformationPipeline` doesn't freeze), and build/watch routed through the existing
  pipeline for parity; the full Session in 1.1.
  **Decided (Dean, 2026-12-06):** as recommended.
- **D7. The umbrella.** (a) slim one-install `typesugar` (TS-free root, bundler
  subpaths, CLI; facades and `./core` dropped) or (b) split runtime and toolchain
  packages. _Recommended: (a)._
  **Decided (Dean, 2026-12-06):** (a).
- **D8. Typeclass vocabulary.** _Recommended:_ std canonical; fp breaks now while it has
  no external users.
  Done: fp adopted std's vocabulary (released in 0.2.0).
- **D9. Lockstep versioning and tiers.** _Recommended:_ yes to a `fixed` group; frozen =
  published 0.x outside it; remove the facades before 1.0.
  **Decided (Dean, 2026-12-06):** as recommended.
- **D10. Node floor.** _Recommended:_ `>=22.12`.
  **Decided (Dean, 2026-12-06):** `>=22.12`, done in every package.json.
- **D11. package.json `"typesugar"`.** _Recommended:_ library manifest only.
  **Decided (Dean, 2026-12-06):** as recommended.
- **D12. Release-candidate soak before 1.0.** _Recommended:_ yes.
  **Decided (Dean, 2026-12-06):** yes.

## Design documents that describe something else

`docs/architecture.md` is stale in most sections (legacy `src/` paths, a nonexistent
`load` hook, the expansion cache as the working model, no mention of the comprehension
preprocessor, the runtime/compile-time split, PEP-055 discovery or the two type-checking
models). PHILOSOPHY.md's resolution modes, always-in-scope prelude, "type-checked after
expansion" guarantee, "no I/O" sandbox and ts-patch-first diagram are all false today.
Both reports list the specifics (E §5, S §5). Rewriting `docs/architecture.md` belongs
after D1–D6 are decided, since it should describe the target, not today's drift.

## Relationship to PEP-059's 1.0 task list

| PEP-059 P0 item                       | This PEP                                           |
| ------------------------------------- | -------------------------------------------------- |
| #2 isolate per-program state          | item 7 (concrete design)                           |
| #3 cross-file ordering                | item 6 (removes the cause instead of pre-scanning) |
| #4 `.d.ts` includes generated members | item 3 (falls out of expanded-program emit)        |
| #5 freeze the public API              | items 8, 9, 11                                     |
| #6 stability tiers                    | item 15 and the tier table                         |
| #7 Windows/macOS/multi-TS CI          | item 1 adds the 5.0 / 5.9 / 6.0.3 matrix           |
| #8 CLI preprocessing parity           | item 2 (one engine instead of a parity patch)      |

## Proposed order

1. Decisions D1–D12.
2. The cheap blockers: TS range and guard (1), lockstep and tiers (15), Node floor (17),
   unplugin cold-build rebuild (19), dead-surface deletion (9, part).
3. Contracts: author contract v1 (8), surface curation and API reports (9), emitted-code
   registry (11), runtime fallback classification (12), config schema (14), runtime
   kernel (10).
4. Engine: one engine (2), expanded-program checking (3), diagnostics model (5), per-file
   purity (6), Session API (7). Item 3's W0 and W1 need none of the others and can start
   first.
5. Release candidate (18), then 1.0.
