# @typesugar/collections

## 0.4.0

### Minor Changes

- 19fb012: **`union`, `filterEntries` and the other functions work on another library's collections.** `@typesugar/collections/immutable` has instances for Immutable.js's `List`, `Set`, `OrderedSet`, `Map` and `OrderedMap`. Install `immutable` 5 to use it.
  - **`union(a, b)`, `sorted(xs)` and `new HashSet<Point>()` find their instances.** Without typesugar's transformer pass them, as before: a call without them compiles, and throws when it runs.
  - **A union of two `HashSet`s is a set that compares as the first one does.** It used to compare as the instances in the call said, whatever the sets were made with. The results of `intersection`, `difference`, `mapValues` and `filterEntries` too.
  - TypeScript takes the types of elements, keys and values from the collection, callbacks included.
  - New: `contains`, `readonlySetLike`, `readonlyMapLike`, and `withItems` and `withEntries` on `HashSet` and `HashMap`.

  These calls have to be changed:

  | Before                                                             | After                                                                        |
  | ------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
  | `union(a, b, SL, MSL)`, and the other functions with two instances | `union(a, b)`                                                                |
  | `sorted(xs, arraySeqOf(), ord)`                                    | `sorted(xs)`, or `sorted(xs, ord)` for another order                         |
  | `arraySeqOf<number>()`                                             | `arraySeqOf()`, which serves read-only arrays and tuples too                 |
  | `hashSetLike(eq, hash)` and the other `hash…Like` functions        | `hashSetLike()`                                                              |
  | `mutableSetFor(eq, hash)`, then `.create()`                        | `new HashSet(eq, hash)`                                                      |
  | `mutableMapFor(eq, hash)`, then `.create()`                        | `new HashMap(eq, hash)`                                                      |
  | `mapValues` to another type of value                               | `new Map([...m].map(([k, v]) => [k, f(v)]))`                                 |
  | The same for a `HashMap`                                           | `new HashMap<K, W>(eq, hash).withEntries([...m].map(([k, v]) => [k, f(v)]))` |
  | `SL.iterator(s)`, `SL.fold(s, z, f)`                               | `for (const x of s)`                                                         |
  | `MSL.create()`, `PSL.empty`                                        | `SL.withItems(s, [])`                                                        |
  | `ML.keys(m)`, `ML.values(m)`                                       | `for (const [k, v] of m)`                                                    |
  | The types `IterableOnce` and `Iterable`                            | TypeScript's own `Iterable<A>`                                               |

  An instance that you wrote needs `withItems` or `withEntries` instead of `create`, `empty`, `fold`, `iterator`, `keys` and `values`.

  Deprecated, and gone in 0.7.0: `forEach`, `toArray`, `find`, `exists`, `forAll`, `count`, `sum`, `mapEntries`, `seqContains` and `arraySeq`. The editor shows what to write instead of each. Until then:
  - They take any JavaScript iterable. A type of yours that isn't one needs a `[Symbol.iterator]`.
  - `arrayIterableOnce`, `arrayIterable` and `stringIterable` can only be passed to them. They have no `fold` or `iterator` any more.
  - A string is walked by character, not by UTF-16 code unit: `count("💩")` is 1 and was 2. `sorted` does so too.

  Also deprecated, and gone in 0.7.0: `HashSet`'s `toArray()` (write `[...set]`) and `HashMap`'s `getOrElse(k, fallback)` (write `getOrElse(map, k, fallback)`, or `map.get(k) ?? fallback` if no value is `undefined` or `null`).

  `drop(xs, -1)` gives all elements. It gave an extra `undefined` first. A fraction is cut off: `take(xs, 1.5)` gives one element and gave two.

- c4cedd3: **A generic instance can be for several types.** `mapLookup<K, V>(): Lookup<Map<K, V>, K, V>` is found for a `Map<string, number>`, and TypeScript checks the other types at the call. The first type has to mention every type parameter.

  **A generic instance can be for every type under a bound.** `zodParser<S extends ZodType>(): Parser<S, output<S>>` serves each class that extends `ZodType`. An instance for the type itself comes before it, and a narrower bound comes before a wider one. A bound that nearly every type meets, such as `{}`, is TS9012.

### Patch Changes

- Updated dependencies [34976a2]
- Updated dependencies [b6373a1]
- Updated dependencies [3d59791]
- Updated dependencies [0d73ec4]
- Updated dependencies [8663db1]
- Updated dependencies [6e4e51d]
- Updated dependencies [5648e7a]
- Updated dependencies [396ed76]
- Updated dependencies [58290bb]
- Updated dependencies [93ecfd1]
- Updated dependencies [f34af40]
- Updated dependencies [f203f40]
- Updated dependencies [480a070]
- Updated dependencies [1efecb3]
- Updated dependencies [0adc945]
- Updated dependencies [8e7c413]
- Updated dependencies [38e448b]
- Updated dependencies [af4d59a]
  - @typesugar/std@0.6.0
  - @typesugar/typeclass@0.5.0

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

- 1c0158b: `HashSet` and `HashMap` find every key they were given, including an object that holds `NaN` and an invalid `Date`.
  Before, such a key was added again on each `add` or `set` and could not be deleted. `Eq.equals` is no longer called to
  compare a key with itself, so an `Eq` that calls a key unequal to itself no longer makes it a second key.

  They now iterate like native `Set` and `Map`:
  - Keys that share a hash keep insertion order. `@typesugar/graph` can therefore return a different path among equally
    short ones.
  - A key added while iterating is always visited. A loop that keeps adding keys, or deletes and re-adds each one, does
    not end; before, it could end when the keys shared a hash.

- Updated dependencies [910025f]
- Updated dependencies [937e307]
- Updated dependencies [7d789bb]
- Updated dependencies [4d317ae]
- Updated dependencies [c27d39e]
- Updated dependencies [c31f745]
- Updated dependencies [79b923d]
- Updated dependencies [dcba9d5]
- Updated dependencies [67f2aa3]
- Updated dependencies [f19f2bb]
- Updated dependencies [8083918]
- Updated dependencies [5734077]
- Updated dependencies [734151c]
- Updated dependencies [9a56cad]
- Updated dependencies [708df1f]
- Updated dependencies [d9e3ab6]
- Updated dependencies [8c915c3]
- Updated dependencies [8144ed6]
- Updated dependencies [2ce1845]
- Updated dependencies [890c909]
  - @typesugar/std@0.5.0

## 0.2.1

### Patch Changes

- Updated dependencies [1a0ade0]
- Updated dependencies [bb98960]
- Updated dependencies [7d016b3]
  - @typesugar/std@0.4.0

## 0.2.0

### Minor Changes

- e91b2d9: **Breaking:** every package now requires Node `>=22.12` (was `>=20`). Loading `typesugar.config.*` already needed `process.getBuiltinModule` (Node 20.16+), and CI only tests Node 22. Decided in PEP-060 D10.

### Patch Changes

- Updated dependencies [fd99d44]
- Updated dependencies [4226c9b]
- Updated dependencies [b722c99]
- Updated dependencies [e91b2d9]
- Updated dependencies [11bee67]
  - @typesugar/std@0.3.0

## 0.1.2

### Patch Changes

- 76672a0: PEP-053 Waves 4–5: the compiler's hard-coded builtin instance table is gone.
  The ~28 static `registerInstanceMethods(...)` registrations (source-code-as-
  strings copies of the fp/std/effect instances), the deprecated
  `registerInstanceMethods` function, and the internal-registration machinery
  are deleted from `@typesugar/macros`. Instance method bodies now come
  exclusively from source extraction — the same rules for std/fp/effect
  instances as for user instances, no builtin magic. The 16 primitive
  intrinsics (`eqNumber` → `a === b`, …) and the per-program AST registry
  (`registerInstanceMethodsFromAST`) remain. `eitherBifunctor` and
  `flatMapStream` (registrations with no corresponding source instance) are
  dropped. Residual `specialize()`-as-API comment mentions in std/effect/
  collections/validate sources are rewritten for the always-on model.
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
- Updated dependencies [2ec1797]
- Updated dependencies [a070a0c]
- Updated dependencies [3ae83a6]
- Updated dependencies [7340c04]
- Updated dependencies [8f533b0]
- Updated dependencies [7d84596]
- Updated dependencies [3460709]
- Updated dependencies [aa8c52f]
- Updated dependencies [95602ac]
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
- Updated dependencies [928566a]
- Updated dependencies [d8f810b]
- Updated dependencies [63bf193]
- Updated dependencies [98adbea]
- Updated dependencies [563e46b]
- Updated dependencies [76672a0]
- Updated dependencies [ab72bde]
- Updated dependencies [93ea406]
- Updated dependencies [c3ad41c]
- Updated dependencies [331ff21]
- Updated dependencies [e064ef7]
  - @typesugar/std@0.2.0

## 0.1.1

### Patch Changes

- e2cbd69: Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- First stable patch release. Fixes build crash, LSP server stability, Zed extension, and adds pipeline/position-mapper exports to transformer.
- Updated dependencies [e2cbd69]
- Updated dependencies
  - @typesugar/std@0.1.1

## 0.1.1-rc.0

### Patch Changes

- Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- Updated dependencies
  - @typesugar/std@0.1.1-rc.0
