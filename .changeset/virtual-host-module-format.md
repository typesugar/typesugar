---
"@typesugar/transformer": patch
"@typesugar/transformer-core": patch
---

`typesugar run`/`build` keep each file's module format (ESM or CommonJS) in the program they type-check, so an ESM file's package imports resolve with ESM conditions under `node16`/`nodenext`. Before, `@opaque` method sugar in such a file could import companions like `map` from a package entry that doesn't export them.
