---
"@typesugar/fp": minor
---

**Breaking:** the Do builders, `OptionImpl`, `EitherImpl`, `ReaderT` and functions that always threw are gone; `Option.filter` narrows, `Option.toEither` has no `_tag`, and `unite`, `ordDate`, `IdF` and several laws are corrected.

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
