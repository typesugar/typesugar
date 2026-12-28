---
"@typesugar/macros": minor
"@typesugar/transformer-core": minor
"@typesugar/transformer": minor
---

`extend(x).m()` looks at the typeclasses that the file has: those that it declares or that a module it imports exports, those that it has an instance of, and those that the type of `x` has in its companion. What another file imports doesn't change it. `extend(7).div(2)` in a file that imports only `typesugar` built and then threw. Now it is an error that names the instances to import, such as `fractionalNumber`.
