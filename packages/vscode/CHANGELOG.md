# typesugar-vscode

## 0.3.1

### Patch Changes

- d6c1cd3: `@adt` is no longer highlighted as a tag of typesugar's, because it was removed.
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
  - @typesugar/ts-plugin@0.3.1

## 0.3.0

### Minor Changes

- 0d8af65: Drops VS Code 1.85 to 1.95: the extension needs 1.96 or later. Older versions don't pass its requests to the TypeScript server, so Expand Macro and Show Transformed Source never worked there. On those versions an installed older extension keeps its other features and gets no further updates.

### Patch Changes

- 7540a25: The extension starts when a TypeScript file opens, so `typesugar.comptimeInEditor` works without running a command first. Each expansion and diff view keeps its own text and is highlighted as the file's language. The commands say when typesugar is off for a file or the TypeScript server isn't running. Highlighting covers `yield:` on its own line, `match: switch`, the number and unit in `` units`42 km` ``, labels after `=`, `=>` and `return`, and no longer colours comments, strings, shifts by a number, or object keys such as `all:`.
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
- Updated dependencies [6d15cb8]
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
  - @typesugar/ts-plugin@0.3.0

## 0.2.2

### Patch Changes

- Updated dependencies [aec0c18]
- Updated dependencies [bb98960]
- Updated dependencies [7d016b3]
  - @typesugar/core@0.4.0
  - @typesugar/ts-plugin@0.2.1

## 0.2.1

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
  - @typesugar/ts-plugin@0.2.0

## 0.2.0

### Minor Changes

- 33fee99: PEP-060 D5: the tsserver plugin is typesugar's single editor engine for 1.0.
  - **`typesugar-vscode`**: the extension no longer starts `@typesugar/lsp-server`, so
    completions, hover, diagnostics, definitions, rename and code actions are no longer served
    twice. Language features come only from the bundled tsserver plugin. "Expand Macro at Cursor"
    and "Show Transformed Source" stay; they now ask the plugin through custom tsserver requests,
    and both are also in the editor context menu. `typesugar.comptimeInEditor` reaches the plugin
    through the TypeScript extension's `configurePlugin` (trusted workspaces only). Removed:
    CodeLens, the LSP's macro semantic tokens (and their token types and colours), the status bar
    item, the `refreshManifest` / `generateManifest` / `addDerive` commands, the
    `enableCodeLens` / `enableInlayHints` / `enableDiagnostics` / `manifestPath` settings, the
    manifest activation event, and eight unused modules. `generateManifest` ran
    `typesugar build --manifest`, a flag that doesn't exist.
  - **`@typesugar/transformer`** (language-service plugin): answers the custom tsserver requests
    `_typesugar.expandMacro` and `_typesugar.showTransformed`; adds macro-expansion inlay hints
    and maps TypeScript's own inlay hints back to source positions; takes `comptimeInEditor` from
    the editor (`configurePlugin`) but ignores it when it comes from the repository's
    `tsconfig.json`; loads at most once per project (a `tsconfig.json` entry plus the VS Code
    extension's global plugin no longer double-transform); maps positions for TypeScript's own
    refactors, which crashed on transformed files; and no longer offers "Expand …" / "Add
    @derive(...)" refactors that did nothing.
  - **`@typesugar/lsp-server`**: removed from the repository. The published 0.1.1 stays on npm and
    stays installable, but gets no further releases; use the TypeScript plugin.

### Patch Changes

- 3da95a9: An error TypeScript finds in macro-generated code is reported at the nearest code of yours around
  it instead of being dropped. The editor dropped every such error (a position with no source
  mapping), and plain `typesugar check`/`build` did too, so an unannotated `@impl` instance with a
  missing or misspelled member (TS1360 at the `satisfies` the expansion adds) built cleanly and
  threw at run time; `check --strict` reported it at a line of the expanded code. All of them now
  report it at the instance's initializer. `check` and `build` also type-check the expansion of
  every `@impl` instance (as they already did for comprehensions and `match()` chains), since an
  unannotated instance meets its typeclass only there.
- 5e8c832: The extension declares `"untrustedWorkspaces": { "supported": false }`: in a folder you haven't
  trusted (Restricted Mode) it stays off, and the TypeScript server plugin it contributes is not
  registered, because the plugin runs the workspace's macro packages and `typesugar.config`. Trust
  the folder to turn it on. SECURITY.md describes what VS Code's own TypeScript support does in
  Restricted Mode, and other editors.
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
  - @typesugar/ts-plugin@0.1.2

## 0.1.1

### Patch Changes

- Updated dependencies [e2cbd69]
- Updated dependencies
  - @typesugar/core@0.1.1
  - @typesugar/ts-plugin@0.1.1
  - @typesugar/lsp-server@0.1.1

## 0.1.1-rc.0

### Patch Changes

- Updated dependencies
  - @typesugar/core@0.1.1-rc.0
  - @typesugar/ts-plugin@0.1.1-rc.0
  - @typesugar/lsp-server@0.1.1-rc.0
