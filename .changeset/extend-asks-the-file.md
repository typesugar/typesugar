---
"@typesugar/macros": minor
"@typesugar/transformer-core": minor
"@typesugar/transformer": minor
---

`extend(x).m()` looks only at the typeclasses that the file has: those that it declares or that a module it imports exports, those that it has an instance of, and those that the type of `x` has in its companion. It looked at every typeclass in the program, so an import in another file could change a call or make it an error. `extend(7).div(2)` in a file that imports only `typesugar` is an error that names the instances to import, such as `fractionalNumber`.
