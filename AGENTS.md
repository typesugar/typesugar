# Agent Guidelines for typesugar

## GitHub Repository

- **Repo:** `typesugar/typesugar` (org account, NOT `dpovey/typesugar`)
- **URL:** `https://github.com/typesugar/typesugar`
- **Auth user:** `dpovey` (personal account — has push access to the org)
- **Push pattern:**
  ```bash
  TOKEN=$(gh auth token --user dpovey)
  git remote set-url origin "https://x-access-token:${TOKEN}@github.com/typesugar/typesugar.git"
  git push -u origin HEAD
  ```

## File Extensions

typesugar uses standard TypeScript files (`.ts` / `.tsx`). All features are driven by JSDoc macros (`/** @typeclass */`), labeled blocks (`seq:`), macro calls (`comptime()`, `summon()`) and the transformer (which rewrites `F<A>` HKT applications to `Kind<F, A>`). No custom file extension or preprocessor surface syntax is required.

## Key Principles

1. **Zero-Cost or Don't Ship It** — Every abstraction must compile away to what you'd write by hand. No runtime dictionary lookups, no wrapper types, no closure allocation. If it can be done at compile time, it must be.

2. **Explicit Instances, Always-On Specialization** — Instances are never ambient (PEP-052): a type needs `@derive(Eq)`, a hand-written `/** @impl */` (nothing uses a value without the tag by itself, whatever its annotation says), or (for a type you don't own) a `derived<Eq<T>>()` const before `p1 === p2` means anything beyond native `===`, and `===`/method sugar only rewrite in files that activate the typeclass's syntax (import `@typesugar/std/syntax/eq/ops`, or declare the typeclass locally). Once an instance exists and is in scope, the sugar compiles to a direct call on it: with `/** @derive(Eq) */ interface Point`, `p1 === p2` compiles to `Point.Eq.equals(p1, p2)` (a call to a generated function, no runtime lookup). Specialization (inlining the dictionary method body at the call site) is automatic where the instance's method bodies are visible to the compiler — e.g. an in-file `/** @impl */` instance of an `@op` method compiles `a + b` to the method body itself — and there is no macro to call for it (PEP-053 deleted `specialize()`/`specialize$()`/`mono()`/`inlineCall()`/`fn.specialize()`). Instances imported from a package's compiled `.d.ts` are not specialized (the call keeps dictionary passing, which `typesugar expand` and an editor hint report as TS9602, whether the instance is written out or filled in by `= implicit()`); they are still found, including a library's `@derive` companions (`Point.Eq`), whose `.d.ts` members carry an `@impl` tag. The only escape hatch is `// @no-specialize` to opt a call out.

3. **JSDoc Macros, Not Decorators** — Use `/** @typeclass */`, `/** @impl TC<T> */`, `/** @derive Eq, Ord */`, `/** @op + */`, `/** @cfgAttr("debug") */` (literal arguments only). No preprocessor required. For HKT typeclasses, `/** @impl Functor<Option> */` resolves the type constructor via TypeChecker (Tier 1) — no `@hkt` or `*F` needed. Partial application works: `/** @impl Functor<Either<string>> */`. Resolution failures emit TS9305.

4. **Extensions are Import-Scoped (Scala 3 Model)** — Extension methods only activate when you import the function. `import { clamp } from "@typesugar/std"` makes `n.clamp(0, 100)` work. No import, no extension. An imported object or namespace (`EffectExt`) supplies its members only when the import opts in: a JSDoc `/** @extension */` on the import declaration, or `import * as X` (PEP-064); a typeclass instance (an `/** @impl */` tag, or `derived<TC<T>>()`) needs neither. An ordinary method is never an extension. This prevents surprising method injection and makes dependencies explicit. The package's `index.ts` must barrel-export all extensions.

5. **Extension Methods for Types You Don't Own** — Export functions (tag one `/** @extension */` to use it as a method in its own file) for primitives (`number`, `string`), built-ins (`Array`, `Map`), and third-party types. For types you define, use classes with methods.

6. **Library Import Patterns** — Three kinds of imports, each with a specific purpose:
   - **Named imports for extensions**: `import { clamp, isEven } from "@typesugar/std"` — activates extension methods
   - **Side-effect imports for syntax activation** (PEP-052): `import "@typesugar/std/syntax/do"` activates the `seq:` and `par:` labels; `import "@typesugar/std/syntax/eq"` activates `.equals()` method syntax; `import "@typesugar/std/syntax/eq/ops"` activates `===` (and implies the method form). Macro packages themselves are found through the `typesugar.macros` field in their package.json, not through side-effect imports.
   - **Type-only imports for typeclasses**: `import type { Eq, Ord } from "@typesugar/std"` — no runtime cost

   Libraries must re-export everything from `index.ts` (barrel exports) and handle name conflicts with explicit aliases (e.g. `export { toInt as parseIntSafe } from "./string"`).

7. **Do-Notation via Labeled Blocks** — `seq:` for sequential monadic chains (flatMap), `par:` for parallel (Promise.all). These compile to zero-cost chains. `par:` blocks can nest inside `seq:` blocks.

8. **Reuse `specialize.ts` for Inlining** — `inlineMethod()` is the gold standard for zero-cost. The auto-specialization pipeline (`tryAutoSpecialize` in `packages/transformer-core/src/specialization.ts` — the single shared implementation both transformers use, PEP-053) is what creates specialized functions today — there is no explicit `specialize()`/`fn.specialize()` call. Study `packages/macros/src/specialize.ts` before implementing new transformations.

9. **Build AST Nodes with `ts.factory`** — Generate code by building AST nodes directly (`ts.factory.create*` / `ctx.factory`), not by printing code strings and parsing them back with `quote()`, `ctx.parseStatements()` or `ctx.parseExpression()`. String-to-AST parsing is allowed only at the call sites listed in [CLAUDE.md](CLAUDE.md) ("Code generation: prefer AST over string manipulation"); a new one needs an entry there with its justification.

10. **Respect Package Boundaries** — Typeclass machinery in `@typesugar/typeclass`, typeclass definitions in `@typesugar/std`, FP data types in `@typesugar/fp`, collection hierarchy in `@typesugar/collections`. Don't mix.

11. **HKT: Use Tier 0/1 by Default** — Write `F<A>` in typeclass bodies (the transformer rewrites to `Kind<F, A>`). Use `@impl Functor<Option>` for instances (the macro resolves the type constructor). Manual `TypeFunction` interfaces are the escape hatch. When writing manual interfaces, `_` MUST use `this["__kind__"]` — unsound phantom types must NOT implement Functor/Monad. Write `F<A>` in `.ts` files, never Scala's `F[_]`.

12. **Search Before Building** — Check `packages/*/src/`, the instance resolver (`packages/macros/src/instance-resolver.ts`, `instance-scanner.ts`), existing macros, and extension files before implementing anything new. The feature likely already exists.

13. **Pattern Matching Conventions** — `match()` is a chain, `match(x).case(…).then(…).else(…)`. It supports structural patterns (array, object, type, regex, OR, AS, nested, extractors), compile-time exhaustiveness, and optimized code generation. For arms that need statements (`return`, `break`, loops), use the statement form, a `match:` label on a `switch` (activated by `import "@typesugar/std/syntax/match"`). Extractor patterns (`Some(v)`, `Point(x, y)`) resolve a `Destructure` instance by the constructor's symbol, never by name: `@typesugar/fp` ships its constructors' instances, and `@derive(Destructure)` generates them for your own types. `when()`, `otherwise()`, and `P.*` were removed: use `.case().if().then()` and `.else()`. `match` lives in `@typesugar/std`, not `@typesugar/fp`. See [docs/guides/pattern-matching.md](docs/guides/pattern-matching.md) for the full guide and [PEP-008](peps/PEP-008-pattern-matching.md) for the spec.

14. **Type Macros (`@opaque`) — Rich Types with Cheap Runtime (PEP-012)** — The `@opaque` JSDoc macro defines types where TypeScript sees a rich interface (with methods, IDE completions, full type inference) but the runtime uses a simpler underlying representation. `Option<A>` is `A | null` at runtime, `Either<E, A>` is `{ left } | { right }`, but you call `.map()`, `.flatMap()`, `.getOrElse()` as dot syntax. The transformer rewrites method calls to standalone function calls via the type rewrite registry. No namespace imports needed — importing the constructor (`Some`, `Right`) is enough to activate methods. Conversions between the type and its representation are explicit (`n as unknown as Meters`): the expansion is type-checked with `Some(x)` and `m.value` still in it, against the types as declared, and only the JavaScript erases them (PEP-060 item 3 W2). A macro that erases an expression wraps the value with core's `eraseTo`; it never writes a type for it. The two kinds of erasure have opposite defaults (core's `representation.ts`). A constructor call or a constant left as written is always right, so it is erased only on proof: the body in source, the author's `@opaque-identity` mark in a `.d.ts`, never a signature. A read of `value` left as written is `undefined`, so it is erased unless the representation is known to have a `value` of its own; a `value` whose type fits neither is an error at its declaration. What the type in a tag means is asked of TypeScript, through a second program that has it as a property (core's `representation-probe.ts`): don't work it out by hand.

15. **Diagnostic Suppression Rules (PEP-011, renamed by PEP-054)** — TypeScript checks the source as written, before expansion, so it reports errors the expansion removes. A suppression rule hides such a diagnostic only where the transformer will make the code valid. The built-in rules are registered by `registerAllDiagnosticSuppressionRules` in `packages/macros/src/diagnostic-suppression-registration.ts` (the full list is `ALL_DIAGNOSTIC_SUPPRESSION_RULE_NAMES` there): (1) MacroGenerated — a diagnostic in generated code whose position has no source position (registered only by a host that passes a position mapper: the language service); (2) ExtensionMethodCall — TS2339/TS2551 on a call of a typeclass's method, and on an extension call that TypeScript wasn't given as a function call (what a typeclass's method returns; ts-patch), and TS7006 on its callback's untyped parameter; (3) MacroCallChain — a `match(...)` fluent chain's methods and the names its arm patterns bind (including the errors from an outer declaration a pattern name shadows); (4) MatchSwitch — names bound by `match: switch` case patterns, the label, and the missing-return error after an exhaustive switch; (5) ContractBlock — the implicit `result` (and the arrow form's untyped parameter) in `ensures:`; (6) ComprehensionBlock — a `seq:`/`par:` comprehension's labels, the names its steps bind, and its `<<` operators; (7) OperatorOverload — TS2365 on an operator the `@op` rewrite replaces; (8) RewrittenOperatorResult — a rewritten operator's result, which TypeScript types as `number`, where the instance type is expected; (9) TypeRewriteAssignment — TS2322/TS2345/TS2355 between an `@opaque` type and its underlying representation; (10) DerivedDeclarationReference — a value that a derive still has to make, imported, exported or re-exported before it exists. (11) JSDocDeriveImport — an import that only a JSDoc `@derive` tag uses, reported unused (6133/6192/6196); (12) ExtensionImport — an import that only such extension calls use (`import { clamp }` for `n.clamp()`, a `/** @extension */` object import), or a mix of them and JSDoc `@derive` tags, reported unused (PEP-064). There is no rule for the use of such a value (`Point.Eq`, `Shop.Item.Eq`, the constructor `Circle(1)`): TypeScript knows nothing of its type before the expansion, so the errors of a file that has one, or that imports something made from one, are those of a program with the derived code put in below each type, as if someone had written it by hand (`filesWithDerivedValues` in `packages/transformer/src/derived-files.ts`, `checkWithDerivedCode` in `packages/transformer-core/src/derived-check.ts`). A new rule goes in both the registration function and that list. All suppressions are logged and can be reviewed via `--show-suppressed-diagnostics` (audit mode).

16. **Type Rewrite Index** — `@typesugar/core` derives each `@opaque` type's rewrite (underlying representation, companion functions, constructors, accessors) from its declaration, once per `ts.Program`, keyed by the declaration (PEP-060 D2). A value's type is resolved through the checker to its declaration (`getTypeRewriteForType`), never matched by name. Consulted by the transformer (erasure), the TypeRewriteAssignment suppression rule, and the language service plugin.

17. **No methods added to built-in types** — an extension call (`n.clamp(0, 3)`) needs only the import of the function: every host but one gives TypeScript the function call. The exception is a ts-patched `tsc`, which checks the source before typesugar runs. For it, `@typesugar/std/globals` declares std's functions as methods of Number, String, Array, Map, Promise, Date and Boolean, and of std's own `Range`, in a file that only such a project lists. A call of one that isn't rewritten is an error (`reportOnlyDeclared` in `packages/transformer-core/src/std-globals.ts`).

See [PHILOSOPHY.md](PHILOSOPHY.md) for the full design philosophy.

---

## Architecture

For the compilation pipeline details, see [docs/architecture.md](docs/architecture.md).
For macro authoring reference, see the `macro-authoring` skill.

```
packages/
│
│   ## Build Infrastructure
├── typesugar/          # typesugar — umbrella package (runtime root; authoring APIs at typesugar/core)
├── core/               # @typesugar/core — macro registration, types, context
├── macros/             # @typesugar/macros — built-in macro implementations
├── transformer/        # @typesugar/transformer — Node.js pipeline: CLI, register loader, language service, ts-patch plugin
├── transformer-core/   # @typesugar/transformer-core — browser-compatible transform core
├── unplugin-typesugar/ # unplugin-typesugar — build tool integrations (Vite, esbuild, Rollup, Webpack)
├── ts-plugin/          # @typesugar/ts-plugin — tsserver plugin wrapper (the editor engine)
├── lsp-common/         # @typesugar/lsp-common — shared language-service helpers
│
│   ## Developer Experience
├── vscode/             # @typesugar/vscode — VS Code/Cursor extension
├── eslint-plugin/      # @typesugar/eslint-plugin — ESLint processor and rules
├── testing/            # @typesugar/testing — powerAssert, comptimeAssert, ArbitraryDerive
├── playground/         # @typesugar/playground — browser playground (runtime bundle + transform)
│
│   ## Standard Library
├── std/                # @typesugar/std — standard library extensions, match(), FlatMap
│
│   ## Typeclasses & Derivation
├── typeclass/          # @typesugar/typeclass — Scala 3-style typeclasses
├── derive/             # @typesugar/derive — custom derive API
├── reflect/            # @typesugar/reflect — compile-time reflection
│
│   ## Syntax Sugar
├── strings/            # @typesugar/strings — string manipulation macros (frozen, PEP-048)
│
│   ## Type Safety & Contracts
├── type-system/        # @typesugar/type-system — refined types, newtype, vec
├── contracts/          # @typesugar/contracts — requires/ensures/invariant
├── contracts-refined/  # @typesugar/contracts-refined — deprecated, re-exports @typesugar/contracts/refined
├── validate/           # @typesugar/validate — validation macros, and parse for any library's schemas
├── units/              # @typesugar/units — units of measure (frozen, PEP-048)
│
│   ## Data Structures & Algorithms
├── fp/                 # @typesugar/fp — functional programming (Option, Result, IO)
├── fusion/             # @typesugar/fusion — iterator fusion, expression templates (Blitz++)
├── parser/             # @typesugar/parser — PEG parser generation (Boost.Spirit) (frozen, PEP-048)
├── collections/        # @typesugar/collections — collection typeclasses, HashSet, HashMap
├── graph/              # @typesugar/graph — GraphLike typeclass, graph algorithms, state machines (Boost.Graph)
├── codec/              # @typesugar/codec — versioned codecs, schema evolution (serde) (frozen, PEP-048)
├── math/               # @typesugar/math — math types and typeclasses (frozen, PEP-048)
├── mapper/             # @typesugar/mapper — zero-cost object mapping
│
│   ## Ecosystem Integrations
├── effect/             # @typesugar/effect — Effect TS integration (typeclass instances for its types, @service, layer, layerMake, resolveLayer, derives)
├── sql/                # @typesugar/sql — typed SQL fragments
├── schema-provider/    # @typesugar/schema-provider — base for macros typed from a schema file (experimental, unpublished, PEP-067)
└── graphql/            # @typesugar/graphql — `gql` typed from a checked-in schema (experimental, unpublished, PEP-067)
```

---

## Package Boundaries

| Package                       | Contents                                                                                                                                                  | Does NOT contain                          |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `@typesugar/transformer-core` | Browser-compatible transform core: `transformCode()`, `MacroTransformer`, source maps, position mapping                                                   | Node.js APIs (fs, path), caching, CLI     |
| `@typesugar/transformer`      | Node.js pipeline: `typesugar` CLI (`build`/`check`/`run`), `register` loader, language-service plugin, macro loading, file caching, ts-patch plugin entry | Core transformation logic (uses core)     |
| `@typesugar/typeclass`        | Machinery: `@typeclass`, `@impl`, `@derive`, `summon`, `derived`, `extend`                                                                                | Typeclass definitions                     |
| `@typesugar/std`              | Standard typeclasses (Eq, Ord, Debug, Hash, Semigroup, FlatMap), built-in extensions, `seq:` and `par:` do-notation, `match`                              | FP data types                             |
| `@typesugar/fp`               | FP data types (Option, Either, IO, List, etc.), the `Show` typeclass and the HKT typeclasses (Functor, Monad, ...), and their instances                   | General-purpose utilities                 |
| `@typesugar/collections`      | Collection typeclasses (SetLike, MapLike, Seq), their instances (Immutable.js's too), HashSet, HashMap                                                    | Typeclass definitions (those live in std) |
| `@typesugar/parser`           | PEG grammar DSL, parser combinators, tagged template macro                                                                                                | Compile-time code gen                     |
| `@typesugar/fusion`           | Single-pass lazy iterator pipelines, element-wise vec operations                                                                                          | Matrix operations                         |
| `@typesugar/graph`            | GraphLike<G,N,E> typeclass, graph algorithms (topo sort, SCC, Dijkstra), state machines                                                                   | Visual rendering                          |
| `@typesugar/codec`            | Versioned schema builder, JSON/binary codecs, migration chain generation                                                                                  | Transport/network layer                   |

**Key clarifications:**

- `match` is a general-purpose control flow primitive — it belongs in `std`, not `fp`
- `@typesugar/typeclass` provides the machinery to define typeclasses, but the typeclasses themselves live in `std`
- Extensions on built-in types (`number`, `string`, `Array`) go in `std`
- `@typesugar/fusion`'s `lazy()` is always single-pass — it MUST NOT create intermediate arrays

### `@derive` vs Auto-derivation

| Mechanism          | What it does                                              | When to use                                 |
| ------------------ | --------------------------------------------------------- | ------------------------------------------- |
| `@derive(TC)`      | Generates a companion instance (`Point.Eq`)               | Whenever operator/method sugar should apply |
| `@impl`            | Custom hand-written instance                              | When derived behavior isn't what you want   |
| `derived<TC<T>>()` | Declares a derived instance once, as a top-level `const`  | For a type you don't own (a library's type) |
| Auto-derivation    | Synthesizes an instance on demand for an explicit request | Deprecated (TS9009): declare one instead    |

Instances are never ambient: with operator syntax activated but no `@derive`/`@impl`/`derived`,
`p1 === p2` stays native `===` (a type that declares `@derive(Eq)` whose derive failed is TS9001
at the operator instead). Auto-derivation only answers explicit requests
(`summon`, `implicit()`), only when every field already has an instance, and warns
with TS9009, naming the `derived` declaration to write; a later release removes it.

---

## When Adding Features

1. Check [PHILOSOPHY.md](PHILOSOPHY.md) for design principles
2. Check [docs/architecture.md](docs/architecture.md) for the compilation pipeline
3. Check existing macros in `packages/macros/src/` for patterns to follow
4. Reuse `specialize.ts` infrastructure for inlining
5. Build AST with `ts.factory`, not code strings (see CLAUDE.md for the exception list)
6. Add tests in `tests/` directory
7. Update docs if user-facing

## When Adding Packages

1. Always declare `devDependencies` — don't rely on hoisting (`vitest`, `typescript`, etc.)
2. Create `vitest.config.ts` with a project name matching the package name
3. Add JSDoc comments on every exported type, interface, and function
4. All imports must be at the top of the file — no mid-file imports
5. Re-export everything from `index.ts` — including derived operations
6. Don't export dead code — if a type has no instances, don't export it

## Test Skips

Every disabled test must carry a **reason and a tracking reference** — a GitHub
issue (`#123`), a PEP (`PEP-049`), or an `issues/…` URL. This applies to
`describe/it/test.skip`, `.todo`, `.fails`, and `xit`/`xdescribe`. The reference
must sit on the same line as the skip or within the 3 lines above it (for
multi-line calls, the title line just below counts). A "temporarily skipped,
no owner" test is how a suite rots — if it can't be fixed now, it gets an issue.

- Put the whole-suite reason in the file header **and** skip at the outermost
  `describe.skip` so one documented skip covers the suite (see
  `tests/red-team-mapper.test.ts`, blocked on #9).
- Prefer `it.fails` over `it.skip` for a known bug you want to keep reproducing —
  it runs, stays green while the bug exists, and flips red when fixed, prompting
  the flip to `it` (see the `#19` case in `tests/source-map-unicode.test.ts`).
- Conditional gates (`skipIf(...)`, `runIf(...)`) and empty-body placeholder
  skips (`it.skip("…", () => {})`, e.g. a quarantine list keyed on a path) are
  not naked skips and are exempt.

CI enforces this in the **Lint & Typecheck** job via `pnpm run check:skips`
(`scripts/check-test-skips.mjs`). Run it locally before pushing.

### Temporary code

A migration warning, a deprecated name or a shim carries a comment with the release it must be gone from:
`// remove-in 0.7.0: TS9054 and its fix`. The release step fails while code marked for that release is still there, and
`tests/removals.test.ts` fails on a `@deprecated` without a marker. See `CLAUDE.md`, "Temporary code says when it goes".

## Playground & Examples

The interactive playground at `/playground` runs the typesugar transformer in-browser via `@typesugar/playground`. Runtime `@typesugar/*` packages are bundled as an IIFE (`packages/playground/dist/runtime.global.js`) and injected into the sandbox iframe, so `import { Some } from "@typesugar/fp"` works at runtime.

### Playground examples

Examples live in `docs/examples/<module>/<name>.ts` and are auto-discovered at build time by `docs/.vitepress/components/playground-examples.ts` using Vite's `import.meta.glob`.

**File format:**

```typescript
//! Example Title
//! Short description

import "typesugar/required";
import { ... } from "@typesugar/fp";

console.log(...);
```

- First `//!` → name in dropdown. Second `//!` → description tooltip.
- Directory name → group label (mapped via `GROUP_META` in `playground-examples.ts`).
- Keep examples runnable — use `console.log()` to produce visible output.

### Adding a runtime package to the playground

If you add a new `@typesugar/*` package with runtime exports:

1. Add an import + `register()` call in `packages/playground/src/runtime-entry.ts`
2. Add type declarations in the `setupTypeDeclarations()` function in `Playground.vue`
3. Add at least one example in `docs/examples/<module>/`

---

## Quick Lookup: "I Need To..."

| Need                           | Use                                                                      | Location                                                  |
| ------------------------------ | ------------------------------------------------------------------------ | --------------------------------------------------------- |
| Inline a method body           | `inlineMethod(ctx, method, callArgs)`                                    | `packages/macros/src/specialize.ts`                       |
| Define an expression macro     | `defineExpressionMacro({ name, module, expand })` (returns it)           | `packages/core/src/registry.ts`                           |
| Define an attribute macro      | `defineAttributeMacro({ name, module, validTargets, expand })`           | `packages/core/src/registry.ts`                           |
| Define a derive macro          | `defineDeriveMacro({ name, module, expand })`                            | `packages/core/src/registry.ts`                           |
| Register macros                | `globalRegistry.register(m)`, `registerMacros(globalRegistry, ...ms)`    | `packages/core/src/registry.ts`                           |
| Build AST nodes                | `ctx.factory.create*` (`ts.factory`)                                     | TypeScript API                                            |
| Create AST from code string    | `ctx.parseExpression(code)` — exception list only, see CLAUDE.md         | `packages/core/src/context.ts`                            |
| Create AST with splicing       | `` quote(ctx)`...` ``, `` quoteStatements(ctx)`...` ``                   | `packages/macros/src/quote.ts`                            |
| Get type information           | `ctx.typeChecker`, `ctx.getTypeOf(node)`, `ctx.getTypeString(node)`      | `packages/core/src/context.ts`                            |
| Evaluate at compile time       | `ctx.evaluate(node)`, `ctx.isComptime(node)`                             | `packages/core/src/context.ts`                            |
| Report compile error           | `ctx.reportError(node, message)`                                         | `packages/core/src/context.ts`                            |
| Generate unique names          | `ctx.generateUniqueName(prefix)`                                         | `packages/core/src/context.ts`                            |
| Safe reference (hygiene)       | `ctx.safeRef(symbol, from)`                                              | `packages/core/src/context.ts`                            |
| Resolve typeclass instances    | `resolveInstance()`, `findInstanceInScopeByName()`, `instanceScanner`    | `packages/macros/src/instance-resolver.ts`                |
| Mark function as extension     | `/** @extension */` on a function, `const` object or namespace           | `packages/macros/src/extension.ts`                        |
| Extract type metadata (derive) | `extractTypeInfo(ctx, node)`                                             | `packages/transformer-core/src/macro-helpers.ts`          |
| Detect discriminated unions    | `tryExtractSumType(ctx, target)`                                         | `packages/macros/src/typeclass.ts`                        |
| Define pattern-based macro     | `defineSyntaxMacro(name, options, module)`                               | `packages/macros/src/syntax-macro.ts`                     |
| Define custom derive (simple)  | `defineCustomDerive(name, callback, { module })`                         | `packages/macros/src/custom-derive.ts`                    |
| Chain macro transformations    | `pipeline(name, module).pipe(...).build()`                               | `packages/core/src/pipeline.ts`                           |
| Read config values             | `config.get(path)`, `config.evaluate(condition)`                         | `packages/core/src/config.ts`                             |
| Include file at compile time   | `includeStr()`, `includeJson()`                                          | `packages/macros/src/include.ts`                          |
| Assert at compile time         | `staticAssert(cond, msg)`                                                | `packages/macros/src/static-assert.ts`                    |
| Make a type usable in `seq:`   | `/** @impl FlatMap<F> */` instance with a `@do-methods` JSDoc tag        | `packages/std/src/typeclasses/flatmap-instances.ts`       |
| Use do-notation for monads     | `seq: { x << ... } yield: { ... }` + `import "@typesugar/std/syntax/do"` | `packages/std/src/macros/let-yield.ts`                    |
| Check if node is opted out     | `isInOptedOutScope(sourceFile, node, tracker, feature?)`                 | `packages/core/src/resolution-scope.ts`                   |
| Get import suggestions         | `getSuggestionsForSymbol(name)`, `getSuggestionsForMethod(name)`         | `packages/core/src/import-suggestions.ts`                 |
| Emit rich diagnostic           | `DiagnosticBuilder(descriptor, sourceFile, emitter).at(node).emit()`     | `packages/core/src/diagnostics.ts`                        |
| Register an @opaque type       | `/** @opaque UnderlyingType */` on interface                             | `packages/macros/src/opaque.ts`                           |
| Look up type rewrite entry     | `getTypeRewriteForType(program, type)` (by declaration, never by name)   | `packages/core/src/type-rewrite-registry.ts`              |
| Derive type rewrites           | `registerTypeRewriteProvider(provider)`; built-ins in transformer-core   | `packages/transformer-core/src/type-rewrite-providers.ts` |
| Check diagnostic suppression   | `evaluateDiagnosticSuppression(diagnostic, checker, sourceFile)`         | `packages/core/src/diagnostic-suppression.ts`             |
| Work on match exhaustiveness   | `analyzeScrutineeType()`, `isAllPureLiteralArms()`, `ScrutineeAnalysis`  | `packages/std/src/macros/match.ts`                        |
| Write fluent pattern match     | `match(v).case(...).if(...).then(...).else(...)`                         | `packages/std/src/macros/match.ts`                        |

---

## Deep Reference

For detailed documentation beyond this overview:

- **Macro authoring** (MacroContext API, macro kinds, quasiquoting, built-in macros, transformer): see the `macro-authoring` skill
- **Compilation pipeline**: [docs/architecture.md](docs/architecture.md)
- **Design philosophy**: [PHILOSOPHY.md](PHILOSOPHY.md)
- **Code quality**: `.cursor/rules/code-quality-checklist.mdc`
- **HKT conventions**: `.cursor/rules/hkt-conventions.mdc`
- **Zero-cost guidelines**: `.cursor/rules/zero-cost-guidelines.mdc`

## Builds are cached across checkouts

`pnpm build` in a package takes its `dist` from a cache in your home folder when any checkout on the machine has built the
same inputs (`scripts/build-cached.mjs`). `TYPESUGAR_BUILD_CACHE=0` builds it afresh. CI never uses the cache.

Tests in other packages use a package's `dist`. Run locally from the root, a test that loads a package whose sources
changed since its build stops and says so (`scripts/source-stamp.mjs`).
