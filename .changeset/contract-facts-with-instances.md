---
"@typesugar/contracts": patch
---

With `proveAtCompileTime`, a check can be proven from the `ensures:` of a function in the same file that is given a typeclass instance or another object. Such a call could be replaced by a copy of the function without its checks, so nothing was taken from it. A function with a contract is now always called.
