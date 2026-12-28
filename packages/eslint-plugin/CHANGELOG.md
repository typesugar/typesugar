# @typesugar/eslint-plugin

## 0.4.0

### Minor Changes

- 1efecb3: The older forms that 0.5 warned about are removed (PEP-070). Using one is the error TS9232, which names what to write:
  - `match(value, { … })`: `match(value).case(…).then(…)`
  - `let:` and `all:` blocks: `seq:` and `par:`
  - a macro's decorator where it has a JSDoc tag, such as `@derive(Eq)`: `/** @derive(Eq) */`
  - `@instance` and `@deriving`: `/** @impl … */` and `/** @derive(…) */`
  - `@layer`, `@mock`, `@testCases`, `@laws` and `@verifyLaws`: the functions `layer`, `mock`, `testCases` and `laws`
  - `registerExtension`, `registerExtensions` and `"use extension"`: `/** @extension */`, or nothing for the last
  - `includeText`: `includeStr`
  - `@contract`: `import "@typesugar/contracts/syntax"`

  **Before you upgrade**, run `npx typesugar@0.5 fix --code TS9232`. It rewrites most of these. Later versions only rename,
  turn decorators into tags and delete `"use extension"`. The TS9232 page of the docs lists each form.

  `/** @service */` now needs an import from `@typesugar/effect` in its own file, and `laws`, `layer` and `testCases` need all
  their arguments. The options `mode`, `onUndecidable` and `strict` of `VerifyOptions`, and the types `VerificationMode` and
  `UndecidableAction`, are gone: only `@verifyLaws` read them. An instance that a library publishes with an `@instance` tag is found only by its type annotation. The diagnostic suppression rule `MacroDecorator` and the errors TS9402 and TS9403 are gone.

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

- d25d597: **Breaking:** removed `configs.strict` and `strictConfig`. They had the same rules as
  `configs.recommended`; use that instead.
- 5734077: **Breaking:** typesugar brings its own TypeScript 6, and no longer supports TypeScript 5.9.
  - **No package has a `typescript` peer dependency.** `@typesugar/core` depends on TypeScript 6, and the other packages get core's through the new `@typesugar/typescript`. So your project's `typescript` no longer decides what typesugar checks and expands with.
  - **The editor, `tspc` and ts-loader must run TypeScript 6.** typesugar works inside the TypeScript they run. On another version it stops, with a message that says to run `npm install --save-dev typescript@6`. 5.9 would have been read wrongly: 6.0 renumbered the compiler's type flags.
  - **A project on 5.9 is now checked as TypeScript 6 checks it.** 6.0 changed some defaults: `strict` is on, and `types` is empty, so list the `@types` packages you need (`"types": ["node"]`).
  - `typesugar doctor` warns when the project's TypeScript isn't 6, and no longer fails when there is none.
  - `assertSupportedTypeScript` and `getUnsupportedTypeScriptReason` take a second argument, the name of the program whose TypeScript they are given.
  - `typesugar create` makes a macro package that builds with TypeScript 6, and a library without a `typescript` peer.

### Patch Changes

- d4037ca: `--check=expanded` now checks `@opaque` and `@adt` types as declared, and their erasure happens only in the JavaScript (PEP-060 item 3 W2). The text that is type-checked still has `Some(x)`, `None` and `m.value` where the JavaScript has `x`, `null` and `m`, so TypeScript infers, narrows and contextually types them itself, also on names that `match` and `let:` bind and on a rewritten operator's result (`Box(half * half)` is a `Box<Rational>`). `check`, `build`, the bundler plugins' `strict`, `strictOutput`, the ESLint processor and the editor check that text and report the same errors. The editor no longer shows false errors on `Some(...)` and `None` (seven on `docs/examples/fp/option-either.ts`).

  What you may notice:
  - Some real errors that were hidden now appear, with `--check=expanded` and in the editor.
  - The `.d.ts` of a declaration with no type annotation has the type TypeScript infers from the expanded code, which can differ from before. Annotate an exported declaration whose type matters.
  - `build --emit-expanded` and `check --emit-expanded` write the type-checked text, with the calls still in it. `typesugar expand` shows the code that runs. Plain `tsc --noEmit` over that text gives the same errors, except TS9228 below, which only typesugar reports.
  - `TransformResult` has a new `checked` field (`{ code, sourceMap, mapper, erasedReads }`), set when the file erases something: use `result.checked ?? result` to type-check a transform's output.
  - A consumer's `m.value` on a library's `@opaque` type is erased to the value; it used to read `undefined` at run time.
  - An `@opaque` constructor or constant is erased only where nothing else can be meant. The rest stays as written, where it used to be erased:
    - A constructor whose body does anything but return its parameter is called: one that validates (`if (n < 0) throw …`), rounds, parses or has a default. `Percent(200)` used to be `200`, with the check skipped.
    - From a library's `.d.ts`, only a constructor marked with the new `/** @opaque-identity */` tag is replaced by its argument. Any other is called, since a `.d.ts` doesn't show what it does. Mark your library's constructors that only return their argument, as `@typesugar/fp` now does with `Some`, to keep them free for consumers. Building the library with typesugar checks the mark against the body; plain `tsc` doesn't.
    - A constant is replaced only by a literal. `const Marathon = Meters(42195)` is imported; from a `.d.ts` it used to become `null`.
  - `m.value` is erased unless the type in the tag has a `value` of its own: on `@opaque { value: number; currency: string }`, it reads the field. A `value` declared with another type than the tag's (`value: number` on `@opaque string`) is an error at the declaration, and `m.value` is still `m`. A description may follow the type in the tag (`@opaque number The distance in metres`), and JSDoc's braces are accepted (`@opaque {number}`); a tag that doesn't start with a type is an error. `typesugar-dts-transform` leaves the description out of the alias it writes.
  - `typesugar watch` emits a file again when the body of a constructor it uses changes.
  - A power assertion (`assert` from `@typesugar/testing`) shows the value of an erased expression instead of failing on it.

  New error TS9228, under `--check=expanded`: a member of an `@opaque` or `@adt` type that the expansion left in the code and that its run-time value doesn't have (`const { value } = box`, `box["value"]`, `.value` on a name `match` or `let:` binds, or any member used inside the type's own module). It used to read `undefined` or throw with nothing reported. To fix it, read the member directly (`box.value`), or convert explicitly inside the type's own module.

  More accessors are erased: after an optional link (`o?.b.value.k`), called directly (`b.value(42)`), and on a union or constrained type parameter. An instance method that reads an erased member (`twice: (a) => Box(a.value * 2)`) is called rather than inlined, and a function with such a body is not specialised; the copy gave `NaN` or `undefined`. `Box(~1).value ** 2`, `Box(await p).value ** 2` and `Box(...args)` no longer emit invalid code, and an exported `Box(class { … })` keeps its type in the `.d.ts`.

  **Breaking:** under `--check=expanded` (and `--strict`, the unplugin's `strict`), an implicit conversion between an `@opaque` type and its representation is an error: `const o: Option<number> = numberOrNull` and `const n: number = meters` report TS2322, and a representation passed where the type is expected reports TS2345. Today's default check still hides them, except inside `match`, `let:` and contracts: there it reads the expanded code, so it can report an implicit conversion that it used to miss, and a project that builds today can fail. To migrate, convert explicitly: for fp's `Option`, `fromNullable(x)` (or `Some`/`None`) to make one and `toNullable(o)` (or `getOrElse`, `fold`) to read one, both from `@typesugar/fp/data/option`; for your own type, its constructor, its identity accessor (`m.value`), or `x as unknown as Meters` where you mean to change the view. Inside the module that declares an `@opaque` type nothing is rewritten, so convert explicitly there too: `m.value` and method calls on the type itself are not erased in that file, and the expanded check reports them (TS9228).

  **Breaking:** `@typesugar/core` removes `opaqueTypesAsUnderlying`, `opaqueTypesAsUnderlyingServed` and `ServedText` (the runtime view the expanded check used to read `@opaque` types through). It adds `eraseTo`, `eraseTagName`, `isErased`, `erasedValueOf`, `skipErasures`, `parenthesizedErasure`, `exponentBase`, `withKeptForms`, `findErasedReads`, `isTypeNodeNameableAt`, `canonicalSymbol`, `typeInTag`, `writtenFormOf`, `OPAQUE_IDENTITY_TAG`, `returnsItsParameter`, `valueAccessorOf`, `askMember`, `hasMember`, `withoutCasts`, `onlyValueOf`, `getTypeRewriteDeclarations`, `getTypeRewritesWithin` and `forEachTypeWithin`; `@typesugar/transformer-core` adds `CheckedText`, `placementInSource` and `survivingMemberDiagnostics`; `@typesugar/macros` exports `opaqueTagType`, `opaqueIdentityAttribute` and `readsOpaqueMember`. A macro that replaces an `@opaque` constructor call or accessor itself should wrap the value with `eraseTo`, so the check still sees the original.

- d334c3a: `configs.recommended` and `configs.full` now select `.ts` and `.tsx` files themselves. With
  only a typesugar config in `eslint.config.js`, ESLint used to ignore every TypeScript file.
  They still set no parser: put `...tseslint.configs.recommended` from `typescript-eslint`
  before them. They no longer change rules for `.mts` and `.cts` files, which the processors skip.
- e2af23d: `eslint --fix` no longer deletes code that macros use.
  - `configs.recommended` reported names used only in a decorator, a contract block, a JSDoc `@derive`
    or an extension call as unused, and `--fix` could remove their imports. It now lints contract
    blocks and class decorators as written, and counts the names macros use.
  - `--fix` and editor suggestions no longer remove an unused import, or apply
    `consistent-type-imports`, under `configs.recommended`: only the type checker knows whether a macro
    uses the import. Both are still reported.
  - `configs.full` turns off `no-unused-labels` and `no-labels`. In a file it didn't expand, `--fix`
    deleted labels such as `requires:`. The lightweight processor now also ignores those rules on macro
    labels when it is used without a preset.
  - Any decorator is accepted on an interface, function, type alias, variable, enum or namespace, for
    example `@tailrec`, `@cfgAttr` and `@service`. ESLint used to stop with "Decorators are not valid here".
  - `configs.recommended` covers `.mts` and `.cts` files.
  - An unused import from a package whose name only starts with `typesugar` is reported.

  Class decorators now reach the parser, so the config needs a TypeScript parser, as the setup shows.

- d4200c6: `/** @extension */` works on a `const` object. Every function in the object is an extension method in the file that declares it, as for a namespace:

  ```ts
  /** @extension */
  const NumberOps = { double: (n: number) => n * 2 };

  (5).double(); // NumberOps.double(5)
  ```

  A `let` object, a destructuring pattern, and a call at the top level above the object are errors. Another file still needs the tag on its import.

  `typesugar check`, the editor and the ESLint plugin no longer report a file's own `@extension` function, object or namespace as unused when an extension call uses it. A function's own properties are never extension methods.

  `mayHaveLocalExtension` takes the type checker and the program as a third argument.

- d6a7b0b: The contracts prover uses what the function body establishes, and `assert:` blocks state it (PEP-069 Wave 3).
  - With `proveAtCompileTime`, a check can be proven from branches, early exits, checks that ran before it and constants of the file, not only from parameter types. A postcondition is proven at every `return`.
  - New `assert: { ... }` block, in any block of a function: a check at that point, which throws `AssertionError`, or nothing if it is proven there. `mode` strips it together with preconditions.
  - **Breaking:** `assert` is a contract label in every file that imports `@typesugar/contracts/syntax`.
  - **Breaking:** a `requires:` or `ensures:` block inside another statement is a compile error. It was never checked there.
  - A condition without braces (`requires: x > 0;`) is checked when it is the function's only contract. It was silently ignored.
  - A condition with a message, such as `(n > 0, "n must be positive")`, is no longer reported as TS2695, nor `result` in an `ensures:` block as TS2448 when the body declares its own `result`.
  - `comptime(...)` is evaluated once per call, also when a proof needs its value.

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

- e97d2d1: `match: switch` has guards: `case P && cond:`. When the condition is false the switch tries the next case, and the condition can use the names `P` binds (they are read from the scrutinee, `w` → `s.w`). `case _ && cond:` is a condition alone, which is how a value computed at run time is compared (`case _ && n === twice(m):`). The condition is tested for truthiness, as `.if()` does (`case { name } && name:` matches a non-empty name). A guarded case covers nothing for exhaustiveness, as `.if()` in the fluent form. `typesugar check` reports a type error in a guard at the guard, and nothing about the label as written; the ESLint processor drops `no-constant-binary-expression` on a guarded label's pattern.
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
  - @typesugar/preprocessor@0.1.1

## 0.1.1-rc.0

### Patch Changes

- Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- Updated dependencies
  - @typesugar/transformer@0.1.1-rc.0
  - @typesugar/preprocessor@0.1.1-rc.0
