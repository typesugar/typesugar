# @typesugar/testing

## 0.2.1

### Patch Changes

- Updated dependencies [aec0c18]
- Updated dependencies [bb98960]
- Updated dependencies [7d016b3]
  - @typesugar/core@0.4.0
  - @typesugar/macros@0.4.0
  - @typesugar/type-system@0.2.1

## 0.2.0

### Minor Changes

- e91b2d9: **Breaking:** every package now requires Node `>=22.12` (was `>=20`). Loading `typesugar.config.*` already needed `process.getBuiltinModule` (Node 20.16+), and CI only tests Node 22. Decided in PEP-060 D10.

### Patch Changes

- fd99d44: Extension methods, specialization instances and Result algebras are found by declaration, not by name (PEP-060 D2).
  - `@extension` methods are import-scoped: a file gets one by importing the function (a renamed import renames the method: `import { clamp as clip }` → `(42).clip(0, 10)` is `clip(42, 0, 10)`), by importing an object with the `@extension` tag (PEP-064), or by declaring it itself with `@extension`. Same-file declarations are read from the declaration and checked by symbol identity at the call, and the receiver is matched by the first parameter's type, not by a type-name string. Nothing is registered process-wide, and compiled output no longer carries `__typesugar_registerExtension` calls. `registerExtensions()` / `registerExtension()` (deprecated) work only in the file that calls them, for a value declared there.
  - Specialization instance methods are cached by the instance's declaration only.
  - Result algebras and sources are registered under the declarations they target, so two with the same `name` no longer replace each other.
  - A reference a macro emits at a call site means the declaration it was resolved to, even where a parameter or local of the same name shadows it there: an `= implicit()` fill-in, `summon<TC<T>>()`, and `extend(x).m()` (to a typeclass instance or an `@extension` function) use a protected alias in that case (an aliased import for an imported binding, a module-level `const __name_tsN__ = name;` after a same-file declaration). Before, the shadowing local was passed or called. New `MacroContext.referenceModuleBinding(name, at)` builds such references.
  - `registerExtension()` / `registerExtensions()` are typesugar's macros only when the callee resolves to typesugar's export (renamed imports included). Another library's function of that name is called as written; before, it was erased and its import dropped.

  **Breaking:** removes `standaloneExtensionRegistry`, `registerStandaloneExtensionEntry`, `findStandaloneExtension(s)`, `getStandaloneExtensionsForType`, `getAllStandaloneExtensions`, `withStandaloneExtensionFile`, `clearStandaloneExtensionsForFile`, `StandaloneExtensionEntry` (core and macros), `createRegistrationCall` and `isRegistryExtensionCalleeBound` (macros), and `getInstanceMethods`, `isRegisteredInstance`, `getRegisteredInstanceNames` and `getInstanceOrIntrinsicMethods` (macros). `registerInstanceMethodsFromAST(declaration, brand, methods)` now takes the declaration first and no name or program. An unmarked same-file function named after a method is no longer an extension. Re-registering a Result algebra now replaces only one with the same target declarations.

- Updated dependencies [5be714d]
- Updated dependencies [12e2681]
- Updated dependencies [fd99d44]
- Updated dependencies [4226c9b]
- Updated dependencies [e91b2d9]
- Updated dependencies [56218cb]
- Updated dependencies [fbd2c2e]
- Updated dependencies [914eeb4]
- Updated dependencies [7b0d998]
- Updated dependencies [12e2681]
- Updated dependencies [11bee67]
- Updated dependencies [b2d8aa4]
  - @typesugar/core@0.3.0
  - @typesugar/macros@0.3.0
  - @typesugar/type-system@0.2.0

## 0.1.2

### Patch Changes

- de93aa3: Macros inside `assert(...)` expand. The argument used to be instrumented before the macros in
  it ran, so `assert(showAll(xs, summon<Show<number>>()) === "…")` compiled to
  `(values[i] = summon)()` and threw "summon() must be processed by the typesugar transformer" at
  run time, and `extend(x).m()` / extension methods inside it were skipped. Expression macros can
  now set `expandArgumentsFirst: true` to receive their arguments already expanded; `assert` does,
  and instruments the expanded expression (the diagram still shows the values of the parts of the
  source the expansion kept).
- b8d6753: `forAll(...)`'s expansion keeps its arguments' contextual types. It bound the generator, count and
  property to consts, so an unannotated parameter (`forAll((seed) => seed * 2, (value) => …)`) lost
  the type `forAll`'s signature gave it, and `typesugar check --strict` reported TS7006 for each. The
  arguments are now passed to a generic function typed like `forAll`'s own signature; each is still
  evaluated once, in order.
- ab72bde: PEP-058 Wave 1: declare `engines.node >=20` on all published packages and enable npm provenance attestations in the release pipeline.
- 93ea406: PEP-060 item 1: support TypeScript 6, reject TypeScript 7 with one clear error
  - **Peer range is now `typescript >=5.9.0 <7.0.0`** on every package (was
    `>=5.0.0 <6.0.0`). TypeScript 6.0.x still has the JavaScript compiler API typesugar
    is built on; TypeScript 7 (`typescript@latest` since 7.0) does not. The floor
    moved up from 5.0 because older releases were measured to break: before 5.5,
    Node's ESM loader sees none of TypeScript's named exports, so the CLI and the
    Vite plugin crash on their first `ts.*` access (5.0–5.3 also lack
    `checker.isTypeAssignableTo` and other APIs typesugar calls); 5.5–5.8 lack
    `checker.getNonPrimitiveType()`, so `@impl X<object>` instances never resolve.
    5.9.3 and 6.0.3 build, type-check and pass the core, transformer-core, macros,
    transformer, std and fp suites. The `library` and `macro-plugin` templates that
    `typesugar create` copies peer the same range, and all three templates now
    install `typescript ^5.9.3`.
  - **`typescript` is now an optional peer** of the packages whose runtime `.` entry
    never loads it: codec, collections, contracts, erased, fp, fusion, mapper, parser,
    strings, testing, units, validate and the `typesugar` umbrella. Their `./macros`
    entries still need TypeScript at build time. `check:runtime-purity` now fails if a
    package with an optional peer loads `typescript` from its `.` entry, directly or
    through a dependency.
  - **TypeScript version guard.** `@typesugar/core` exports `assertSupportedTypeScript`,
    `getUnsupportedTypeScriptReason`, `UnsupportedTypeScriptError`,
    `SUPPORTED_TYPESCRIPT_RANGE` and `TYPESCRIPT_SUPPORT_URL`. `@typesugar/macros` runs
    it first thing at load, and the transformer (pipeline, ts-patch factory, and the
    language-service plugin, which checks tsserver's own TypeScript), `transformCode`,
    unplugin, the LSP server and the ESLint processors call it before their first
    compiler-API access. On TypeScript 7 they all stop with
    `[typesugar] TypeScript 7.0.2 is not supported: TypeScript 7 removed the JavaScript
compiler API that typesugar's transformer needs. Install typescript@6 (or 5.9+) as a
devDependency for typesugar (npm i -D typescript@6); see
https://typesugar.org/getting-started/troubleshooting#typescript-7` instead of an
    opaque `Cannot read properties of undefined (reading 'ES2022')`. TypeScript older
    than 5.9, or a module missing `ts.factory` / `ts.createProgram`, is rejected the
    same way.

- e0694af: `assert(p === q)` on a type with an `Eq` operator printed an empty diagram
  (`__powerAssertFail("p === q", [], …)`): the operator rewrite passes copies of
  the operands, which have no source position, so nothing was recorded. A copy
  is now drawn at the column of the source expression it copies, so the diagram
  shows `p` and `q`. That includes an in-file instance whose method is inlined
  (`p.x === q.x`): an inlined argument keeps its link to the caller's source
  node when that node is in the file being transformed.
- Updated dependencies [e92220f]
- Updated dependencies [f086b8b]
- Updated dependencies [612112b]
- Updated dependencies [de93aa3]
- Updated dependencies [e3065ec]
- Updated dependencies [4d4ce68]
- Updated dependencies [9bcb9d8]
- Updated dependencies [0e0fe90]
- Updated dependencies [f8dcade]
- Updated dependencies [3400d8c]
- Updated dependencies [fae35e9]
- Updated dependencies [f3c8949]
- Updated dependencies [3709f72]
- Updated dependencies [2543157]
- Updated dependencies [a7158b3]
- Updated dependencies [c5ebf64]
- Updated dependencies [ec2188f]
- Updated dependencies [d79d995]
- Updated dependencies [81f31db]
- Updated dependencies [0b5bcf8]
- Updated dependencies [a070a0c]
- Updated dependencies [01a547c]
- Updated dependencies [34850dc]
- Updated dependencies [291dc90]
- Updated dependencies [5f9af12]
- Updated dependencies [d3243f9]
- Updated dependencies [2694138]
- Updated dependencies [3ae83a6]
- Updated dependencies [7340c04]
- Updated dependencies [8f533b0]
- Updated dependencies [7d84596]
- Updated dependencies [592d66b]
- Updated dependencies [3460709]
- Updated dependencies [aa8c52f]
- Updated dependencies [eb77b03]
- Updated dependencies [810833a]
- Updated dependencies [c60519f]
- Updated dependencies [4ca9f31]
- Updated dependencies [0435dc6]
- Updated dependencies [413f98f]
- Updated dependencies [bec2d2b]
- Updated dependencies [fbf4ef1]
- Updated dependencies [8b4060d]
- Updated dependencies [a6584d7]
- Updated dependencies [75f1968]
- Updated dependencies [e016c8d]
- Updated dependencies [c9a1e3e]
- Updated dependencies [624d80a]
- Updated dependencies [810c4d8]
- Updated dependencies [e0ba26b]
- Updated dependencies [4b0d84d]
- Updated dependencies [76af80e]
- Updated dependencies [977888e]
- Updated dependencies [ac891d1]
- Updated dependencies [c7fb29f]
- Updated dependencies [508c7d3]
- Updated dependencies [283fe78]
- Updated dependencies [d7d6236]
- Updated dependencies [eb6e5a8]
- Updated dependencies [6659c44]
- Updated dependencies [f4ffc81]
- Updated dependencies [0780883]
- Updated dependencies [b893cb6]
- Updated dependencies [914817e]
- Updated dependencies [2252df8]
- Updated dependencies [851809b]
- Updated dependencies [be347df]
- Updated dependencies [e97d2d1]
- Updated dependencies [1d81282]
- Updated dependencies [05dbbcb]
- Updated dependencies [8b0526f]
- Updated dependencies [6f70351]
- Updated dependencies [dade880]
- Updated dependencies [d0392e0]
- Updated dependencies [babbb30]
- Updated dependencies [a591082]
- Updated dependencies [ffd9d40]
- Updated dependencies [2b2fda8]
- Updated dependencies [c30101d]
- Updated dependencies [4f6ad83]
- Updated dependencies [928566a]
- Updated dependencies [d8f810b]
- Updated dependencies [63bf193]
- Updated dependencies [98adbea]
- Updated dependencies [48b621b]
- Updated dependencies [563e46b]
- Updated dependencies [57d76a1]
- Updated dependencies [053978c]
- Updated dependencies [8aaf40f]
- Updated dependencies [76672a0]
- Updated dependencies [c56886c]
- Updated dependencies [ab72bde]
- Updated dependencies [a252187]
- Updated dependencies [2fb4b62]
- Updated dependencies [93ea406]
- Updated dependencies [e0694af]
- Updated dependencies [3e05585]
- Updated dependencies [95b6631]
- Updated dependencies [f471698]
- Updated dependencies [5da6803]
- Updated dependencies [331ff21]
- Updated dependencies [51a72ca]
- Updated dependencies [616d213]
- Updated dependencies [dca9c00]
- Updated dependencies [cf7c08b]
- Updated dependencies [d7b3911]
- Updated dependencies [e40c7e3]
- Updated dependencies [2f1744b]
- Updated dependencies [5d86014]
- Updated dependencies [0c9202a]
- Updated dependencies [5cc34d9]
- Updated dependencies [8204470]
- Updated dependencies [c1e797e]
- Updated dependencies [6edd688]
- Updated dependencies [615d4c1]
  - @typesugar/core@0.2.0
  - @typesugar/macros@0.2.0
  - @typesugar/type-system@0.1.2

## 0.1.1

### Patch Changes

- e2cbd69: Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- First stable patch release. Fixes build crash, LSP server stability, Zed extension, and adds pipeline/position-mapper exports to transformer.
- Updated dependencies [e2cbd69]
- Updated dependencies
  - @typesugar/core@0.1.1
  - @typesugar/macros@0.1.1
  - @typesugar/type-system@0.1.1

## 0.1.1-rc.0

### Patch Changes

- Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- Updated dependencies
  - @typesugar/core@0.1.1-rc.0
  - @typesugar/macros@0.1.1-rc.0
  - @typesugar/type-system@0.1.1-rc.0
