---
"@typesugar/macros": patch
---

A method or a function whose body calls a name that nothing declares, such as a macro whose import is missing, is called and no longer inlined or specialized. The error is given where the name is written. Before, whether a call gave another one depended on the macros that other files had loaded, and a name under `// @ts-ignore` could give a TS2304 at the call.
