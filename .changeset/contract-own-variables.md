---
"@typesugar/contracts": patch
---

A `requires:` or `ensures:` that reads a variable declared in its function is now an error. The check ran where that variable doesn't exist, so `const twice = n * 2; requires: twice > 0;` threw a `ReferenceError` at every call, and an `ensures:` could compare with a variable of the same name outside the function. Write the condition with the parameters, or use `assert:` after the declaration.

The error for an impure condition no longer suggests to compute the value before the contract, which led to this.
