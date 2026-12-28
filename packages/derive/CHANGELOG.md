# @typesugar/derive

## 0.4.1

### Patch Changes

- Updated dependencies [abe0381]
- Updated dependencies [24501d1]
- Updated dependencies [71fb846]
- Updated dependencies [643ed99]
- Updated dependencies [34976a2]
- Updated dependencies [832779e]
- Updated dependencies [296e9d4]
- Updated dependencies [1709379]
- Updated dependencies [43bbf0d]
- Updated dependencies [716f13c]
- Updated dependencies [7a99794]
- Updated dependencies [7a99794]
- Updated dependencies [b6373a1]
- Updated dependencies [3d59791]
- Updated dependencies [0d73ec4]
- Updated dependencies [8663db1]
- Updated dependencies [4ecb6ed]
- Updated dependencies [7038d55]
- Updated dependencies [6e4e51d]
- Updated dependencies [5258306]
- Updated dependencies [5648e7a]
- Updated dependencies [60f5ab2]
- Updated dependencies [827cc28]
- Updated dependencies [396ed76]
- Updated dependencies [58290bb]
- Updated dependencies [3ec1d3f]
- Updated dependencies [ed0eab2]
- Updated dependencies [8017aff]
- Updated dependencies [8dd3279]
- Updated dependencies [b560516]
- Updated dependencies [93ecfd1]
- Updated dependencies [8bc6964]
- Updated dependencies [f34af40]
- Updated dependencies [c5d59a0]
- Updated dependencies [f203f40]
- Updated dependencies [a823361]
- Updated dependencies [ba35b8b]
- Updated dependencies [0ec06cf]
- Updated dependencies [480a070]
- Updated dependencies [1efecb3]
- Updated dependencies [c4cedd3]
- Updated dependencies [8b0ab20]
- Updated dependencies [7a99794]
- Updated dependencies [0adc945]
- Updated dependencies [ab0188c]
- Updated dependencies [df37fd6]
- Updated dependencies [94b44fd]
- Updated dependencies [8e7c413]
- Updated dependencies [d6bb5ef]
- Updated dependencies [adb476f]
- Updated dependencies [db1e227]
- Updated dependencies [38e448b]
- Updated dependencies [76c64d3]
- Updated dependencies [7a99794]
- Updated dependencies [af4d59a]
- Updated dependencies [768654d]
- Updated dependencies [6de3d71]
- Updated dependencies [ab9df75]
  - @typesugar/macros@0.6.0
  - @typesugar/std@0.6.0

## 0.4.0

### Minor Changes

- 4809b5a: **Breaking:** `@typesugar/typeclass`, `@typesugar/derive` and `@typesugar/reflect` no longer export macro definitions and macro-authoring helpers. Import these from `@typesugar/macros` instead:
  - from `typeclass`: `typeclassAttribute`, `implAttribute`, `summonMacro`, `derivedMacro`, `extendMacro`, `tryExtractSumType`, `instanceVarName`, `registerHKTExpansion`
  - from `derive`, functions: `createDerivedFunctionName`, `defineCustomDerive`, `defineCustomDeriveAst`, `defineFieldDerive`, `defineTypeFunctionDerive`, `genericDerive`, `showProduct`, `showSum`, `eqProduct`, `eqSum`, `ordProduct`, `hashProduct`, `deriveShowViaGeneric`, `deriveEqViaGeneric`, `registerGenericDerivation`, `stdTypeclass`, `getGenericDerivation`, `hasGenericDerivation`, `tryDeriveViaGeneric`, `clearDerivationCaches`, `makePrimitiveChecker`
  - from `derive`, types: `SimpleFieldInfo`, `SimpleTypeInfo`, `Product`, `Sum`, `Field`, `Variant`, `Generic`, `Rep`, `GenericMeta`, `GenericDerivation`, `DerivationResult`, `TypeclassKey`
  - from `reflect`: `reflectAttribute`, `typeInfoMacro`, `fieldNamesMacro`, `validatorMacro`

  Importing one of the three packages no longer registers the built-in macros. A script that relied on that needs `import "@typesugar/macros"`. The transformer and the bundler plugins load them as before.

  The functions, markers and types an application uses (`summon`, `implicit`, `derive`, `Eq`, `typeInfo`, `TypeInfo`, ...) are unchanged. Importing one no longer bundles the TypeScript compiler: an app that used `implicit` from `@typesugar/typeclass` was 3.9 MB minified, and its browser bundle failed to build.

- 5734077: **Breaking:** typesugar brings its own TypeScript 6, and no longer supports TypeScript 5.9.
  - **No package has a `typescript` peer dependency.** `@typesugar/core` depends on TypeScript 6, and the other packages get core's through the new `@typesugar/typescript`. So your project's `typescript` no longer decides what typesugar checks and expands with.
  - **The editor, `tspc` and ts-loader must run TypeScript 6.** typesugar works inside the TypeScript they run. On another version it stops, with a message that says to run `npm install --save-dev typescript@6`. 5.9 would have been read wrongly: 6.0 renumbered the compiler's type flags.
  - **A project on 5.9 is now checked as TypeScript 6 checks it.** 6.0 changed some defaults: `strict` is on, and `types` is empty, so list the `@types` packages you need (`"types": ["node"]`).
  - `typesugar doctor` warns when the project's TypeScript isn't 6, and no longer fails when there is none.
  - `assertSupportedTypeScript` and `getUnsupportedTypeScriptReason` take a second argument, the name of the program whose TypeScript they are given.
  - `typesugar create` makes a macro package that builds with TypeScript 6, and a library without a `typescript` peer.

### Patch Changes

- Updated dependencies [212dc86]
- Updated dependencies [910025f]
- Updated dependencies [38e7db0]
- Updated dependencies [a5e2ce7]
- Updated dependencies [7a13f4a]
- Updated dependencies [d4037ca]
- Updated dependencies [937e307]
- Updated dependencies [7d789bb]
- Updated dependencies [efab3ab]
- Updated dependencies [4d317ae]
- Updated dependencies [c27d39e]
- Updated dependencies [e3736dc]
- Updated dependencies [0376a39]
- Updated dependencies [6aab7a2]
- Updated dependencies [4c79686]
- Updated dependencies [b52438e]
- Updated dependencies [d4200c6]
- Updated dependencies [d6a7b0b]
- Updated dependencies [d79ab1c]
- Updated dependencies [c31f745]
- Updated dependencies [8392a4d]
- Updated dependencies [5b7624b]
- Updated dependencies [f558a03]
- Updated dependencies [9259ad5]
- Updated dependencies [0881a6e]
- Updated dependencies [79b923d]
- Updated dependencies [1170b92]
- Updated dependencies [dcba9d5]
- Updated dependencies [95f305d]
- Updated dependencies [ff6697f]
- Updated dependencies [786af6e]
- Updated dependencies [981455c]
- Updated dependencies [67f2aa3]
- Updated dependencies [f19f2bb]
- Updated dependencies [8083918]
- Updated dependencies [c79e079]
- Updated dependencies [7d66167]
- Updated dependencies [832ce5c]
- Updated dependencies [ac08e38]
- Updated dependencies [5734077]
- Updated dependencies [0286567]
- Updated dependencies [733ea6b]
- Updated dependencies [734151c]
- Updated dependencies [9a56cad]
- Updated dependencies [5a81048]
- Updated dependencies [708df1f]
- Updated dependencies [d9e3ab6]
- Updated dependencies [8c915c3]
- Updated dependencies [8144ed6]
- Updated dependencies [2ce1845]
- Updated dependencies [890c909]
- Updated dependencies [9053698]
- Updated dependencies [bccf1db]
  - @typesugar/macros@0.5.0
  - @typesugar/std@0.5.0

## 0.3.0

### Minor Changes

- aec0c18: **Breaking:** a derivation applies to a typeclass by its declaration, not its name (PEP-060 item 13, wave 3). `@derive(X)`, `derived<X<T>>()` and `summon`'s derivation resolve `X` through the checker and pick the strategy registered for the declaring package and name, so std's derivations apply to std's typeclasses however they are imported or renamed (`import type { Eq as Equal }` with `@derive(Equal)` gives `Point.Equal`), and not to a typeclass of your own that has the same name. A decorator `@derive(X)` whose `X` names no typeclass in scope is an error that says to import it. Migration: import the typeclass (`import type { Eq } from "typesugar"` is enough), or register a derivation for your own typeclass.

  **Breaking:** `registerGenericDerivation(typeclass, strategy)` takes `{ module, name }` (the package that declares the typeclass and its declared name); a bare name throws with that hint. `getGenericDerivation`/`hasGenericDerivation` take a typeclass reference or key. `GenericDerivation.fieldTypeclass` is a `{ module, name }` key, and the new optional `dependsOn`, `rejectsFunctionFields` and `probeField` replace the derive-order, function-field and field-probe tables keyed by typeclass name. New: `stdTypeclass(name)`, `typeclassKeyOf(ref)` and `derivedTypeclassesOf(...)`. Removed: `withDerivationContext`, `companionPath`, `resolveInstanceInScopeByName`, `hasInstanceInScopeByName`, the transitive-derivation planner and the primitive-companion table; `resolveFieldInstance(ctx, typeclass, fieldType)` takes a typeclass reference and a `ts.Type` and returns `undefined` when no instance is in scope; `tryExpandGenericDerive` takes the resolved typeclass. A strategy's output that reads `TC.<member>` needs `TC` imported as a value in the derive's file (it is no longer imported from `@typesugar/macros` for you).

  **Breaking:** `@typesugar/derive`'s and `typesugar`'s markers (`Eq`, `Ord`, `Clone`, `Debug`, `Hash`, `Default`, `Json`, `TypeGuard`) are also `@typesugar/std`'s typeclasses as types, so `import { derive, Eq } from "@typesugar/derive"` serves `@derive(Eq)` and `Eq<Point>`; `@typesugar/derive` now depends on `@typesugar/std`. `Eq` and the other markers imported from `@typesugar/macros` are not typeclasses and no longer drive `@derive`.

  **Breaking:** `@verifyLaws` infers the law generator from the annotation's typeclass by declaration (std's `Eq`, `Ord`, `Semigroup`, `Monoid`, `Show`; fp's `Functor` … `Alternative`) and no longer guesses the typeclass from the variable's name (`semigroupNumber`); pass the generator explicitly otherwise. `erased<[...]>()` resolves each capability through the checker: `@typesugar/erased`'s `XCapability` or `@typesugar/std`'s `X`, imported; any other name is an error instead of a skipped warning.

  In a host that can't resolve modules (the playground), a typeclass imported from `typesugar` or `@typesugar/derive` is `@typesugar/std`'s (their typeclasses are std's). One imported from `@typesugar/fp` there derives nothing, because fp mixes its own typeclasses with std's: import `Eq`, `Ord` and `Show` from `@typesugar/std` or `typesugar`. A library `.d.ts` derive companion is identified by its own `@impl import("…").X<T>` tag, which names the package that declares the typeclass (`@impl import("@typesugar/std").Eq<Point>`, also for an `Eq` imported from `typesugar`, `@typesugar/derive` or `@typesugar/fp`). A typeclass's home package is searched for instances exported only inside a namespace (`export * as TC from "./instances"`) even when the file imports the package.

  An `@impl` instance's `Type.TC` companion takes the name its tag uses, as `@derive`'s does: with `import type { Add as AddB }`, `@impl AddB<V>` gives `V.AddB`. Instances of two same-named typeclasses from different modules each get a companion when one is renamed, and are no longer reported as ambiguous.

### Patch Changes

- Updated dependencies [aec0c18]
- Updated dependencies [1a0ade0]
- Updated dependencies [bb98960]
- Updated dependencies [7d016b3]
  - @typesugar/macros@0.4.0
  - @typesugar/std@0.4.0

## 0.2.0

### Minor Changes

- 4226c9b: Derivation and typeclass companions no longer go through tables keyed by a bare type or typeclass name (PEP-060 item 6). A derived instance reads its type's fields from that type's declaration, so a same-named type in another module that derives `Generic` no longer changes the fields it compares, and transform order no longer matters. A `@typeclass` companion (`Eq.number`) now carries the instances declared in its own file, found by type identity (aliases included), instead of a `globalThis.__typesugar_companions` table filled by name at run time. Two modules that each declare a typeclass `Eq` keep separate companions.

  **Breaking:** removed from `@typesugar/macros` (and the `@typesugar/derive` re-exports):
  - `registerGeneric`, `getGeneric`, `registerGenericMeta`, `getGenericMeta` and `canDeriveViaGeneric`. `deriveShowViaGeneric(generic, typeName, fieldShows, fieldNames)` and `deriveEqViaGeneric(generic, fieldEqs, fieldNames?)` now take the `Generic` instance itself (for example the `genericPoint` that `@derive(Generic)` generates) as their first argument.
  - `registerInstanceWithMeta`. Declare the instance as `export const eqX: Eq<X> = ...` in the file that declares the `@typeclass`, and the companion picks it up.
  - `kindParamRegistry` and `KindParamInfo`, which nothing read.
  - The coverage module: `registerPrimitive`, `hasPrimitive`, `getPrimitivesFor`, `checkCoverage`, `validateCoverageOrError`, `configureCoverage`, `getCoverageConfig` and their types. The pipeline never called it; derivation checks field instances itself.

- e91b2d9: **Breaking:** every package now requires Node `>=22.12` (was `>=20`). Loading `typesugar.config.*` already needed `process.getBuiltinModule` (Node 20.16+), and CI only tests Node 22. Decided in PEP-060 D10.

### Patch Changes

- Updated dependencies [fd99d44]
- Updated dependencies [4226c9b]
- Updated dependencies [e91b2d9]
- Updated dependencies [56218cb]
- Updated dependencies [fbd2c2e]
- Updated dependencies [7b0d998]
- Updated dependencies [11bee67]
- Updated dependencies [b2d8aa4]
  - @typesugar/macros@0.3.0

## 0.1.2

### Patch Changes

- 89c895b: Package descriptions: the umbrella package uses the project tagline;
  `@typesugar/typeclass` no longer claims auto-derivation (instances come from
  `@derive` and `derived()`); `@typesugar/derive` says it is the `@derive` macros;
  `@typesugar/lsp-common` describes the language-service helpers it holds, not the
  removed LSP server.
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

- Updated dependencies [e92220f]
- Updated dependencies [f086b8b]
- Updated dependencies [612112b]
- Updated dependencies [4d4ce68]
- Updated dependencies [9bcb9d8]
- Updated dependencies [0e0fe90]
- Updated dependencies [f8dcade]
- Updated dependencies [3400d8c]
- Updated dependencies [fae35e9]
- Updated dependencies [f3c8949]
- Updated dependencies [a7158b3]
- Updated dependencies [ec2188f]
- Updated dependencies [81f31db]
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
- Updated dependencies [eb77b03]
- Updated dependencies [810833a]
- Updated dependencies [c60519f]
- Updated dependencies [4ca9f31]
- Updated dependencies [0435dc6]
- Updated dependencies [413f98f]
- Updated dependencies [bec2d2b]
- Updated dependencies [fbf4ef1]
- Updated dependencies [8b4060d]
- Updated dependencies [75f1968]
- Updated dependencies [e016c8d]
- Updated dependencies [624d80a]
- Updated dependencies [810c4d8]
- Updated dependencies [e0ba26b]
- Updated dependencies [4b0d84d]
- Updated dependencies [76af80e]
- Updated dependencies [ac891d1]
- Updated dependencies [c7fb29f]
- Updated dependencies [508c7d3]
- Updated dependencies [eb6e5a8]
- Updated dependencies [6659c44]
- Updated dependencies [f4ffc81]
- Updated dependencies [b893cb6]
- Updated dependencies [914817e]
- Updated dependencies [851809b]
- Updated dependencies [be347df]
- Updated dependencies [e97d2d1]
- Updated dependencies [1d81282]
- Updated dependencies [05dbbcb]
- Updated dependencies [dade880]
- Updated dependencies [d0392e0]
- Updated dependencies [babbb30]
- Updated dependencies [a591082]
- Updated dependencies [ffd9d40]
- Updated dependencies [4f6ad83]
- Updated dependencies [928566a]
- Updated dependencies [63bf193]
- Updated dependencies [98adbea]
- Updated dependencies [48b621b]
- Updated dependencies [57d76a1]
- Updated dependencies [053978c]
- Updated dependencies [8aaf40f]
- Updated dependencies [76672a0]
- Updated dependencies [c56886c]
- Updated dependencies [ab72bde]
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
- Updated dependencies [d7b3911]
- Updated dependencies [e40c7e3]
- Updated dependencies [0c9202a]
- Updated dependencies [5cc34d9]
- Updated dependencies [8204470]
- Updated dependencies [c1e797e]
- Updated dependencies [6edd688]
- Updated dependencies [615d4c1]
  - @typesugar/macros@0.2.0

## 0.1.1

### Patch Changes

- e2cbd69: Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- First stable patch release. Fixes build crash, LSP server stability, Zed extension, and adds pipeline/position-mapper exports to transformer.
- Updated dependencies [e2cbd69]
- Updated dependencies
  - @typesugar/macros@0.1.1

## 0.1.1-rc.0

### Patch Changes

- Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- Updated dependencies
  - @typesugar/macros@0.1.1-rc.0
