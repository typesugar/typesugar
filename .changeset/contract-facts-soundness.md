---
"@typesugar/contracts": minor
"@typesugar/type-system": minor
---

Contracts prover: cases where a runtime check was removed although it could fail (`contracts.proveAtCompileTime` only, except the constant named `result`).

- **Breaking:** a refinement of an array or object gives the prover no facts, because the value can change after it was refined: `xs.pop()` on a `NonEmptyArray` left `xs.length > 0` "proven". Conditions on `NonEmptyArray`, `MaxLength` and `MinLength` parameters are checked at runtime again, and those types are now `@decidable runtime`. `Vec` is frozen and keeps its facts; a type of your own whose constructors freeze its values can say so with the new `@frozen` tag, which gives facts about properties that hold primitives (not a `Date`, a getter, an `accessor` field or a `Map`'s `size`).
- **Breaking:** a `@refinement` predicate may name only `$`, `${N}` and standard globals. `$ <= MAX` used to be compared with whatever the caller's file called `MAX`; such a predicate is now reported and gives no facts.
- A parameter that can be `undefined` or `null` (optional, or any parameter without `strictNullChecks`) gives no facts, nor does one that the body redeclares with `var`.
- **Breaking:** a method parameter gives no facts when the member it overrides or implements accepts a wider type (`scale(by: Positive)` behind `scale(by: number)`), and no parameter does without `strictFunctionTypes`. A method in an object literal gives facts only when every type the literal is written for declares it with a parameter no wider. A parameter with a default gives none.
- **Breaking:** `Vec.from(t)` infers no length from a mutable tuple variable, since `push` changes it. Pass the length: `Vec.from(t, 2)`. In a generic function, `Vec.from(t)` with `t: T` gives `Vec<T[number], number>`.
- In a module with a constant called `result`, `ensures: { result >= 200; }` was judged by that constant: the check was dropped, or reported as statically false. This happened with proving off too.
- Sums of `bigint`s are not proven by the rules for floating-point sums. A fact passed by hand names variables that are not numbers with the new `valueTypes`.
- A literal too big for a double (`1e999`) bounds nothing, `v == 5` no longer proves `v === 5`, and `TRUE` is an identifier, not `true`.
