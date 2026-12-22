---
"@typesugar/contracts": minor
"@typesugar/type-system": minor
"@typesugar/core": minor
---

Contract conditions must be pure (PEP-069 Wave 1).

- **Breaking:** a condition in `requires:`, `ensures:`, `requires()`, `ensures()` or `@invariant` that can have a side effect is a compile error: an assignment, `++`/`--` or `delete` of anything but a callback's own variables, `new` of anything but a built-in value, `await`, `yield`, `using`, a tagged template, using up an iterator, or a call to anything not marked `@pure` and not a built-in that only computes a result. Its effect used to vanish with its check when the check was proven or stripped. To keep a call, mark the function `@pure` (the decorator from `@typesugar/type-system`, or a `/** @pure */` tag). Reading an unmarked getter is a warning.
- An impure `@refinement` predicate that the prover can read is reported and gives no facts.
- Nothing is proven about a parameter that another parameter's default value assigns, and an inline `requires()` is proven only after calls of this package's own `requires`, not any function of that name.
- **Breaking:** an `old()` that reads a callback's variable or the result is a compile error. It runs at function entry, where neither exists.
- An `old()` behind a test (`x === null || old(x.n) > 0`) no longer throws at entry when the test would have kept it from being read. What it throws at entry is thrown where the condition reads the value.
- `old` is recognised by its import: `import { old as prev }` works, and your own function called `old` is left alone.
- **Breaking:** a `@pure` function that assigns a variable it does not declare, or writes to a property or element of an object it did not create, is a compile error. A `/** @pure */` tag is checked the same way, on methods, getters, class fields and object properties too.
- `@pure` is allowed on getters and setters, and as a `/** @pure */` tag on any `const`: a promise when it holds a call's result (`memo(...)`).
- `@pure` leaves a `/** @pure */` tag on the function, so a published `.d.ts` keeps it. `@typesugar/core` exports the helpers for this, `withJsDocTag` and `hasJsDocTag`, `assignmentTargets`, the places a node assigns, `isOwnTarget`, whether one belongs to the code that writes it, and `isStructuredClone`. An attribute macro can check a class member or object property that carries it as a JSDoc tag (`checkMember`).
