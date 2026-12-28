# @typesugar/contracts

## 0.5.0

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

- abe0381: The cache of expanded files (`diskCache`, `typesugar run`) notices every change that a file's expansion rested on. It used to give old output after, among others: another value of an environment variable that `comptime` or `cfg()` reads, an edit to the typesugar config, a new file that adds to a global type, a rebuilt macro of a linked package, `pnpm patch`, and an update of a package that only another package imports.

  A file whose macros read the clock or a random number is expanded on every run, because its result can't be compared: `comptime(() => new Date().toISOString())` is now the time of this run. During one run it keeps one value. webpack and Rspack don't keep such a file in their own caches.

  New for macro authors: `ctx.doNotCache("the time")` says the same for a macro that reads such a value with its own code. `ctx.addDependency` is still the way to report a file.

  `docs/PERFORMANCE.md` names the two kinds of change that can't be noticed: what a macro reads with its own code without saying so, and a file in `node_modules` that was edited after the install.

  A `TransformCacheEntry` of `@typesugar/transformer` is now `{ result, record }`: its `contentHash` and `dependencies` are in the record.

- f89bf7f: A `requires:` or `ensures:` that uses a variable, function, class or enum declared in its function is now an error. The check ran where that doesn't exist, so `const twice = n * 2; requires: twice > 0;` threw a `ReferenceError` at every call, and an `ensures:` could use something of the same name outside the function. Write the condition with the parameters, declare a function it calls outside, or use `assert:` after the declaration.

  A `requires:` that calls a function declared in its function worked before, if the function had no `ensures:`. That is an error too: adding an `ensures:` broke it.

  The error for an impure condition no longer suggests to compute the value before the contract, which led to this.

  In a method of an `@invariant` class, a `requires:` or `ensures:` no longer has to be its first statement.

  A `var` that declares a parameter again is an error in a function with an `ensures:`. The function's statements run in a function of their own there, so the `var` started as `undefined` instead of the parameter's value: `ensures: n > 0; var n = n - 10; return n;` returned `NaN` and passed.

- 6e4e51d: Macros ask the type checker fewer questions. The checks of refined types only look at a file that imports, directly or through others, a name that a refined value can come from, instead of at every file that imports a typesugar package. With `checker: "project"`, `typesugar watch` keeps the answers that an edit can't change. Typesugar also parses fewer declaration files then: TypeScript's own, and a package's that can't have an instance, are no longer read for every name and type that a macro looks at.

  With `checker: "project"`, typesugar starts `tsc` with four threads on a machine with more than four cores, unless you set `GOMAXPROCS`.

  An unchecked way into a refined type is reported again in a file that another transformer changed before typesugar, as with two ts-patch plugins.

  For macro authors, `@typesugar/core` has `declaringFiles(symbol)`: the files that declare a symbol. Reading `symbol.declarations` makes `checker: "project"` parse those files, and this doesn't. `receiverMatchesFirstParam` no longer takes a location, its fourth argument until now, and a `MacroRegistry` has a method `hasKind(kind)`.

- 396ed76: `x.f(y)` is always `f(x, y)`: TypeScript is given the function call to check, for every extension that is called as a method. The types, the errors and the code are the function call's.
  - An extension with an `= implicit()` parameter gets its instance. `point.same(other)` became `same(point, other)` without the `Eq` instance and threw at run time, though `check` and `build` had reported nothing. That includes a call after a `?.` and a method of an `@opaque` type.
  - An extension that is a type guard or an assertion narrows: after `if (pet.isCat())`, `pet` is a `Cat` in `check`, `build` and the editor too. Only `check --strict` knew that before.
  - The type of an extension call is known wherever its result goes. `for (const u of users.sortBy(byId)) u.name.shout()`, `users.mapAll((u) => u.name.shout())` and a call on a value that another file exports now call `shout`. They were left as written with a warning, and failed at run time.

  What can need a change in a project:
  - `typesugar check` and `build` report a wrong argument of an extension call, and a wrong use of its result (`const n: string = p.size()`). Only `check --strict` did before.
  - `money.pick(["clone"]).clone()` calls the value's own `clone`, because the type `Pick<Money, "clone">` has one. It called an extension `clone` before.
  - A call on a value of type `never` calls the extension, also when the value has a method of that name when it runs. It called the value's own before.
  - `check` and `build` report an extension that is called as a method on what a comprehension gives (`list.length.plus(1)`, after `const list = seq: { ... }`), which failed at run time. Give `list` a type annotation, or call the extension as a function.
  - In `(user = find())?.label(user.name)`, `check` and `build` report that `user` is possibly `undefined`, as `check --strict` did. Set `user` on a line of its own.
  - `named.show().shout()`, an extension called on what a typeclass's method returns, is an error where typesugar can't tell the type of the value. It was a warning, and the call failed at run time. Call the extension as a function, or give the value a variable with a type annotation.
  - A call of an `@extension` object that runs above the object's declaration is TypeScript's error (TS2448), and not typesugar's.
  - A macro of your own that shows its argument with `node.getText()` gets the function call, `same(point, other)`. The new `sourceTextOf(node)` from `@typesugar/core` gives the source as written. typesugar's own macros use it.

  Where TypeScript can't be given the function call, a method call that needs an instance is an error that says what to write instead: under a ts-patched `tsc` and in the `@typesugar/playground` package, on a value whose type only typesugar knows, after `extend()`, and after a `?.` in a JavaScript file.

  Also fixed:
  - An extension can be called on what a macro returns, such as `comptime(() => "a").shown()`.
  - `super.f(x)` for an extension `f` is TypeScript's error (TS2339). It compiled, and threw at run time.
  - An import that typesugar adds no longer takes the name of a global that the file uses. With a method `isNaN` on an `@opaque` type, `isNaN(1)` in the same file ran that method's function.
  - The source maps of `build` and `watch` lead to the source as written in a file with labels (`seq: { ... } yield: { ... }`) or `F<A>`. What came after one on its line had the wrong column.

- 93ecfd1: A macro used where it isn't expanded is an error, TS9236: `const now = comptime`, `parse(is<User>, data)`, `{ is }`, `const { is } = T`, a call through two namespaces (`P.T.comptime(…)`) and a template's tag through one (`` T.regex`…` ``). These compiled, and threw or did nothing when the program ran. Write the call instead, `parse(is<User>(), data)`. For another name rename the import, and to offer a macro from a file of your own write `export { is } from "@typesugar/validate"`. Macros whose function does its job at run time too, such as `pipe`, can still be passed on.

  New for macro authors: `mustExpand: true` says that a macro's function throws, does nothing, or does only a part of the job when it runs. Without it nothing changes for your macro.

  A decorator through a namespace works where a constant holds the namespace (`const N = T`), and `@T.derive(Eq)` also where another file passes it on, with `export * as T from "typesugar"`. They did nothing.

  A function that a file exports under a macro's name (`export { parse as is } from "@typesugar/validate"`) is no longer taken for that macro.

  `extend(x).m()` where `x` may be missing and has an `m` itself says to write `x?.m()`, or `m(x)` for a function `m`. It said that no extension `m` takes the value, also where one does.

  A method that a type only has by a pattern of names (``{ [k: `on${string}`]: () => void }``) counts as the value's own where an extension of that name is imported and typesugar can't be sure of the value's type.

- 077a996: In a project on TypeScript 7.1 or later, macros can ask the project's own type checker instead of TypeScript 6's: set `checker: "project"` in typesugar's configuration. It applies to `typesugar build`, `check`, `watch`, `fix` and `expand`, and is off by default. A question TypeScript 7 can't answer is an error, TS9706.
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
- Updated dependencies [b560516]
- Updated dependencies [93ecfd1]
- Updated dependencies [f203f40]
- Updated dependencies [a823361]
- Updated dependencies [25c9044]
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
- Updated dependencies [ba35b8b]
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
  - @typesugar/type-system@0.4.0

## 0.4.0

### Minor Changes

- 1bac2a0: A call that breaks a function's `requires:` is a compile error (PEP-069 Wave 6).
  - With `proveAtCompileTime`, `clamp(level, 100, 0)` is TS9901 when `clamp` requires `lo <= hi`. The message gives the condition, the arguments and the facts that show it is false. Nothing is said of a call that may be right.
  - `// @ts-expect-error` on the line above accepts a call that is meant to fail. `typesugar build`, `check` and `watch` and the editor don't report that comment as unused; plain `tsc` does.
  - `contracts.warnOnUnprovenCallSite: "warn"` also warns about each call that is not proven to meet a `requires:` (TS9902).
  - An exported function with a `requires:` gets `@contractRequires` tags in its `.d.ts`, so this works across packages too.
  - `typesugar check --contracts-report` counts, for each `requires:`, the calls proven to meet it, those not known, and those that break it.

- 208aedf: Contracts prover: cases where a runtime check was removed although it could fail (`contracts.proveAtCompileTime` only, except the constant named `result`).
  - **Breaking:** a refinement of an array or object gives the prover no facts, because the value can change after it was refined: `xs.pop()` on a `NonEmptyArray` left `xs.length > 0` "proven". Conditions on `NonEmptyArray`, `MaxLength` and `MinLength` parameters are checked at runtime again, and those types are now `@decidable runtime`. `Vec` is frozen and keeps its facts, and so does a type of your own that is `Frozen`: those about properties that hold primitives (not a `Date`, a getter, an `accessor` field or a `Map`'s `size`).
  - **Breaking:** a `@refinement` predicate may name only `$`, `${N}` and standard globals. `$ <= MAX` used to be compared with whatever the caller's file called `MAX`; such a predicate is now reported and gives no facts.
  - A parameter that can be `undefined` or `null` (optional, or any parameter without `strictNullChecks`) gives no facts, nor does one that the body redeclares with `var`.
  - **Breaking:** a method parameter gives no facts when the member it overrides or implements accepts a wider type (`scale(by: Positive)` behind `scale(by: number)`), and no parameter does without `strictFunctionTypes`. A method in an object literal gives facts only when every type the literal is written for declares it with a parameter no wider. A parameter with a default gives none.
  - **Breaking:** `Vec.from(t)` infers no length from a mutable tuple variable, since `push` changes it. Pass the length: `Vec.from(t, 2)`. In a generic function, `Vec.from(t)` with `t: T` gives `Vec<T[number], number>`.
  - In a module with a constant called `result`, `ensures: { result >= 200; }` was judged by that constant: the check was dropped, or reported as statically false. This happened with proving off too.
  - Sums of `bigint`s are not proven by the rules for floating-point sums. A fact passed by hand names variables that are not numbers with the new `valueTypes`.
  - A literal too big for a double (`1e999`) bounds nothing, `v == 5` no longer proves `v === 5`, and `TRUE` is an identifier, not `true`.

- d6a7b0b: The contracts prover uses what the function body establishes, and `assert:` blocks state it (PEP-069 Wave 3).
  - With `proveAtCompileTime`, a check can be proven from branches, early exits, checks that ran before it and constants of the file, not only from parameter types. A postcondition is proven at every `return`.
  - New `assert: { ... }` block, in any block of a function: a check at that point, which throws `AssertionError`, or nothing if it is proven there. `mode` strips it together with preconditions.
  - **Breaking:** `assert` is a contract label in every file that imports `@typesugar/contracts/syntax`.
  - **Breaking:** a `requires:` or `ensures:` block inside another statement is a compile error. It was never checked there.
  - A condition without braces (`requires: x > 0;`) is checked when it is the function's only contract. It was silently ignored.
  - A condition with a message, such as `(n > 0, "n must be positive")`, is no longer reported as TS2695, nor `result` in an `ensures:` block as TS2448 when the body declares its own `result`.
  - `comptime(...)` is evaluated once per call, also when a proof needs its value.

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

- dcba9d5: Labels are imported names (PEP-066 Wave 0). A label such as `let:` or `requires:` means a macro only in a file that imports it, and a named import can rename it: `import { let as doLet } from "@typesugar/std/syntax/do"`, then `doLet: { ... }`. Side-effect imports of a syntax module work as before and bring in all its labels. A renamed label works in statement position only for now. Two packages may offer the same label; importing both under one name is an error in that file (TS9227).

  For macro authors: a label macro must declare `syntaxModule`, and that module must export each label under its own name. Removed from `@typesugar/core`: `getLabeledBlock`, `getAttributeByTriggerLabel`, `activateLabelSyntax`, `isLabelSyntaxActivated`, and the `labels` tier of the syntax-marker fallback.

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

- 9a56cad: Names that have a newer one are retired (TS9232, a warning). They work as before, and `typesugar fix --code TS9232` rewrites them, imports included:

  | Retired                                         | Write                                                                                                          |
  | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
  | `let:` and `all:` blocks                        | `seq:` and `par:`                                                                                              |
  | `includeText(…)`                                | `includeStr(…)`                                                                                                |
  | `@instance`                                     | `/** @impl … */`                                                                                               |
  | `@deriving`                                     | `/** @derive(…) */`                                                                                            |
  | `registerExtension(…)`, `registerExtensions(…)` | `/** @extension */` on the declaration                                                                         |
  | `"use extension"`                               | nothing: it has no effect                                                                                      |
  | `@contract`                                     | nothing: the `requires:` and `ensures:` blocks are enough in a file that imports `@typesugar/contracts/syntax` |

  An import from a file that doesn't export the new name of a label is left for you.

  `typesugar check` and `build` end with the number of retired forms. A build that fails on warnings needs the rewrite first.

  A macro of your own can retire a name: set `renamedTo` on it, or `retiredLabels` on a labeled block macro. `@typesugar/typeclass` now exports `impl`.

- 8c8a3b6: `testCases(test, [[…], […]])` and `laws(instance, lawGenerator, options)` are call forms of `@testCases` and `@laws` that plain `tsc` accepts. They register the tests themselves, so they also run without the transformer. `tsc` checks each case against the test function's parameters, and the instance and `eq` against the law generator's.

  A call that would test nothing is an error: no cases, a hole in the list, no laws, or no `describe` and `it`. The transformer also reports `testCases(cases)` and `laws(lawGenerator)`, which leave out what to test. A `testCases` test that returns `false`, a generator or a function fails.

- ac73e75: A function's `ensures:` proves checks in the functions that call it (PEP-069 Wave 4).
  - With `proveAtCompileTime`, after `const v = clamp(x, 0, 100)` the prover knows what `clamp` promises about its result. It uses the promises of functions and static methods, never of one whose check was stripped.
  - An exported function with an `ensures:` gets `@contractEnsures` and `@contractStatus` tags in its `.d.ts`, so this works across packages too.
  - `typesugar check --contracts-report` lists these as `callee-ensures`, with the function and whether its condition was proven or is checked.
  - `typesugar watch`, the bundler plugins and the editor rebuild a file when a promise it relied on changes. A ts-patched `tsc` with `--incremental`, `composite`, `--watch` or `--build` can't, so there only functions in the same file are used.
  - The disk cache is no longer reused after a change to the `contracts` settings.

### Patch Changes

- 7d789bb: Macros now ask for what TypeScript's public checker API doesn't tell (is this an unresolved type, is this property computed as readonly, what are a mapped type's keys) through functions in `@typesugar/core`. Output is unchanged.
- c2a5970: With `proveAtCompileTime`, a check can be proven from the `ensures:` of a function in the same file that is given a typeclass instance or another object. Such a call could be replaced by a copy of the function without its checks, so nothing was taken from it. A function with a contract is now always called.
- 46cb2c3: Fix output that stayed out of date after a change in another file (PEP-069).
  - The bundler plugins, the editor and the disk cache expand a file again when one of its imports leads to another file: a new `x.ts` beside `x/index.ts`, another `paths` target, another copy of a package whose promises it used. The disk cache starts empty after the upgrade.
  - All of them, and `typesugar watch`, expand a file again when a type it can reach changes: behind a re-export, in a global declaration or a module augmentation, in a workspace package, or in another version of an installed one. Until now a contract check that had been proven unnecessary could stay out.
  - The disk cache also serves a file that is asked for before the files it imports.
  - `typesugar watch` emits a file again when a `@refinement`, `@widens`, `@decidable` or `@pure` tag it relied on changes, also in a file it imports indirectly.
  - `typesugar watch` reports calls that a new or changed `requires:` in another file breaks.
  - `typesugar watch` no longer emits every caller after an edit inside a function's body, only those that use a promise from that file.
  - Declaration files of the project (`src/*.d.ts`) count as dependencies.

- c31f745: What a decorator means is decided by the file's imports. One that a file declares, or imports from its own project or from another package, is left as written when it has the name of a typesugar macro, such as `@opaque`, `@derive` or `@invariant`: it was taken for typesugar's by its name, removed, and often reported as an error. `@derive` can be renamed on import (`import { derive as d } from "typesugar"`), as other macros can. Functions of a project named `resolveLayer` and `layerMake` are no longer taken for typesugar's either.

  For macro authors: `form: "decorator"` on an attribute macro says that it has no JSDoc tag. `deriveNamesOf` moved from `@typesugar/macros` to `@typesugar/core`, and takes the type checker first.

- c79e079: A tagged template on a member of its tag (`` name.member`...` ``) counts as a use of the macro `name` in three more places: the editor's "Expand macro", inlining and specialization (a function that contains one is called, not copied), and the check that a call meets a `requires:` (what the template holds is left alone).
- eab2a5f: `old(await x)` in an `ensures:` is still an error, and no longer also emits code that doesn't parse.
- 607bec7: `@pure` reports a write to a row of a table when another array may have got into the table through a method that returns it (`d.reverse().push(row)`, `d.sort().unshift(row)`) or hands it to a callback (`d.forEach((_, i, all) => all.push(row))`).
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
  - @typesugar/type-system@0.3.0

## 0.3.1

### Patch Changes

- Updated dependencies [aec0c18]
- Updated dependencies [bb98960]
- Updated dependencies [7d016b3]
  - @typesugar/core@0.4.0
  - @typesugar/type-system@0.2.1

## 0.3.0

### Minor Changes

- 37c8744: New subpath `@typesugar/contracts/refined`, taking over from `@typesugar/contracts-refined` with the same export names: `widen`, `widenTo`, the `Vec` helpers (`VecConstructors`, `isVec`, `VEC_PREDICATE_PATTERN`, `extractVecLength`, `generateVecPredicate`, and the types `Vec`, `VecBrand`, `Add`, `Sub`, `Min`), `TSDecidability` and `TSProofStrategy` (re-exported from `@typesugar/type-system`), and the prover's `TypeFact`, `Decidability` and `ProofStrategy` types. The refined types showcase moved to `examples/refined-showcase.ts`.
- e91b2d9: **Breaking:** every package now requires Node `>=22.12` (was `>=20`). Loading `typesugar.config.*` already needed `process.getBuiltinModule` (Node 20.16+), and CI only tests Node 22. Decided in PEP-060 D10.
- 914eeb4: **Breaking:** refinement facts are read from the refined type's declaration, not from process-wide tables keyed by brand. The prover finds a parameter's refined type through the type checker (renamed imports and local aliases followed) and reads the JSDoc tags on its type alias: `@refinement <predicate>` (an expression whose free identifier `$` is the value and `${N}` a literal type argument, substituted on the syntax tree, so a `$` in a string, regular expression, template literal or nested binding keeps its meaning), `@widens A, B` (refined types it is a subtype of; their facts hold too, transitively; a name that is not a refined type is reported) and `@decidable <level> [strategy]` (or the `@decidable(...)` decorator on the alias, recognised through the checker, re-exports included; the macro replaces it with the JSDoc tag, so emitted `.d.ts` files keep it). Facts are cached per `ts.Program`, keyed by declaration, so transform order and loaded packages no longer matter, and two packages' same-named refined types keep their own facts.

  Removed: `registerRefinementPredicate`, `getRefinementPredicate`, `registerDynamicPredicateGenerator`, `registerSubtypingRule`, `getSubtypingRule`, `canWiden`, `getWidenTargets`, `getAllSubtypingRules`, `registerDecidability`, `getDecidability`, `getPreferredStrategy`, `isCompileTimeDecidable`, `requiresRuntimeCheck`, `getAllDecidabilityInfo`, and the `SubtypingRule` and `DecidabilityInfo` types. Put the facts on the type alias instead. The runtime `decidable()` export is now the no-op stub of the `@decidable(level, strategy?)` attribute (it took a brand and registered it). `@decidable` applies only to type aliases.

  Added to `@typesugar/contracts/macros`: `resolveRefinement`, `refinementFacts`, `canWidenRefinement`, `getRefinementDeclaration`. `TypeFact` gains optional `refinement` and `decidability`. The decidability fallback warning now means one thing: a parameter's declared refined type is `@decidable compile-time`, the failed condition is one of the facts that type states, and the prover could not prove it (it used to guess brands from words in the predicate and in practice never fired). It is reported once per parameter through the macro context as a build diagnostic (an error with `warnOnFallback: "error"`), not on the console, and a condition merely stronger than the type does not warn. `decidabilityWarnings.ignoreBrands` names are resolved as refined type names at the parameter (through its file's imports) and compared by declaration. `canWidenRefinement` treats non-literal type arguments as unknown: `Vec<number, N>` does not widen to `Vec<number, M>`. A refined type written inline as `Refined<number, "X">`, with no alias declaration, gives no facts.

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
  - @typesugar/type-system@0.2.0

## 0.2.0

### Minor Changes

- d8f810b: PEP-052 Wave 2: labeled-block macros are now import-scoped (`@syntax-labels`
  activation), matching the operator/method syntax gates.
  - BREAKING (pre-1.0): `let:`/`seq:`/`par:`/`all:` do-notation comprehensions
    only expand in files that import `@typesugar/std/syntax/do`, and bare
    `requires:`/`ensures:` contract blocks only apply `@contract` in files that
    import `@typesugar/contracts/syntax`. The explicit `@contract` decorator form
    is unaffected (importing the symbol is the opt-in).
  - NEW: TS9224 warning when a block-shaped label matches a registered macro
    whose syntax is not activated, with a help hint naming the exact import to
    add (unexpanded do-notation is still valid JS — `x << effect()` silently
    becomes a bit-shift — so the hint matters).
  - NEW: `@syntax-labels <macroName>` activation-marker tag (read alongside
    `@syntax-operators`/`@syntax-methods`) and an optional `syntaxModule` field
    on `LabeledBlockMacro`/`AttributeMacro` that feeds the TS9224 hint and
    doubles as a resolution-free activation fallback — an import specifier
    exactly matching a macro's `syntaxModule` activates it even in hosts that
    cannot resolve modules (the playground's in-memory host, virtual file
    names).
  - FIXED: ordinary loop labels colliding with macro label names
    (`all: for (…)`) were dispatched to the macro (a hard error) when the file
    had the syntax activated; labeled non-blocks are no longer dispatch
    candidates at all.
  - FIXED: an expression-position comprehension in a file that never activates
    do-notation was text-rewritten by the preprocessor and then left mangled
    (invalid JS) by the gate; the preprocessor is now gated on activation too,
    leaving such files untouched.
  - FIXED: activation markers (all kinds, operators/methods included) were
    silently dropped in files rewritten by the expression-comprehension
    preprocessor — the re-parsed file isn't part of the `ts.Program`, so
    checker-based marker resolution failed. Markers now resolve against the
    program's own copy of the file.

### Patch Changes

- 5d86014: `verifyLaw` accepts a typed law (`Law<[x: number]>` from `defineLaw`): it took `Law<unknown[]>`,
  which a law with typed `check` parameters is not assignable to.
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

- a5c1b85: A method of an `@invariant` class keeps its `requires:`/`ensures:` blocks: `@invariant` wrapped
  each method body in its try/finally before the method's own contract was expanded, so the blocks
  were no longer top-level statements and `old()` in an `ensures:` block was reported as "old() can
  only be used inside an `ensures:` block". The leading contract blocks now stay first, outside the
  wrap: preconditions, then the body and the invariant check, then postconditions.

  The package's examples run with `typesugar run` again: `tryProve` is imported from
  `@typesugar/contracts/macros` (the proof engine is not in the runtime entry), `contracts-example.ts`
  imports `@contract`/`@invariant` instead of declaring local stand-ins (a local function of the same
  name is not the macro), and the showcases use the current `old()` block form and decidability
  queries.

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
- Updated dependencies [5d86014]
  - @typesugar/core@0.2.0
  - @typesugar/type-system@0.1.2

## 0.1.1

### Patch Changes

- e2cbd69: Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- First stable patch release. Fixes build crash, LSP server stability, Zed extension, and adds pipeline/position-mapper exports to transformer.
- Updated dependencies [e2cbd69]
- Updated dependencies
  - @typesugar/core@0.1.1
  - @typesugar/type-system@0.1.1

## 0.1.1-rc.0

### Patch Changes

- Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- Updated dependencies
  - @typesugar/core@0.1.1-rc.0
  - @typesugar/type-system@0.1.1-rc.0
