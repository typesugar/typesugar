---
"@typesugar/core": patch
"@typesugar/transformer-core": patch
"@typesugar/transformer": patch
---

In a project with `"module": "commonjs"` outside node16 resolution, methods of an `@opaque` type from a package (`Option`'s `.map()`, for example) are erased again. They were left in the output without an error, and the program failed at run time.
