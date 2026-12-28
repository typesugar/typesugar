---
"@typesugar/core": patch
"@typesugar/transformer": patch
"@typesugar/transformer-core": patch
---

A call of an `@opaque` type's method works when no file of the project imports the package that declares the type, as when another package returns the value. It becomes a call of the type's function, imported from that package, or by a relative path from a `.d.ts` of the project. It was left as written, which fails when it runs.

The import is chosen for each file that makes such a call. One could import another copy of the package than the value came from, or a name that leads nowhere from that file. A result kept by `typesugar run` or a bundler is made again when an install changes where the import leads.

When there is no function to call, the call is an error, TS9228, that says why and what to do. Either the file can't import it (add the package to the dependencies, install one copy of it, or export the function from one of its entries), or the value is of a union that no single function takes. For a package that is linked into `node_modules` the first was TS9999.
