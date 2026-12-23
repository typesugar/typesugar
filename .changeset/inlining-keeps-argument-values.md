---
"@typesugar/macros": patch
"@typesugar/transformer-core": patch
---

Inlining an instance method no longer changes what an argument is. With `two: (x, b) => [bump(b), x]`, `inst.two(b.v, b)` read `b.v` after `bump` had changed it; it is now read first, as in the call. The same goes for a variable the body or a callback assigns. A call compiles to the same code as before where the compiler can tell that nothing writes in between: it looks into other instances' methods, functions of the same file and most built-in methods. After a call it can't look into, such as an imported function's, the argument is bound first.
