---
"@typesugar/contracts": minor
"@typesugar/type-system": minor
"@typesugar/core": minor
---

Contract conditions must be pure (PEP-069 Wave 1).

- **Breaking:** a condition in `requires:`, `ensures:`, `requires()`, `ensures()` or `@invariant` that can have a side effect is a compile error: an assignment, `++`/`--`, `delete`, `new`, `await`, `yield`, a tagged template, using up an iterator, or a call to anything not marked `@pure` and not a built-in that only computes a result. Its effect used to vanish with its check when the check was proven or stripped. To keep a call, mark the function `@pure` (the decorator from `@typesugar/type-system`, or a `/** @pure */` tag). Reading an unmarked getter is a warning.
- An impure `@refinement` predicate that the prover can read is reported and gives no facts.
- Nothing is proven about a parameter that another parameter's default value assigns, and an inline `requires()` is proven only after calls of this package's own `requires`, not any function of that name.
- `old` is recognised by its import: `import { old as prev }` works, and your own function called `old` is left alone.
- **Breaking:** a `@pure` function that assigns a variable it does not declare, or writes to a property or element, is a compile error.
- `@pure` is allowed on getters and setters, and as a `/** @pure */` tag on a `const` arrow function.
- `@pure` leaves a `/** @pure */` tag on the function, so a published `.d.ts` keeps it. `@typesugar/core` exports the helpers for this, `withJsDocTag` and `hasJsDocTag`, and `assignmentTargets`, the places a node assigns.
