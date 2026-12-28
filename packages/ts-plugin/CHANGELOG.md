# @typesugar/ts-plugin

## 0.3.1

### Patch Changes

- Updated dependencies [abe0381]
- Updated dependencies [24501d1]
- Updated dependencies [09dfd19]
- Updated dependencies [71fb846]
- Updated dependencies [33557f9]
- Updated dependencies [044ed5c]
- Updated dependencies [34976a2]
- Updated dependencies [97431a6]
- Updated dependencies [660dbac]
- Updated dependencies [6c9cd59]
- Updated dependencies [296e9d4]
- Updated dependencies [1709379]
- Updated dependencies [43bbf0d]
- Updated dependencies [716f13c]
- Updated dependencies [7a99794]
- Updated dependencies [a213a95]
- Updated dependencies [dd963aa]
- Updated dependencies [7a99794]
- Updated dependencies [7038d55]
- Updated dependencies [6e4e51d]
- Updated dependencies [5648e7a]
- Updated dependencies [643ed99]
- Updated dependencies [396ed76]
- Updated dependencies [58290bb]
- Updated dependencies [44d10ad]
- Updated dependencies [51a402e]
- Updated dependencies [21a5737]
- Updated dependencies [93ecfd1]
- Updated dependencies [8bc6964]
- Updated dependencies [c5d59a0]
- Updated dependencies [f203f40]
- Updated dependencies [a823361]
- Updated dependencies [25c9044]
- Updated dependencies [0ec06cf]
- Updated dependencies [916080b]
- Updated dependencies [1efecb3]
- Updated dependencies [e5761c2]
- Updated dependencies [c4cedd3]
- Updated dependencies [8b0ab20]
- Updated dependencies [ab0188c]
- Updated dependencies [3e9bd73]
- Updated dependencies [df37fd6]
- Updated dependencies [94b44fd]
- Updated dependencies [ca30704]
- Updated dependencies [077a996]
- Updated dependencies [8e7c413]
- Updated dependencies [ba35b8b]
- Updated dependencies [9a41cfd]
- Updated dependencies [a99f320]
- Updated dependencies [d6bb5ef]
- Updated dependencies [db1e227]
- Updated dependencies [38e448b]
- Updated dependencies [7c321b9]
- Updated dependencies [210ad31]
- Updated dependencies [2af964c]
- Updated dependencies [ab9df75]
- Updated dependencies [d936116]
- Updated dependencies [4660256]
- Updated dependencies [c629d19]
- Updated dependencies [753858b]
  - @typesugar/transformer@0.6.0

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

- 6d15cb8: When the editor plugin that the VS Code extension bundles can't load, every file that imports typesugar now shows an error on that import, with the real reason. Before, the editor showed nothing, and the TypeScript server log named a missing file instead of the cause. Nothing is reported when the project's own copy of the plugin is working.

  `typesugar doctor` now warns when `tsconfig.json` lists the editor plugin but an editor running the project's TypeScript can't find it: when it isn't installed, or when a pnpm workspace without hoisting has it only in a workspace package. It says which directory to install it in.

- Updated dependencies [31771c6]
- Updated dependencies [7f0d81f]
- Updated dependencies [4e23e7d]
- Updated dependencies [3e35deb]
- Updated dependencies [1bac2a0]
- Updated dependencies [d4037ca]
- Updated dependencies [937e307]
- Updated dependencies [60feef5]
- Updated dependencies [e256d1b]
- Updated dependencies [a2d56e4]
- Updated dependencies [a2919d8]
- Updated dependencies [c3d6fd4]
- Updated dependencies [890e508]
- Updated dependencies [6d15cb8]
- Updated dependencies [ec95ba9]
- Updated dependencies [9160714]
- Updated dependencies [46cb2c3]
- Updated dependencies [96ae2ca]
- Updated dependencies [5e8f935]
- Updated dependencies [13a3309]
- Updated dependencies [84396d3]
- Updated dependencies [07bae76]
- Updated dependencies [3ca6158]
- Updated dependencies [7baf1dc]
- Updated dependencies [79b923d]
- Updated dependencies [1170b92]
- Updated dependencies [dcba9d5]
- Updated dependencies [fbebeac]
- Updated dependencies [4a5ca7f]
- Updated dependencies [ff6697f]
- Updated dependencies [981455c]
- Updated dependencies [ed512e9]
- Updated dependencies [3a72f2b]
- Updated dependencies [ac08e38]
- Updated dependencies [5734077]
- Updated dependencies [ad6f75f]
- Updated dependencies [2d8a801]
- Updated dependencies [733ea6b]
- Updated dependencies [9a56cad]
- Updated dependencies [5a81048]
- Updated dependencies [f4740f7]
- Updated dependencies [9410050]
- Updated dependencies [d058060]
- Updated dependencies [890c909]
- Updated dependencies [90ae0bb]
- Updated dependencies [9053698]
- Updated dependencies [2329b8f]
- Updated dependencies [8c8a3b6]
- Updated dependencies [23e2753]
- Updated dependencies [d1efc98]
- Updated dependencies [ac73e75]
  - @typesugar/transformer@0.5.0

## 0.2.1

### Patch Changes

- Updated dependencies [9d33acf]
- Updated dependencies [bb98960]
  - @typesugar/transformer@0.4.0

## 0.2.0

### Minor Changes

- e91b2d9: **Breaking:** every package now requires Node `>=22.12` (was `>=20`). Loading `typesugar.config.*` already needed `process.getBuiltinModule` (Node 20.16+), and CI only tests Node 22. Decided in PEP-060 D10.

### Patch Changes

- Updated dependencies [1818b10]
- Updated dependencies [b722c99]
- Updated dependencies [e91b2d9]
- Updated dependencies [56218cb]
- Updated dependencies [fbd2c2e]
- Updated dependencies [11bee67]
- Updated dependencies [b91b946]
  - @typesugar/transformer@0.3.0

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

- Updated dependencies [612112b]
- Updated dependencies [e3065ec]
- Updated dependencies [2d2ff92]
- Updated dependencies [a80b382]
- Updated dependencies [b98f015]
- Updated dependencies [3709f72]
- Updated dependencies [2543157]
- Updated dependencies [2f43c28]
- Updated dependencies [c5ebf64]
- Updated dependencies [291dc90]
- Updated dependencies [3ae83a6]
- Updated dependencies [4504b87]
- Updated dependencies [d8d3736]
- Updated dependencies [abb063e]
- Updated dependencies [ce9fd6d]
- Updated dependencies [f415cc2]
- Updated dependencies [80b45c7]
- Updated dependencies [86e239b]
- Updated dependencies [3da95a9]
- Updated dependencies [413f98f]
- Updated dependencies [bb1720e]
- Updated dependencies [9dcc681]
- Updated dependencies [3ae83a6]
- Updated dependencies [eb6e5a8]
- Updated dependencies [34bdce1]
- Updated dependencies [6322cde]
- Updated dependencies [f905fba]
- Updated dependencies [914817e]
- Updated dependencies [2252df8]
- Updated dependencies [b676bbc]
- Updated dependencies [6f70351]
- Updated dependencies [111b43d]
- Updated dependencies [dade880]
- Updated dependencies [4f6ad83]
- Updated dependencies [b6a5211]
- Updated dependencies [d8f810b]
- Updated dependencies [63bf193]
- Updated dependencies [98adbea]
- Updated dependencies [e274769]
- Updated dependencies [053978c]
- Updated dependencies [8aaf40f]
- Updated dependencies [855eb1f]
- Updated dependencies [c56886c]
- Updated dependencies [ab72bde]
- Updated dependencies [4b78011]
- Updated dependencies [a252187]
- Updated dependencies [076e677]
- Updated dependencies [33fee99]
- Updated dependencies [56e1acf]
- Updated dependencies [8587de8]
- Updated dependencies [93ea406]
- Updated dependencies [a266074]
- Updated dependencies [8acbcc4]
- Updated dependencies [e365b8d]
- Updated dependencies [e064ef7]
- Updated dependencies [cf7c08b]
- Updated dependencies [652d1c6]
- Updated dependencies [bf451af]
- Updated dependencies [0464551]
- Updated dependencies [8b6ed1a]
- Updated dependencies [2f89b77]
- Updated dependencies [858a07a]
- Updated dependencies [5214c09]
  - @typesugar/transformer@0.2.0

## 0.1.1

### Patch Changes

- e2cbd69: Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- First stable patch release. Fixes build crash, LSP server stability, Zed extension, and adds pipeline/position-mapper exports to transformer.
- Updated dependencies [e2cbd69]
- Updated dependencies
  - @typesugar/transformer@0.1.1

## 0.1.1-rc.0

### Patch Changes

- Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- Updated dependencies
  - @typesugar/transformer@0.1.1-rc.0
