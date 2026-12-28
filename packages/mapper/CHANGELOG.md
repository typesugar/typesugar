# @typesugar/mapper

## 0.3.1

### Patch Changes

- 93ecfd1: A macro used where it isn't expanded is an error, TS9236: `const now = comptime`, `parse(is<User>, data)`, `{ is }`, `const { is } = T`, a call through two namespaces (`P.T.comptime(…)`) and a template's tag through one (`` T.regex`…` ``). These compiled, and threw or did nothing when the program ran. Write the call instead, `parse(is<User>(), data)`. For another name rename the import, and to offer a macro from a file of your own write `export { is } from "@typesugar/validate"`. Macros whose function does its job at run time too, such as `pipe`, can still be passed on.

  New for macro authors: `mustExpand: true` says that a macro's function throws, does nothing, or does only a part of the job when it runs. Without it nothing changes for your macro.

  A decorator through a namespace works where a constant holds the namespace (`const N = T`), and `@T.derive(Eq)` also where another file passes it on, with `export * as T from "typesugar"`. They did nothing.

  A function that a file exports under a macro's name (`export { parse as is } from "@typesugar/validate"`) is no longer taken for that macro.

  `extend(x).m()` where `x` may be missing and has an `m` itself says to write `x?.m()`, or `m(x)` for a function `m`. It said that no extension `m` takes the value, also where one does.

  A method that a type only has by a pattern of names (``{ [k: `on${string}`]: () => void }``) counts as the value's own where an extension of that name is imported and typesugar can't be sure of the value's type.

- Updated dependencies [abe0381]
- Updated dependencies [24501d1]
- Updated dependencies [09dfd19]
- Updated dependencies [71fb846]
- Updated dependencies [044ed5c]
- Updated dependencies [643ed99]
- Updated dependencies [34976a2]
- Updated dependencies [660dbac]
- Updated dependencies [296e9d4]
- Updated dependencies [1709379]
- Updated dependencies [716f13c]
- Updated dependencies [b6373a1]
- Updated dependencies [3d59791]
- Updated dependencies [0d73ec4]
- Updated dependencies [8663db1]
- Updated dependencies [7a99794]
- Updated dependencies [4ecb6ed]
- Updated dependencies [5f68c3a]
- Updated dependencies [7038d55]
- Updated dependencies [6e4e51d]
- Updated dependencies [5258306]
- Updated dependencies [5648e7a]
- Updated dependencies [396ed76]
- Updated dependencies [58290bb]
- Updated dependencies [51a402e]
- Updated dependencies [ed0eab2]
- Updated dependencies [93ecfd1]
- Updated dependencies [f203f40]
- Updated dependencies [a823361]
- Updated dependencies [0ec06cf]
- Updated dependencies [480a070]
- Updated dependencies [916080b]
- Updated dependencies [1efecb3]
- Updated dependencies [e5761c2]
- Updated dependencies [c4cedd3]
- Updated dependencies [0adc945]
- Updated dependencies [ab0188c]
- Updated dependencies [df37fd6]
- Updated dependencies [94b44fd]
- Updated dependencies [077a996]
- Updated dependencies [d6bb5ef]
- Updated dependencies [db1e227]
- Updated dependencies [38e448b]
- Updated dependencies [be44101]
- Updated dependencies [7c321b9]
- Updated dependencies [210ad31]
- Updated dependencies [ab9df75]
- Updated dependencies [d936116]
- Updated dependencies [4660256]
- Updated dependencies [753858b]
  - @typesugar/core@0.6.0

## 0.3.0

### Minor Changes

- 95c6292: Breaking: mappings that lost data, or gave a value the target type doesn't allow, are now compile errors:
  - a target that is a union, a type parameter or a mapped type over one (`Partial<T>`), an array, a function, not an object, or has an index signature, and a target type that nothing names (`transformInto(x)`);
  - `ignore.target` for a required field;
  - `null` mapped to a target that accepts only `undefined`, or the reverse, in `nested` and `collections`;
  - a required field read by `renamePaths` through an optional parent;
  - a private or protected source field, outside its class, and any `#private` field;
  - a field keyed by a symbol;
  - a field with a `renamePaths` rule and a `nested`, `collections` or `rename` rule that contradicts it, or with `renamePaths` rules for the whole field and for a path below it;
  - an optional field below a `renamePaths` target that nothing maps.

  Breaking: for `transformArrayInto` and `collections`, an expression in `const`, or one that creates a `compute` function (`compute: { id: makeCounter() }`), runs once, not once per element: before the elements are mapped, and before the other fields of the object that holds the array. It runs even when the array is empty or absent.

  `await` and `yield` work in `const` and `compute` expressions. In a call that uses one and has a `collections` rule or a source that isn't a plain variable, all `const` expressions run before the fields are read.

  Breaking: with `rename: { a: "b" }` and `renamePaths` below `a`, the remaining fields come from `b`, not from a source field that is also called `a`.

  Breaking: the `PathOf` type is removed. It never restricted the paths.

  A nullable target (`transformInto<From, To | undefined>`) and arrays with nullable elements now map their fields.

- 5734077: **Breaking:** typesugar brings its own TypeScript 6, and no longer supports TypeScript 5.9.
  - **No package has a `typescript` peer dependency.** `@typesugar/core` depends on TypeScript 6, and the other packages get core's through the new `@typesugar/typescript`. So your project's `typescript` no longer decides what typesugar checks and expands with.
  - **The editor, `tspc` and ts-loader must run TypeScript 6.** typesugar works inside the TypeScript they run. On another version it stops, with a message that says to run `npm install --save-dev typescript@6`. 5.9 would have been read wrongly: 6.0 renumbered the compiler's type flags.
  - **A project on 5.9 is now checked as TypeScript 6 checks it.** 6.0 changed some defaults: `strict` is on, and `types` is empty, so list the `@types` packages you need (`"types": ["node"]`).
  - `typesugar doctor` warns when the project's TypeScript isn't 6, and no longer fails when there is none.
  - `assertSupportedTypeScript` and `getUnsupportedTypeScriptReason` take a second argument, the name of the program whose TypeScript they are given.
  - `typesugar create` makes a macro package that builds with TypeScript 6, and a library without a `typescript` peer.

### Patch Changes

- 7d789bb: Macros now ask for what TypeScript's public checker API doesn't tell (is this an unresolved type, is this property computed as readonly, what are a mapped type's keys) through functions in `@typesugar/core`. Output is unchanged.
- 863cb2b: `nested` rules type-check: `rename` and `compute` inside `nested` were rejected by TypeScript although the macro applied them. `nested` and `collections` also accept optional and renamed fields, `collections` and `transformArrayInto` accept readonly arrays, and `ignore` accepts `as const` arrays.

  `renamePaths` through an optional or nullable parent no longer throws when the parent is absent and the target accepts `undefined`: the target gets `undefined`. An optional source field maps to a target typed `T | undefined`.

- Updated dependencies [1bac2a0]
- Updated dependencies [d4037ca]
- Updated dependencies [937e307]
- Updated dependencies [7d789bb]
- Updated dependencies [cbf9846]
- Updated dependencies [4d317ae]
- Updated dependencies [c27d39e]
- Updated dependencies [8d098ba]
- Updated dependencies [50b73b0]
- Updated dependencies [7112bd6]
- Updated dependencies [e3736dc]
- Updated dependencies [1da235f]
- Updated dependencies [72b0ff3]
- Updated dependencies [a2919d8]
- Updated dependencies [4c79686]
- Updated dependencies [d4200c6]
- Updated dependencies [d6a7b0b]
- Updated dependencies [46cb2c3]
- Updated dependencies [96ae2ca]
- Updated dependencies [c31f745]
- Updated dependencies [8392a4d]
- Updated dependencies [9259ad5]
- Updated dependencies [0881a6e]
- Updated dependencies [79b923d]
- Updated dependencies [1170b92]
- Updated dependencies [dcba9d5]
- Updated dependencies [fbebeac]
- Updated dependencies [ff6697f]
- Updated dependencies [981455c]
- Updated dependencies [67f2aa3]
- Updated dependencies [b3bc52c]
- Updated dependencies [7d66167]
- Updated dependencies [fa0552e]
- Updated dependencies [ac08e38]
- Updated dependencies [5734077]
- Updated dependencies [dce3090]
- Updated dependencies [607bec7]
- Updated dependencies [2d8a801]
- Updated dependencies [733ea6b]
- Updated dependencies [734151c]
- Updated dependencies [9a56cad]
- Updated dependencies [5a81048]
- Updated dependencies [8c8a3b6]
- Updated dependencies [ac73e75]
  - @typesugar/core@0.5.0

## 0.2.1

### Patch Changes

- Updated dependencies [aec0c18]
- Updated dependencies [bb98960]
- Updated dependencies [7d016b3]
  - @typesugar/core@0.4.0

## 0.2.0

### Minor Changes

- e91b2d9: **Breaking:** every package now requires Node `>=22.12` (was `>=20`). Loading `typesugar.config.*` already needed `process.getBuiltinModule` (Node 20.16+), and CI only tests Node 22. Decided in PEP-060 D10.

### Patch Changes

- Updated dependencies [5be714d]
- Updated dependencies [12e2681]
- Updated dependencies [fd99d44]
- Updated dependencies [e91b2d9]
- Updated dependencies [56218cb]
- Updated dependencies [fbd2c2e]
- Updated dependencies [7b0d998]
- Updated dependencies [11bee67]
  - @typesugar/core@0.3.0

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

- Updated dependencies [e92220f]
- Updated dependencies [612112b]
- Updated dependencies [de93aa3]
- Updated dependencies [e3065ec]
- Updated dependencies [4d4ce68]
- Updated dependencies [f8dcade]
- Updated dependencies [3709f72]
- Updated dependencies [2543157]
- Updated dependencies [c5ebf64]
- Updated dependencies [d79d995]
- Updated dependencies [0b5bcf8]
- Updated dependencies [a070a0c]
- Updated dependencies [01a547c]
- Updated dependencies [d3243f9]
- Updated dependencies [2694138]
- Updated dependencies [3ae83a6]
- Updated dependencies [7d84596]
- Updated dependencies [3460709]
- Updated dependencies [aa8c52f]
- Updated dependencies [810833a]
- Updated dependencies [0435dc6]
- Updated dependencies [8b4060d]
- Updated dependencies [a6584d7]
- Updated dependencies [c9a1e3e]
- Updated dependencies [810c4d8]
- Updated dependencies [4b0d84d]
- Updated dependencies [977888e]
- Updated dependencies [283fe78]
- Updated dependencies [eb6e5a8]
- Updated dependencies [0780883]
- Updated dependencies [2252df8]
- Updated dependencies [851809b]
- Updated dependencies [8b0526f]
- Updated dependencies [6f70351]
- Updated dependencies [a591082]
- Updated dependencies [2b2fda8]
- Updated dependencies [4f6ad83]
- Updated dependencies [d8f810b]
- Updated dependencies [63bf193]
- Updated dependencies [98adbea]
- Updated dependencies [563e46b]
- Updated dependencies [053978c]
- Updated dependencies [8aaf40f]
- Updated dependencies [c56886c]
- Updated dependencies [ab72bde]
- Updated dependencies [a252187]
- Updated dependencies [93ea406]
- Updated dependencies [51a72ca]
- Updated dependencies [cf7c08b]
- Updated dependencies [2f1744b]
  - @typesugar/core@0.2.0

## 0.1.1

### Patch Changes

- e2cbd69: Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- First stable patch release. Fixes build crash, LSP server stability, Zed extension, and adds pipeline/position-mapper exports to transformer.
- Updated dependencies [e2cbd69]
- Updated dependencies
  - @typesugar/core@0.1.1

## 0.1.1-rc.0

### Patch Changes

- Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- Updated dependencies
  - @typesugar/core@0.1.1-rc.0
