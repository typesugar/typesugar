---
"@typesugar/contracts": minor
"@typesugar/core": minor
"@typesugar/macros": patch
"@typesugar/transformer-core": minor
"@typesugar/eslint-plugin": patch
---

The contracts prover uses what the function body establishes, and `assert:` blocks state it (PEP-069 Wave 3).

- With `proveAtCompileTime`, a check can be proven from branches, early exits, checks that ran before it and constants of the file, not only from parameter types. A postcondition is proven at every `return`.
- New `assert: { ... }` block, in any block of a function: a check at that point, which throws `AssertionError`, or nothing if it is proven there. `mode` strips it together with preconditions.
- **Breaking:** `assert` is a contract label in every file that imports `@typesugar/contracts/syntax`.
- **Breaking:** a `requires:` or `ensures:` block inside another statement is a compile error. It was never checked there.
- A condition without braces (`requires: x > 0;`) is checked when it is the function's only contract. It was silently ignored.
- A condition with a message, such as `(n > 0, "n must be positive")`, is no longer reported as TS2695, nor `result` in an `ensures:` block as TS2448 when the body declares its own `result`.
- `comptime(...)` is evaluated once per call, also when a proof needs its value.
