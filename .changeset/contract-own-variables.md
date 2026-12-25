---
"@typesugar/contracts": patch
---

A `requires:` or `ensures:` that uses a variable, function, class or enum declared in its function is now an error. The check ran where that doesn't exist, so `const twice = n * 2; requires: twice > 0;` threw a `ReferenceError` at every call, and an `ensures:` could use something of the same name outside the function. Write the condition with the parameters, declare a function it calls outside, or use `assert:` after the declaration.

A `requires:` that calls a function declared in its function worked before, if the function had no `ensures:`. That is an error too: adding an `ensures:` broke it.

The error for an impure condition no longer suggests to compute the value before the contract, which led to this.

In a method of an `@invariant` class, a `requires:` or `ensures:` no longer has to be its first statement.

A `var` that declares a parameter again is an error in a function with an `ensures:`. The function's statements run in a function of their own there, so the `var` started as `undefined` instead of the parameter's value: `ensures: n > 0; var n = n - 10; return n;` returned `NaN` and passed.
