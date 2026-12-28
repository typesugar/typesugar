# @typesugar/fp

## 0.6.0

### Minor Changes

- b560516: **`Kind<OptionF, number>` is an `Option<number>`.** TypeScript works `Kind<F, A>` out once it knows `F`, where it was a marker that no value fitted. So fp's instances are what they say: `optionMonad` is a `Monad<OptionF>`, and can be given to a function that asks for one, also with plain `tsc`:

  ```typescript
  function double<F>(F: Functor<F>, fa: Kind<F, number>): Kind<F, number> {
    return F.map(fa, (x) => x * 2);
  }

  const n: Option<number> = double(optionMonad, Some(21)); // TS2345 before
  ```

  - **A typeclass of your own that others extend** should extend `HigherKinded<F>`, from `@typesugar/type-system`: `interface Functor<F> extends HigherKinded<F>`. TypeScript then finds `F` when a function that asks for your `Functor<F>` is given an instance of a typeclass that extends it.
  - **`composeFunctor` returns a `Functor<ComposeF<F, G>>`,** which takes real values: `composeFunctor(arrayFunctor, optionFunctor)` maps over an `Option<number>[]`. It was a `Functor<[F, G]>`, which took none.
  - **An instance that you annotate keeps its annotation in the published `.d.ts`:** `export const boxFunctor: Functor<BoxF> = …` is a `Functor<BoxF>` there too. It was written out as an object type, which a function that asks for a `Functor<F>` couldn't find `F` from.
  - **`Apply<F, A>` is gone from `@typesugar/type-system` and `@typesugar/fp/hkt`.** It computed what `Kind` left as a marker. Write `Kind<F, A>`.
  - **`ApplicativeOf<F>` and `MonadOf<F>` are gone from `@typesugar/fp/instances`.** Write `Applicative<F>` and `Monad<F>`.
  - **`__kind__` is no longer a member of an applied type.** Code that read `Kind<OptionF, number>["__kind__"]` has to name the type itself.

- a823361: **"No instance found" says where one is.** TS9001 now names an instance that the file doesn't import, with the import as a fix: in another file of the project, or in another entry of the typeclass's package, such as `graph/links` for a typeclass of `graph`. In a generic function it says which parameter to add. It says when an `@impl` isn't a tag because it comes after other text on its line, with a fix. Where nothing says the type, as in `new HashSet()`, it asks for the type argument. It no longer suggests `@derive` for a typeclass that can't be derived.

  **More places where `implicit()` would throw are errors:**
  - TS9016: a default that no call can fill in, such as `{ S = implicit() }`. It is reported where the function is declared, so a library finds it before its users do. Before, each call was an error, and in another package none was.
  - TS9017: `undefined` passed for such a parameter. This was TS9999.
  - TS9018: the function used as a value of a type without the parameter, as in `const print: (n: number) => string = log`, for a `log(value, S = implicit())`, or `promise.then(print)`. This passed the check and threw when it was called. The fix is a function that calls it, `(n) => log(n)`, and `typesugar fix` writes it. For an argument, and for a variable or member that can change, it is only offered. A function inside another value is found too, as in `const api: Api = table`, and so is a class with such a constructor, as in `make(HashSet<number>)`. `[1, 2].map(print)`, where `map` passes an index for the instance, says this in place of TypeScript's TS2345.

  **fp's, math's and sql's functions that make an instance are found**, such as `getOptionEq` for an `Eq<Option<number>>`, `moneyOrd` and `Meta.array`. `List`'s have to be passed still: an empty list is `null`, which such an instance can't be for (TS9012).

  **math's `normedNumberArray` and effect's `effectOptionMonadError` are found too.** They had no tag.

- 480a070: A call to a function that returns a registered `Result` type is no longer rewritten where an `Option`, `Either` or `Promise` is expected.
  No typesugar package registered a `Result`, so this changes nothing unless a macro package of yours called `registerResultSource`. Convert the
  value where you use it instead.

  These exports are gone:
  - `@typesugar/macros`: `registerResultSource`, `getResultSources`, `resultSourceKey`, `registerResultAlgebra`, `getResultAlgebras`,
    `resultAlgebraKey`, and the types `ResultSource`, `ResultAlgebra` and `DeclarationRef`.
  - `@typesugar/fp/macros`: `optionResultAlgebra` and `eitherResultAlgebra`.
  - `@typesugar/std/macros`: `promiseResultAlgebra`.
  - `@typesugar/transformer-core`: `tryReturnTypeDrivenSpecialize`, `specializeForResultAlgebra`, `rewriteResultCalls` and
    `getContextualTypeForCall`.
  - `@typesugar/core`: the type `KeptImport`, and the `imports` option of `eraseTo`.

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

- 3a4aa4e: `import { isValid } from "@typesugar/fp"` can be bundled for a browser. esbuild failed with `Could not resolve "node:readline"`, which `Console.readLine` imports. It now asks Node for that module when it reads a line.
- Updated dependencies [abe0381]
- Updated dependencies [24501d1]
- Updated dependencies [09dfd19]
- Updated dependencies [71fb846]
- Updated dependencies [044ed5c]
- Updated dependencies [643ed99]
- Updated dependencies [34976a2]
- Updated dependencies [832779e]
- Updated dependencies [f89bf7f]
- Updated dependencies [660dbac]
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
- Updated dependencies [7a99794]
- Updated dependencies [4ecb6ed]
- Updated dependencies [5f68c3a]
- Updated dependencies [7038d55]
- Updated dependencies [6e4e51d]
- Updated dependencies [5258306]
- Updated dependencies [5648e7a]
- Updated dependencies [60f5ab2]
- Updated dependencies [827cc28]
- Updated dependencies [396ed76]
- Updated dependencies [58290bb]
- Updated dependencies [51a402e]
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
- Updated dependencies [d6bb5ef]
- Updated dependencies [adb476f]
- Updated dependencies [db1e227]
- Updated dependencies [38e448b]
- Updated dependencies [76c64d3]
- Updated dependencies [7a99794]
- Updated dependencies [be44101]
- Updated dependencies [af4d59a]
- Updated dependencies [7c321b9]
- Updated dependencies [210ad31]
- Updated dependencies [768654d]
- Updated dependencies [6de3d71]
- Updated dependencies [ab9df75]
- Updated dependencies [d936116]
- Updated dependencies [4660256]
- Updated dependencies [753858b]
  - @typesugar/core@0.6.0
  - @typesugar/macros@0.6.0
  - @typesugar/contracts@0.5.0
  - @typesugar/std@0.6.0
  - @typesugar/type-system@0.4.0

## 0.5.0

### Minor Changes

- 6012746: **Breaking:** the Do builders, `OptionImpl`, `EitherImpl`, `ReaderT` and functions that always threw are gone; `Option.filter` narrows, `Option.toEither` has no `_tag`, and `unite`, `ordDate`, `IdF` and several laws are corrected.

  **Changed**
  - `Option.filter` narrows with a type guard. TypeScript infers one from `(x) => x !== undefined`, so a later fallback of the wider type no longer compiles.
  - `Option.toEither` returns the package's own `Either`, `{ left }` or `{ right }`, without a `_tag`. It is also a method.
  - `unite` flattens, as its type says, and needs an instance with `flatMap`.
  - `ordDate` treats invalid dates as equal to each other and sorts them after every other date.
  - `IdF` stands for the exported `Id` class. The `Id<A> = A` alias in `@typesugar/fp/hkt` is gone.
  - `monadLaws` and `flatMapLaws` check that `ap` agrees with `flatMap`; in `flatMapLaws` this replaces "flatMap consistency". `sequenceLaws` checks "sequence naturality", with two inputs, in place of "sequence via traverse". `monadStackSafetyLaws` recurses through `flatMap`, so only stack-safe monads such as IO pass. Its law is named "recursion stack safety", not "tailRecM stack safety".
  - `foldableLaws` and `traverseLaws` no longer return "foldMap consistency" and "traverse preserves structure", which repeated other laws.

  **Removed, with what to use**
  - `Do`, `DoBuilder`, `OptionDo`, `OptionFor`, `EitherDo`, `EitherFor`, `IOFor`, `ComputationBuilder`, `optionCE`:
    - with the transformer, `let:` / `yield:` for Option, Either, List and IO, after `import "@typesugar/std/syntax/do"`;
    - without it, or for State, Reader and Writer, `pipe` with the type's own `Do`, `bind` and `let_`, from `@typesugar/fp/data/option`, `@typesugar/fp/data/state` and so on. IO's are on `IODo`;
    - for your own monad, call its `flatMap`.
  - `chain(x).map(f).run()`: `pipe(x, f)`.
  - `asyncDo`, `yieldAsync`: `async` / `await`.
  - `OptionImpl`, `EitherImpl`: `Option`'s methods, and the functions of `Option` and `Either`.
  - `fmap`, `bind`, `applyF`, `foldL`, `orElseK`: the instance's `map`, `flatMap`, `ap`, `foldLeft` and `combineK`.
  - `fpFlatMapInstances`: `flatMapOption`, `flatMapEither()`, `flatMapIO`, `flatMapList`, `flatMapValidated()`.
  - `many`, `some`, `flatTraverse`, which always threw: `manyBounded` and `someBounded`, which take a maximum count and need `flatMap`, and `flatTraverseK`. All three are in `AlternativeOps` or `TraverseOps` from `@typesugar/fp/typeclasses`.
  - `ReaderT`, which could not be mapped or chained: a function `(r: R) => M`, or `Reader<R, M>`.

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

- 60ea5cd: IO no longer leaks a resource when a program is cancelled or fails part-way, and `memoize` no longer returns another argument's result.

  **IO**
  - `IO.bracket` runs `release` when `use` throws instead of returning a failing program.
  - A cancel (from `IO.race`, `IO.timeout` or `runIOCancelable`) no longer interrupts an acquire or a finalizer. It waits for an acquire, then releases; a finalizer runs to its end. So an acquire that waits, such as `sem.acquire()` inside `IO.bracket`, holds up the cancel until it completes: use `Semaphore.withPermit`, whose wait can be cancelled. So can that of `ResourcePool.borrow`, which no longer loses the resource.
  - Cancelling `IO.both`, `IO.parTraverse` or `IO.parSequence` cancels every branch and waits for their finalizers. Before, the branches ran on. When the function given to `parTraverse` throws, the programs already started are cancelled too.
  - A program cancelled during its last synchronous step ends as cancelled; its result is discarded.
  - A cancelled program can't continue through a handler when one of its finalizers fails: the finalizer's error becomes the `cause` of the `IOCancelledError`.
  - New `IO.timeoutTo(io, ms, fallback)`, for a program whose result can be `null`, which `IO.timeout` can't tell from a timeout.

  **Data types**
  - `memoize` tells apart Maps, Sets, RegExps, class instances with private state, and functions with the same source. It used to give such arguments one cache entry. Cyclic arguments work. Class instances now share a result only with themselves, so if you create an equal instance for each call, use `memoizeWith`.
  - `isLeft`, `isRight`, `isValid`, `isInvalid`, `isFailure` and `isSuccess` go by the values, so `{ left: "e", right: undefined }`, which the types allow, is a Left. `match` patterns still go by which key is present.
  - `List.exists` finds a matching element that is `null`.
  - `arrayFunctor`, `arrayMonad` and `arrayFoldable` pass a callback only the arguments their types name, not the index.
  - Accumulating errors or logs from many elements (`Validated.traverse`, `Writer.traverse`, `combineAll`) takes linear time for arrays, List and NonEmptyList.

  **New exports and types**
  - The package root exports `Option`, `Either`, `List`, `NEL`, `RemoteData`, `LogWriter`, `SumWriter` and `ProductWriter` as values too, so the documented `Option.map(opt, f)` works.
  - Monad instances for List, NonEmptyList, IO, State, Reader and Writer (`listMonad`, `ioMonad`, `stateMonad()`, …) and `validatedApplicative(semigroup)`, which reports the errors of both sides. `traverseArray` and `sequenceArray` accept them, with the concrete types.
  - `Option` has the methods `zipWith`, `flatten` and `ap`.
  - `flatMapEither()` and `flatMapValidated()` have `ap`.

- Updated dependencies [212dc86]
- Updated dependencies [910025f]
- Updated dependencies [38e7db0]
- Updated dependencies [a5e2ce7]
- Updated dependencies [1bac2a0]
- Updated dependencies [7a13f4a]
- Updated dependencies [d4037ca]
- Updated dependencies [937e307]
- Updated dependencies [7d789bb]
- Updated dependencies [cbf9846]
- Updated dependencies [efab3ab]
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
- Updated dependencies [4c79686]
- Updated dependencies [b52438e]
- Updated dependencies [d4200c6]
- Updated dependencies [d6a7b0b]
- Updated dependencies [46cb2c3]
- Updated dependencies [37a72c3]
- Updated dependencies [96ae2ca]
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
- Updated dependencies [ff6697f]
- Updated dependencies [786af6e]
- Updated dependencies [981455c]
- Updated dependencies [67f2aa3]
- Updated dependencies [f19f2bb]
- Updated dependencies [8083918]
- Updated dependencies [c79e079]
- Updated dependencies [b3bc52c]
- Updated dependencies [7d66167]
- Updated dependencies [832ce5c]
- Updated dependencies [eab2a5f]
- Updated dependencies [fa0552e]
- Updated dependencies [ac08e38]
- Updated dependencies [5734077]
- Updated dependencies [dce3090]
- Updated dependencies [607bec7]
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
- Updated dependencies [bccf1db]
- Updated dependencies [ac73e75]
  - @typesugar/macros@0.5.0
  - @typesugar/std@0.5.0
  - @typesugar/contracts@0.4.0
  - @typesugar/core@0.5.0
  - @typesugar/type-system@0.3.0

## 0.4.0

### Minor Changes

- 7d016b3: **Breaking:** an `@impl`/`@instance` tag's typeclass is the declaration its name resolves to at the instance, never the name it spells (PEP-060 item 13, wave 3). A tag whose typeclass is not a type in scope there is skipped with a warning (and the `@impl` macro generates no `Type.TC` companion for it); a `: TC<T>` annotation or `derived<TC<T>>()` whose `TC` resolves to nothing is not an instance either (TypeScript already reports the unknown type). Migration: import (or `import type`) the typeclass the tag names; a library whose tag type would otherwise be used only in the tag (declaration emit drops such an import) writes it by module, `@impl import("@typesugar/std").Destructure<…>`. A `@derive` companion's generated tag does the same when the derive's file imports the typeclass (`/** @impl import("@typesugar/std").Eq<Point> */`), so a library's `.d.ts` built with this release keeps its companions as instances; rebuild a library's declarations to pick it up. In a host that can't resolve modules (the playground), an import from an unresolved package names `(package, name)`. `resolveTypeclassNameAt` takes an optional program for `import("…")` names, `ScannedInstance` gains `typeclassModule`, and `ScannerCheckerFailure` a `kind`. Module specifiers are resolved through the host the program was created with (`resolveModuleInProgram`), not `ts.sys`.

  **Breaking:** `@typesugar/std` declares `Show` (`show(a)`, a method) with primitive instances, `makeShow`, `showArray` and a `@typesugar/std/syntax/show` marker. `@typesugar/fp` re-exports std's `Show`, `Semigroup` and `Monoid` instead of declaring its own, so `Monoid.empty` is a method: write `empty: () => x` in instances and call `M.empty()`. fp's primitive `Show` instances, `showArray`, `makeShow`, `semigroupString`/`monoidString` are std's, and `semigroupSum`/`monoidSum` are std's `semigroupNumber`/`monoidNumber`. fp's `SumWriterMonoid` is std's `monoidNumber` too. fp's alternatives (`semigroupProduct`, `monoidProduct`, `ProductWriterMonoid`, `semigroupAll`/`monoidAll`, `semigroupAny`/`monoidAny`) are checked with `satisfies` instead of annotated, so they are dictionaries to pass explicitly, not instances that would make `summon<Monoid<number>>()` ambiguous. `typesugar`'s `Show` type is std's. `@typesugar/macros`' primitive dictionaries (`showNumber`, `eqNumber`, …) and fusion's `LazyPipeline` dictionaries are no longer `@impl` instances (their tags named typeclasses those packages don't declare); std's instances serve those types.

### Patch Changes

- Updated dependencies [aec0c18]
- Updated dependencies [1a0ade0]
- Updated dependencies [bb98960]
- Updated dependencies [7d016b3]
  - @typesugar/core@0.4.0
  - @typesugar/macros@0.4.0
  - @typesugar/std@0.4.0
  - @typesugar/contracts@0.3.1
  - @typesugar/type-system@0.2.1

## 0.3.0

### Minor Changes

- e91b2d9: **Breaking:** every package now requires Node `>=22.12` (was `>=20`). Loading `typesugar.config.*` already needed `process.getBuiltinModule` (Node 20.16+), and CI only tests Node 22. Decided in PEP-060 D10.
- 11bee67: **Breaking:** syntax activation and operator, method and do-notation dispatch identify a typeclass by its declaration, not its name (PEP-060 item 13, wave 2). A marker's `@syntax-operators`/`@syntax-methods <TC>` tag is resolved in the marker module, so the module must declare, import or re-export the typeclass; a tag that resolves to nothing activates nothing and the importing file gets a warning. Migration: add `export type { TC } from "<where TC is declared>"` to the marker module (std's and fp's markers do). The typeclass index no longer merges two typeclasses that share a name (`TypeclassOpInfo.conflictedOps` is gone), and `OperatorCandidate`/`MethodCandidate` carry `typeclass: TypeclassRef`. `ResolutionScope`'s activation methods take a `TypeclassRef`. `registerSyntaxMarkerFallback` entries and the typeclass index's built-in seeds name a typeclass as `{ module, name }`, and `findSyntaxMarkerSpecifiers` takes one for operators and methods; these apply only to the declaration of that module and name, and only where the checker can't resolve the marker import (the playground). `let:`/`par:` use instances of std's `FlatMap`/`ParCombine` and `match` uses std's `Destructure`: an instance of a different typeclass with the same name (one declared in your own module) no longer serves them, while a renamed import of std's does. `resolveDoNotationInstance` takes the typeclass (`STD_FLATMAP`, `STD_PAR_COMBINE`). std now declares `Default` and `TypeGuard` as typeclasses, for their markers to re-export. The identity helpers (`TypeclassRef`, `sameTypeclassRef`, `TypeclassRefSet`, `followTypeclassSymbol`, `typeclassModuleOf`) moved to `@typesugar/core`; macros re-exports them. A marker's tag name is looked up in the module's exports before its scope, and a name that means only a default-lib global (lib.dom's `Range`) activates nothing, with the warning. A tag on an `export … from` statement still activates in source but warns, because `.d.ts` bundlers drop comments on export statements (put it on an exported `const`). A typeclass's module is read from package.json through the host the program was created with (`registerProgramHost`, called by the transformer), cached per program, and from the `node_modules/<package>` path where there is no file system. `sameTypeclassRef` compares a `{ module, name }` reference with a declaration's module, as `isSameTypeclass` does, and treats one package's ESM and CommonJS declaration files (`index.d.ts`, `index.d.cts`) of a typeclass as the same typeclass. std's do-notation fallback table (`resolveStdDoFallback`, which now takes the macro context) is consulted only for a marker import the checker can't resolve, like the syntax marker fallback.

### Patch Changes

- Updated dependencies [5be714d]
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
  - @typesugar/core@0.3.0
  - @typesugar/macros@0.3.0
  - @typesugar/std@0.3.0
  - @typesugar/contracts@0.3.0
  - @typesugar/type-system@0.2.0

## 0.2.0

### Minor Changes

- e92220f: 1.0 public-API pruning (audit/ARCH-REVIEW-2026-11-TRIAGE.md, PR 3). Removes exports that
  nothing in the compiler used, that were deprecated, or that duplicated a newer API.

  **`@typesugar/core`**
  - Macro capabilities (`capabilities.ts`, never enforced): `createRestrictedContext`,
    `resolveCapabilities`, `DEFAULT_CAPABILITIES`, `MacroCapabilities`.
  - Prelude table (`prelude.ts`, never consulted): `DEFAULT_PRELUDE`, `getPreludeTypeclasses`,
    `getPreludeEntry`, `isPreludeMethod`, `isPreludeOperator`, `generatePreludeDeclaration`,
    `METHOD_TO_TYPECLASS`, `OPERATOR_TO_TYPECLASS`, `PreludeEntry`. The `resolution.prelude`
    config option is unchanged.
  - Manifest discovery (never called): `discoverManifests`, `createManifestRegistry`,
    `mergeManifestIntoRegistry`, `getManifestRegistry`, `resetManifestRegistry`,
    `DiscoveredManifest`, `ManifestDiscoveryOptions`, `ManifestRegistry`. The manifest schema types,
    `loadManifest` and `validateManifest` stay.
  - Diagnostics: `legacyToRichDiagnostic`, `printDiagnostic`, `printDiagnostics`,
    `renderDiagnosticsCLI`, and the `writer` option of `CLIRenderOptions` (only the printers read
    it). `renderDiagnosticCLI` stays.
  - `createInstanceLocation`, `InMemoryExpansionCache`.

  **`@typesugar/macros`**
  - The `impl("TC<T>", {...})`, `typeclass("Name")` and `instance("TC<T>", {...})` expression
    macros (`implMacro`, `typeclassMacro`), left over from the removed preprocessor. Use
    `/** @impl TC<T> */` and `/** @typeclass */` (JSDoc) or the decorator forms; they are the only
    forms. The instance scanner no longer recognises a `const x = impl("TC<T>", …)` initializer.
  - The runtime stubs `typeclass(name)` and `impl(desc, obj)` lose their expression overloads;
    `typeclass`, `impl` and the deprecated `instance` remain as decorators.
  - `generateStandardTypeclasses`, `getAllTypeclassDefs`, and the `SemigroupPrimitives` /
    `MonoidPrimitives` aliases (use `Semigroup` / `Monoid`).

  **`@typesugar/typeclass`**: `implMacro` and `generateStandardTypeclasses` re-exports.

  **`typesugar`**: the expression overloads of the `typeclass`, `impl` and `instance` stubs, as
  above.

  **`@typesugar/transformer-core`**
  - `isExtensionEnabled` and `fallbackNameLookup` (internal, unused).
  - `JSDOC_MACRO_TAGS` is now a `ReadonlySet<string>` of tag names instead of an identity map,
    without the dead `operators`/`operator` entries (no macro has either name; an `@operators` JSDoc
    tag is now left alone instead of being reported as an unknown macro tag).

  **`@typesugar/std`**
  - Range: the deprecated function API (`range`, `rangeInclusive`, `rangeBy`, `rangeReversed`,
    `rangeIterator`, `rangeToArray`, `rangeForEach`, `rangeMap`, `rangeFilter`, `rangeReduce`,
    `rangeContains`, `rangeSize`, `rangeFirst`, `rangeLast`, `rangeIsEmpty`) and the `RangeExt` and
    `RangeExtensions` objects. Use the extension methods: `(1).to(10).step(2).toArray()`. The
    `Range` type, `eqRange` and `ordRange` stay.
  - Legacy typeclasses that duplicated newer ones or had no instances: `Parseable` (and
    `ParseResult`), `Printable`, `Coercible`, `Defaultable`, `Copyable`, `Sized`, `Identifiable`,
    `Reducible`, `Zippable`, `Splittable`, `Searchable`, with all their instances
    (`parseableNumber`, `printableNumber`, `numberToString`, `defaultNumber`, `copyableArray`,
    `sizedString`, …). Use `Clone`, `Debug`, `Json`, or fp's `Show`.
  - `registerParCombine` (deprecated) and its generic fallback builder, which emitted an
    unimportable `getParCombine("X")` call. Declare an `@impl ParCombine<F>` instance instead.

  **`@typesugar/fp`**: the third Option/Result implementation (`ZeroCost`, `ZeroCostOptionOps`,
  `ZeroCostResultOps`, `ZeroCostOption`, `ZeroCostResult`, `ZeroCostOk`, `ZeroCostErr`, the
  `@typesugar/fp/zero-cost` subpath) and the `zeroCostOptionMacro`/`zeroCostResultMacro` macros
  that only inlined calls to it. fp's `Option` (`A | null`) is the zero-cost Option.

- 459807a: **Breaking for `@typesugar/fp` users.** fp's `Eq`, `Ord` and tuple helpers now use
  `@typesugar/std`'s names, argument order and semantics, so an instance of one package's `Eq`/`Ord`
  is an instance of the other's, and the `===`/`!==`/`<`/`<=`/`>`/`>=` operator rewrites (activated
  by `@typesugar/std/syntax/eq/ops` and `.../ord/ops`) call methods that exist on fp's instances.
  Before, `a === b` on an fp instance compiled to `inst.equals(a, b)`, which threw at run time.

  | Before                                                                                          | After                                                                            |
  | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
  | `Eq<A>.eqv(x, y)`                                                                               | `Eq<A>.equals(x, y)` and `Eq<A>.notEquals(x, y)` (required)                      |
  | `Ord<A>` extends `{ eqv }`                                                                      | `Ord<A>` extends `{ equals, notEquals }`                                         |
  | `neqv(E)(x, y)`                                                                                 | removed; use `E.notEquals(x, y)`                                                 |
  | `eqBy(E, f)`                                                                                    | `eqBy(f, E = eqStrict())`                                                        |
  | `ordBy(O, f)`                                                                                   | `ordBy(f, O)`                                                                    |
  | `makeEq(eqv)` returns `{ eqv }`                                                                 | `makeEq(equals)` returns `{ equals, notEquals }`                                 |
  | `constant(a)` returns `(_: B) => a`                                                             | `constant(a)` returns `() => a` (a thunk, as in std)                             |
  | `mapFst(f)(pair)`, `mapSnd(f)(pair)`                                                            | `mapFst(pair, f)`, `mapSnd(pair, f)` (pair first, as in std)                     |
  | `bimap(f, g)(pair)` (tuple, `syntax/pipe`)                                                      | `bimap(pair, f, g)`                                                              |
  | `@typesugar/fp/syntax` exported its own `Monad` interface and a `{ pure, flatMap, map }` `IODo` | `@typesugar/fp/syntax` re-exports the same `Monad` and `IODo` as `@typesugar/fp` |

  To migrate an `Eq` instance written as an object literal, rename `eqv` to `equals` and add
  `notEquals: (x, y) => !equals(x, y)` (or build it with `makeEq`). The `getEq`/`getOrd` of every
  fp data type (Option, Either, List, NonEmptyList, Validated, RemoteData) and fp's law suites use
  the new names. `flatMapValidated` is deliberately not an `@impl` instance (a scope-found FlatMap
  would make `let:` over Validated short-circuit); its comment now says so. The contracts prover
  reads `equals(L, R)` / `E.equals(L, R)` as an equality, as it did `eqv`.

- 95602ac: The built-in extractors are `Destructure` instances owned by the packages that
  own the types. `@typesugar/fp` ships `destructureSome`/`destructureNone`,
  `destructureLeft`/`destructureRight`, `destructureCons`/`destructureNil` and
  (new) `destructureValid`/`destructureInvalid` next to Option, Either, List and
  Validated, each with a `@destructure` descriptor, so `match(o).case(Some(v))`
  compiles to the same inlined test and binding as before (pinned in tests).

  **Breaking:** `match.ts` no longer special-cases these names. An extractor
  follows the constructor's symbol: a `Some`/`Left`/`Ok`/... that is not fp's
  needs its own instance. The `_tag`-based fallback (used when the scrutinee's
  type had a `_tag` property) and the `Ok`/`Err` extractors for
  `{ ok: true; value }` results are gone: declare instances with
  `@destructure _tag = "Some" -> value` / `@destructure ok = true -> value`, or
  use object patterns. Exhaustiveness for key tests is now general: `has k`
  extractors cover a union when every member has a required `k`.

- 98adbea: PEP-052 Wave 4: de-magicking — HKT typeclass knowledge is
  declaration-derived and the dead post-registry surfaces are gone.
  - REMOVED: `hktTypeclassNames`, `registerHKTTypeclass`, the
    `hktExpansionRegistry` hardcoded seeds, and the hand-written HKT signature
    templates. `isHKTTypeclass` now derives from the `@typeclass` interface
    declaration (type parameter used as `Kind<F,…>`, including through
    `extends` chains — the op-index flattens heritage). fp's typeclass
    interfaces (Functor…Alternative) now carry `@typeclass` tags and are read
    exactly like third-party typeclasses.
  - REMOVED: the `InstanceMeta` type, all no-op 1-arg
    `registerInstanceWithMeta` calls, the legacy transformer's import
    pre-scan, the dead `knownTypeclasses` scope chain
    (`isTypeclassInScope`/`getInScopeTypeclasses`/`registerImportedTypeclass`),
    the test-only ResultAlgebra helpers
    (`unsafeResultAlgebra`/`hasResultAlgebra`/`getAllResultAlgebras`), and
    `register-instances.ts` (`registerStdInstances` survives as a deprecated
    runtime no-op stub).
  - NEW: `@do-instance-module <specifier>` JSDoc tag — do-notation instance
    providers self-describe their activation import; the TS9225 hint consults a
    program-wide index first and falls back to a small static table only for
    providers whose declaration files are unreachable in the program.

- 48b621b: PEP-052 Wave 5: `Show` method-sugar activation, and a latent
  `resolveTypeString` bug fix.
  - NEW: `Show`'s interface now carries `@typeclass`, and a new
    `@typesugar/fp/syntax/show` marker (`@syntax-methods Show`) activates
    `.show()` method sugar — mirroring how Eq/Ord's method syntax is gated.
    `Show` has no operator form, so there is only one activation tier.
  - FIXED: `resolveTypeString` (used by the instance scanner to resolve
    `@impl <TC><Type>` type strings) silently resolved the `symbol`/`unknown`/
    `object` keyword types to `any` on some `ts.TypeChecker` configurations
    (an unbound synthetic node quirk), which — because `any` is bidirectionally
    assignable to/from everything — could make two unrelated instances
    (e.g. `@impl Show<symbol>` and `@impl Show<number>`) spuriously report as
    "ambiguous" for every other type. Every keyword type string now resolves
    through the checker's internal intrinsic getter (`getESSymbolType`,
    `getUnknownType`, `getNonPrimitiveType`, etc.) instead of an unbound
    synthetic node, and the fallback path is hardened so any keyword resolving
    to `any` (other than `any` itself) is treated as unresolvable rather than
    silently wrong.
  - FIXED: `@typesugar/fp`'s `package.json` had `"sideEffects": false`, which
    could let an aggressive bundler drop the new marker's bare side-effect
    import. Flipped to `true`, matching `@typesugar/std`'s existing markers.

- c3ad41c: **Breaking:** `Range`'s step size field is now `stride` (`{ start, end, stride, inclusive }`).
  While it was `step`, it hid the `step` extension method from the type checker, so
  `(0).to(10).step(2)` failed with TS2349 ("This expression is not callable"). The method keeps its
  name: `(0).to(10).step(2).toArray()` now type-checks. Code that read `r.step` reads `r.stride`.

  `@typesugar/fp`'s `Eq`, `Ord` and `Ordering` are now `@typesugar/std`'s types, re-exported, rather
  than a copy with the same members, and fp depends on `@typesugar/std`. fp's `PartialOrd`,
  `LT`/`EQ`/`GT` and combinators are unchanged.

### Patch Changes

- 7d84596: Docs and comments brought in line with the extractor typing, covering-match,
  marker-type and scoping fixes: the fp README's `Some`/`None` output (the
  assertion, no `MatchError`), the std and macros READMEs on when a match has no
  throw, the umbrella README on markers being types, the reserved TS9702 (no
  "automatic"/"explicit" modes in 1.0), and core's prelude, resolution-scope and
  `ResolutionConfig` comments (the mode and prelude are not read).
- a39fa2d: The FlatMap bridge instances `flatMapOption`, `flatMapIO` and `flatMapList` have `ap`. They are
  `@impl FlatMap<…>` instances, and fp's `FlatMap` extends `Apply`, so without it `typesugar check
--strict` reported each instance, and a `FlatMap` summoned as one of them had no `ap` at run time.
  `ap` is derived from the instance's own `flatMap` and `map`.
- d7d6236: The `Kind` documentation no longer says a preprocessor resolves `Kind<OptionF, number>` to
  `Option<number>`: that resolution was removed with the preprocessor in PEP-047, and `Kind<F, A>`
  is the uncomputed phantom marker. `Apply<F, A>` computes the concrete type, and `@impl` expands an
  instance's own signatures. type-system's examples run again (the showcase asserts with `Apply`;
  the phantom-types example uses the current `createStateMachine` config API).
- 63bf193: PEP-052 Wave 3: do-notation instance resolution is scope-based — the last
  process-global instance registry is deleted.
  - BREAKING (pre-1.0): `let:`/`par:` comprehensions resolve their
    `FlatMap`/`ParCombine` instance from the file's scope (a local `@impl`
    declaration or an export of any imported module), not from a global
    registry populated by side-effect imports elsewhere in the program. The
    std builtins (Array, Promise, Iterable, AsyncIterable) ride along with the
    `@typesugar/std/syntax/do` marker every do-notation file already imports —
    zero new imports for the common case. Effect users import
    `@typesugar/effect/syntax/do` (one line: activates the labels AND provides
    the Effect instances).
  - NEW: TS9225 "No FlatMap instance for 'X' is in scope" error naming the
    exact import to add when resolution misses.
  - NEW: `@do-methods` JSDoc metadata on instances declares do-notation
    emission (bind/map/orElse method names, static-vs-method call style,
    static receiver, `all` join) — replacing the hardcoded Promise/Effect
    special cases in the comprehension macros. Third-party monads get the
    same treatment as std's.
  - NEW: scanner-visible `FlatMap<Either>` instance (`flatMapEitherInstance`)
    in `@typesugar/fp` — `let:` over Either now works via any fp import (the
    `flatMapEither<E>()` factory alone was never discoverable, so Either
    do-notation had silently never expanded).
  - NEW: `ParCombine<Effect>` instance — `par:` over Effect now emits
    `Effect.map(Effect.all([...]), ...)`; previously it fell back to an
    applicative chain emitting `.map(...).ap(...)` calls Effect doesn't have.
  - REMOVED: `doNotationRegistry`, `parCombineBuilderRegistry`, and their API
    (`registerFlatMap`, `registerParCombine`, `registerParCombineBuilder`,
    `getFlatMapMethodNames`, `hasFlatMapInstance`, `hasParCombineInstance`,
    `getInstanceMeta`, `clearRegistries`). Declare instances with `@impl` +
    `@do-methods` and export them instead.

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

- 331ff21: Return-type-driven specialization matches Result types by declaration, not by
  name (PEP-062 row 10). It used to take any type named `Result`, `Either` or
  `Validation` as a source and rewrite any call named `ok`, `err`, `Result.ok` or
  `R.ok` in its body, so a library's own `Result` (a class with static `ok`/`err`,
  for example) was rewritten. A renamed import of the constructors
  (`import { ok as succeed }`) was missed, and a union target such as fp's
  `Either` (`Left | Right`) was never matched.
  - `ResultAlgebra.targetTypes` is now a list of `DeclarationRef`s
    (`{ module, name }` or `{ global }`) instead of type names. fp's algebras target
    `@typesugar/fp`'s `Option` and `Either`, and std's targets the global `Promise`.
    Alias imports and type aliases of a registered type
    (`type Res<A> = Either<string, A>`) are followed.
  - New `registerResultSource`/`getResultSources` register the Result types
    that may be rewritten and their `ok`/`err` constructors. A Result type that
    isn't registered is never rewritten. typesugar registers none itself.
  - `getResultAlgebra(typeName)` is replaced by `getResultAlgebras()`.
  - transformer-core: `specializeForResultAlgebra` and `rewriteResultCalls` take
    the `ResultSource`, and `getTypeName` is removed.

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
- Updated dependencies [aa8c52f]
- Updated dependencies [eb77b03]
- Updated dependencies [810833a]
- Updated dependencies [c60519f]
- Updated dependencies [4ca9f31]
- Updated dependencies [0435dc6]
- Updated dependencies [459807a]
- Updated dependencies [95602ac]
- Updated dependencies [413f98f]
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
- Updated dependencies [8b0526f]
- Updated dependencies [6f70351]
- Updated dependencies [dade880]
- Updated dependencies [d0392e0]
- Updated dependencies [babbb30]
- Updated dependencies [a591082]
- Updated dependencies [ffd9d40]
- Updated dependencies [2b2fda8]
- Updated dependencies [c30101d]
- Updated dependencies [4f6ad83]
- Updated dependencies [928566a]
- Updated dependencies [d8f810b]
- Updated dependencies [63bf193]
- Updated dependencies [98adbea]
- Updated dependencies [48b621b]
- Updated dependencies [563e46b]
- Updated dependencies [57d76a1]
- Updated dependencies [053978c]
- Updated dependencies [8aaf40f]
- Updated dependencies [76672a0]
- Updated dependencies [c56886c]
- Updated dependencies [ab72bde]
- Updated dependencies [a252187]
- Updated dependencies [2fb4b62]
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
  - @typesugar/std@0.2.0
  - @typesugar/contracts@0.2.0
  - @typesugar/type-system@0.1.2

## 0.1.1

### Patch Changes

- e2cbd69: Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- First stable patch release. Fixes build crash, LSP server stability, Zed extension, and adds pipeline/position-mapper exports to transformer.
- Updated dependencies [e2cbd69]
- Updated dependencies
  - @typesugar/core@0.1.1
  - @typesugar/macros@0.1.1
  - @typesugar/type-system@0.1.1
  - @typesugar/contracts@0.1.1

## 0.1.1-rc.0

### Patch Changes

- Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- Updated dependencies
  - @typesugar/core@0.1.1-rc.0
  - @typesugar/macros@0.1.1-rc.0
  - @typesugar/type-system@0.1.1-rc.0
  - @typesugar/contracts@0.1.1-rc.0
