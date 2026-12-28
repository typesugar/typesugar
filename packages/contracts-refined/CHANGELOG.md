# @typesugar/contracts-refined

## 0.3.1

### Patch Changes

- Updated dependencies [abe0381]
- Updated dependencies [f89bf7f]
- Updated dependencies [6e4e51d]
- Updated dependencies [396ed76]
- Updated dependencies [93ecfd1]
- Updated dependencies [1efecb3]
- Updated dependencies [077a996]
- Updated dependencies [753858b]
  - @typesugar/contracts@0.5.0

## 0.3.0

### Minor Changes

- 5734077: **Breaking:** typesugar brings its own TypeScript 6, and no longer supports TypeScript 5.9.
  - **No package has a `typescript` peer dependency.** `@typesugar/core` depends on TypeScript 6, and the other packages get core's through the new `@typesugar/typescript`. So your project's `typescript` no longer decides what typesugar checks and expands with.
  - **The editor, `tspc` and ts-loader must run TypeScript 6.** typesugar works inside the TypeScript they run. On another version it stops, with a message that says to run `npm install --save-dev typescript@6`. 5.9 would have been read wrongly: 6.0 renumbered the compiler's type flags.
  - **A project on 5.9 is now checked as TypeScript 6 checks it.** 6.0 changed some defaults: `strict` is on, and `types` is empty, so list the `@types` packages you need (`"types": ["node"]`).
  - `typesugar doctor` warns when the project's TypeScript isn't 6, and no longer fails when there is none.
  - `assertSupportedTypeScript` and `getUnsupportedTypeScriptReason` take a second argument, the name of the program whose TypeScript they are given.
  - `typesugar create` makes a macro package that builds with TypeScript 6, and a library without a `typescript` peer.

### Patch Changes

- Updated dependencies [1bac2a0]
- Updated dependencies [7d789bb]
- Updated dependencies [208aedf]
- Updated dependencies [c2a5970]
- Updated dependencies [d6a7b0b]
- Updated dependencies [46cb2c3]
- Updated dependencies [37a72c3]
- Updated dependencies [96ae2ca]
- Updated dependencies [c31f745]
- Updated dependencies [0881a6e]
- Updated dependencies [dcba9d5]
- Updated dependencies [c79e079]
- Updated dependencies [eab2a5f]
- Updated dependencies [5734077]
- Updated dependencies [dce3090]
- Updated dependencies [607bec7]
- Updated dependencies [2d8a801]
- Updated dependencies [733ea6b]
- Updated dependencies [9a56cad]
- Updated dependencies [8c8a3b6]
- Updated dependencies [ac73e75]
  - @typesugar/contracts@0.4.0

## 0.2.1

### Patch Changes

- @typesugar/contracts@0.3.1

## 0.2.0

### Minor Changes

- e91b2d9: **Breaking:** every package now requires Node `>=22.12` (was `>=20`). Loading `typesugar.config.*` already needed `process.getBuiltinModule` (Node 20.16+), and CI only tests Node 22. Decided in PEP-060 D10.
- 914eeb4: **Breaking:** the package no longer registers anything on import, and is no longer a macro package (`typesugar.macros` removed); the prover reads refined types' facts from their declarations. Removed: `registerRefinementPredicate`, `getRegisteredPredicates`, `hasRefinementPredicate`, the validation-rule API (`registerValidationRule`, `getValidationRule`, `hasValidationRule`, `validateRefined`, `registerValidationBridge`; use the refinement's own `Positive.is(x)` / `.safe(x)`), `callSatisfiesRefinement` (widening facts exist only at build time), and the re-exports of the removed `@typesugar/contracts` and `@typesugar/type-system` registry functions. `import "@typesugar/contracts-refined"` is no longer needed for proofs.

### Patch Changes

- 37c8744: **Deprecated:** import from `@typesugar/contracts/refined` instead. The package now only re-exports that module, with the same names. Removed: `propagateRefinement`, `getRefinementFromCall`, `hasRefinementFromCall` and `clearRefinementPropagation`, a run-time table that nothing read (the prover takes refinement facts from the refined types' declarations at build time).
- Updated dependencies [37c8744]
- Updated dependencies [e91b2d9]
- Updated dependencies [914eeb4]
  - @typesugar/contracts@0.3.0

## 0.1.2

### Patch Changes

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

- Updated dependencies [5d86014]
- Updated dependencies [459807a]
- Updated dependencies [a5c1b85]
- Updated dependencies [d7d6236]
- Updated dependencies [c30101d]
- Updated dependencies [d8f810b]
- Updated dependencies [ab72bde]
- Updated dependencies [93ea406]
- Updated dependencies [5d86014]
  - @typesugar/contracts@0.2.0
  - @typesugar/type-system@0.1.2

## 0.1.1

### Patch Changes

- e2cbd69: Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- First stable patch release. Fixes build crash, LSP server stability, Zed extension, and adds pipeline/position-mapper exports to transformer.
- Updated dependencies [e2cbd69]
- Updated dependencies
  - @typesugar/type-system@0.1.1
  - @typesugar/contracts@0.1.1

## 0.1.1-rc.0

### Patch Changes

- Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- Updated dependencies
  - @typesugar/type-system@0.1.1-rc.0
  - @typesugar/contracts@0.1.1-rc.0
