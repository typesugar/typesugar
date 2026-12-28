# Project Rules

## Code generation: prefer AST over string manipulation

When generating or transforming TypeScript code, **always build AST nodes directly**
(`ts.factory.create*`) rather than constructing code strings and parsing them back.

- Do not use regex to rewrite generated code strings.
- Do not build code as template strings and then call `ctx.parseStatements()` or
  `ctx.parseExpression()` to get AST nodes.
- When you receive an AST node (e.g., from a derivation strategy), keep it as AST —
  do not print it to a string and re-parse.

String-based codegen is fragile (regex can't reliably parse TypeScript) and makes it
harder to compose transformations. AST-based codegen is type-safe, composable, and
doesn't round-trip through the parser.

**Remaining `parseStatements`/`parseExpression` call sites** (deferred to a follow-up
PEP for migration):

- `typeclass.ts` — the HKT-expansion `fullSignatureText` contract: typeclass
  member signatures travel as printed text and are re-parsed by
  `generateHKTExpandedType`. (The `@typeclass` companion const and the `@impl`
  companion namespace — formerly `companionCode`/`assignCode` — are built with
  `ts.factory` since the 2026-10 deep review, as are `summon`/`extend`
  instance references.) (The heritage flattening that FEEDS that text is
  AST-based — a scoped visitor + one printer call — per the Wave 4 review;
  only the final text hand-off remains string-shaped.)
- `auto-derive.ts` — cached derivation output (the in-memory cache stores strings;
  changing it to store AST is the bigger refactor). Only for the strategies that return text, as those
  in this file do: moving them to syntax trees is part of that refactor, and the text form goes with it. A
  new one returns a syntax tree, as sql's `Read` does, which is neither parsed nor cached.
- `specialize.ts` — `parseAsStandaloneExpression`/`loadPrimitiveIntrinsicsFromReflection`
  (PEP-052 Wave 7): the 16 primitive-typeclass intrinsics (`eqNumber.equals` →
  `===`, etc.) are populated by reflecting `primitives.ts`'s REAL, live exports
  via `Function.prototype.toString()` and re-parsing the result — a narrower,
  self-auditing variant of string→AST parsing (not hand-typed strings, and
  registration is rejected outright for anything that doesn't parse cleanly
  as a self-contained arrow function referencing only its own params/locals
  — see the free-identifier safety check in the same file). Not a migration
  target: there is no other way to recover an AST from an already-compiled
  function value, and the alternative (hand-typed duplicate strings) is what
  this replaced after it was found to have drifted for 6 of 16 entries.
- `quote.ts` and `syntax-macro.ts` — these ARE the quasi-quote / user-defined
  syntax-macro primitives. String→AST parsing is their documented purpose; they
  are not migration targets.
- `contracts/src/prover/expression-text.ts` — `parseExpressionText` parses a
  condition that a JSDoc tag carries, with `ts.createSourceFile` (not
  `ctx.parseExpression`: it runs per `ts.Program`, outside any `MacroContext`).
  Two users: the predicate of a refined type's `@refinement` tag
  (`refinement-index.ts`) and a published function's `@contractRequires` and
  `@contractEnsures` tags (`callee-summary.ts`). The text lives in a comment, so the checker hands it
  over only as text (`ts.getTextOfJSDocComment`); there is no AST to receive
  and keep, and a `.d.ts` has no function body to read a condition from
  instead. The first is user-written source; the second the contract macro prints
  from an AST. They only become facts, or errors about a call that breaks a condition: no code is
  generated from them. The one
  rewrite before parsing, `${N}` → a placeholder identifier for a refinement's
  type parameter, works on the scanner's tokens, not a regex; after parsing,
  `$`, the placeholders and a summary's names are substituted on the syntax
  tree. Text that is not a single expression gives no facts (a `@refinement`
  is also reported). Not a migration target.
- `core/src/tag-type.ts` — `typeInTag` parses the comment of an `@opaque` tag
  with `ts.createSourceFile` (outside any `MacroContext`) to find where its
  type ends and a description begins. The tag is user-written source that the
  checker hands over only as text (the refinement-tag case). Nothing is
  generated from the parsed node, and what the type means isn't read from it.
- `core/src/representation-probe.ts` — asks the checker what an `@opaque`
  tag's type means. A tag is comment text, so the checker has no node for it:
  the text is added as a property of the interface, in a second `ts.Program`
  that shares the first one's other SourceFiles, and the files with a tag are
  parsed again with `ts.createSourceFile` (all of them, when another copy of
  TypeScript made the first program, as under `tspc` or in the editor). A checker only takes types from a
  program's own source, so a `ts.factory` node can't be asked about instead.
  With `checker: "project"` the changed texts go to TypeScript 7.1 instead (`registerProgramWithTexts`).
  Only answers leave the module (does `value` read the representation or a
  member of it), never its types, nodes or text; it replaced code that worked
  out types by hand and got ordinary ones wrong. Not a migration target.
- `transformer-core/src/type-rewrite-providers.ts` — `leadingTag` parses the
  JSDoc comment before a declaration of a `.d.ts` with `ts.createSourceFile`.
  TypeScript may leave the JSDoc of a program's files unparsed
  (`jsDocParsingMode`), so there is no tag node to receive. It reads the tag
  and generates nothing.

The original `builtinDerivations` + `convertToCompanionAssignment` legacy exception
was removed in 2026-05 after they were confirmed to be dead code (orphaned by
PEP-038 Wave 2F's GenericDerivation migration).

`specialize.ts`'s ORIGINAL exception entry — the legacy string-source
`method.source` fallback path in `inlineMethod`, fed by 16 hand-written
primitive-intrinsic source strings — was removed in 2026-07 (PEP-052 Wave 7).
Nothing produces a `.source`-shaped `DictMethod` anymore; `specialize.ts`
remains on this list only for the new, narrower reflection-based exception
described above.

**The exception list above must be exhaustive, not illustrative.** If you
add a `parseStatements`/`parseExpression` call anywhere in this repo,
either it's already covered by name and file above, or you add it to this
list in the same commit with the same justification structure the existing
entries use (why AST construction wasn't feasible here, not just "it was
easier"). A string-codegen call site with no corresponding CLAUDE.md entry
is a bug in this file, not a passable gap — flag it in review rather than
assuming an old omission means the rule doesn't apply to your package.

**Patching a real, human-authored file outside the macro pipeline** (a
different mechanism than the `ctx.parseStatements`/`ctx.parseExpression`
list above — no `MacroContext` is involved, and this doesn't run as part of
transforming a project's own source — but the same underlying rule):

- `packages/transformer/src/config-writer.ts` — the `typesugar
approve-macros` (PEP-055) CLI command's `typesugar.config.ts` writer. When
  no config file exists yet, the file is pure AST codegen (`ts.factory` +
  the printer, no exception needed). When a config file already exists,
  though, this parses it with `ts.createSourceFile`, builds the
  `security.allowedMacroPackages` replacement content with `ts.factory`,
  and splices ONLY that printed node into the ORIGINAL file's text via
  `MagicString` — rather than reprinting the whole file from a rebuilt
  AST — because the file is something a human wrote and may have their own
  comments/formatting elsewhere in it that a full reprint would discard.
  Same reasoning `hkt-rewriter.ts` and `dts-transform.ts`'s
  `transformDtsContent` already use for the analogous "patch one
  small region of real source, leave the rest untouched" problem. Falls
  back to printing a snippet for the user to add by hand (writes nothing)
  for any config-file shape it doesn't recognize — see the file for the
  exact cases.
- `packages/transformer/src/arrow-comprehension-preprocess.ts` — the text rewrite for a
  labeled block in expression position (`const r = sum: {…}`, PEP-066). It edits the user's
  text with `MagicString` before the program is parsed, because such a block does not parse:
  the error-recovered AST has lost the block's shape, so there is no AST to repair. It moves
  the user's own text and adds only a statement that reads a tag, or an arrow around the
  block that returns it (`f(x(), sum: {…})`); everything after the
  reparse (filling the tag, collapsing it) is AST-based (`transformer-core` `label-value.ts`).
- `packages/transformer-core/src/function-calls.ts` — the text rewrite for an extension that is
  called as a method: `p.same(q)` becomes `same(p, q)` before the program is made. The instance for an
  `= implicit()` parameter is for the type arguments TypeScript infers for the
  call, and a checker infers them only for calls in its own program: it knows no method `same`,
  and can't be asked about a call the transformer builds. It is every extension call, because the
  type that one leaves (`const z = p.copy()`) decides the instances of others, also in other
  files. An AST rewrite would have to redo TypeScript's inference (built once, in 2026-12, and
  dropped: it gave other instances than the function call for some calls). It moves the user's own
  text and adds only the function's name, the brackets and the comma, a test for a `?.`
  (`chain-start.ts`), and an import for a method of an `@opaque` type or for an instance. For the
  same reason it adds the instance that says a type which nothing else in a call does:
  `nodeList(links)` becomes `nodeList(links, linksGraph)` (PEP-076). That is chosen
  while the call has no instance in it (`deciding-instances.ts`), as one in it says something of
  the call's types too, and once the types of its arguments are known: `pick` comes last in
  `const n = first(xs); pick([n], 1)`. It is chosen again if they are others in the end. Where
  TypeScript makes another one of a generic instance than the call asks for, its types are written too:
  `setSink<number>()`. It finds the calls in the AST and types of the program before. A macro that
  shows its argument to the user asks for `sourceTextOf(node)`, not `node.getText()`.
- `packages/transformer-core/src/derived-code.ts` — for the check of the source, what the derives made
  is printed and put into the user's text below each type, as someone would write it by hand
  (`derived-check.ts`). TypeScript has to judge the source, with its places, and only a program can
  hold what is checked; a printed whole file is what `--strict` checks, and its judgement of code that
  a macro rewrote is another one. Nothing is generated from the text: it is parsed, checked and dropped.

## Guard every file the transformer must run on

A file whose build relies on the transformer starts with `import "typesugar/required";`
(`"@typesugar/core/required"` in a package `typesugar` depends on, such as
`@typesugar/std`). Only leaves need it: a file that loads another guarded source file is
covered. TS9705 reports a file that isn't covered; treat it as an error here. This covers
package sources, `examples/`, `docs/examples/` and the templates. A package built without
the transformer must not have it: the import has no JavaScript, so its build would fail.

## Resolving things a macro just generated

When a macro synthesizes a new declaration, instance, or binding during a
transform pass (a `@derive` companion, a generated constructor, a
registered extension method), anything that later needs to _discover_ that
synthesized thing — a scanner, a resolver, a lookup table — must consult
**live, same-pass state**, not a scan of the pre-transform source text.
`sourceFile.statements` is fixed at the start of a pass; a scan over it
can never see what the pass itself is in the middle of generating,
regardless of visit order.

Two shapes exist in this codebase; only one is safe against this bug:

- **Live keyed registry, read within the same pass** (`InstanceScanner`'s
  `registerSynthesized` side-table) — correct within one file's pass. Only constraint is the
  ordinary declare-before-use one any single top-down pass has. Read from
  ANOTHER file it is order-dependent (PEP-060 item 6), so don't use it for
  cross-file lookups.
- **Scan of a snapshot bound once at pass start**
  (`InstanceScanner.scanLocalFile` before its `getSynthesized` companion
  was added) — unsafe by construction for anything synthesized mid-pass.

A third shape is safe for things that are NOT synthesized: **derive from the
declaration, cached per program by declaration identity**. `@opaque`
type rewrites work this way (PEP-060 D2): `@typesugar/core`'s
`getTypeRewriteForType` resolves a value's type through the checker to its
declaration, and a per-`ts.Program` index derives the rewrite from that
declaration (the tag and companion functions are in the source before any
pass starts). It replaced a live registry filled while the defining file
expanded, which a consumer transformed first never saw. Same-file
`@extension` declarations work this way too (`localExtensionDeclarations` in
`@typesugar/macros`, cached per SourceFile and checked by symbol identity at
the call), replacing the process-wide `standaloneExtensionRegistry`.
`@typesugar/effect`'s `@layer` index (`service-layer-index.ts`) is the same
shape: `resolveLayer` reads each `@layer` decorator from its declaration and
matches services by the declaration their names resolve to. So are refinement
facts (`@typesugar/contracts`' `prover/refinement-index.ts`): the prover reads a
refined type's `@refinement`/`@widens`/`@decidable` tags from the alias a
parameter's type resolves to, built-ins included. So are the facts of a function's
body (`prover/body-facts.ts`): read from the statements the user wrote, and none at all when
another macro has rebuilt the body. So is what a function's `ensures:` promises its callers
(`prover/callee-summary.ts`): read from its declaration, or from the tags in its `.d.ts`, and
none when another macro is on it. So is what its `requires:` asks of them, and whether each call
in a file meets it (`prover/call-sites.ts`, before any macro in the file expands). What a file's
expansion read in other files is recorded (`recordCrossFileRead` in `@typesugar/core`: a log, not a
lookup), so that `watch` and the pipeline expand it again when that changes; a new cross-file read
that output or an error rests on must record itself too. A type the checker gives needs no record: a file that
a macro changed counts as resting on every type it can reach (`recordExpanded`; under `watch`, every file does). So is which typeclass a
`@derive(X)` derives (`derivedTypeclassesOf` in `@typesugar/macros`): `X` is
resolved at the annotated declaration, or, in a `.d.ts` whose import of `X`
declaration emit dropped, read from the companion member's own `@impl
import("…").X<T>` tag. Use it only when
everything the derivation reads is written by the user, not by a macro.

**What else an expansion reads is recorded too** (PEP-075), or a kept result would be used after it
changed: a file (`ctx.addDependency`), whether a file is there, a folder's list or an environment
variable (`recordAnswer`), every file of the project, or only which there are and what they import from packages and declaration files
(`recordProjectRead`, `recordProjectRead("imports")`), a package's module that no
import of the file may lead to (`packageModule`, which finds it and records that), where an import that
the file doesn't have would lead (`recordImport`), and anything that can't be asked again, such as the
time (`ctx.doNotCache`). A setting of the typesugar config needs nothing: the whole config is in the
cache's key.

If you add a new resolution/discovery mechanism, or add a new _consumer_ of
an existing one (see: `findInstanceInScopeByName`, which didn't get the
`getSynthesized` fix its sibling `resolveFromLocalScope` did, in the same
file, and shipped that way for a release), explicitly check which shape
you're building on and say so in a comment. Silence on this point reads as
"the author didn't think about it," because in every instance found so far,
that's exactly what it was.

## Deciding what a type is: by identity, not by name

When macro code needs to know what a type _is_ (to pick an instance, a
derivation strategy, an extractor, a monad for do-notation), compare types
through the checker: symbol identity after alias resolution, assignability,
or HKT unification. Do not compare names or printed text
(`typeToString(t) === "Result"`, `symbol.name === "Option"`, `getText()` on a
type node). Names lie both ways: aliases, re-exports, renamed imports and
default type arguments make one type print differently, and unrelated types
share names (the DOM's `Range` silently absorbed a test interface's derives).
The 2026-10 audit in PEP-062 found this pattern behind many bugs, and PEP-062
Wave 11 is removing it.

Code registered outside any program (a derivation strategy, a law
generator, a built-in seed) names its typeclass as `(module, name)`: the
package that declares it and its declared name (`registerGenericDerivation({
module, name }, …)`, `typeclassKeyOf`), never a bare name.

Name checks are fine for syntax: which macro a call names, which label a
block has, which JSDoc tag is present. If you add type dispatch, resolve a
typeclass instance from scope (PEP-062's principle) rather than a table
keyed by type name, and say in a comment which comparison you used.

## What a name means in a file: imports, not a central registry

Dean's rule (2026-12-06): a file brings every macro, label and instance it uses into scope
by importing it, and may rename it on import. What a name means in a file is decided by
that file's imports, resolved through the checker to a module export, never by a
build-wide table keyed by the name. Two packages may offer the same name; they conflict
only in a file that imports both under one name, and that is an error in that file.

One documented exception about names: a side-effect import of a syntax module (the `syntax/*`
activation modules carrying `@syntax-labels`, e.g. `import "@typesugar/std/syntax/do"`)
activates all of its labels under their own names, because label syntax is used as a set
and some labels are reserved words (`import { let }` is a module syntax error). To rename
one, import it by name (`import { let as doLet } from "@typesugar/std/syntax/do"`); a named
import beats the side-effect one. See PEP-066 §6.

A second exception is about versions: `@typesugar/macros` has the macros of `typesugar` itself, which are
part of the transformer, so the transformer's version runs whichever one the import leads to. TS9708 reports
an import that leads to another version. For every other macro package the import decides the version too
(`MacroRegistry.copyFor`).

A table is fine as a cache keyed by declaration identity (a symbol resolved through the
checker), never as the source of truth keyed by a name. An `@opaque` type's methods need no
import: they are found from the value's type, resolved to the declaration that made it
opaque (PEP-060 D2).

If you add a lookup keyed by a bare name (a label, a JSDoc tag, a trigger label, an
operator), either resolve it through the file's imports or add it here as a further
exception with its reason.

Lookups keyed by a bare name that remain, each for a stated reason:

- `MacroRegistry.findLabelMacros(label)`, and the label names
  `unimportedLabelExpressionHints` (`label-expression-gate.ts`) looks for: only to place and
  word the TS9224 hint for a label the file does NOT import (which packages offer it). It never decides what a label means;
  the file's label table (`@typesugar/core` `label-scope.ts`) does.
- `modulesExporting(name)` (`@typesugar/core` `import-fixes.ts`): which typesugar
  package to suggest for a name the file uses and nothing declares (TS2304, TS9060).
  There is no declaration to resolve. It only words a suggested import, which
  `typesugar fix` applies unasked only when the export index has the name, the file
  already uses typesugar, and no other module the project uses exports the name.

Macros matched by bare name, for a stated reason:

- `isUnknownMacro` and `isMacroStatement` in `contracts/src/prover/effects.ts` ask whether any
  registered macro has the name a call, template or JSDoc tag uses. They only end facts and
  proofs: a function that merely shares a macro's name keeps a check, and never loses one.
- `isMacro` in `macros/src/rewritten-syntax.ts`, where its caller has no resolver to give, asks whether any
  registered macro has the name that a call in a method's body uses, or is a member of that name (`config.when`).
  It only ends an inlining: a method that merely shares the name is called instead of copied.

JSDoc tags matched by bare name, for a stated reason:

- `@refinement`, `@widens` and `@decidable` (and `@frozen`, only to report that it does nothing) on a type alias
  (`contracts/src/prover/refinement-index.ts`): a tag has no import to resolve, and must
  still be readable in a published `.d.ts`, where declaration emit drops unused imports.
  They are read only from the declaration of a type that carries `Refined`'s brand, and
  only at a real tag position (`isJSDocTagAtLineStart`).
- `@contractRequires`, `@contractEnsures` and `@contractStatus` on a function or static method
  in a `.d.ts` (`contracts/src/prover/callee-summary.ts`): what the contract macro leaves behind of its
  `requires:` and `ensures:` blocks, for the reason above. Read only from the declaration a call's callee
  resolves to, and only at a real tag position. The names are ours alone (`@ensures` is not).
- Any tag that is the name of a registered attribute macro, on a function whose summary is
  read (`isOnlyOurs` in the same file), or on code whose calls are looked at
  (`mayBeRewritten`): it only ends summaries and leaves calls unknown, never gives a fact.
- `@pure` on a function, method, getter or `const` (`contracts/src/parser/purity.ts`): what
  the `@pure` macro leaves behind so that a `.d.ts` still says it, for the reason above. The
  decorator form is resolved to `@typesugar/type-system`'s export.
- `@codec`, `@since`, `@removed`, `@renamed` and `@defaultValue` on a type and its members
  (`codec/src/macros.ts`), as tags or decorators: none is exported, so there is no import to
  resolve. The field ones are read only from the members of a type whose schema `@codec` or
  `codecSchema` generates, and a tag only with an argument list or a whole number alone.
- `@effect("io")` on a function or method (`type-system/src/macros.ts`, `readEffectAnnotation`),
  for the reason above. In a source file it counts only when the file imports
  `@typesugar/type-system`; a `.d.ts` may have lost that import, so there it counts by name, only
  with a list of strings, and only to report a call of a marked `@pure` or `@effect` function.

## Methods of built-in types: declared for ts-patch only

An extension is there because the file imports it, so typesugar never declares one as a method of a built-in type
(`declare global { interface Number { clamp(…) } }`): TypeScript would accept `n.clamp(0, 3)` in every file, and without
the import the call throws when it runs.

One specific exception (Dean, 2026-12-27): `@typesugar/std/globals` (`packages/std/src/globals.ts`) has such declarations
for std's functions, for a ts-patched `tsc` only. That checks the source before typesugar runs, so it can't be given the
function call. Nothing that std exports loads the file; a project lists it in its tsconfig. The transformer reports each
`n.clamp` that it didn't rewrite (TS9062, `transformer-core/src/std-globals.ts`), by the declaration that the name
resolves to. The methods of std's own `Range` are there too, in the global interface `TypesugarRangeMethods` that `Range`
extends (`packages/std/src/data/range.ts`), empty without that file. If ts-patch support goes, all of this goes with it.

## One spelling for each job

Each job has one spelling (PEP-070, accepted 2026-12-23). A second is added only for a job
the first can't do, and the docs say which job. A new spelling for an existing job replaces
the old one, with a deprecation and an automatic fix, in the same release.

This covers macros, labels, tags, directives, decorators, options and exported functions.
Before adding one, look for the form that does the job today: extend it, or retire it in the
same change. An alias "for convenience" is a second spelling. PEP-070's first table lists the
forms that are kept and the ones on their way out; new code, docs and examples use the kept ones.

## Temporary code says when it goes

A warning that helps people over one release, a deprecated name, a shim for an old form: each carries a comment that
names the release it must be gone from.

```ts
// remove-in 0.7.0: TS9054, the lookup of 0.5.0's answer behind it, and its fix
```

- Write the version where the code goes: the minor release after the one it ships in, unless the PEP says otherwise.
  In Markdown, use an HTML comment.
- One marker is enough where the text names something that `git grep` finds the rest by, such as the diagnostic's code.
  Otherwise mark each part.
- `remove-in never: <why>` is for a `@deprecated` that isn't on its way out.

`pnpm run version` fails when the version it makes reaches a marker, so no release pull request is opened or updated
until the code is gone. Moving a marker to a later version is allowed; say why in that pull request.
`node scripts/check-removals.mjs` lists them all.

`tests/removals.test.ts` fails on a marker that is due in the version released already, on a `@deprecated` without a
marker, and on a diagnostic that calls itself deprecated, or speaks of a later release or "typesugar 0.x", when no
marker names its code. It reads a diagnostic's message and explanation, not the notes and help added where it is
reported.

## Calling the type checker on macro-generated nodes

A synthesized AST node (`pos`/`end` of `-1`, never part of the `Program`
the checker was built from) is outside the checker's supported contract —
`getTypeAtLocation`, `getSymbolAtLocation`, and diagnostic-span code can
all throw on it (`Error: start < 0` from `createTextSpan`). This is a real,
load-bearing constraint in this codebase, not a hypothetical.

The corollary: **never strip positions off a node the program owns.**
`stripPositions`/`stripCommentsDeep` mutate in place; use them only on a
copy (`cloneNodeDeep`, or `cloneWithoutPositions`/`cloneWithoutComments`,
which copy tokens and NodeArrays too). Until the 2026-11 audit (F20) the
transform stripped real argument and method nodes, a watch rebuild that
reused the SourceFile crashed the checker, and `cli.ts` papered over it
with three `"start < 0"` catches; those are gone, so a throw there now is a
real bug.

Use `isSyntheticNode(node)` (`@typesugar/core`) to skip before calling the
checker on a node that might be macro-generated, rather than a fresh
`node.pos === -1` check. If you're adding a new checker call site inside
macro-expansion code, assume the node in front of you might be synthetic
until proven otherwise (real user source has a real position; a synthetic
replacement never does) — check first, don't discover it via a thrown
exception in production.

With `checker: "project"` (PEP-072), `ctx.typeChecker` is not TypeScript 6's: it asks the
project's TypeScript 7.1 (`packages/transformer/src/project-checker/`). A member it doesn't have
is an error, TS9706, so a macro that starts using another checker method, or an internal field of
a type or symbol, has to work there too. Internals go through `@typesugar/core`'s
`checker-internals.ts`. `project-checker.test.ts` expands the check corpus and the examples with both checkers.

There, a question is a message to another process, and a declaration file is parsed when something reads its
syntax. So, in code that runs for every file or every value:

- To learn where a symbol is declared, use `declaringFiles`, `declaringFileOf` or `declaredOnceAt`
  (`checker-internals.ts`). Reading `symbol.declarations` parses those files.
- To learn what one name means, use `checker.resolveName`, not `getSymbolsInScope`, which lists every DOM global.
- To search the program's declaration files, look for the word in `file.text` before reading `file.statements`.
- What is found about one file and what it can see may be kept over an edit with `keepFor(program)`
  (`@typesugar/core` `kept.ts`): text, numbers and places only, never a type, symbol or node. TypeScript's
  diagnostics of a file may be kept too: they hold that file's node, and go when it is parsed again.

When you do catch a checker failure and choose to degrade rather than
propagate, **the user needs to see that something was skipped** — a
one-line warning survives the failure even if the rest of the diagnostic
pass doesn't. A caught exception with no visible trace is a worse outcome
than the exception itself.
