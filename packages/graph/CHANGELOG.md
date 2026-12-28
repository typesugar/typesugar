# @typesugar/graph

## 0.4.0

### Minor Changes

- dda3410: **`topoSort`, `shortestPath`, `dijkstra` and the other algorithms run on graphs of other libraries.** `import "@typesugar/graph/graphology"` has the instances for [graphology](https://graphology.github.io)'s graphs. For a graph type of your own, write one instance of `GraphLike`; the functions with a `G` at the end of their name aren't needed any more.
  - **`topoSort(g)` and the other algorithms, except `transitiveClosure` and `reverseGraph`, need typesugar's transformer now, also for this package's own `Graph`.** In a project without it the call still compiles, but its `order` is an `unknown[]`, and it throws when it runs. Set the transformer up, or pass the instances: `topoSort(g, graphLike(), eqString, hashString)`, and for `dijkstra` `weightedGraphLike(), eqString, hashString, monoidNumber, ordNumber`, all but the first from `@typesugar/std`. With `import "typesugar/required";` as a file's first import, a file built without the transformer fails when it is bundled or loaded; a plain `tsc` still passes.
  - `dijkstraWith` takes a function that gives an edge's weight, and finds how weights of its type add up and compare.
  - `topoSortG` and `hasCyclesG` reported a cycle that isn't there for some graphs with two edges between the same nodes.

  These calls have to be changed:

  | Before                                              | After                                                                                             |
  | --------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
  | `dijkstraWith(g, a, b, { monoid, ord, getWeight })` | `dijkstraWith(g, a, b, getWeight)`, with `/** @impl */` on the `Monoid` and the `Ord` of the type |
  | `dijkstraWithG(g, a, b, GL, …)`                     | `dijkstra(g, a, b)`                                                                               |
  | `reachable(g, a)` where a `Set` is needed           | `new Set(reachable(g, a))`. It gives a `HashSet`, which has `has`, `size` and iteration too       |
  | `graphLike`, `weightedGraphLike`                    | `graphLike()`, `weightedGraphLike()`                                                              |
  | `graphs.map(topoSort)`                              | `graphs.map((g) => topoSort(g))`: a function needs a call to get its instances                    |

  The type `PathCostConfig` is gone. A `Monoid` or `Ord` for numbers that isn't the usual one (multiply, take the highest) is passed by hand after the other instances: `dijkstraWith(g, a, b, getWeight, graphLike(), eqString, hashString, product, highest)`.

  `dijkstraWith` and `dijkstraWithG` throw for an edge whose weight lowers a path's cost, even if the search doesn't reach that edge, as `dijkstra` does.

  An instance of `GraphLike` that you wrote has to be changed:

  | Before                                                     | After                                                                                                        |
  | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
  | `successors(g, node)`                                      | `successors(g)`, which gives a function of the node. It is called once per search, so it can build an index. |
  | `edgeSource(edge)`, `edgeTarget(edge)`, `edgeWeight(edge)` | `edgeSource(g, edge)`, `edgeTarget(g, edge)`, `edgeWeight(g, edge)`                                          |

  Deprecated, and gone in 0.7.0: `topoSortG`, `hasCyclesG`, `bfsG`, `dfsG`, `reachableG`, `hasPathG`, `shortestPathG`, `dijkstraWithG`, `sccG` (write the name without the `G`, `dijkstra` and `stronglyConnectedComponents`) and `numberMonoid` (write `monoidNumber` from `@typesugar/std`).

### Patch Changes

- Updated dependencies [abe0381]
- Updated dependencies [24501d1]
- Updated dependencies [09dfd19]
- Updated dependencies [71fb846]
- Updated dependencies [19fb012]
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
- Updated dependencies [f34af40]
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
- Updated dependencies [8e7c413]
- Updated dependencies [d6bb5ef]
- Updated dependencies [db1e227]
- Updated dependencies [38e448b]
- Updated dependencies [be44101]
- Updated dependencies [af4d59a]
- Updated dependencies [7c321b9]
- Updated dependencies [210ad31]
- Updated dependencies [ab9df75]
- Updated dependencies [d936116]
- Updated dependencies [4660256]
- Updated dependencies [753858b]
  - @typesugar/core@0.6.0
  - @typesugar/collections@0.4.0
  - @typesugar/std@0.6.0
  - @typesugar/typeclass@0.5.0

## 0.3.0

### Minor Changes

- 4578399: `topoSort`, `topoSortG` and `hasCyclesG` no longer report a cycle when an edge names a node that `nodes()` leaves out, as an adjacency map does for a sink. `detectCycles`, `adjacencyList`, `stronglyConnectedComponents` and `transitiveClosure` count such nodes too.

  `stateMachine` verifies a template that interpolates a `const` with a literal type, so a fault in such a machine is now a build error. When it can't read an interpolation it warns that the machine isn't verified, and it keeps the tag's type arguments. The code it emits accepts `create<S, E>()` under `strictOutput` and holds the transition table once, and a bundler can drop a machine nothing uses.

  `bfs`, `dfs`, `hasPath`, `shortestPath`, `topoSort`, `hasCycles` and `stronglyConnectedComponents` take O(V + E) time, where they took O(V \* E), and `dijkstra` reads each edge list once.

  `toMermaid(machine)` draws a state machine as a Mermaid diagram.

- 92a915d: **Breaking:** input that gave a wrong answer is now rejected or counted correctly.
  - `dijkstra` throws a `RangeError` if any edge has a negative or `NaN` weight. `dijkstraWith` and `dijkstraWithG` throw when the search reaches a weight that lowers a path's cost. A negative cycle used to exhaust memory.
  - `verify` and the `stateMachine` macro reject `@initial` or `@terminal` names that no transition uses (`undeclaredStates`). States that loop without reaching a terminal state are listed in `trappedStates` and give a build warning. Both are new required fields of `VerificationResult`.
  - Undirected graphs: `removeEdge` takes the two nodes in either order, `transitiveClosure` has one edge per connected pair, and a self-loop adds 2 to `degree`, `inDegree` and `outDegree`.
  - `detectCycles` and `verify().cycles` list a cycle once when edges are parallel.
  - `digraph` and `graph` reject other arrows (`a -- b`, `a --> b`, `a <- b`, `a => b`), a comment after a rule, a label on the source node and a rule with no target. A node name can therefore no longer contain `--`, `<-`, `=>` or a space followed by `#`, or start or end with a separate `-`, `<` or `>`.
  - `stateMachine` rejects a second `@initial`, an empty `@initial` or `@terminal`, and a comma or a comment in a state name. Repeated `@terminal` lines add up.
  - `isNondeterministic` is now `nondeterministicTransitions`, because it returns a list. `numberOrd` is gone: use `ordNumber` from `@typesugar/std`. The `stateMachine` macro no longer adds `__verified`, `__stateCount` and `__eventCount` to the machine.
  - Rebuild code compiled with an earlier version: it imports a helper this version removes.

- 5734077: **Breaking:** typesugar brings its own TypeScript 6, and no longer supports TypeScript 5.9.
  - **No package has a `typescript` peer dependency.** `@typesugar/core` depends on TypeScript 6, and the other packages get core's through the new `@typesugar/typescript`. So your project's `typescript` no longer decides what typesugar checks and expands with.
  - **The editor, `tspc` and ts-loader must run TypeScript 6.** typesugar works inside the TypeScript they run. On another version it stops, with a message that says to run `npm install --save-dev typescript@6`. 5.9 would have been read wrongly: 6.0 renumbered the compiler's type flags.
  - **A project on 5.9 is now checked as TypeScript 6 checks it.** 6.0 changed some defaults: `strict` is on, and `types` is empty, so list the `@types` packages you need (`"types": ["node"]`).
  - `typesugar doctor` warns when the project's TypeScript isn't 6, and no longer fails when there is none.
  - `assertSupportedTypeScript` and `getUnsupportedTypeScriptReason` take a second argument, the name of the program whose TypeScript they are given.
  - `typesugar create` makes a macro package that builds with TypeScript 6, and a library without a `typescript` peer.

### Patch Changes

- Updated dependencies [910025f]
- Updated dependencies [1bac2a0]
- Updated dependencies [d4037ca]
- Updated dependencies [937e307]
- Updated dependencies [7d789bb]
- Updated dependencies [cbf9846]
- Updated dependencies [1c0158b]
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
- Updated dependencies [f19f2bb]
- Updated dependencies [8083918]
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
- Updated dependencies [708df1f]
- Updated dependencies [d9e3ab6]
- Updated dependencies [8c915c3]
- Updated dependencies [8144ed6]
- Updated dependencies [2ce1845]
- Updated dependencies [890c909]
- Updated dependencies [8c8a3b6]
- Updated dependencies [ac73e75]
  - @typesugar/std@0.5.0
  - @typesugar/core@0.5.0
  - @typesugar/collections@0.3.0

## 0.2.1

### Patch Changes

- Updated dependencies [aec0c18]
- Updated dependencies [1a0ade0]
- Updated dependencies [bb98960]
- Updated dependencies [7d016b3]
  - @typesugar/core@0.4.0
  - @typesugar/std@0.4.0
  - @typesugar/collections@0.2.1

## 0.2.0

### Minor Changes

- e91b2d9: **Breaking:** every package now requires Node `>=22.12` (was `>=20`). Loading `typesugar.config.*` already needed `process.getBuiltinModule` (Node 20.16+), and CI only tests Node 22. Decided in PEP-060 D10.

### Patch Changes

- Updated dependencies [5be714d]
- Updated dependencies [12e2681]
- Updated dependencies [fd99d44]
- Updated dependencies [4226c9b]
- Updated dependencies [b722c99]
- Updated dependencies [e91b2d9]
- Updated dependencies [56218cb]
- Updated dependencies [fbd2c2e]
- Updated dependencies [7b0d998]
- Updated dependencies [11bee67]
  - @typesugar/core@0.3.0
  - @typesugar/std@0.3.0
  - @typesugar/collections@0.2.0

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
- Updated dependencies [f086b8b]
- Updated dependencies [612112b]
- Updated dependencies [de93aa3]
- Updated dependencies [e3065ec]
- Updated dependencies [4d4ce68]
- Updated dependencies [f8dcade]
- Updated dependencies [3709f72]
- Updated dependencies [2543157]
- Updated dependencies [c5ebf64]
- Updated dependencies [2ec1797]
- Updated dependencies [d79d995]
- Updated dependencies [0b5bcf8]
- Updated dependencies [a070a0c]
- Updated dependencies [01a547c]
- Updated dependencies [d3243f9]
- Updated dependencies [2694138]
- Updated dependencies [3ae83a6]
- Updated dependencies [7340c04]
- Updated dependencies [8f533b0]
- Updated dependencies [7d84596]
- Updated dependencies [3460709]
- Updated dependencies [aa8c52f]
- Updated dependencies [810833a]
- Updated dependencies [0435dc6]
- Updated dependencies [95602ac]
- Updated dependencies [8b4060d]
- Updated dependencies [a6584d7]
- Updated dependencies [c9a1e3e]
- Updated dependencies [810c4d8]
- Updated dependencies [4b0d84d]
- Updated dependencies [977888e]
- Updated dependencies [283fe78]
- Updated dependencies [eb6e5a8]
- Updated dependencies [0780883]
- Updated dependencies [f6e9683]
- Updated dependencies [0079f40]
- Updated dependencies [f66c14f]
- Updated dependencies [b893cb6]
- Updated dependencies [4e1787c]
- Updated dependencies [f7e2283]
- Updated dependencies [2f7a375]
- Updated dependencies [945648a]
- Updated dependencies [2252df8]
- Updated dependencies [851809b]
- Updated dependencies [718090c]
- Updated dependencies [be347df]
- Updated dependencies [e97d2d1]
- Updated dependencies [1d81282]
- Updated dependencies [2376483]
- Updated dependencies [5d3d92a]
- Updated dependencies [8b0526f]
- Updated dependencies [6f70351]
- Updated dependencies [a591082]
- Updated dependencies [2b2fda8]
- Updated dependencies [4f6ad83]
- Updated dependencies [928566a]
- Updated dependencies [d8f810b]
- Updated dependencies [63bf193]
- Updated dependencies [98adbea]
- Updated dependencies [563e46b]
- Updated dependencies [053978c]
- Updated dependencies [8aaf40f]
- Updated dependencies [76672a0]
- Updated dependencies [c56886c]
- Updated dependencies [ab72bde]
- Updated dependencies [a252187]
- Updated dependencies [93ea406]
- Updated dependencies [c3ad41c]
- Updated dependencies [331ff21]
- Updated dependencies [51a72ca]
- Updated dependencies [e064ef7]
- Updated dependencies [cf7c08b]
- Updated dependencies [2f1744b]
  - @typesugar/core@0.2.0
  - @typesugar/std@0.2.0
  - @typesugar/collections@0.1.2

## 0.1.1

### Patch Changes

- e2cbd69: Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- First stable patch release. Fixes build crash, LSP server stability, Zed extension, and adds pipeline/position-mapper exports to transformer.
- Updated dependencies [e2cbd69]
- Updated dependencies
  - @typesugar/core@0.1.1
  - @typesugar/std@0.1.1
  - @typesugar/collections@0.1.1

## 0.1.1-rc.0

### Patch Changes

- Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- Updated dependencies
  - @typesugar/core@0.1.1-rc.0
  - @typesugar/std@0.1.1-rc.0
  - @typesugar/collections@0.1.1-rc.0
