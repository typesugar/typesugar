---
"@typesugar/macros": patch
---

A function that has a `using` is specialized, like one with a `const`. It kept its instance argument, and the warning (TS9602) blamed a "mutable variable". An instance method with a `using` in a nested block is no longer inlined: the arguments were evaluated after the block had closed.
