---
"@typesugar/type-system": minor
"@typesugar/contracts": minor
"@typesugar/core": minor
"@typesugar/transformer": minor
---

`Frozen<T>`: objects and arrays that can't change after they were checked (PEP-069).

- New `Frozen<T>` in `@typesugar/type-system`: `Readonly<T>`, and a `T` or a `Readonly<T>` is not assignable to it. `Map`, `Set`, `Date` and typed arrays are refused, because freezing doesn't reach what they hold, and so are functions.
- New `frozen(refinement)`: `.refine`, `.from` and `.safe` test a value and then freeze it, and `.is` is true only for a value that is frozen already. Its values are `Frozen<Refined<Base, Brand>>`. It freezes the object it is given; pass a copy to go on changing the original.
- New `freeze(value)`: `Object.freeze`, with the type `Frozen<T>`. It refuses a refined value, which may have changed since it was tested. In a generic function, bound the type parameter by `Freezable`.
- With `proveAtCompileTime`, a `@refinement` tag on a `Frozen` type gives facts about properties that hold primitives, and `Frozen<Positive[]>` says that each element is positive.
- A `forall` proven from the type of a frozen array is guarded, not removed: `if (!Object.isFrozen(xs) && !forall(xs, ...)) throw ...`. A frozen array skips the loop, and one that plain JavaScript passes unfrozen gets the full check. `typesugar check --contracts-report` counts and lists these apart, as `guarded`.
- New `unsafeFrozenRefine<T>(value)`, which freezes and tests nothing. `typesugar check --contracts-report` lists its uses.
- **Breaking:** `Vec<T, N>` is `Frozen`. A value typed `Refined<readonly T[], "Vec<…>">` by hand is no longer a `Vec`: make it with `Vec.from`.
- **Breaking:** a copy with a frozen type is an error, because it is not frozen: `structuredClone(v)`, `Object.assign({}, v)`, and `{ ...x }` where `x` is of a type parameter bound to a frozen type. Refine or `freeze` the copy, or give it a type that isn't frozen.
- `@typesugar/core` exports `isFrozenType(type)` and `excludesRefined(type)`.
