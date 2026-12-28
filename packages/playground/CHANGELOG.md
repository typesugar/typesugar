# @typesugar/playground

## 0.3.0

### Minor Changes

- 7c321b9: A call that isn't specialized (TS9602) is information now, not a warning. The code is right and there is usually nothing to change, so `build`, `check`, `run`, `watch`, the bundler plugins, `node --import typesugar/register` and `tsc` with ts-patch don't report it. `typesugar expand` prints it, and the editor shows it as a hint at the call. If `tsc` with ts-patch failed only because of TS9602, it passes now.
  - It isn't reported for a parameter that takes no instance, such as in `console.log(ordNumber)` or `Object.hasOwn(fields, key)`.
  - `// @no-specialize-warn` is removed. There is no warning to turn off, and one left in your code does nothing. `// @no-specialize` works as before.
  - The rule is for every diagnostic of severity `info`, a macro's own too: `expand` and the editor show it, and a build doesn't. It was reported as a warning.
  - For code that uses the API: `severity` of a `TransformDiagnostic` can be `"info"`, `onDiagnostic` isn't called for information, and `createMacroTestContext`'s `warnings` don't include it.

### Patch Changes

- Updated dependencies [abe0381]
- Updated dependencies [24501d1]
- Updated dependencies [09dfd19]
- Updated dependencies [71fb846]
- Updated dependencies [19fb012]
- Updated dependencies [044ed5c]
- Updated dependencies [643ed99]
- Updated dependencies [34976a2]
- Updated dependencies [832779e]
- Updated dependencies [f89bf7f]
- Updated dependencies [660dbac]
- Updated dependencies [6c9cd59]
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
- Updated dependencies [e7a6b2b]
- Updated dependencies [d14b802]
- Updated dependencies [d14b802]
- Updated dependencies [7a99794]
- Updated dependencies [a710466]
- Updated dependencies [4ecb6ed]
- Updated dependencies [5f68c3a]
- Updated dependencies [7038d55]
- Updated dependencies [6e4e51d]
- Updated dependencies [5258306]
- Updated dependencies [3a4aa4e]
- Updated dependencies [5648e7a]
- Updated dependencies [dda3410]
- Updated dependencies [60f5ab2]
- Updated dependencies [827cc28]
- Updated dependencies [396ed76]
- Updated dependencies [58290bb]
- Updated dependencies [44d10ad]
- Updated dependencies [51a402e]
- Updated dependencies [3ec1d3f]
- Updated dependencies [ed0eab2]
- Updated dependencies [8017aff]
- Updated dependencies [8dd3279]
- Updated dependencies [b560516]
- Updated dependencies [9c3cee9]
- Updated dependencies [21a5737]
- Updated dependencies [93ecfd1]
- Updated dependencies [8bc6964]
- Updated dependencies [f34af40]
- Updated dependencies [c5d59a0]
- Updated dependencies [f203f40]
- Updated dependencies [a823361]
- Updated dependencies [ba35b8b]
- Updated dependencies [25c9044]
- Updated dependencies [0ec06cf]
- Updated dependencies [480a070]
- Updated dependencies [916080b]
- Updated dependencies [1efecb3]
- Updated dependencies [e5761c2]
- Updated dependencies [c4cedd3]
- Updated dependencies [8b0ab20]
- Updated dependencies [7a99794]
- Updated dependencies [0adc945]
- Updated dependencies [ab0188c]
- Updated dependencies [df37fd6]
- Updated dependencies [94b44fd]
- Updated dependencies [077a996]
- Updated dependencies [8e7c413]
- Updated dependencies [ba35b8b]
- Updated dependencies [ccc9efe]
- Updated dependencies [d6bb5ef]
- Updated dependencies [adb476f]
- Updated dependencies [db1e227]
- Updated dependencies [b7f2279]
- Updated dependencies [38e448b]
- Updated dependencies [76c64d3]
- Updated dependencies [7a99794]
- Updated dependencies [be44101]
- Updated dependencies [af4d59a]
- Updated dependencies [7c321b9]
- Updated dependencies [210ad31]
- Updated dependencies [768654d]
- Updated dependencies [d1fb12a]
- Updated dependencies [6de3d71]
- Updated dependencies [ab9df75]
- Updated dependencies [d936116]
- Updated dependencies [4660256]
- Updated dependencies [753858b]
  - @typesugar/core@0.6.0
  - @typesugar/macros@0.6.0
  - @typesugar/contracts@0.5.0
  - @typesugar/effect@0.5.0
  - @typesugar/testing@0.4.0
  - @typesugar/transformer-core@0.6.0
  - @typesugar/collections@0.4.0
  - @typesugar/std@0.6.0
  - @typesugar/math@0.4.0
  - @typesugar/type-system@0.4.0
  - @typesugar/fp@0.6.0
  - @typesugar/graph@0.4.0
  - @typesugar/typeclass@0.5.0
  - @typesugar/codec@0.4.0
  - @typesugar/mapper@0.3.1
  - @typesugar/validate@0.5.0
  - @typesugar/parser@0.3.1
  - @typesugar/units@0.3.1

## 0.2.3

### Patch Changes

- Updated dependencies [212dc86]
- Updated dependencies [910025f]
- Updated dependencies [38e7db0]
- Updated dependencies [a5e2ce7]
- Updated dependencies [1bac2a0]
- Updated dependencies [7a13f4a]
- Updated dependencies [d4037ca]
- Updated dependencies [937e307]
- Updated dependencies [7d789bb]
- Updated dependencies [60feef5]
- Updated dependencies [194b964]
- Updated dependencies [cbf9846]
- Updated dependencies [f9925a4]
- Updated dependencies [1c0158b]
- Updated dependencies [8637346]
- Updated dependencies [efab3ab]
- Updated dependencies [3800063]
- Updated dependencies [e256d1b]
- Updated dependencies [4d317ae]
- Updated dependencies [c27d39e]
- Updated dependencies [208aedf]
- Updated dependencies [c2a5970]
- Updated dependencies [8d098ba]
- Updated dependencies [50b73b0]
- Updated dependencies [7112bd6]
- Updated dependencies [e3736dc]
- Updated dependencies [1da235f]
- Updated dependencies [72b0ff3]
- Updated dependencies [0376a39]
- Updated dependencies [6aab7a2]
- Updated dependencies [a2919d8]
- Updated dependencies [2e2b524]
- Updated dependencies [3607681]
- Updated dependencies [729d36a]
- Updated dependencies [5d22aad]
- Updated dependencies [ef8c941]
- Updated dependencies [d790736]
- Updated dependencies [ec95ba9]
- Updated dependencies [4c79686]
- Updated dependencies [b52438e]
- Updated dependencies [d4200c6]
- Updated dependencies [4809b5a]
- Updated dependencies [d6a7b0b]
- Updated dependencies [46cb2c3]
- Updated dependencies [37a72c3]
- Updated dependencies [6012746]
- Updated dependencies [60ea5cd]
- Updated dependencies [96ae2ca]
- Updated dependencies [0b60edb]
- Updated dependencies [4578399]
- Updated dependencies [92a915d]
- Updated dependencies [f22cee9]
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
- Updated dependencies [fbebeac]
- Updated dependencies [652f376]
- Updated dependencies [ff6697f]
- Updated dependencies [786af6e]
- Updated dependencies [981455c]
- Updated dependencies [863cb2b]
- Updated dependencies [95c6292]
- Updated dependencies [67f2aa3]
- Updated dependencies [f19f2bb]
- Updated dependencies [8083918]
- Updated dependencies [97fdf11]
- Updated dependencies [62c43e6]
- Updated dependencies [c79e079]
- Updated dependencies [b3bc52c]
- Updated dependencies [7d66167]
- Updated dependencies [832ce5c]
- Updated dependencies [eab2a5f]
- Updated dependencies [fa0552e]
- Updated dependencies [ac08e38]
- Updated dependencies [5734077]
- Updated dependencies [70cfccf]
- Updated dependencies [c36effa]
- Updated dependencies [dce3090]
- Updated dependencies [607bec7]
- Updated dependencies [1734476]
- Updated dependencies [2d8a801]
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
- Updated dependencies [8c8a3b6]
- Updated dependencies [e9ed367]
- Updated dependencies [a7afab2]
- Updated dependencies [23e2753]
- Updated dependencies [6687055]
- Updated dependencies [6711327]
- Updated dependencies [bccf1db]
- Updated dependencies [a60e58a]
- Updated dependencies [a81c5b8]
- Updated dependencies [ac73e75]
  - @typesugar/macros@0.5.0
  - @typesugar/transformer-core@0.5.0
  - @typesugar/std@0.5.0
  - @typesugar/contracts@0.4.0
  - @typesugar/core@0.5.0
  - @typesugar/fp@0.5.0
  - @typesugar/testing@0.3.0
  - @typesugar/mapper@0.3.0
  - @typesugar/type-system@0.3.0
  - @typesugar/validate@0.4.0
  - @typesugar/codec@0.3.0
  - @typesugar/collections@0.3.0
  - @typesugar/effect@0.4.0
  - @typesugar/typeclass@0.4.0
  - @typesugar/graph@0.3.0
  - @typesugar/math@0.3.0
  - @typesugar/parser@0.3.0
  - @typesugar/units@0.3.0

## 0.2.2

### Patch Changes

- Updated dependencies [9d33acf]
- Updated dependencies [aec0c18]
- Updated dependencies [1a0ade0]
- Updated dependencies [bb98960]
- Updated dependencies [7d016b3]
  - @typesugar/transformer-core@0.4.0
  - @typesugar/core@0.4.0
  - @typesugar/macros@0.4.0
  - @typesugar/std@0.4.0
  - @typesugar/fp@0.4.0
  - @typesugar/validate@0.3.1
  - @typesugar/codec@0.2.1
  - @typesugar/contracts@0.3.1
  - @typesugar/effect@0.3.1
  - @typesugar/graph@0.2.1
  - @typesugar/mapper@0.2.1
  - @typesugar/math@0.2.1
  - @typesugar/parser@0.2.1
  - @typesugar/testing@0.2.1
  - @typesugar/type-system@0.2.1
  - @typesugar/units@0.2.1
  - @typesugar/typeclass@0.3.1
  - @typesugar/collections@0.2.1

## 0.2.1

### Patch Changes

- Updated dependencies [5be714d]
- Updated dependencies [12e2681]
- Updated dependencies [7ecb469]
- Updated dependencies [12e2681]
- Updated dependencies [fd99d44]
- Updated dependencies [37c8744]
- Updated dependencies [4226c9b]
- Updated dependencies [b722c99]
- Updated dependencies [e91b2d9]
- Updated dependencies [56218cb]
- Updated dependencies [fbd2c2e]
- Updated dependencies [914eeb4]
- Updated dependencies [914eeb4]
- Updated dependencies [7b0d998]
- Updated dependencies [12e2681]
- Updated dependencies [11bee67]
- Updated dependencies [b2d8aa4]
- Updated dependencies [b91b946]
  - @typesugar/core@0.3.0
  - @typesugar/effect@0.3.0
  - @typesugar/macros@0.3.0
  - @typesugar/transformer-core@0.3.0
  - @typesugar/std@0.3.0
  - @typesugar/testing@0.2.0
  - @typesugar/contracts@0.3.0
  - @typesugar/codec@0.2.0
  - @typesugar/collections@0.2.0
  - @typesugar/fp@0.3.0
  - @typesugar/graph@0.2.0
  - @typesugar/mapper@0.2.0
  - @typesugar/math@0.2.0
  - @typesugar/parser@0.2.0
  - @typesugar/type-system@0.2.0
  - @typesugar/typeclass@0.3.0
  - @typesugar/units@0.2.0
  - @typesugar/validate@0.3.0

## 0.2.0

### Minor Changes

- b6a5211: PEP-047: Remove the `@typesugar/preprocessor` package

  The lexical preprocessor is gone. HKT type-syntax (`F<A>` → `Kind<F, A>`) is now
  handled solely by the AST-based rewriter in `@typesugar/transformer`
  (`rewriteHKTTypeReferences`), which the type-checker path already used.
  - **`@typesugar/playground`** (breaking): the `preprocess` / `preprocessOnly` /
    `preprocessCode` exports were removed. Use `transform()` — macro expansion runs
    the HKT rewrite internally.
  - **`@typesugar/transformer`**: CLI build/run/preprocess now call the AST
    rewriter; `RawSourceMap` is imported from `@typesugar/core`.
  - **`@typesugar/eslint-plugin`**: the processor uses the AST rewriter instead of
    the preprocessor.
  - **`@typesugar/lsp-server`, `unplugin-typesugar`**: dropped the unused
    `@typesugar/preprocessor` dependency.
  - **Behavior drop:** the preprocessor's `Kind<TypeF, A>` → concrete `Type<A>`
    resolution is removed (it was unused on the `.ts` path); `Kind<…>` relies on
    the `Kind` type's own instantiation, as the type-checker path already did.

### Patch Changes

- 563e46b: PEP-052 Wave 6: resolution-free operator/method syntax-marker fallback,
  closing the gap for hosts (the browser playground) that cannot resolve
  modules via the checker.
  - NEW: `@typesugar/core` exports `registerSyntaxMarkerFallback`/
    `getSyntaxMarkerFallback` — a small, provider-declared registry that lets a
    package register "this exact import specifier activates operator/method
    syntax for typeclass X" without needing real module resolution.
    `scanImportsForScope` consults it as a purely additive fallback alongside
    the existing checker-based marker discovery.
  - NEW: `@typesugar/std` registers all 21 of its syntax markers (13 method +
    8 operator) via this mechanism from its `./macros` entry; `@typesugar/fp`
    registers its one marker (`@typesugar/fp/syntax/show`) from its root `.`
    entry (fp has no separate `./macros` compile-time entry).
  - FIXED: `@typesugar/playground`'s `transform()` — the actual in-memory host
    this wave exists for — never loaded std's or fp's compile-time
    registrations at all (both were only imported for runtime values via a
    separate iframe-sandbox bundle). A playground snippet importing e.g.
    `@typesugar/std/syntax/eq/ops` could not activate Eq operator syntax.
    Fixed with two side-effect imports; verified negligible bundle-size impact.

- c56886c: PEP-054: Rename "SFINAE rules" to "diagnostic suppression rules"

  "SFINAE" borrowed C++ template-metaprogramming terminology (overload-resolution
  failure) for a mechanism that actually suppresses a TypeScript diagnostic when
  typesugar's macro transformer will resolve it at emit time — an unrelated,
  misleading analogy. Renamed throughout to `DiagnosticSuppressionRule` and its
  family.
  - **`@typesugar/core`** (breaking): `packages/core/src/sfinae.ts` and
    `sfinae-rules.ts` are renamed to `diagnostic-suppression.ts` and
    `diagnostic-suppression-rules.ts`. Every exported symbol is renamed:
    `SfinaeRule` → `DiagnosticSuppressionRule`, `SfinaeAuditEntry` →
    `DiagnosticSuppressionAuditEntry`, `SfinaeEvalResult` →
    `DiagnosticSuppressionEvalResult`, `registerSfinaeRule(Once)` →
    `registerDiagnosticSuppressionRule(Once)`, `clearSfinaeRules` →
    `clearDiagnosticSuppressionRules`, `getSfinaeRules` →
    `getDiagnosticSuppressionRules`, `getSfinaeAuditLog`/`clearSfinaeAuditLog` →
    `getDiagnosticSuppressionAuditLog`/`clearDiagnosticSuppressionAuditLog`,
    `isSfinaeAuditEnabled`/`setSfinaeAuditMode` →
    `isDiagnosticSuppressionAuditEnabled`/`setDiagnosticSuppressionAuditMode`,
    `evaluateSfinae` → `evaluateDiagnosticSuppression`. No deprecated aliases
    (pre-1.0, matching PEP-053's precedent). The `TYPESUGAR_SHOW_SFINAE`
    environment variable is renamed to `TYPESUGAR_SHOW_SUPPRESSED_DIAGNOSTICS`.
  - **`@typesugar/macros`** (breaking): `sfinae-rules.ts`/`sfinae-registration.ts`
    renamed to `diagnostic-suppression-rules.ts`/`diagnostic-suppression-registration.ts`.
    `SfinaeRegistrationOptions` → `DiagnosticSuppressionRegistrationOptions`,
    `registerAllSfinaeRules` → `registerAllDiagnosticSuppressionRules`,
    `ALL_SFINAE_RULE_NAMES` → `ALL_DIAGNOSTIC_SUPPRESSION_RULE_NAMES`. Individual
    rule creator functions (`createExtensionMethodCallRule`, etc.) are unchanged.
  - **`@typesugar/transformer`** (breaking, CLI): the `--show-sfinae` flag is
    renamed to `--show-suppressed-diagnostics`. No deprecated alias — the old
    flag is now silently ignored (typesugar's CLI does not error on unrecognized
    flags), so scripts/CI invocations using the old name will stop enabling
    audit mode without a warning. Update any tooling that passes `--show-sfinae`
    or reads `TYPESUGAR_SHOW_SFINAE`.
  - **`@typesugar/lsp-server`, `@typesugar/playground`**: internal call sites
    updated to the renamed core/macros exports; no public API changes.

  Not renamed (deliberately out of scope, see PEP-054): `type-rewrite-registry.ts`
  (a separate, correctly-named mechanism), and PEP-011/PEP-034's own historical
  titles.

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
- Updated dependencies [de93aa3]
- Updated dependencies [e3065ec]
- Updated dependencies [4d4ce68]
- Updated dependencies [9bcb9d8]
- Updated dependencies [0e0fe90]
- Updated dependencies [f8dcade]
- Updated dependencies [3400d8c]
- Updated dependencies [fae35e9]
- Updated dependencies [5d86014]
- Updated dependencies [f3c8949]
- Updated dependencies [3709f72]
- Updated dependencies [2543157]
- Updated dependencies [a7158b3]
- Updated dependencies [c5ebf64]
- Updated dependencies [ec2188f]
- Updated dependencies [2ec1797]
- Updated dependencies [d79d995]
- Updated dependencies [81f31db]
- Updated dependencies [0b5bcf8]
- Updated dependencies [a070a0c]
- Updated dependencies [16bf668]
- Updated dependencies [01a547c]
- Updated dependencies [34850dc]
- Updated dependencies [291dc90]
- Updated dependencies [5f9af12]
- Updated dependencies [d3243f9]
- Updated dependencies [2694138]
- Updated dependencies [3ae83a6]
- Updated dependencies [7340c04]
- Updated dependencies [8f533b0]
- Updated dependencies [d8d3736]
- Updated dependencies [7d84596]
- Updated dependencies [592d66b]
- Updated dependencies [3460709]
- Updated dependencies [aa8c52f]
- Updated dependencies [eb77b03]
- Updated dependencies [711454d]
- Updated dependencies [810833a]
- Updated dependencies [c60519f]
- Updated dependencies [4ca9f31]
- Updated dependencies [0435dc6]
- Updated dependencies [80d05b4]
- Updated dependencies [b8d6753]
- Updated dependencies [459807a]
- Updated dependencies [95602ac]
- Updated dependencies [a39fa2d]
- Updated dependencies [413f98f]
- Updated dependencies [456294d]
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
- Updated dependencies [9dcc681]
- Updated dependencies [4b0d84d]
- Updated dependencies [76af80e]
- Updated dependencies [977888e]
- Updated dependencies [ac891d1]
- Updated dependencies [c7fb29f]
- Updated dependencies [508c7d3]
- Updated dependencies [a5c1b85]
- Updated dependencies [283fe78]
- Updated dependencies [d7d6236]
- Updated dependencies [eb6e5a8]
- Updated dependencies [6659c44]
- Updated dependencies [0411491]
- Updated dependencies [f4ffc81]
- Updated dependencies [0780883]
- Updated dependencies [f6e9683]
- Updated dependencies [0079f40]
- Updated dependencies [f66c14f]
- Updated dependencies [b893cb6]
- Updated dependencies [4e1787c]
- Updated dependencies [f7e2283]
- Updated dependencies [2f7a375]
- Updated dependencies [945648a]
- Updated dependencies [914817e]
- Updated dependencies [2252df8]
- Updated dependencies [851809b]
- Updated dependencies [718090c]
- Updated dependencies [be347df]
- Updated dependencies [e97d2d1]
- Updated dependencies [1d81282]
- Updated dependencies [2376483]
- Updated dependencies [5d3d92a]
- Updated dependencies [05dbbcb]
- Updated dependencies [ef7164e]
- Updated dependencies [8b0526f]
- Updated dependencies [6f70351]
- Updated dependencies [dade880]
- Updated dependencies [d0392e0]
- Updated dependencies [babbb30]
- Updated dependencies [8d5b6e3]
- Updated dependencies [cb87742]
- Updated dependencies [0e5a1de]
- Updated dependencies [38a89d0]
- Updated dependencies [ef5be91]
- Updated dependencies [a591082]
- Updated dependencies [ffd9d40]
- Updated dependencies [2b2fda8]
- Updated dependencies [89c895b]
- Updated dependencies [c30101d]
- Updated dependencies [4f6ad83]
- Updated dependencies [0e2a586]
- Updated dependencies [928566a]
- Updated dependencies [d8f810b]
- Updated dependencies [63bf193]
- Updated dependencies [98adbea]
- Updated dependencies [48b621b]
- Updated dependencies [563e46b]
- Updated dependencies [57d76a1]
- Updated dependencies [e274769]
- Updated dependencies [053978c]
- Updated dependencies [8aaf40f]
- Updated dependencies [855eb1f]
- Updated dependencies [76672a0]
- Updated dependencies [c56886c]
- Updated dependencies [ab72bde]
- Updated dependencies [a252187]
- Updated dependencies [238e7d7]
- Updated dependencies [2fb4b62]
- Updated dependencies [c352805]
- Updated dependencies [56e1acf]
- Updated dependencies [4b8ef70]
- Updated dependencies [93ea406]
- Updated dependencies [e0694af]
- Updated dependencies [c3ad41c]
- Updated dependencies [3e05585]
- Updated dependencies [95b6631]
- Updated dependencies [f471698]
- Updated dependencies [5da6803]
- Updated dependencies [331ff21]
- Updated dependencies [51a72ca]
- Updated dependencies [616d213]
- Updated dependencies [dca9c00]
- Updated dependencies [e064ef7]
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
  - @typesugar/typeclass@0.2.0
  - @typesugar/transformer-core@0.2.0
  - @typesugar/std@0.2.0
  - @typesugar/fp@0.2.0
  - @typesugar/testing@0.1.2
  - @typesugar/contracts@0.2.0
  - @typesugar/validate@0.2.0
  - @typesugar/parser@0.1.2
  - @typesugar/type-system@0.1.2
  - @typesugar/effect@0.2.0
  - @typesugar/collections@0.1.2
  - @typesugar/codec@0.1.2
  - @typesugar/graph@0.1.2
  - @typesugar/mapper@0.1.2
  - @typesugar/math@0.1.2
  - @typesugar/units@0.1.2

## 0.1.1

### Patch Changes

- e2cbd69: Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- First stable patch release. Fixes build crash, LSP server stability, Zed extension, and adds pipeline/position-mapper exports to transformer.
- Updated dependencies [e2cbd69]
- Updated dependencies
  - @typesugar/core@0.1.1
  - @typesugar/macros@0.1.1
  - @typesugar/transformer-core@0.1.1
  - @typesugar/preprocessor@0.1.1
  - @typesugar/std@0.1.1
  - @typesugar/typeclass@0.1.1
  - @typesugar/fp@0.1.1
  - @typesugar/collections@0.1.1
  - @typesugar/graph@0.1.1
  - @typesugar/parser@0.1.1
  - @typesugar/codec@0.1.1
  - @typesugar/mapper@0.1.1
  - @typesugar/math@0.1.1
  - @typesugar/symbolic@0.1.1
  - @typesugar/units@0.1.1
  - @typesugar/type-system@0.1.1
  - @typesugar/contracts@0.1.1
  - @typesugar/validate@0.1.1
  - @typesugar/effect@0.1.1
  - @typesugar/testing@0.1.1

## 0.1.1-rc.0

### Patch Changes

- Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- Updated dependencies
  - @typesugar/core@0.1.1-rc.0
  - @typesugar/macros@0.1.1-rc.0
  - @typesugar/transformer-core@0.1.1-rc.0
  - @typesugar/preprocessor@0.1.1-rc.0
  - @typesugar/std@0.1.1-rc.0
  - @typesugar/typeclass@0.1.1-rc.0
  - @typesugar/fp@0.1.1-rc.0
  - @typesugar/collections@0.1.1-rc.0
  - @typesugar/graph@0.1.1-rc.0
  - @typesugar/parser@0.1.1-rc.0
  - @typesugar/codec@0.1.1-rc.0
  - @typesugar/mapper@0.1.1-rc.0
  - @typesugar/math@0.1.1-rc.0
  - @typesugar/symbolic@0.1.1-rc.0
  - @typesugar/units@0.1.1-rc.0
  - @typesugar/type-system@0.1.1-rc.0
  - @typesugar/contracts@0.1.1-rc.0
  - @typesugar/validate@0.1.1-rc.0
  - @typesugar/effect@0.1.1-rc.0
  - @typesugar/testing@0.1.1-rc.0
