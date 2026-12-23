---
"@typesugar/macros": patch
"@typesugar/transformer-core": patch
---

Inlining an instance method no longer changes what an argument is. With `two: (x, b) => [bump(b), x]`, `inst.two(b.v, b)` read `b.v` after `bump` had changed it; it is now read first, as in the call. The same goes for a variable the body or a callback assigns, and for an argument used as a default or a computed key in a destructuring pattern. An argument is read first when it can change and the body may call or assign something before it uses the argument. A call of another instance's method doesn't count if that method does neither, so an `Eq` built from other `Eq`s compiles to the same comparison as before.

A function given as an argument keeps its own `this` and `arguments` when the body calls it inside a `function` or an object's method, and stays one function when the body returns or stores it more than once.

A method whose loop or `try` is inside a plain block, a labeled statement or a `switch` is no longer inlined, like any other method with a loop. An argument with an effect that is used in or after a `switch` is evaluated once, whichever case runs.
