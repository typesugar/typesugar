---
"@typesugar/contracts": minor
"@typesugar/type-system": minor
---

`forall`, `exists` and `range` in contracts (PEP-069 Wave 5).

- `forall(xs, (x) => x >= 0)` and `exists(xs, ...)` test the elements of an array, holes included; `forall(range(0, n), (i) => ...)` tests integers. They are ordinary functions, and cost O(n) per call.
- With `proveAtCompileTime`, a `forall` that ran proves its predicate for the variable of a `for…of` over the same array and for `xs[i]` with `i` in bounds. A `forall` is proven from another one, or from the elements' refined type when the array's type is frozen (`Frozen<Positive[]>`, `Vec<Positive, 3>`). `readonly Positive[]` proves nothing of its elements, because a caller can write to it as a `number[]`.
- `typesugar check --contracts-report` has a new source, `refined-element`: what the type of a frozen array says of its elements.
- A `requires:` about a frozen array's elements can be proven from their type too.
- **Breaking:** `isVec(value)` says of the elements only what the value's own type says. `isVec<Positive>(value)` made any `Vec` a `Vec<Positive, number>` without looking at an element, and is a type error for an `unknown` or a `Vec<number, 2>`.
- In a function's body, a condition `a || b` is proven when either side is, unless reading `a` could throw.
