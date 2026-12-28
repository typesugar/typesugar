# @typesugar/type-system

## 0.4.0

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

- 6e4e51d: Macros ask the type checker fewer questions. The checks of refined types only look at a file that imports, directly or through others, a name that a refined value can come from, instead of at every file that imports a typesugar package. With `checker: "project"`, `typesugar watch` keeps the answers that an edit can't change. Typesugar also parses fewer declaration files then: TypeScript's own, and a package's that can't have an instance, are no longer read for every name and type that a macro looks at.

  With `checker: "project"`, typesugar starts `tsc` with four threads on a machine with more than four cores, unless you set `GOMAXPROCS`.

  An unchecked way into a refined type is reported again in a file that another transformer changed before typesugar, as with two ts-patch plugins.

  For macro authors, `@typesugar/core` has `declaringFiles(symbol)`: the files that declare a symbol. Reading `symbol.declarations` makes `checker: "project"` parse those files, and this doesn't. `receiverMatchesFirstParam` no longer takes a location, its fourth argument until now, and a `MacroRegistry` has a method `hasKind(kind)`.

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

- ba35b8b: - An unchecked value is also reported where the refined type comes from a declaration file with `export as namespace`.
  - JavaScript files with a JSDoc cast no longer stop with TS9706 in a project on TypeScript 7.1.
- 753858b: `typesugar watch` sees more of what an edit changes in other files:
  - A label that a module exports again (`import "@typesugar/effect/syntax/do"`, or your own module) works in an expression, `const xs = seq: { … }`. It gave syntax errors that `check` doesn't.
  - A file whose macro looks at the whole project, such as `moduleIndex()`, is expanded again when any file changes.
  - A call of an `@opaque` type's method is looked at again when a package begins or stops to export the function that it becomes, or when an import somewhere in the project makes that function importable.
  - It goes on after a change of `jsx`, or of `type` in `package.json`. It ended with a crash when a file had a call of an extension, `p.same(q)`.

  In JavaScript, an object or array cast to `any` where a refined type is wanted is an error, as in TypeScript: `half(/** @type {any} */ ({ n: -1 }))`.

  A macro's tag below a comment line that opens and closes a code fence (` ```x``` `) is read. It was taken for a part of an example.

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

- 208aedf: Contracts prover: cases where a runtime check was removed although it could fail (`contracts.proveAtCompileTime` only, except the constant named `result`).
  - **Breaking:** a refinement of an array or object gives the prover no facts, because the value can change after it was refined: `xs.pop()` on a `NonEmptyArray` left `xs.length > 0` "proven". Conditions on `NonEmptyArray`, `MaxLength` and `MinLength` parameters are checked at runtime again, and those types are now `@decidable runtime`. `Vec` is frozen and keeps its facts, and so does a type of your own that is `Frozen`: those about properties that hold primitives (not a `Date`, a getter, an `accessor` field or a `Map`'s `size`).
  - **Breaking:** a `@refinement` predicate may name only `$`, `${N}` and standard globals. `$ <= MAX` used to be compared with whatever the caller's file called `MAX`; such a predicate is now reported and gives no facts.
  - A parameter that can be `undefined` or `null` (optional, or any parameter without `strictNullChecks`) gives no facts, nor does one that the body redeclares with `var`.
  - **Breaking:** a method parameter gives no facts when the member it overrides or implements accepts a wider type (`scale(by: Positive)` behind `scale(by: number)`), and no parameter does without `strictFunctionTypes`. A method in an object literal gives facts only when every type the literal is written for declares it with a parameter no wider. A parameter with a default gives none.
  - **Breaking:** `Vec.from(t)` infers no length from a mutable tuple variable, since `push` changes it. Pass the length: `Vec.from(t, 2)`. In a generic function, `Vec.from(t)` with `t: T` gives `Vec<T[number], number>`.
  - In a module with a constant called `result`, `ensures: { result >= 200; }` was judged by that constant: the check was dropped, or reported as statically false. This happened with proving off too.
  - Sums of `bigint`s are not proven by the rules for floating-point sums. A fact passed by hand names variables that are not numbers with the new `valueTypes`.
  - A literal too big for a double (`1e999`) bounds nothing, `v == 5` no longer proves `v === 5`, and `TRUE` is an identifier, not `true`.

- 37a72c3: `forall`, `exists` and `range` in contracts (PEP-069 Wave 5).
  - `forall(xs, (x) => x >= 0)` and `exists(xs, ...)` test the elements of an array, holes included; `forall(range(0, n), (i) => ...)` tests integers. They are ordinary functions, and cost O(n) per call.
  - With `proveAtCompileTime`, a `forall` that ran proves its predicate for the variable of a `for…of` over the same array and for `xs[i]` with `i` in bounds. A `forall` is proven from another one, or from the elements' refined type when the array's type is frozen (`Frozen<Positive[]>`, `Vec<Positive, 3>`). `readonly Positive[]` proves nothing of its elements, because a caller can write to it as a `number[]`.
  - `typesugar check --contracts-report` has a new source, `refined-element`: what the type of a frozen array says of its elements.
  - A `requires:` about a frozen array's elements can be proven from their type too.
  - **Breaking:** `isVec(value)` says of the elements only what the value's own type says. `isVec<Positive>(value)` made any `Vec` a `Vec<Positive, number>` without looking at an element, and is a type error for an `unknown` or a `Vec<number, 2>`.
  - In a function's body, a condition `a || b` is proven when either side is, unless reading `a` could throw.

- 96ae2ca: `Frozen<T>`: objects and arrays that can't change after they were checked (PEP-069).
  - New `Frozen<T>` in `@typesugar/type-system`: `Readonly<T>`, and a `T` or a `Readonly<T>` is not assignable to it. `Map`, `Set`, `Date` and typed arrays are refused, because freezing doesn't reach what they hold, and so are functions.
  - New `frozen(refinement)`: `.refine`, `.from` and `.safe` test a value and then freeze it, and `.is` is true only for a value that is frozen already. Its values are `Frozen<Refined<Base, Brand>>`. It freezes the object it is given; pass a copy to go on changing the original.
  - New `freeze(value)`: `Object.freeze`, with the type `Frozen<T>`. It refuses a refined value, which may have changed since it was tested. In a generic function, bound the type parameter by `Freezable`.
  - With `proveAtCompileTime`, a `@refinement` tag on a `Frozen` type gives facts about properties that hold primitives, and `Frozen<Positive[]>` says that each element is positive.
  - A `forall` proven from the type of a frozen array is guarded, not removed: `if (!Object.isFrozen(xs) && !forall(xs, ...)) throw ...`. A frozen array skips the loop, and one that plain JavaScript passes unfrozen gets the full check. `typesugar check --contracts-report` counts and lists these apart, as `guarded`.
  - New `unsafeFrozenRefine<T>(value)`, which freezes and tests nothing. `typesugar check --contracts-report` lists its uses.
  - **Breaking:** `Vec<T, N>` is `Frozen`. A value typed `Refined<readonly T[], "Vec<…>">` by hand is no longer a `Vec`: make it with `Vec.from`.
  - **Breaking:** a copy with a frozen type is an error, because it is not frozen: `structuredClone(v)`, `Object.assign({}, v)`, and `{ ...x }` where `x` is of a type parameter bound to a frozen type. Refine or `freeze` the copy, or give it a type that isn't frozen.
  - `@typesugar/core` exports `isFrozenType(type)` and `excludesRefined(type)`.

- 0881a6e: A JSDoc macro tag can pass string, number and boolean literals, and objects and lists of them,
  to its macro. `/** @effect("io") */` and `/** @decidable("runtime", "linear") */` do what
  their decorators do, and `/** @cfgAttr("debug") */` also works on a class's methods, accessors and
  fields. Any other expression in the list is an error at that argument. Such a tag after other text on
  its line, or in a comment above the last one, runs nothing, and is now a warning. A mention in backticks,
  an `@example` or a `@see` is not.

  `/** @effect io */`, with names of built-in effects and no parentheses, is a warning. Other text after
  `@effect` is documentation.

  Two options for an attribute macro: `takesTagArguments` passes it the arguments of its JSDoc tag, and
  `expandsTaggedMembers` expands it for a tag on a class member.

- 5734077: **Breaking:** typesugar brings its own TypeScript 6, and no longer supports TypeScript 5.9.
  - **No package has a `typescript` peer dependency.** `@typesugar/core` depends on TypeScript 6, and the other packages get core's through the new `@typesugar/typescript`. So your project's `typescript` no longer decides what typesugar checks and expands with.
  - **The editor, `tspc` and ts-loader must run TypeScript 6.** typesugar works inside the TypeScript they run. On another version it stops, with a message that says to run `npm install --save-dev typescript@6`. 5.9 would have been read wrongly: 6.0 renumbered the compiler's type flags.
  - **A project on 5.9 is now checked as TypeScript 6 checks it.** 6.0 changed some defaults: `strict` is on, and `types` is empty, so list the `@types` packages you need (`"types": ["node"]`).
  - `typesugar doctor` warns when the project's TypeScript isn't 6, and no longer fails when there is none.
  - `assertSupportedTypeScript` and `getUnsupportedTypeScriptReason` take a second argument, the name of the program whose TypeScript they are given.
  - `typesugar create` makes a macro package that builds with TypeScript 6, and a library without a `typescript` peer.

- dce3090: Contract conditions must be pure (PEP-069 Wave 1).
  - **Breaking:** a condition in `requires:`, `ensures:`, `requires()`, `ensures()` or `@invariant` that can have a side effect is a compile error: an assignment, `++`/`--` or `delete` of anything but a callback's own variables, `new` of anything but a built-in value, `await`, `yield`, `using`, a tagged template, using up an iterator, or a call to anything not marked `@pure` and not a built-in that only computes a result. Its effect used to vanish with its check when the check was proven or stripped. To keep a call, mark the function `@pure` (the decorator from `@typesugar/type-system`, or a `/** @pure */` tag). Reading an unmarked getter is a warning.
  - An impure `@refinement` predicate that the prover can read is reported and gives no facts.
  - Nothing is proven about a parameter that another parameter's default value assigns, and an inline `requires()` is proven only after calls of this package's own `requires`, not any function of that name.
  - **Breaking:** an `old()` that reads a callback's variable or the result is a compile error. It runs at function entry, where neither exists.
  - An `old()` behind a test (`x === null || old(x.n) > 0`) no longer throws at entry when the test would have kept it from being read. What it throws at entry is thrown where the condition reads the value.
  - `old` is recognised by its import: `import { old as prev }` works, and your own function called `old` is left alone.
  - **Breaking:** a `@pure` function that assigns a variable it does not declare, or writes to a property or element of an object it did not create, is a compile error. A `/** @pure */` tag is checked the same way, on methods, getters, class fields and object properties too.
  - `@pure` is allowed on getters and setters, and as a `/** @pure */` tag on any `const`: a promise when it holds a call's result (`memo(...)`).
  - `@pure` leaves a `/** @pure */` tag on the function, so a published `.d.ts` keeps it. `@typesugar/core` exports the helpers for this, `withJsDocTag` and `hasJsDocTag`, `assignmentTargets`, the places a node assigns, `isOwnTarget`, whether one belongs to the code that writes it, and `isStructuredClone`. An attribute macro can check a class member or object property that carries it as a JSDoc tag (`checkMember`).

- 2d8a801: A refined value comes from a check, and a removed contract check names what it trusts (PEP-069 Wave 2).
  - **Breaking:** a cast to a refined type (`5 as Positive`, `JSON.parse(s) as Config` where `Config` has a refined property) is a compile error, unless the value's own type already says that the part is refined. So is `any` where a refined type is expected (`const rows: Row[] = JSON.parse(s)` too, up to three levels deep), `++`/`--` on a refined variable, and a write through a cast (`(p as number) = -5`). Use the refinement's `.refine()`, `.from()`, `.safe()` or `.is()`.
  - New `unsafeRefine<T>(value)` in `@typesugar/type-system`, for a value you know is right. It compiles to the value.
  - **Breaking:** `widen` and `widenTo` are errors unless the source type's `@widens` tags reach the target. `widen<Positive>(Negative.refine(-5))` used to compile, and the prover then removed a check that failed. Passing `widen` as a value is an error.
  - `typesugar check --contracts-report` (`=json` for CI) lists every contract check the prover removed, with the facts, custom rules and plugins its proof used, and every place that makes a refined value unchecked.
  - `ProofResult` has `trusts`, and `TypeFact` has `source`.
  - `@typesugar/core` exports `registerFileCheck`, for a package's check over whole files, and `refinedBrandOf`, `ImportedUses` and the report's record functions.

### Patch Changes

- 7d789bb: Macros now ask for what TypeScript's public checker API doesn't tell (is this an unresolved type, is this property computed as readonly, what are a mapped type's keys) through functions in `@typesugar/core`. Output is unchanged.
- e3736dc: Macros go by what the file imports, not by the written name.

  `compileGen`, `@compiled`, `fusePipeline`, `@fused` and `specializeSchema` find effect's `Effect` and `Schema` under another name
  (`import { Effect as Fx } from "effect"`), as a module (`import * as Effect from "effect/Effect"`) and through a file that passes them on. A module
  of your own named `Effect` or `Schema` is left alone, and `compileGen` says so.

  So do the macros that read the decorators of a declaration:
  - **Codec's `@since`, `@removed`, `@renamed` and `@defaultValue`.** A project's own `@since(2)` no longer reaches the schema.
  - **`@codec`.** Two of them under another name (`import { codec as c }`) are reported. Before, the schema was declared twice.
  - **`@pure`, `@effect` and `@transition`** of `@typesugar/type-system` are found under another name, and a function of the project with one
    of these names is left alone.

  So does a name in `@derive(...)`. `@derive(Read)` and `@derive(Codec)` ran `@typesugar/sql`'s derive even where the file imports another
  package's `Read` or `Codec`, or declares one. Now the import decides, and it may rename the derive:
  `import type { Read as Row } from "@typesugar/sql"`, then `/** @derive(Row) */`. A derive of a package must be imported from that package, or
  from a file or package that passes it on. If it isn't, the "Unknown derive" error gives the import and the `@derive(...)` to write.

  A name that the file neither declares nor imports still means typesugar's.

  `typesugarDecoratorName(checker, decorator)` and `deriveMacroAt(checker, name, declaration)` in `@typesugar/core` answer this for a macro of
  your own. `hasExtensionDecorator` is gone from `@typesugar/macros` and `@typesugar/transformer-core`: it was true only for a class, which can't be
  an extension.

- 607bec7: `@pure` reports a write to a row of a table when another array may have got into the table through a method that returns it (`d.reverse().push(row)`, `d.sort().unshift(row)`) or hands it to a callback (`d.forEach((_, i, all) => all.push(row))`).
- 733ea6b: Decorators are retired (TS9232, a warning). They work as before, and `typesugar fix --code TS9232` rewrites them:

  | Retired                                                                                                 | Write                                                                        |
  | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
  | `@derive(Eq)`, `@impl("Eq<P>")`, `@typeclass`, `@opaque`, `@service` and every other one that has a tag | `/** @derive(Eq) */`                                                         |
  | `@since(2)`, `@renamed(…)`, `@removed(…)` and `@defaultValue(…)` on a field of a codec                  | `/** @since(2) */`                                                           |
  | `@mock`                                                                                                 | `const mockUsers = mock<Users>()`                                            |
  | `@testCases([{ a: 1 }])`                                                                                | `testCases(test, [[1]])` after the function                                  |
  | `@layer(Repo, { requires: [Db] })`                                                                      | `const live = layer<Repo, [Db]>(impl)`                                       |
  | `@laws(…)`, `@verifyLaws(…)`                                                                            | `laws(instance, myLaws, { arbitrary })` in a test file; no automatic rewrite |

  Most of these decorators were never valid TypeScript: `tsc` allows none on an interface, a type, a function or a `const`. A tag is valid everywhere. The old fix for TS1206 is gone, since TS9232 has the same one.

  A macro of your own says how it is written with `form`: `"tag"`, `"decorator"` or `"retired"`. Without it, its decorator gets the warning only where TypeScript allows none.

  Also fixed:
  - An import that only a JSDoc tag uses under another name (`import { derive as d }`) is no longer reported as unused.
  - `@typesugar/macros` and `@typesugar/transformer-core` no longer export `hasExtensionDecorator`. `decoratorMacro` of `@typesugar/core` tells what a decorator's name means.
  - `@phantom` and the effect annotations of `@typesugar/type-system` find a decorator by the file's imports, not by its name.
  - `@layer(Cache)` and `requires: [Cache]` find the file's own `interface Cache`. The browser's global `Cache` was taken for the service.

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
- 914eeb4: **Breaking:** removes `declareSubtyping`, `isSubtype`, `getSubtypingDeclaration`, `getAllSubtypingDeclarations`, the `SubtypingDeclaration` type, `REFINEMENT_PREDICATES` and the `RefinementPredicate` type. Each built-in refined type (`Positive`, `Port`, `NonEmpty`, `Vec<T, N>`, `MaxLength<T, N>`, ...) now states its predicate, widening and decidability as `@refinement`, `@widens` and `@decidable` JSDoc tags on its own declaration, which the `@typesugar/contracts` prover reads through the type checker. `widen`/`widenTo` are unchanged. `MaxLength`/`MinLength` gain prover facts for a literal bound.
- 12e2681: **Breaking:** runtime effect annotations are keyed by the function value instead of its name: `registerPure(fn)`, `registerEffect(fn, effects)`, `checkEffectCall(callerFn, calleeFn)`, and the new `getEffectAnnotation(fn)` replace the name-keyed `effectRegistry`, which is removed. Two modules' same-named functions no longer share an annotation. The `@pure` / `@effect` macros are unchanged (they already resolve callees through the checker).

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

- d7d6236: The `Kind` documentation no longer says a preprocessor resolves `Kind<OptionF, number>` to
  `Option<number>`: that resolution was removed with the preprocessor in PEP-047, and `Kind<F, A>`
  is the uncomputed phantom marker. `Apply<F, A>` computes the concrete type, and `@impl` expands an
  instance's own signatures. type-system's examples run again (the showcase asserts with `Apply`;
  the phantom-types example uses the current `createStateMachine` config API).
- c30101d: `packExists(w)` expands to a value typed like the runtime function's. The expansion
  `(w => ({ use: f => f(w) }))(…)` had no `__exists_brand__`, so returning it where an `Exists<W>` is
  expected was TS2741 under `typesugar check --strict` (three times in `existential.ts`), and its
  `f` was implicitly `any` where nothing typed it. `use` is now `<R>(f: (witness: typeof w) => R): R`,
  and the whole is asserted to the call's own type when that type has a name at the call site. Both
  are erased: nothing changes at run time.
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

- 5d86014: `BaseOf<NonNegative>` is `number`: it inferred the whole `number & { brand }`, so `widen`'s
  parameter demanded the target's brand and the documented `widen<NonNegative>(pos)` was a type
  error.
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
