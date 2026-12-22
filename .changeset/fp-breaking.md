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
- `monadLaws` and `flatMapLaws` check that `ap` agrees with `flatMap`. `sequenceLaws` checks naturality, with two inputs. `monadStackSafetyLaws` recurses through `flatMap`, so only stack-safe monads such as IO pass.

**Removed, with what to use**

- `Do`, `DoBuilder`, `OptionDo`, `OptionFor`, `EitherDo`, `EitherFor`, `IOFor`, `chain`, `ComputationBuilder`, `optionCE`, `asyncDo`, `yieldAsync`: `let:` / `yield:`, or `IODo` for IO.
- `OptionImpl`, `EitherImpl`: `Option`'s methods, and the functions of `Option` and `Either`.
- `fmap`, `bind`, `applyF`, `foldL`, `orElseK`: the instance's `map`, `flatMap`, `ap`, `foldLeft` and `combineK`.
- `fpFlatMapInstances`: `flatMapOption`, `flatMapEither()`, `flatMapIO`, `flatMapList`, `flatMapValidated()`.
- `many`, `some`, `flatTraverse`, which always threw: `manyBounded`, `someBounded`, `flatTraverseK`.
- `ReaderT`, which could not be mapped or chained.
