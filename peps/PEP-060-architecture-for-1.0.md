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

   _Status (2026-12-20):_ the paragraph above is out of date on `.d.ts`: `build` already
   emits it from the expanded program (`declarations.ts`, Turf case study F5), though
   `watch` still emits it from the unexpanded one. `check` and `build` already type-check
   the expansion, but report only inside the constructs whose bound names a suppression
   rule hid and inside `@impl` instances (`strict-check.ts`, "blind-spot regions");
   `--strict` reports everywhere. Seven checkers of expanded code exist, with different views
   of `@opaque` types and different position mapping:

   | Checker                                  | Used by                       | `@opaque` view                                                 | Positions       |
   | ---------------------------------------- | ----------------------------- | -------------------------------------------------------------- | --------------- |
   | `strict-check.ts`                        | CLI `check`, `build`, `watch` | underlying (`opaqueTypesAsUnderlying`)                         | mapped          |
   | `TransformationPipeline.strictTypecheck` | unplugin `strict`             | declared                                                       | not mapped      |
   | `pipeline.ts` `typecheckOutput`          | `strictOutput` option (tests) | underlying                                                     | mapped          |
   | `transformer-core` `typecheckOutputCode` | `transformCode`               | declared, `strictNullChecks` off                               | own mapping     |
   | tsserver plugin                          | editors                       | declared, 13 rules plus `MacroGenerated` on B                  | own mapping     |
   | `worker-entry.ts`                        | in-browser playground         | declared; drops TS2304, TS2552, TS2503 and anything unmappable | position mapper |
   | `api/compile.ts`, `api/ls.ts`            | docs playground server        | declared, `strictNullChecks` off                               | own mapping     |

   A `build` creates up to four programs: the one the macros query, its rebuild after the
   comprehension rewrite, the expanded check and the declaration program. tsup's
   `withTypesugar` (`emitDeclarations`) runs its own source-level check with the rules but
   without the comprehension rewrite or the blind-spot check.

   **Decided (Dean, 2026-12-20):** the expanded check is the default for `check` and
   `build` in 1.0, and JS and `.d.ts` are emitted from the program it checks. Suppression
   shrinks to the `MacroGenerated` rule. Test case: neverthrow case study F21. Return-type
   specialisation rewrites `const o: Option<number> = half(4)` (`half` returns a
   neverthrow `Result`) correctly, but the source-level check reports TS2322 there.

   **Plan (2026-12-20).** _Program A_ is the program over the preprocessed source that
   macros query; _program B_ is the program over the expanded text. The flow, today and
   proposed, with a panel for each step: [`PEP-060-item3-flow.html`](PEP-060-item3-flow.html)
   (open the file in a browser).

   _What checks what._

   | Host                                                 | Today                                                                                                              | Proposed                                                                                                                                                                        |
   | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | `typesugar check`                                    | A fully checked, filtered by the rules; B checked, reported inside blind-spot regions (everywhere with `--strict`) | A: syntax errors, macro diagnostics, and errors in code a macro discarded (policy 8). B: every other semantic, global and option diagnostic, through the policy below           |
   | `typesugar build`                                    | As `check`; JS from A's emit with `before` transformers; `.d.ts` from a declaration program                        | As `check`; JS, source maps and `.d.ts` emitted from B                                                                                                                          |
   | `typesugar watch`                                    | Watch program over A, the rules, a blind-spot check each cycle; `.d.ts` from A                                     | As `build`; each cycle's B built from the previous B                                                                                                                            |
   | `typesugar expand`, `preprocess`, `run`              | Single-file expansion through the pipeline; no type check                                                          | `expand` prints the same expansion `build` makes; `build --emit-expanded <dir>` (W1) writes it for a project                                                                    |
   | unplugin (Vite, Rollup, esbuild, webpack, Rolldown)  | Per-file expansion, no type check; `strict: true` runs `strictTypecheck` at build end                              | The bundler compiles the same expanded text B checks; `typecheck: true` (renamed from `strict`) runs the same checker at build end, off by default as bundlers don't type-check |
   | tsup `withTypesugar`                                 | Its own source check; `.d.ts` from a declaration program                                                           | The `build` code path: B's diagnostics and `.d.ts`                                                                                                                              |
   | tsserver plugin, VS Code Show Transformed            | tsserver's program is B; 13 rules plus `MacroGenerated`; own mapping                                               | Same B; the shared policy; no rules                                                                                                                                             |
   | Playgrounds (in-browser worker, docs server `api/*`) | Language service over expanded text with their own filters                                                         | The shared policy and options                                                                                                                                                   |
   | ESLint processor, Node loader                        | No type check                                                                                                      | Unchanged (typed lint rules build their own program over the source; out of scope)                                                                                              |
   | ts-patch                                             | Program transformer                                                                                                | Dropped at 1.0 (D3)                                                                                                                                                             |

   Plain `tsc --noEmit` checks the unexpanded source and stays unsupported; the docs point
   CI and tools such as `vite-plugin-checker` at `typesugar check`.

   _Diagnostic policy._ One implementation in `@typesugar/transformer-core` (`@internal`,
   so `transformCode`, the CLI, the plugin and `api/*` can all call it), used by every
   host. This is item 5's documented unmappable-position policy.
   - **(1) One map.** A B position goes to the source as written through one map per file,
     composed once from the preprocessing layers (HKT rewrite, comprehension rewrite)
     and the expansion. The CLI maps through the HKT layer for the first time.
   - **(2) Generated code.** Every macro output root is tagged with the invocation that
     produced it (a side table keyed by node, new in W1: today's `ExpansionRecord` holds
     only an offset and text, and the CLI doesn't record expansions). A span containing a
     source token from inside the invocation being expanded is placed at that token; a
     source node a macro copied elsewhere (specialisation reuses `fn.parameters`) counts
     as generated, so its errors don't land on the user's correct declaration. A
     generated span goes to the nearest enclosing source node (today's
     `enclosingSourceSite`), else to the tagged invocation, with the expanded snippet as
     related information. Nothing is dropped or placed at offset 0 (today `check` without
     `--strict` drops these, and the comprehension layer sends unmappable positions to
     offset 0).
   - **(3) Cascades.** A B diagnostic in generated code inside a macro call that reported its
     own error is dropped, and the macro's error stands. Diagnostics on the user's own
     tokens inside that call are kept.
   - **(4) Directives.** `@ts-expect-error`, `@ts-ignore` and `@ts-nocheck` apply to the
     source as written, after mapping, because the printer can move a statement to
     another line. TypeScript has no option to stop B applying the ones it sees, so the
     expansion leaves them out of the printed text, through AST comment handling (CLAUDE.md
     rules out regex on generated text). JS loses those comments; the plugin's snapshot
     and the bundlers' text are the same printed text, so every host agrees. Unused
     directives (TS2578) are computed on the source.
   - **(5) Unused bindings.** B's unused-binding errors (TS6133, TS6192, TS6196, TS6198) are
     dropped for any binding the source as written references, resolved through A's
     checker: a binding used only in `comptime`, an inactive `cfg` branch, a
     `staticAssert` or a `summon<Show<Foo>>()` type argument is used, and the user
     can't remove it.
   - **(6) Syntax errors** come from A, positioned in the text as written; a file with one
     gets no B diagnostics.
   - **(7) Duplicates** (same code, same mapped span) collapse to one.
   - **(8) Discarded code.** Where a macro drops part of its arguments from the output
     (`cfg`'s inactive branch, `@cfgAttr`, `comptime` bodies, `staticAssert`, stripped
     contracts), B never sees that code, so A's semantic diagnostics inside those spans
     are reported, as they are today. A's full check runs only for files where a macro
     discarded code.

   Under Q2 (a) `MacroGenerated` no longer suppresses anything: policy 2 is what it
   becomes, and the `DiagnosticSuppressionRule` API is deleted in W6.

   _Decisions._ **Decided (Dean, 2026-12-20): Q1 (b), Q2 (a), Q3 (b)**, as recommended below.
   - **Q1. Which view of `@opaque` and `@adt` types does B check against, and what
     happens to implicit conversions?** The expansion erases `Some(x)` to `x`, so
     expanded code holds underlying values where declarations say
     `interface Option<A>`. Today two things are typed loosely on purpose: implicit conversions
     between an opaque type and its underlying type in user code
     (`const o: Option<number> = maybeNull`, arrays and conditionals mixing the two;
     hidden by `TypeRewriteAssignment`), and transparent scope, where the defining file
     treats the type as its representation (`return o === null ? null : f(o)`; erasure is
     skipped there, `rewriting.ts` `isInDefiningModule`).
     - (a) _Underlying view_ (today's `strict-check.ts`): B's host rewrites every
       `@opaque` interface, `node_modules` included, to `type Option<A> = A | null`.
       Conversions and transparent scope keep working. But with A no longer checked,
       opacity is checked nowhere: `email.toUpperCase()` on an `@opaque string` passes,
       and errors in the interface's own method signatures vanish. `.d.ts` needs a second,
       declared-view program; the editor can't use the view (completions after `opt.`
       would list `number`'s members); under TS 7 typesugar can't rewrite the `.d.ts`
       files tsgo reads.
     - (b) _Declared view, explicit conversions._ B sees the real interfaces. The
       expansion asserts where it erases: constructors (`Some(x)`), constants (`None`),
       accessors (`m.value` → `m`), payload access after narrowing (match already emits
       `o as unknown as number`), `@adt` null-represented variants, and specialisation
       results (F21's `__half_Option(4)`; result algebras erase `ok(v)` to `v`). Each is
       `(e satisfies U) as unknown as T`, so the underlying type is still checked.
       Implicit conversions in user code end: users write `fromNullable`/`toNullable`, and
       defining files use the same helpers or explicit assertions. Breaking for code that
       relies on either; PHILOSOPHY.md's "Implicit conversions" and transparent-scope
       sections are rewritten in W6. One B serves check, emit and the editor; the expanded
       text type-checks under plain `tsc` and tsgo.
     - (c) _Declared view, conversions kept:_ as (b), plus a B-side
       `TypeRewriteAssignment` rule for user conversions and transparent scope. No
       breaking change, but suppression doesn't shrink to `MacroGenerated`, and the rule
       can't run under tsgo.

     _Recommended: (b)._ It is the only option where B is sound for opaque types and
     works under TS 7. (c) is the fallback if the breaking change costs too much; W0
     counts the conversions in the examples and forks to size it.

   - **Q2. Errors only in generated code.** (a) Report them at the macro invocation
     (policy 2), or (b) drop them, as `check` does today. _Recommended: (a)._ Such an
     error is a macro bug or a user type the generated code can't serve (`@derive(Eq)` on
     a type with a function field); dropping it ships code that doesn't type-check. W0
     counts them across the corpus before W1 lands.
   - **Q3. Keep the source-level check as an opt-out?** (a) No. (b) As `--legacy-check`
     in the one 0.x release that flips the default, removed before the 1.0 release
     candidate. (c) Through 1.x. _Recommended: (b)._ Users get one release with a working
     fallback while they report regressions, and the 13 rules (3,742 lines) and about
     5,400 lines of tests that pin them don't freeze into 1.0. (c) keeps them alive
     although they can't run under TS 7.

   _Waves._ Each wave is one PR into `main` with a changeset, and sweeps the docs,
   examples, READMEs and playground it affects.
   - **W0, baseline and corpus (M).** A measurement script (below) run over the examples
     and the four forks. For each project it records four diagnostic sets: A raw, A
     after the rules, B raw (no rules registered, every file) and B after the rules, and
     classifies each difference between A-after-rules and B-raw: phantom error removed,
     real error found, error only in generated code, mapping failure, `@opaque` view,
     implicit conversion (Q1), error in code a macro discarded. A switch that skips A's
     `getPreEmitDiagnostics` gives a first measure of the cost without A's full check.
     One fixture corpus collects the cases of today's suppression and agreement suites as
     source plus the diagnostics expected as written (code and position), with
     host-dependent cases marked (`comptime` is unexpanded in the editor unless
     `comptimeInEditor` is on; `cfg` reads per-host configuration until item 14). F21
     joins it as an `it.fails` case: a class-based `Result` registered with
     `registerResultSource`, no neverthrow dependency (re-pointed when PEP-062 Wave 4
     replaces `registerResultSource` with `ApplicativeError` instances).
     _Success:_ the report gives per-project time and memory for each mode and a class for
     every difference; the corpus passes on today's model apart from its `it.fails`
     cases.
     _Risks:_ the forks vendor different typesugar commits (re-vendor one commit first);
     timing noise on a shared machine (five runs, median and range, load recorded); rule
     tests that build rule inputs by hand (`provideTypeRewrite`, custom
     `matchesUnderlying`) have no source form and are rewritten as source cases or dropped
     with their rule.

     _Results (2026-12-20)._ Checking B costs at most 1.42× today's `check` time and 1.27× its
     peak memory on every project measured, inside the W6 budget. B reports none of the errors
     the rules hide. It does report 84 errors on user code A checks clean and 69 only in
     generated code, nearly all from remeda's fused pipes; the macros that cause them are fixed
     before W6.

     The measurement script is `scripts/measure-check-models.mjs`; the full report, with every
     difference listed, is [`reviews/2026-12-pep-060-item3-w0/report.md`](reviews/2026-12-pep-060-item3-w0/report.md).
     It covers the nine repo examples and seven consumer projects from the forks: Turf `stage-3` at
     `147fdfd` (`turf-helpers` and `turf-meta`, `index.ts` only), dinero `stage-2-preview` at
     `f4093b0` (`case-study/demo/operators`), remeda `stage-2` at `b405cc5`
     (`case-study/experiments`, `stage-1`, `stage-2`) and neverthrow `stage-5b-macros-entry` at
     `8b932ad` (`case-study/consumer`). Every project
     used this branch's typesugar build: the forks' vendored packages were replaced by links to
     it, rather than re-vendored. Five interleaved runs per mode on an 18-core, 64 GB Mac at a
     load average of 8–13. Times are wall seconds (median); memory is the peak footprint (MB,
     median). Skip A is `TYPESUGAR_MEASURE_SKIP_SOURCE_CHECK=1`: no semantic check of A, all of
     B checked.

     | Project                         | `check` s: today / `--strict` / skip A | Peak MB: today / `--strict` / skip A | Errors A raw / after rules | B raw | B declared | Q2  |
     | ------------------------------- | -------------------------------------- | ------------------------------------ | -------------------------- | ----- | ---------- | --- |
     | examples/basic                  | 0.83 / 0.83 / 0.83                     | 319 / 319 / 318                      | 2 / 0                      | 0     | 0          | 0   |
     | examples/implicits              | 0.81 / 0.83 / 0.81                     | 316 / 316 / 314                      | 0 / 0                      | 0     | 0          | 0   |
     | examples/standalone/hello-world | 0.77 / 0.84 / 0.78                     | 308 / 316 / 316                      | 1 / 0                      | 0     | 0          | 0   |
     | dry-runs/data-pipeline          | 0.99 / 1.00 / 1.01                     | 332 / 331 / 331                      | 4 / 0                      | 0     | 2          | 0   |
     | dry-runs/effect-service         | 1.17 / 1.22 / 1.16                     | 429 / 445 / 447                      | 0 / 0                      | 0     | 0          | 0   |
     | dry-runs/fp-domain              | 1.30 / 1.32 / 1.27                     | 341 / 341 / 340                      | 2 / 0                      | 1     | 4          | 0   |
     | dry-runs/parser-compiler        | 0.57 / 0.59 / 0.60                     | 265 / 275 / 275                      | 0 / 0                      | 0     | 0          | 0   |
     | dry-runs/rest-api               | 0.74 / 0.85 / 0.82                     | 317 / 336 / 335                      | 0 / 0                      | 0     | 5          | 0   |
     | dry-runs/scientific-computing   | 0.73 / 0.75 / 0.83                     | 265 / 275 / 275                      | 0 / 0                      | 0     | 0          | 0   |
     | turf/turf-helpers               | 0.88 / 0.92 / 0.92                     | 289 / 302 / 300                      | 0 / 0                      | 0     | 0          | 0   |
     | turf/turf-meta                  | 0.83 / 1.00 / 0.95                     | 261 / 272 / 273                      | 1 / 1                      | 6     | 6          | 3   |
     | dinero/demo-operators           | 1.08 / 1.09 / 1.02                     | 331 / 331 / 326                      | 18 / 0                     | 0     | 0          | 0   |
     | remeda/experiments              | 1.78 / 2.44 / 2.43                     | 338 / 429 / 393                      | 36 / 0                     | 2     | 2          | 0   |
     | remeda/stage-1                  | 1.89 / 2.69 / 2.48                     | 339 / 428 / 395                      | 0 / 0                      | 71    | 71         | 38  |
     | remeda/stage-2                  | 1.88 / 2.58 / 2.36                     | 365 / 460 / 412                      | 1 / 1                      | 71    | 71         | 25  |
     | neverthrow/consumer             | 1.09 / 1.09 / 1.11                     | 405 / 404 / 399                      | 90 / 0                     | 3     | 3          | 3   |
     - **Cost.** Worst cases, all remeda: `--strict` 1.42× time and 1.27× memory, skip A 1.36×
       and 1.17×; `build --strict` 1.37× and 1.27×. Skipping A's check buys little: remeda's
       0.8–0.9 s of `getPreEmitDiagnostics` mostly reappears inside the expansion, whose checker
       queries now do that work, so skip A is 0–0.2 s faster than `--strict`. Every project
       finishes in under 2.7 s, about 0.5 s of it start-up, so none says what a large project
       costs.
     - **Rules.** A raw has 155 errors across the projects, 153 of them hidden by the rules; B
       raw reports none of the 153. The rule table above holds on this corpus.
     - **Q1.** TypeRewriteAssignment hid nothing in any project: none uses an implicit
       conversion, so this corpus can't size Q1 (b)'s break for user code. The declared view
       adds 11 errors in three examples, all erasure points W2 must assert: `Some(x)` erased to
       `x` and `None` to `null`. The underlying view has its own false error: in
       `dry-runs/fp-domain`, `const noDiscount: Option<Money> = None` narrows to `null`, so
       `map`'s callback reports `'d' is possibly 'null'`.
     - **Q2.** B has 69 errors only in generated code: remeda's fused pipes 63 (unused labels,
       `never` iterated, wrong arity, untyped accumulators), neverthrow's `match: switch`
       functions 3 (TS2366, no ending return), and Turf 3 (see Directives). Under Q2 (a) each
       is reported at its macro call.
     - **Errors on correct user code.** 84 B errors land on code A checks clean: remeda 81
       (TS7006 and TS2349: a fused pipe's callbacks lose their contextual type) and Turf 3 (see
       Directives). The
       PEP's classes didn't name this case. A macro whose output types its user's code
       differently produces it, and W1 reports it as an error.
     - **Directives.** All 7 Turf differences come from `@ts-expect-error` comments the
       expansion moves: B applies them to the wrong lines. This is policy 4's case.
     - **Discarded code.** remeda `stage-2`'s `toReversed` (TS2550: not in `lib: ES2022`) is
       reported by A, and B never sees it, because the fused pipe doesn't call it. That is
       policy 8's case.
     - **F21** is in the corpus as an `it.fails` case
       (`packages/transformer/tests/check-corpus.test.ts`).
     - **The corpus.** `packages/transformer/tests/fixtures/check-corpus/` holds 10 source cases
       (and a helper module) with expected errors as written, from the agreement, opaque-assignment, operator and
       companion-access suites. Nine of the thirteen rules have a case. It passes on today's
       model. Its README lists the four missing (ExtensionImport, JSDocDeriveImport,
       MacroDecorator, DerivedDeclarationReference) and the suites still to move.

     _Macro fixes after W0._ The macros behind the errors above were fixed, each with a test
     that type-checks the expansion under `strict`. B's raw errors before and after:

     | Project             | Before | After | Fix                                                                                                |
     | ------------------- | ------ | ----- | -------------------------------------------------------------------------------------------------- |
     | remeda/experiments  | 2      | 0     | compiled `pipe`: each callback's const declared with the type its step gives it                    |
     | remeda/stage-1      | 71     | 0     | as above, and `fused()`: typed `reduce` accumulator, labels only where used, no extra arguments    |
     | remeda/stage-2      | 71     | 1     | as above; steps run whole are called data-first; the item-by-item branch reads an un-narrowed name |
     | neverthrow/consumer | 3      | 1     | `match: switch`: a covering last case is written `default:`                                        |
     | turf/turf-meta      | 6      | 6     | none: policy 4, for W1                                                                             |

     remeda `stage-2`'s remaining error is the `toReversed` one, which A reports too: B now
     sees it, so it was never policy 8's case. The plain step `(xs) => xs.toReversed()` had
     lost its contextual type, so `xs` was `any` in B. The compiled code still matches remeda's
     `pipe` (the fork's 18 behaviour checks, its runtime and property suites).

     The fixes also keep A's errors in B: a callback stays checked against its step, and a
     compiled `pipe` call is left as written when its step can't type a callback (failed
     overloads), when a step has type arguments, or when a callback's type names a type
     declared inside another callback.

     Known macro bugs left (W1 reports them):
     - **`match: switch` with nested extractors before a binding last case** (neverthrow
       `nestedSwitch`, TS2366). `case Ok(Ok(v))` compiles to an `&&` chain of `in`
       tests whose failure doesn't narrow `r`, so the last case can't become `default:` (its
       `r.error` read wouldn't type-check). The fix is a decision tree for the switch form,
       as the fluent form has.
     - **Turf's 7** are the printer reflowing statements (`else previousValue = …` printed on
       a new line), so a directive no longer precedes its line. No printer change can keep
       every directive in place; policy 4 (directives applied to the source after mapping,
       left out of B) is W1's.

     _Changes for the later waves._ W1's success test adds: every B error on correct user code
     or only in generated code across the corpus and the forks is fixed in its macro or listed
     as a known macro bug. These 153 errors, nearly all remeda fusion, are the main risk for the
     W6 flip, ahead of cost. W1 drops the expectation that removing A's check offsets B's cost.
     W2's erasure-point list is confirmed by the 11 declared-view errors; Q1 (b)'s break for
     user code is still unsized.

     _Not measured:_ `build` with A skipped (A's JS emit makes TypeScript check all of A
     anyway, so the switch would move the cost, not remove it; `build` gets the measure in W3,
     when it emits from B); `watch` cycles; editor latency; the forks' own test suites; Turf
     beyond the two packages' `index.ts`; a project large enough to tell start-up from checking.

   - **W1, one expanded-program checker, opt-in (L).** `checkExpandedProgram` and the
     policy in `@typesugar/transformer-core` (`@internal`): takes program A, its host and
     the expansion with its map layers and origin tags; returns B and the mapped
     diagnostics. A gets no semantic check outside policy 8. Wired into `check`, `build`
     and `watch` behind `--check=expanded`, with `build --emit-expanded <dir>`. The
     blind-spot logic, `strictTypecheck`, `typecheckOutput` and `typecheckOutputCode`
     become calls to it, their flags kept as aliases. B keeps today's underlying view
     until W2.
     _Success:_ F21 passes with no suppression rule registered; every must-report corpus
     case is reported with the same code at the same source position; every case today's
     rules hide yields no diagnostic; every B diagnostic is reported or counted as a
     cascade drop (listed under `--verbose`); `check` and `build` report the same set; an
     error in an HKT-rewritten file lands where it was written; an error in a specialised
     copy of a function is placed at the call, not on the original declaration.
     _Risks:_ until W2 the opt-in check misses opacity errors (Q1 (a)'s gap), so W1's
     corpus marks them `it.fails`; the cascade rule hiding a real error (limited to generated positions);
     programs A and B alive at once (peak memory measured against W0).

     _Results (2026-12-20)._ Implemented on `pep-060-item3-w1`, stacked on W0. `check`, `build`
     and `watch --check=expanded` register no suppression rule, report B's errors where they
     were written, and cost what W0 measured for `--strict`: at most 1.42× today's time and
     1.27× its peak memory, both on remeda. Known macro bugs in remeda's fused pipes and neverthrow's `match: switch` still
     report errors on correct code.

     | Success item                                         | Result                 | Evidence                                                                                                     |
     | ---------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------ |
     | F21 passes with no rule registered                   | Pass                   | `check-corpus.test.ts`, F21 describe (no longer `it.fails`)                                                  |
     | Every must-report case, same code and position       | Pass, 2 known failures | 15 of 17 corpus cases; `opaque-violations.ts` (W2) and `match-switch.ts` (macro bug below) run as `it.fails` |
     | Every case today's rules hide yields no diagnostic   | Pass                   | the corpus covers all 13 rules; the rules test asserts each hides something in today's model                 |
     | Every B diagnostic reported or dropped with a reason | Pass                   | `result.unaccounted` is empty on the corpus; `--verbose` lists the drops                                     |
     | `check` and `build` report the same set              | Pass                   | the corpus, and under `noEmitOnError` and a `noEmit` tsconfig; `watch` agrees on one cycle                   |
     | An error in an HKT-rewritten file lands as written   | Pass                   | `hkt.ts` (today's model misplaces it, so it is `it.fails` there)                                             |
     | An error in a specialised copy is placed at the call | Pass                   | F21 describe, "an error in the specialised copy is reported at the call"                                     |

     Cost, `--check=expanded` against today's model, five interleaved runs per mode on the
     same 18-core, 64 GB Mac. The load average was 12–44 during the runs (other sessions),
     against 8–13 for W0, so wall times run up to about twice W0's in both models; ratios
     compare runs made at the same time. Full report:
     [`reviews/2026-12-pep-060-item3-w1/report.md`](reviews/2026-12-pep-060-item3-w1/report.md).

     | Project             | `check` time / peak MB ratio | `build` time / peak MB ratio | Reported | Only in generated code |
     | ------------------- | ---------------------------- | ---------------------------- | -------- | ---------------------- |
     | 9 repo examples     | 0.99–1.27 / 1.00–1.05        | 0.90–1.11 / 1.00–1.04        | 1        | 0                      |
     | turf (2 packages)   | 1.20–1.22 / 1.05             | 1.02–1.12 / 1.02–1.03        | 1        | 0                      |
     | dinero              | 0.96 / 0.98                  | 1.00 / 0.99                  | 0        | 0                      |
     | remeda (3 projects) | 1.27–1.40 / 1.11–1.14        | 1.26–1.42 / 1.24–1.27        | 20       | 19                     |
     | neverthrow          | 1.03 / 1.00                  | 0.97 / 0.99                  | 3        | 0                      |
     - **Peak memory with both programs alive** rises most on remeda: `build` on `stage-2`
       peaks at 463 MB against today's 372 MB (1.27× at most across remeda), the same ratios
       as W0's `--strict`. The highest peak is effect-service's `build`, 715 MB (1.02×). The
       times were measured before the last two fixes, which change only where diagnostics are
       placed; the error columns come from the final build.
     - **What it reports.** fp-domain's `'d' is possibly 'null'` is the underlying view's false
       error (W0, Q1), gone in W2. Turf-meta's TS2578 is the real unused directive today's
       model also reports. remeda `stage-2`'s TS2550 (`toReversed`) is real, found by
       policy 8. The other 22 are the macro bugs below.
     - **W0's errors on correct user code depend on the remeda tree.** W0 found 84 (remeda's
       TS7006 and TS2349) and 63 remeda errors only in generated code; this run has none of
       the first and 19 of the second. Rerun in W2: W0 was right for its layout. With the
       case-study projects in remeda's stage-2 tree (which ships the macros entry and its
       approval config), W1 alone gives 71 errors on `stage-1` (31 TS7006, 2 TS2349, 33 on
       user code); in the stage-1 tree W1 measured, none. W1 with the macro fixes (#136)
       gives none on correct user code in either tree; the one error left is `stage-2`'s real
       TS2550.
     - **Rules registered.** None, except 13 on dinero: policy 8 runs A's errors in discarded
       code through the rules, and the generic operator rewrite (macro bug below) makes a
       statement look discarded. B checks that statement clean, so nothing is misreported.

     _Known macro bugs_ (each reported by the expanded check, none fixed here; the macro-fix
     branch had not landed):
     - remeda's fused pipes: 19 errors only in generated code in `stage-1` (TS7028 unused
       labels, TS7034/TS7005 untyped accumulators, TS2554 arity), placed at the pipe call.
     - `match: switch`: TS2366 (no ending return) on the function's return type, 3 in
       neverthrow's consumer; TS6198/TS6133 on bindings only its guards use (`match-switch.ts`).
     - The specialiser keeps `r.value` on a bound `ok(...)` in a return-type-specialised copy
       (TS2551, placed at the call; F21 describe).
     - The operator rewrite in a generic function (`c.multiply(c.add(a, b), k)`) gives its
       operands no source positions.
     - Fluent `match` bindings are synthesized; their errors are placed on the name in the
       pattern, by its text.

     _Known limitations, by the wave that removes them:_
     - W2: B keeps the underlying `@opaque` view (`ServedText` maps offsets where the view moves
       them); opacity errors are `it.fails`. (Done in W2.)
     - W3: the unplugin pipeline (`mapsTo: written`) has no origin tags or policies 3, 5 and 8,
       and no HKT layer; it needs W3's single expansion path.
     - W4: `watch --check=expanded` expands each cycle twice (A's emit and the check), still
       computes A's semantic diagnostics through `createWatchProgram`, and leaves JS emit
       under `noEmitOnError` to TypeScript.
     - A specialised copy shared by several calls is tagged at its first call, so its errors
       are placed there.
     - Policy 8 skips import declarations, and treats a statement whose expansion has no
       mapped token as discarded.

     _Also fixed:_ `build` on a tsconfig with `noEmit` ran no macros (its emit is a no-op), so
     it reported only the source's own errors; it now expands and checks as `check` does, in
     both models.

     _Changes for the later waves._ W2 deletes `ServedText` with the underlying view. W3 takes
     the unplugin's missing policies. W4 adds the double expansion in `watch` to its cost
     budget. W6 needs the macro bugs above fixed, and policy 8's "no mapped token" test
     replaced by origin tags on every macro output, so no rule is registered anywhere.

   - **W2, expanded code typed against the declared types (XL).** Q1 (b) (or (c)): every
     erasure point listed under Q1 asserts its boundary; where the target type can't be
     named at the site (`declaration-annotations.ts`'s `nameableAt` decides), no
     assertion is written and B reports the error, so the gap is visible. B is served
     unmodified text; `opaqueTypesAsUnderlying` leaves the check path; the half of
     `annotateInferredOpaqueTypes` that inference now covers goes, the inlined-call half
     stays. The 74 `strictOutput` uses in 14 test files move to the declared view.
     _Success:_ F21 still passes; the corpus's `@opaque` and `@adt` cases check with
     `TypeRewriteAssignment` unregistered; a library fixture with its own `@opaque` type,
     built by `typesugar build` and by `withTypesugar`, matches golden `.d.ts` files; JS is
     byte-identical apart from the conversions Q1 (b) makes explicit; the
     `build --emit-expanded` output of the corpus, checked by plain `tsc --noEmit` with no
     typesugar in the loop, gives the diagnostics W1 reports before mapping (the TS 7
     readiness check).
     _Risks:_ a missed assertion shows as a false error (visible, so the safe direction).
     A missed erasure does not: a member left in the code is valid against the declared
     types, so the check has to look for it (TS9227, below). `as unknown as` checks
     nothing beyond its `satisfies`; third-party
     `ResultAlgebra`s get the assertion from specialisation, not from their own
     `rewriteOk`/`rewriteErr`, which receive no target type.

     _Results (2026-12-20)._ Implemented on `pep-060-item3-w2`, stacked on W1 and the macro
     fixes (#136). Each erasure point writes `((e satisfies U) as unknown as T)`: T is A's
     type at the replaced node, written with `typeToPortableTypeNode` and kept only when
     nameable at the site (`isTypeNodeNameableAt`, moved to core); U is the tag's underlying
     type with T's type arguments substituted, kept only when every other name in it
     resolves to the same symbol at the declaration and at the site. TypeScript's emit drops
     both. A write through an accessor is asserted only where its receiver can be assigned, so
     `b.value = x` on a `const b` stays TS2588. The points: constructors (identity, constant, custom), constant references
     (`None`, an `@adt` null variant), accessors, `methodInlines` receivers and results, and
     return-type specialisation (F21). `opaqueTypesAsUnderlying`, `ServedText` and the
     offset mapping are deleted; B is served its text unmodified in every host.

     | Success item                                                               | Result                    | Evidence                                                                                                                                                                                                                                                                                                                                                                        |
     | -------------------------------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
     | F21 still passes                                                           | Pass                      | `check-corpus.test.ts`, F21 describe; the expansion now reads `((__half_…(4) satisfies number \| null) as unknown as Option<number>)`                                                                                                                                                                                                                                           |
     | `@opaque`/`@adt` corpus cases check with no rule registered                | Pass                      | `opaque-conversions.ts`, `opaque-violations.ts` (no longer `it.fails`), new `opaque-erasures.ts` with `meters.ts` and `shapes.ts`                                                                                                                                                                                                                                               |
     | Library fixture: golden `.d.ts` from `typesugar build` and `withTypesugar` | Pass                      | `library-opaque-dts.test.ts`; a consumer of each build checks clean with `--check=expanded` and runs                                                                                                                                                                                                                                                                            |
     | JS byte-identical apart from explicit conversions                          | Pass, but for parentheses | `scripts/compare-build-output.mjs`: the 9 repo examples, the docs examples (33 files) and the forks below differ only in `comptime` timestamps and random IDs. An operand `as` would split or that ends in a comment is parenthesized, and the JS keeps those parentheses (`Some((x) => x)` → `((x) => x)`): 7 lines in the corpus's `opaque-erasures.ts`, none in the projects |
     | Plain `tsc --noEmit` on `build --emit-expanded` gives B's raw diagnostics  | Pass                      | `check-corpus.test.ts`, "plain tsc over build --emit-expanded": same file, code and message for every error                                                                                                                                                                                                                                                                     |
     - **Cost.** `check --check=expanded` against W1 with #136, five interleaved runs: the
       docs examples 2.63 s against 2.58 s (675 MB against 677 MB), the corpus 1.33 s against
       1.37 s (357 MB against 353 MB). Within run-to-run noise.
     - **Operands.** `ts.factory` does not parenthesize the operand of `as`, and the bundler
       plugin, B and `.d.ts` emit parse the printed text, so an arrow, `?:`, `??`, a signed
       number or a trailing `//` comment needs its own parentheses there.
       `erasure-operands.test.ts` parses and runs each shape from the text.
     - **Editor.** The tsserver plugin's 7 false errors on `docs/examples/fp/option-either.ts`
       (TODO) and the TS2740 on `getting-started/full-stack.ts` are gone: the expanded text
       type-checks without a served view.
     - **Library `.d.ts` accessors.** The `.d.ts` provider derived no accessors, so a
       consumer's `m.value` on a library `@opaque` type was left as written and read
       `undefined` at run time. It now derives `value` as the source provider does.
     - **The playground's ambient stub** for `@typesugar/fp/data/option` declared the
       companion functions on the representation (`map(self: A | null, …)`), a hand copy of
       fp's types. It is deleted; the real module resolves.

     _Members left behind (TS9227)._ The underlying view reported a member the expansion
     left in the code, because a number has no `value`. The declared types accept it, so W2 at
     first checked clean on code that reads `undefined` or throws. `survivingMemberDiagnostics`
     (`surviving-members.ts`) now looks for them in B: every property access, literal element
     access and destructured name on a value of an `@opaque` or `@adt` type (or a mapped view of
     one), matched by declaration, where the representation doesn't have the member. It is an
     error at the source position.

     _What the review of W2 changed._
     - Erased now, and left as written before: an accessor after an optional link
       (`o?.b.value.k`), an accessor called directly (`b.value(42)`, `b.value?.(42)`), an accessor
       on a union of `@opaque` types or on a type parameter constrained to one. An instance
       method or a function to specialise whose body reads an erased member is called instead of
       copied (`dblBox.twice(Box(21))` gave `NaN`).
     - Reads narrow. TypeScript does not narrow through `(b as unknown as T).x`, so a read of
       `b.value.x.y` after testing `b.value.x` was a false error. Where A's checker has a narrower
       type for the reference than its declared one, the assertion states that type.
     - No assertion is written inside an optional chain that continues past it; the chain's head
       is asserted instead. esbuild keeps the parentheses, and `(o?.b).k` throws.
     - A constructor's argument is checked against the tag's type also where the site doesn't import
       it (`import("./conf.js").Settings`), or, when it isn't exported, against the constructor's
       parameter.
     - TypeScript's CommonJS and private-field transforms miss a write target inside an assertion
       (`(q as unknown as number)++` with `export { q }`). Every host that emits JavaScript with
       TypeScript (`build`, `watch`, ts-patch, the loader, `typesugar run` and the bundler plugins)
       first takes the assertions off the targets, by syntax alone (`write-targets.ts`). Plain `tsc`
       over `build --emit-expanded` output has no such step: emit ES modules at ES2022 or later
       from it.
     - Writes follow the checker's own rule for what can be assigned (index signatures, a readonly
       field in its constructor, an exported `let` of a namespace, casts, unions of keys).
     - A type with no name at the site (its module doesn't export it, or it is a class local to
       another function) is written through the value that has it:
       `ReturnType<typeof make>["value"]` (`expression-type-node.ts`).
     - A constructor call takes its type from the expanded argument where A has none or a wrong
       one (`expanded-type-node.ts`): a name that `match` or `let:` binds is `any` to A, or has the
       type of another variable of that name in scope, and a rewritten `a * b` is `number`. So
       `match(job).case({ seconds }).then(Box(seconds))` is a `Box<number>`, and `Box(half * half)`
       a `Box<Rational>`. The transformer keeps the names that generated code binds as it visits it
       (`generated-scope.ts`). A user's own variable in a block that a macro makes (`@contract`,
       `@tailrec`, a `match: switch` arm) is told from those by its declaration.
     - A literal inside a macro keeps its type, or an array literal is a tuple
       (`Box({ type: "failed" })`, `Box([id, "x"])`), where that part of the value is wanted as one,
       and widens elsewhere, as TypeScript's inference does (`literal-context.ts`). Two things say
       what is wanted: the argument type A inferred for the call, and, where a macro stands between
       the call and its context, the contextual type of the whole macro expression.
     - Where a `match: switch (a)` pattern narrows `a` in A, its type is written `typeof a`, never as A
       has it: to A, `case { kind: "user" }:` compares `a` with an object, which leaves `never`.
     - A type that only B's checker can tell is written `any`, never guessed: a guess is a false
       error on valid code, in `build` as well as in `check` (see the limitation below).
     - A `typeof s` in such a type keeps what a test narrowed `s` to, in the `.d.ts` too.
       TypeScript copies an object type's member, or an assertion that is all a function returns,
       into the declaration file as written, where `typeof s` means `s` as declared. So a member
       whose type reads a name of the user's is written `Record<"s", typeof s>`, and an assertion
       that holds such a type is `((x as unknown as T) satisfies unknown)`: TypeScript writes both
       out in full.
     - An accessor on a macro-bound name that shadows an `@opaque` variable is erased with no
       assertion (`price?.value` is left, and reported as TS9227), so the check compares what the code really reads: in
       `match(line).case({ price }).then(price.value)`, with a `price: Box<number>` outside and a
       plain record in the pattern, the wrong value is a TS2322 (see the bug below).
     - A pattern that takes a narrowed property (`const { user } = b.value` after testing
       `b.value.user`) gets the narrowed type.
     - A constructor read at once keeps its argument's check: `Box<string>(1).value` is an error.
     - `Box(~1).value ** 2` and `Box(await p).value ** 2` keep the parentheses JavaScript needs. A
       comment with a line break inside `return (…)`, or before the argument in `return Some(…)`,
       doesn't turn it into `return;`.
       The value inside a user's own assertion gets them too: `match(n)… as Level` is
       `(n === 1 ? "low" : "high") as Level` in a constructor's argument.
       `Box(...a)` is left as the call it is. An exported `Box(class {})` keeps its `Box` type in
       the `.d.ts`.

     _Q1 (b)'s break for user code._ `check --check=expanded` with W1 + #136 against W2 gives
     no new error on the 9 repo examples, the 33 docs examples (which use fp's `Option`
     throughout), remeda's stage 2, neverthrow's consumer or dinero's operators demo, and one
     fewer: fp-domain's `'d' is possibly 'null'`, the underlying view's false error. The
     JavaScript of all of them is byte-identical apart from timestamps and random IDs (302
     files). None of them converts implicitly; the conversions W2 breaks are the ones
     `opaque-conversions.ts` marks (`@expanded`).

     That is narrow evidence. Apart from fp's `Option`, none of these projects declares an
     `@opaque` type with accessors, so they exercise no narrowing through `.value`, no write
     through an accessor and no optional chain over one. `erased-access.test.ts` covers those
     shapes: it runs each against a `Box` that really is an object, and compares the checker's
     errors on the source with those on the expansion. So does the corpus
     (`opaque-narrowing.ts`, `opaque-missed.ts`). remeda's stage 1 and experiments were not
     compared after the review fixes: they need `typesugar approve-macros` for remeda first.
     Turf has no typesugar usage on its main branch and was not run.

     _Bug to fix before 1.0 (L): nothing is erased inside the defining module._ `Own(1).value`
     in the file that declares `Own` is `undefined`, and `Own(1).plus(2)` throws. The expanded
     check reports both (TS9227); today's check does not. Erasing them needs the declared view
     of the module in A too, next to conversions that the same file writes by hand (W6's
     PHILOSOPHY rewrite).

     _Bug to fix before 1.0 (M): a method call after `?.` is not erased._ `o?.total.plus(m)`
     throws, and the expanded check reports it (TS9227). With `strictNullChecks` off it becomes
     `plus(o?.total, m)`, which runs `plus` on `undefined` when `o` is, with nothing reported.
     The rewrite has to test the receiver once and skip the rest of the chain with it. Not new
     in W2.

     _Bug to fix before 1.0 (M): a macro-bound name is resolved as the outer one._ A reads
     `price.value` inside `match(line).case({ price })` as the outer `price`'s accessor and erases
     it, and reads a macro-bound `Box` as `any` and doesn't. Both are reported; so is the first where
     the pattern's `price` is a `Box` as well and the erasure is right. `generated-scope.ts` knows
     which names are bound; the rewrites need the types too, which only B has.

     _To do before 1.0 (L): take an erased constructor's argument type from B._
     `expanded-type-node.ts` writes the type from the expression's parts, because A doesn't know the
     names a macro binds. B's checker does: it has the narrowed, contextual and generic types that
     the transformer can't work out. The check can build B once with those types open, read each from
     it and write them in before the final check. That closes the `any` gap below and removes most of
     `expanded-type-node.ts` and `literal-context.ts`. Hosts that only emit JavaScript don't need it.

     _Known limitations._
     - TS9227 comes from typesugar, so plain `tsc` over `build --emit-expanded` output does not
       give it. It looks at members the code names: a `Box` passed where a structural
       `{ value: number }` is expected, spread, taken with a rest (`const { ...r } = b`), or read
       through a computed key is not reported.
       A mapped view (`Partial<Box<number>>`) is reported even where the value is a real object,
       since the type doesn't say which it is.
     - An assertion function or one that never returns, called through an accessor
       (`log.value.fail("…")`), doesn't narrow in the expanded code: TypeScript follows such a call
       only when its callee is a plain name. The check then reports TS2776, TS18048 or TS2366.
     - A tag has no effect in a module that doesn't import `typesugar`, as with every macro. Its
       members then read `undefined` with nothing reported; the underlying view gave TS2551.
     - Other false errors that remain, all visible: a type with no name at the site that no plain
       reference or call there leads to (the result of a generic or overloaded call, also where an
       operator that a typeclass rewrote gives it its type; a spread; a shadowed `ReturnType`; an
       object literal's `this`), an ES-private `#p`, a private member reached through a chain, and
       a callback parameter inferred from a generic call (TS2339, TS2741), and a generic
       function's result that depends on a class field whose initializer has a rewritten operator
       (`get(tax, "rate")`), which the source check misreads too. Also a variable declared
       outside a `match: switch` whose arm assigns or pushes a pattern name to it that shadows an
       outer one, read after the switch; and a `match: switch` on a property, `match: switch (o.s)`,
       whose arm puts `o.s` in a `Box` (the expansion copies the scrutinee to a variable, so the
       test narrows that and not `o.s`); and `this.sel` read in a comprehension's `yield:` after a
       test outside the comprehension (it is a callback once expanded). So is a destructuring
       assignment after a test, `({ user } = b.value)`. A component read from a `Box` in a tag,
       `<o.Comp.value />`, is TS2604: a tag name can't carry an assertion.
     - The source check, which `check` and `build` still use by default, narrows by a
       `match: switch` pattern as by an object, so code that reads the matched value itself is
       rejected, on main as well:
       `match: switch (a) { case { kind: "user" }: return a.name; … }` is TS2339 on `never`.
       Binding the property (`case { kind: "user", name }:`) is accepted. The expanded check
       accepts both, except where the value is read through an accessor
       (`match: switch (b.value) { case { kind: "user" }: return b.value.name; … }`). It goes with
       the source check (W6).
     - `.value` on a name that a macro binds, or on a `match(…)` result, is not erased, because A
       has no type for it. The expanded check reports it (TS9227).
     - A constructor's argument is checked as far as its type can be written from its parts, when it
       reads a name a macro binds, a name or a `this` property that a test around it compares with such a one
       (`sel === u.id ? Some(sel) : None`), or a rewritten operator's result. Written are: such a
       name and its properties (`Some(xs.length)`), `name!`, literals, object and array literals
       without a spread or a computed key, `c ? a : b`, `a ?? b`, `a || b`, comparisons and
       arithmetic, at most three operators deep, calls of plain functions that aren't generic or
       overloaded, and casts. Any other part is `any` and goes unchecked: a method call
       (`Some(xs.map(f))`, `Some(u.date.getTime())`), a `match(…)` with statements in its arms,
       `Some(xs[0])`, `Some(u.opt?.n)`,
       `Some({ ...u })`, `Some(u && u.name)`. So are, also where A knows every name in it:
       - a name that a test in the same argument may narrow (`Some(s !== null ? s : "none")`,
         `Some(u.nick ?? u.name)`);
       - a property that the code around tests through a `?.`
         (`u.address?.kind === "home" ? Some(u.address.city) : None`), or that a test held in a
         `const` there reads (`const has = u.nick !== null; if (has) …`): TypeScript doesn't narrow `typeof u.address.city` by those;
       - in a generic function or class, `a ?? b`, `a || b`, and arithmetic on a name whose type
         only B has;
       - a literal whose context past the macro can't be followed, behind an ordinary call or a
         spread, where the code around the macro wants a literal somewhere;
       - a call whose type argument only that context gives (`yield: Box(new Set())`);
       - two object literals with different properties (`c ? { id } : { id, note }`);
       - every type argument of a constructor whose parameter isn't its type parameter,
         `Dict<K, V>(m: Map<K, V>)`, when its argument reads such a name:
         `Dict(new Map([[1, a]]))` is a `Dict<any, any>`.

       An assignment counts only where it can narrow, as TypeScript's assignment narrowing: where
       the name is declared a union, `unknown`, `any` or a type parameter. A `balance: Rational`
       that `balance = balance + m` assigns keeps its declared type.

       W1's check reported a wrong type in these, in the default check too, because its
       underlying view compared the bare expression.

     - An excess property in a constructor's argument (`return Box({ id, noet: 1 })`) is not reported,
       as plain TypeScript doesn't for a generic `Box`. W1 reported it.
     - A constructor whose parameter isn't its type parameter and that isn't erased
       (`L<A>(a: readonly A[])`), returned from each arm of a `match: switch (a)` as `L([a])`, gives
       the function a union, `L<User> | L<Bot>`, in the `.d.ts`; W1 wrote `L<Actor>`. A method
       called on it, `f(a).first()`, is then typed by the first member only: only the expanded
       check reports it (TS2345). A return type on the function avoids it.
     - An inferred type is written in full at every read, so a long one makes the expanded text
       long. Arithmetic on a macro-bound name is written as a conditional type over its operands,
       also in the `.d.ts`.
     - A rewritten operator has no entry in the source map, so an error on a line that holds
       nothing else (`return a * b;`) is placed on the line before. An error on the name of a
       declaration that a one-line comprehension starts (`const x: T = let: { … } yield: …`) is
       placed on the line after. Neither is new in W2.
     - TypeScript's own CommonJS emit leaves out `exports.q = …` for `for (q of xs)`, so
       `for (q.value of xs)` doesn't update an exported `q`.
     - A function that reads an erased member is not specialised and keeps dictionary passing
       (TS9602 says so).
     - The erased literal is what TypeScript sees in a condition: `Box(void 0).value ? a : b`
       reports "always falsy" (TS2873), and a possibly-undefined accessor read reports TS2532
       where the source says TS18048.
     - With `strictNullChecks` off, `b?.value` on a null `b` gives `null`, not `undefined`, as
       before W2.
     - An `@adt` entry's underlying text is joined from its variant names when the index
       builds the entry, and parsed back into a type node per entry (CLAUDE.md's exception
       list). Carrying a type node on `TypeRewriteEntry` is the cleaner contract.
     - `typesugar-dts-transform` still rewrites a library's `.d.ts` to the underlying view
       (`export type Option<A> = A | null`). It is an opt-in tool for plain TypeScript
       consumers and no check path uses it.

     _Changes for the later waves._ W3: decide whether `typesugar-dts-transform` stays (B's
     `.d.ts` declares the interface). W6: the TypeRewriteAssignment rule only guards today's
     model now; it goes with the others.

   - **W3, JS, maps and `.d.ts` emitted from B (L).** Needs D6's 1.0 slice first:
     `build`, `watch` and the unplugin on one expansion path, so the unplugin's text can
     equal B's (today the CLI expands through `captureExpandedSource` and the unplugin
     through `TransformationPipeline`). `build` emits from B: the declaration program and
     A's emit go, with `keepMacroReferencedImports` and `withoutMacroReferencedImports`.
     JS source maps and `declarationMap` are B's maps composed with the W1 map,
     `sourcesContent` the text as written. `noEmitOnError` reads the mapped diagnostics.
     Macro imports are removed by declaration (today `cleanupMacroImports` matches by
     name).
     _Success:_ across the corpus and the forks, B's JS differs from today's only in the
     differences the PR lists; the source-map and positioning suites pass; each fork's
     own tests pass against the new build; a `@derive` companion's members appear in the
     `.d.ts`; the unplugin's text for a file equals B's.
     _Risks:_ comments on synthesized nodes, `/*#__PURE__*/` annotations (core and
     specialisation emit them, and bundlers tree-shake on them), `"use client"`
     directives and shebangs must survive the print; import elision changes where A kept
     an import its checker saw used only inside a macro argument and B, without that use,
     elides it (a runtime side effect lost; `verbatimModuleSyntax` keeps it);
     `emitDecoratorMetadata` now reads B's types. `incremental` and `composite` builds
     stay unsupported in 1.0, as today, and the docs say so.
   - **W4, watch, incremental and bundlers (M).** `watch` stops reporting through
     `ts.createWatchProgram`'s A-side diagnostics; B is a builder program built from the
     previous cycle's B, and files whose expanded text didn't change keep their
     SourceFile. `build` honours TypeScript's `noCheck` (emit from B without checking
     it). The unplugin's `strict` becomes `typecheck`, running the W1 checker at build
     end. Needs item 19's one-Program-per-build fix first.
     _Success:_ the one-file edit cycle and peak memory meet the W0 budget on every
     project; a test asserts unchanged files keep their SourceFile identity.
     _Risks:_ a dependent whose expansion reads a changed type must re-expand (the
     plugin's dependency versions already track this; the CLI needs the same).
   - **W5, editor and playgrounds on the same policy (M).** The tsserver plugin keeps
     tsserver's program as B, maps through the shared policy and registers no rules; the
     playground worker and `api/*` drop their filters and use the CLI's options. A parity
     test runs every corpus case through the CLI, the plugin (integration suite) and the
     playground and expects the same diagnostics, except cases marked host-dependent.
     _Success:_ the parity test passes; no host calls `filterDiagnostics` (a CI grep).
     _Risks:_ the plugin expands file by file, the CLI the whole program; a difference
     there is order-dependent expansion, an item 6 bug, recorded and fixed there.
   - **W6, flip the default and delete the source check (M).** `check`, `build` and
     `watch` check B by default; `--strict`, `--strict=incremental`, `strictOutput` and
     the unplugin's `strict` warn as deprecated aliases until 1.0; `--legacy-check` per
     Q3. The 13 rules, `registerAllDiagnosticSuppressionRules`, the blind-spot code,
     `--show-suppressed-diagnostics`, audit mode and core's `DiagnosticSuppressionRule`
     API are deleted (if Q3 is (b), they go in a follow-up S PR before the release
     candidate). PHILOSOPHY.md's suppression, implicit-conversion and transparent-scope
     sections are rewritten and Safety Guarantee 1 becomes true; the macro-author guide
     says expansions must type-check. The changeset carries a **Breaking:** note (errors
     the rules hid now show; Q1's conversions; `.d.ts` gains members; flags renamed).
     _Success:_ no suppression rule remains (`git grep -I DiagnosticSuppressionRule`
     finds nothing in `packages/`); the exit-code and check/build agreement suites pass in
     their rewritten form; each fork builds clean, or each new error is one W0 classified
     as real.

   Order: W0, W1, W2, then W3 and W5 in either order, then W4, then W6. W3 and W5 wait
   for W2: emitting `.d.ts` from an underlying-view B would declare
   `type Option<A> = A | null`, and the editor without `TypeRewriteAssignment` before W2 would flag every
   `Some(x)`. Item size: XL (W0 M, W1 L, W2 XL, W3 L, W4–W6 M).

   _Suppression rules: when each goes._ Every rule in `@typesugar/macros` hides an error
   the expansion removes, so B never reports it. Any rule added before W6 joins this
   list.

   | Rule                                                                   | What it hides in A                                                    | Why B doesn't report it                                             | Deleted                                |
   | ---------------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------- | -------------------------------------- |
   | `ExtensionMethodCall`, `ExtensionImport`                               | The missing method (TS2339, TS2551); the import only the rewrite uses | The call is rewritten to a function call that uses the import       | W6                                     |
   | `DerivedCompanionAccess`, `DerivedDeclarationReference`                | References to generated companions                                    | The companion exists in B                                           | W6                                     |
   | `MacroDecorator`, `JSDocDeriveImport`                                  | Decorators TypeScript rejects; imports used only by a JSDoc tag       | The expansion removes the decorator; policy 5 covers the import     | W6                                     |
   | `MacroCallChain`, `MatchSwitch`, `ComprehensionBlock`, `ContractBlock` | "Cannot find name" for names the construct binds                      | The expansion declares them                                         | W6                                     |
   | `OperatorOverload`, `RewrittenOperatorResult`                          | Operators on non-numeric types and their results                      | The operator is rewritten to the instance call                      | W6                                     |
   | `TypeRewriteAssignment`                                                | Assignments between an `@opaque` type and its underlying type         | Q1 (b): the expansion asserts erasures and users convert explicitly | W6, after W2 (stays on B under Q1 (c)) |
   | `MacroGenerated` (core)                                                | Errors in generated code                                              | Becomes policy 2 under Q2 (a)                                       | W6, as a rule                          |

   _Test suites._ The rule unit tests (`diagnostic-suppression-rules.test.ts`,
   `diagnostic-suppression-registration.test.ts`, core's `diagnostic-suppression.test.ts`,
   `tests/diagnostic-parity.test.ts`) are deleted with their rules in W6; W0 has already
   moved each case's source into the corpus, where it is checked against B. The behaviour
   suites (`tests/diagnostic-suppression-*.test.ts`, `opaque-assignment-suppression`,
   `opaque-annotation-erasure`, `check-build-agreement.test.ts`, `cli-exit-codes.test.ts`,
   `strict-check.test.ts`, `strict-output`, `match-fp-strict-output`,
   `operator-check-diagnostics.test.ts`, `cli-companion-access.test.ts`,
   `language-service-generated-diagnostics`, `playground-examples`) become corpus cases or
   move to the W1 checker, run against both models until W6 and against B after it. The
   must-report suite keeps its expectations: it is the floor B must meet. The position
   suites (`tests/diagnostic-positioning.test.ts`, `tests/red-team-source-map.test.ts`)
   run through the composed map from W1 and W3.

   _Measuring the cost._ The PEP's 1.5–2× is an estimate. Under this plan nothing asks A
   for its semantic diagnostics, but the checker work macros trigger stays, so how much
   that saves is unknown until measured. A script in the repo
   (`scripts/measure-check-models.mjs`, its report under `peps/reviews/`) runs on
   `examples/basic`, `examples/implicits`, `examples/standalone/hello-world`, the six
   `examples/dry-runs/*` projects, and the consumer projects of the four case-study forks
   (typesugar/turf-typesugar, dinero-typesugar, remeda-typesugar, neverthrow-typesugar)
   at their latest stage branches, re-vendored to one typesugar commit.
   - `check` and `build` in each mode (today's; `--strict`; W0's switch that skips A's
     full check; from W1 `--check=expanded`): five cold runs, median and range of wall
     time; peak memory (`/usr/bin/time -l` on macOS, `-v` on Linux); the phase split from
     `TYPESUGAR_PROFILE=1`; the four diagnostic sets.
   - `watch`: ten rewrites each of a leaf file and of a widely imported file, timed from
     the write to the end-of-cycle report.
   - Editor: the integration suite's time for semantic diagnostics after one edit. This
     is per open file, so it is a reference for edit latency, not comparable with a
     whole-project `check`.

   Budget for W6: median `check` time and watch cycle at most 2× today's on every
   project, peak memory at most 1.5×. Above it, W4 optimises until the budget is met or
   Dean accepts the numbers. The report is refreshed at W4 and W6.

   _Item 2 does not need to land first._ D6 moves the Engine and Session to 1.1, so item 3
   can't wait for them. W0–W2 need nothing from item 2. W3 needs D6's 1.0 slice, one
   expansion path for `build`, `watch` and the unplugin. The checker is `@internal`, so the
   Engine can own it later with no public change. The map is a list of layers, so moving
   preprocessing into `VirtualCompilerHost` changes who supplies the layers, not the map.
   At 1.0 the checker is item 5's "only producer" of user-visible type diagnostics.
   Item 19's unplugin cold-build fix comes before W4. PEP-066 Wave 1 removes the
   comprehension text layer; W1 doesn't wait for it.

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
    Waves 1 and 2 are merged (PRs #126, #127). Wave 3 is implemented in two stacked PRs
    (2026-12-20): #135 removed the `@impl` name fallback, declared `Show` in std and made
    fp re-export std's `Show`, `Semigroup` and `Monoid`; the second derives by identity
    and removes the name tables wave 3 lists. What wave 3 leaves (std's companion values,
    macros' marker values and primitive dictionaries) moves to wave 4, with its aliases.
    Details under each wave.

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

      _Done (2026-12-20):_ the `@impl` part, `Show` in std, and fp's re-exports from
      wave 4.
      - An `@impl`/`@instance` tag's typeclass is the declaration its name resolves to at
        the instance; a name that is no type there is skipped with a warning, in the
        instance scanner, the `@impl` macro, do-notation's instance-module index, `match`'s
        `Destructure` reader and `derived()`'s tag check. So is a `: TC<T>` annotation or
        `derived<TC<T>>()` whose `TC` resolves to nothing. A library `.d.ts` whose tag
        type is used only in the tag (declaration emit drops that import) names it by
        module: `@impl import("@typesugar/std").Destructure<…>`, which fp's extractor
        and FlatMap instances and `@derive(Destructure)`'s output now use, as does every
        `@derive` companion's tag when the derive's file imports the typeclass
        (`@impl import("@typesugar/std").Eq<Point>`). In a host that
        can't resolve modules (the playground), an import from an unresolved package
        names `(package, name)`, as the marker fallbacks do, never a bare name.
      - Module specifiers are resolved through the host the program was created with
        (`resolveModuleInProgram` in `@typesugar/core`, using `registerProgramHost`'s
        host and its `resolveModuleNames`), not `ts.sys`: the instance resolver's
        import map and typeclass-home lookup, specialization's module lookup, and
        `import("…")` tag names.
      - `@typesugar/macros`' 28 primitive dictionaries (`primitives.ts`) and fusion's
        three `LazyPipeline` dictionaries lost their `@impl` tags: they named typeclasses
        their packages neither declare nor import, so they only ever matched by name.
        std's instances serve those types.
      - std declares `Show` (`show(a)`, a method) with primitive instances, `makeShow`,
        `showArray` and a `@typesugar/std/syntax/show` marker; fp re-exports std's
        `Show`, `Semigroup` and `Monoid` and their primitive instances (`semigroupSum` and
        `monoidSum` are std's `semigroupNumber`/`monoidNumber`), keeping its combinators.

      _Done (2026-12-20, second PR):_ derivation by identity.
      - Strategies are registered and looked up by `(module, name)`
        (`registerGenericDerivation({ module, name }, …)`, `stdTypeclass`,
        `typeclassKeyOf`); `fieldTypeclass` and the new `dependsOn` are keys. The
        name-keyed tables beside them are strategy fields: the derive order
        (`BUILTIN_DERIVE_DEPS` → `dependsOn`), the TS9101 function-field check
        (`rejectsFunctionFields`) and the field probes (`probeField`, `probesSumFields`).
        The cross-build store key is `derivations@2`.
      - `@derive(X)` resolves `X` at the annotated declaration (`derivedTypeclassesOf`);
        the companion member is the name as written, so a renamed import gives
        `Point.Equal`. A decorator derive whose name means nothing in scope is an error
        that says to import it (a JSDoc one stays inert, audit F23). The instance
        scanner, method sugar, the operator TS9001 check, derivation's "does this field's
        type derive TC" and the suppression rules all compare the resolved typeclass. In
        a `.d.ts`, where the derive's import is gone, the companion member's own
        `@impl import("…").X<T>` tag says which typeclass it is.
      - Removed: `MACROS_PRIMITIVE_COMPANIONS`, `PRIMITIVE_TYPES`, `companionPath`,
        `companionAccess`, `companionPathFallback`, `withDerivationContext`,
        `getFieldInstanceRef` and the transitive-derivation planner (with
        `resolveInstanceInScopeByName`/`hasInstanceInScopeByName`, its only users). A
        field's instance is resolved by identity and imported; a missing one is reported.
      - `@verifyLaws` keys its law generators by `(module, name)` and reads the typeclass
        from the annotation through the checker (the variable-name regexes are gone);
        `erased()` resolves each capability to erased's `XCapability` or std's `X` by
        declaration (`CAPABILITY_TO_TYPECLASS` is gone).
      - `@typesugar/derive`'s and `typesugar`'s markers are also std's typeclasses as types
        (`Default` and `TypeGuard` included), so either import serves `@derive(Eq)` and
        `Eq<T>`. In a host that can't resolve modules, an import from `typesugar` or
        `@typesugar/derive` names `@typesugar/std` (`typeclassPackageOfSpecifier`): neither
        declares typeclasses of its own. `@typesugar/fp` does, beside std's `Eq`, `Ord`,
        `Show`, `Semigroup` and `Monoid`, so there `import { Eq } from "@typesugar/fp"`
        names fp and derives nothing. Fixing that takes fp's declarations in the host,
        not a list of names.
      - A derive companion's tag names the package that declares the typeclass, not the
        one the file imports it from, so a consumer that can't resolve the library's own
        dependency still knows the instance. A strategy's `TC.member` is bound to the
        name the derive's file gives that value (`Pretty as P` reads `P.member`).
      - A typeclass's home package is searched for instances it exports only inside a
        namespace (`export * as TC`) also when the file imports the package (tested with
        a fixture package).

      _Moved to wave 4:_ std's companion values (`import { Eq } from "@typesugar/std"` as
      a value with `Eq.number`), and removing macros' marker values and its primitive
      dictionaries (`primitives.ts`, PEP-059 P1 #10). They are values, not name tables:
      the markers are inert runtime objects, and `specialize.ts` reflects the primitive
      dictionaries for its 16 intrinsics (CLAUDE.md's exception list), so removing them
      means moving that reflection to std's instances first.

      Still keyed by name, on purpose: derive _macros_ (`@derive(Destructure)`,
      `Arbitrary`, …) are found in the macro registry by name, as every macro is until
      the module-keyed macro work; the suppression rule for `Point.Eq` accesses compares
      the member spelled in the source with the derive spelled on the type (syntax).

    - **Wave 4, no name aliases; fp re-exports std.** Drop the `typesugar` family wildcard
      and the `typemacro`/`ttfx`/`macrots` aliases (macro fallback lookup, `typemacro.X`
      type references, eslint-plugin's import filter). fp re-exports std's `Show`,
      `Semigroup` and `Monoid` (done in wave 3, above). The transformer manifest's method-to-typeclass table
      (editor metadata, with stale method names) is derived from the declarations or
      removed (the dead name-based helpers the inventory found, `getFieldInstanceRef` and
      the transitive-derivation planner, went in wave 3). From wave 3: std's companion
      values, and macros' marker values and primitive dictionaries go once
      specialization's intrinsics reflect std's instances. A typeclass name the checker
      resolves to no type still matches instances by name (`{ name }` references); make
      that an error. _Breaks:_ a macro reached only through the wildcard (a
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

    _Decided (Dean, 2026-12):_ std's shape wins. `Monoid.empty` is a method
    (`empty(): A`, so fp's `M.empty` is now `M.empty()`), and `show(a)` is a method.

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
   purity (6), Session API (7). Item 3's W0–W2 need none of the others and can start
   first.
5. Release candidate (18), then 1.0.
