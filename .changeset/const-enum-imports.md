---
"@typesugar/transformer": patch
---

`typesugar build` no longer breaks a program that imports a `const enum`. It kept `import { Kind } from "./kinds.js"`, though TypeScript writes the enum's values in place and nothing of the enum is there at run time, so an ES module failed to load ("does not provide an export named 'Kind'"). The import is now left out where `tsc` leaves it out, and stays where `tsc` keeps it, as with `isolatedModules`.
