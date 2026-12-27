---
"@typesugar/core": patch
"@typesugar/transformer": patch
"@typesugar/transformer-core": patch
---

Calling another file's function through a namespace, `lib.shown(x, eqNumber)` with `import * as lib` or `Inner.shown(x, eqNumber)` with an imported `export namespace Inner`, could give JavaScript that didn't parse, or that had other strings and numbers than the source, with no error. Such a call now passes the instance, as a call of any imported function does. `typesugar expand` says so (TS9602).
