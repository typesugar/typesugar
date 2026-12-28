# @typesugar/validate

## 0.5.0

### Minor Changes

- ccc9efe: **`parse(schema, data)` takes a schema of Zod, Valibot, ArkType, yup, joi, decoders or another library that implements [Standard Schema](https://standardschema.dev)**, or a type guard such as `is<User>()`. The result has the schema's type. `safeParse` gives a `ValidatedNel`, and `parseAsync` and `safeParseAsync` are for schemas that check asynchronously, as all of yup's do. A function of your own that takes any schema asks for a `Schema<S, A>`:

  ```typescript
  function readBody<S, A = Output<S>>(
    schema: S,
    body: string,
    how: Schema<S, A> = implicit()
  ): NoInfer<A> {
    return parse(schema, JSON.parse(body), how);
  }
  ```

  **The typeclass `Schema` takes the schema's own type**, `Schema<S, A>`, in place of a type function, `Schema<F>`. With `Schema<F>`, TypeScript couldn't work out the type of a result. These are gone:

  | Gone                                                          | Write                                                                         |
  | ------------------------------------------------------------- | ----------------------------------------------------------------------------- |
  | `nativeSchema.parse(isUser, x)`                               | `parse(isUser, x)`, or `assert<User>(x)`, which says what is wrong            |
  | `nativeSchema.safeParse(isUser, x)`                           | `safeParse(isUser, x)`, or `validate<User>(x)`                                |
  | `parseOrElse(S)(s, x, d)`, `nativeParseOrElse`                | `Validated.getOrElseStrict(safeParse(s, x), d)`                               |
  | `parseMap(S)(s, x, f)`, `nativeParseMap`                      | `f(parse(s, x))`                                                              |
  | `parseChain(S)(s, t, x)`                                      | `parse(t, parse(s, x))`                                                       |
  | `parseAll(S)(s, xs)`, `nativeParseAll`                        | `xs.map((x) => parse(s, x))`                                                  |
  | `safeParseAll(S)(s, xs)`, `nativeSafeParseAll`                | `Validated.traverseNel(xs, (x) => safeParse(s, x))`                           |
  | `makeSchema<F>(p, sp)`, `makeNativeSchema`                    | An instance: `/** @impl */ const mine: Schema<MySchema, A> = { validate: … }` |
  | `NativeSchema`, `ValidatorF`, `AssertF`, the `Validator` type | Nothing. A type guard is written `(x: unknown) => x is A`                     |

  `Validated` is in `@typesugar/fp`. For an invalid value, `parse` throws a `ValidationFailedError`, where `nativeSchema.parse` threw an `Error`.

- b7f2279: `validate<T>()` is also a [Standard Schema](https://standardschema.dev), as Zod, Valibot and ArkType schemas are. So routers and form libraries that accept one of those accept `validate<User>()`: Hono's `sValidator`, TanStack Form and others.

  **The `path` of a `ValidationError` is an array of keys.** It was a string:

  | Before                                  | After                                      |
  | --------------------------------------- | ------------------------------------------ |
  | `{ path: "$.tags[1].n", message: "…" }` | `{ path: ["tags", 1, "n"], message: "…" }` |
  | `{ path: "$", message: "…" }`           | `{ path: [], message: "…" }`               |

  Where your code prints a path, write `formatPath(error.path)`. TypeScript reports a path used as a string, except in a template string: `` `${error.path}` `` compiles and gives `tags,1,n`, so search for those. The message of a `ValidationFailedError` still has the paths as text; a key of a record is now written `$.notes.door` instead of `$.notes["door"]`.

  **`validate<T>()` needs `@typesugar/validate` when it runs**, as `assert<T>()` does: its output imports `asStandard`, which makes the function a Standard Schema. If the package is in your `devDependencies`, move it to `dependencies`. `is<T>()` and `validate<T>(value)` still import nothing.

  New exports: `formatPath`, `asStandard` and the type `StandardValidator`.

- d1fb12a: `parse`, `safeParse` and their asynchronous forms take a TypeBox type. Import the instance for your package: `@typesugar/validate/typebox` for `typebox` from 1.3.34, or `@typesugar/validate/sinclair-typebox` for `@sinclair/typebox` 0.34.

  ```typescript
  import "@typesugar/validate/typebox";
  import { parse } from "@typesugar/validate";
  import Type from "typebox";

  const point = parse(Type.Object({ x: Type.Number() }), data); // { x: number }
  ```

### Patch Changes

- 93ecfd1: A macro used where it isn't expanded is an error, TS9236: `const now = comptime`, `parse(is<User>, data)`, `{ is }`, `const { is } = T`, a call through two namespaces (`P.T.comptime(…)`) and a template's tag through one (`` T.regex`…` ``). These compiled, and threw or did nothing when the program ran. Write the call instead, `parse(is<User>(), data)`. For another name rename the import, and to offer a macro from a file of your own write `export { is } from "@typesugar/validate"`. Macros whose function does its job at run time too, such as `pipe`, can still be passed on.

  New for macro authors: `mustExpand: true` says that a macro's function throws, does nothing, or does only a part of the job when it runs. Without it nothing changes for your macro.

  A decorator through a namespace works where a constant holds the namespace (`const N = T`), and `@T.derive(Eq)` also where another file passes it on, with `export * as T from "typesugar"`. They did nothing.

  A function that a file exports under a macro's name (`export { parse as is } from "@typesugar/validate"`) is no longer taken for that macro.

  `extend(x).m()` where `x` may be missing and has an `m` itself says to write `x?.m()`, or `m(x)` for a function `m`. It said that no extension `m` takes the value, also where one does.

  A method that a type only has by a pattern of names (``{ [k: `on${string}`]: () => void }``) counts as the value's own where an extension of that name is imported and typesugar can't be sure of the value's type.

- 25c9044: A `wrap`, `unwrap`, `newtypeCtor`, `packExists`, `useExists` or `unsafeRefine` call has the type of the call as you wrote it, in the type check of the expanded code and in the `.d.ts` files. Until now both had the type of what the call compiles to:
  - `export const id = wrap<UserId>(42)` was `export declare const id = 42;` in the `.d.ts`, and `newtypeCtor<UserId>()` was `(v: any) => any`, so a package's users could pass any number, or anything at all. Rebuild a package that exports such values.
  - `wrap<UserId>(n)` in an `@impl` instance or in a `match` was "Type 'number' is not assignable to type 'UserId'" (TS2322), in `check` and `build`.

  The same goes for `validate`, `is`, `assert` and `assertType` of `@typesugar/validate`: `export const checkUser = validate<User>()` was declared as a function that returns `{ value: User } | { error: any }`, and is now one that returns a `ValidatedNel`. The package exports that type now, so a `.d.ts` can name it in a project that doesn't have `@typesugar/fp` itself (TS2883).

  `wrap`, `unwrap` and `unsafeRefine` still compile to their argument, now with the parentheses it needs. Without them, `return unwrap(` with a comment on the line below returned `undefined`, and `-unsafeRefine<Port>(-1)`, `unwrap("p" in o)` at the start of a `for`, and `unwrap(class {});` didn't parse.

  In CommonJS output, an exported function that a macro's call gives has the name of its variable: `export const f = Some(() => 1)` left `f` without one.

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
- Updated dependencies [3a4aa4e]
- Updated dependencies [5648e7a]
- Updated dependencies [396ed76]
- Updated dependencies [58290bb]
- Updated dependencies [51a402e]
- Updated dependencies [ed0eab2]
- Updated dependencies [b560516]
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
  - @typesugar/fp@0.6.0
  - @typesugar/typeclass@0.5.0

## 0.4.0

### Minor Changes

- 5734077: **Breaking:** typesugar brings its own TypeScript 6, and no longer supports TypeScript 5.9.
  - **No package has a `typescript` peer dependency.** `@typesugar/core` depends on TypeScript 6, and the other packages get core's through the new `@typesugar/typescript`. So your project's `typescript` no longer decides what typesugar checks and expands with.
  - **The editor, `tspc` and ts-loader must run TypeScript 6.** typesugar works inside the TypeScript they run. On another version it stops, with a message that says to run `npm install --save-dev typescript@6`. 5.9 would have been read wrongly: 6.0 renumbered the compiler's type flags.
  - **A project on 5.9 is now checked as TypeScript 6 checks it.** 6.0 changed some defaults: `strict` is on, and `types` is empty, so list the `@types` packages you need (`"types": ["node"]`).
  - `typesugar doctor` warns when the project's TypeScript isn't 6, and no longer fails when there is none.
  - `assertSupportedTypeScript` and `getUnsupportedTypeScriptReason` take a second argument, the name of the program whose TypeScript they are given.
  - `typesugar create` makes a macro package that builds with TypeScript 6, and a library without a `typescript` peer.

- a81c5b8: **Breaking:** `is`, `assert` and `validate` reject values, and report types, that they used to let through.

  Values now rejected:
  - An object without a key its type requires, even if the key's type includes `undefined` or is `unknown`. Make the key optional (`a?: number`) if it may be missing.
  - A `Map` or `Set` with a key or value of the wrong type.
  - A function without the properties its type declares, such as `tag` in `{ (): void; tag: string }`.
  - An array with holes, unless its element type includes `undefined`.
  - An array, `Map`, `Date` or `Error` where the type is a record such as `Record<string, unknown>`.
  - An array where every property of the object type is optional and the array has none of them, such as `[]` for `{ size?: number }`.
  - With `exactOptionalPropertyTypes`, `undefined` in an optional key whose type doesn't include it.

  Types that are now a compile-time error, because their check let wrong values through:
  - A type TypeScript could not resolve, for example because its import is missing.
  - A mapped type over a type parameter, such as `Partial<T>`.
  - An index signature whose pattern the macros can't check, such as `Record<Uppercase<string>, V>`.
  - An interface or class that extends an unresolved type.
  - A `Map` or `Set` whose key or value type the macros can't check.
  - An index signature on pattern or branded keys, or on number keys beside a string signature, whose value type the macros can't check.
  - A type parameter inside an intersection, such as `keyof T & string`.
  - A function type with a property the macros can't check, such as a template literal.

  `assert` and `assertType` throw a `ValidationFailedError`, which lists every problem in `errors`. Its message starts with "Validation failed:", as before, but now includes them all.

### Patch Changes

- 7d789bb: Macros now ask for what TypeScript's public checker API doesn't tell (is this an unresolved type, is this property computed as readonly, what are a mapped type's keys) through functions in `@typesugar/core`. Output is unchanged.
- a60e58a: Fixes to `is`, `assert` and `validate`:
  - Number and pattern index signatures are checked on the keys they cover. `{ [k: number]: string; name: number }` no longer rejects valid values, and ``{ [k: `data-${string}`]: string }`` no longer accepts wrong ones.
  - `Function`, types that extend it, and intersections with a function type accept functions.
  - The generated code works in a file that has its own `Date`, `Array`, `Error` or `Record`, and `is<Date>()` accepts real dates in a program that adds members to `Date`.
  - Error paths point inside recursive types, for example `$.children[0].value`.
  - A recursive type, or a larger type used in several places, is generated once. Output size no longer doubles with each level of nesting.
  - Errors in a tagged union come from the member the tag selects. A wrong `amount` in `{ kind: "paid"; amount: Money } | { kind: "sent"; to: string }` was reported as "expected Event" for the whole value.

- Updated dependencies [1bac2a0]
- Updated dependencies [d4037ca]
- Updated dependencies [937e307]
- Updated dependencies [7d789bb]
- Updated dependencies [cbf9846]
- Updated dependencies [4d317ae]
- Updated dependencies [c27d39e]
- Updated dependencies [208aedf]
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
- Updated dependencies [37a72c3]
- Updated dependencies [6012746]
- Updated dependencies [60ea5cd]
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
  - @typesugar/fp@0.5.0
  - @typesugar/type-system@0.3.0

## 0.3.1

### Patch Changes

- Updated dependencies [aec0c18]
- Updated dependencies [bb98960]
- Updated dependencies [7d016b3]
  - @typesugar/core@0.4.0
  - @typesugar/fp@0.4.0
  - @typesugar/type-system@0.2.1

## 0.3.0

### Minor Changes

- e91b2d9: **Breaking:** every package now requires Node `>=22.12` (was `>=20`). Loading `typesugar.config.*` already needed `process.getBuiltinModule` (Node 20.16+), and CI only tests Node 22. Decided in PEP-060 D10.

### Patch Changes

- Updated dependencies [5be714d]
- Updated dependencies [12e2681]
- Updated dependencies [fd99d44]
- Updated dependencies [e91b2d9]
- Updated dependencies [56218cb]
- Updated dependencies [fbd2c2e]
- Updated dependencies [914eeb4]
- Updated dependencies [7b0d998]
- Updated dependencies [12e2681]
- Updated dependencies [11bee67]
  - @typesugar/core@0.3.0
  - @typesugar/fp@0.3.0
  - @typesugar/type-system@0.2.0

## 0.2.0

### Minor Changes

- 3709f72: Macro identity is (module, export name); validate's `assertType<T>()`; `is<T>(value)`
  - **`@typesugar/core`** (behaviour change, PEP-060 item 8): a macro that declares a `module`
    is now identified in the registry by its kind, `module` and `exportName ?? name`, not by
    its bare name. Two packages can register macros with the same name and both stay loaded.
    Before, the second registration threw "… is already registered" (or, between two
    `@typesugar/*` modules, was silently dropped), so whichever package loaded second lost
    that macro and every macro it registered after it. Registering the same definition again
    (an ESM/CJS or src/dist copy) is still a no-op. A different definition under one identity
    still throws, and so do two different module-less macros of one name and two macros
    claiming one labeled-block label. The bare-name getters (`getExpression(name)` and the
    others) return the module-less macro of that name, else the only macro of that name,
    else `undefined` when several modules provide it. They no longer return whichever loaded
    first. New: `getCandidates(name, kind)` and an optional `kind` argument on
    `getByModuleExport`. `getAll()` lists each macro once.
  - **`@typesugar/transformer-core`**: a call resolves to the macro of the module its import is
    declared in (named, aliased and namespace imports). The import-literal fallback for
    synthetic or detached nodes now picks by the import's module and imported name, and an
    import from `typesugar` that matches two packages' macros is left unexpanded with a
    warning rather than picking one. `@derive` names, JSDoc tags and decorator expand-order
    lookups use the file's imports when several modules provide a name
    (`lookupMacroByName`). `resolveModuleSpecifier` reads the package from the last
    `node_modules/` segment, so pnpm store paths (`node_modules/.pnpm/…/node_modules/@scope/pkg`)
    map to the package and not to `.pnpm`.
  - **`@typesugar/transformer`**: a `__typesugar_macros__` package with one conflicting macro
    still registers the rest and reports the conflict as a load warning.
  - **`@typesugar/validate`**: its macros now declare `module: "@typesugar/validate"`, so
    `assert<T>()` coexists with `@typesugar/testing`'s `assert(cond)` (also on the
    playground, which now preloads validate). New `assertType<T>()`, an alias of
    `assert<T>()` (the typescript-is and typia name), for files that import testing's
    `assert` as well. `is<T>(value)`, `assert<T>(value)`, `assertType<T>(value)` and
    `validate<T>(value)` now check `value` immediately (typia's form). Before, the argument
    was silently dropped and the call returned the checker function, so `if (is<T>(x))` was
    always true. More than one argument is a compile-time error.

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
- Updated dependencies [459807a]
- Updated dependencies [95602ac]
- Updated dependencies [a39fa2d]
- Updated dependencies [8b4060d]
- Updated dependencies [a6584d7]
- Updated dependencies [c9a1e3e]
- Updated dependencies [810c4d8]
- Updated dependencies [4b0d84d]
- Updated dependencies [977888e]
- Updated dependencies [283fe78]
- Updated dependencies [d7d6236]
- Updated dependencies [eb6e5a8]
- Updated dependencies [0780883]
- Updated dependencies [2252df8]
- Updated dependencies [851809b]
- Updated dependencies [8b0526f]
- Updated dependencies [6f70351]
- Updated dependencies [a591082]
- Updated dependencies [2b2fda8]
- Updated dependencies [c30101d]
- Updated dependencies [4f6ad83]
- Updated dependencies [d8f810b]
- Updated dependencies [63bf193]
- Updated dependencies [98adbea]
- Updated dependencies [48b621b]
- Updated dependencies [563e46b]
- Updated dependencies [053978c]
- Updated dependencies [8aaf40f]
- Updated dependencies [c56886c]
- Updated dependencies [ab72bde]
- Updated dependencies [a252187]
- Updated dependencies [93ea406]
- Updated dependencies [c3ad41c]
- Updated dependencies [331ff21]
- Updated dependencies [51a72ca]
- Updated dependencies [cf7c08b]
- Updated dependencies [2f1744b]
- Updated dependencies [5d86014]
  - @typesugar/core@0.2.0
  - @typesugar/fp@0.2.0
  - @typesugar/type-system@0.1.2

## 0.1.1

### Patch Changes

- e2cbd69: Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- First stable patch release. Fixes build crash, LSP server stability, Zed extension, and adds pipeline/position-mapper exports to transformer.
- Updated dependencies [e2cbd69]
- Updated dependencies
  - @typesugar/core@0.1.1
  - @typesugar/fp@0.1.1
  - @typesugar/type-system@0.1.1

## 0.1.1-rc.0

### Patch Changes

- Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- Updated dependencies
  - @typesugar/core@0.1.1-rc.0
  - @typesugar/fp@0.1.1-rc.0
  - @typesugar/type-system@0.1.1-rc.0
