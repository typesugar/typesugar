---
"@typesugar/core": patch
"@typesugar/transformer": patch
"@typesugar/transformer-core": patch
---

A call of an `@opaque` type's method works when no file of the project imports the package that declares the type, as when another package returns the value. It becomes a call of the type's function, imported from that package, or by a relative path from a `.d.ts` of the project. It was left as written, which fails when it runs.

When the project can't import the function, the call is an error, TS9228, that says why and what to do: add the package to the dependencies, install one version of it, or ask its author to export the function.
