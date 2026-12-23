---
"@typesugar/macros": patch
---

An exported `@typeclass` with instances in its own file, and an exported type with an annotated `@impl` instance, build under `isolatedDeclarations`. Their generated companions (`Area.number`, `Square.Area`) had no type annotation, which was TS9009 and TS9010 from TypeScript. The declaration files are the same as before.
