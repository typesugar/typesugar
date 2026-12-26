---
"@typesugar/core": patch
"@typesugar/transformer-core": patch
"@typesugar/transformer": patch
---

Under `"moduleResolution": "node10"`, a call of a method that an `@opaque` type from a package has (`Option`'s `.map()`, for example) is an error in every check and build, TS9228. It was left in the output without one, and threw at run time: that setting doesn't read a package's `exports`, so unless the main entry exports the method's function, typesugar finds no module to import it from. The error names the settings that work for a CommonJS project: `nodenext` or `node16`, or `bundler` with `"module": "commonjs"` from TypeScript 6 on.
