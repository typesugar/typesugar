---
"@typesugar/transformer": patch
---

The import that JSX compiles to (`React`, or the root of your `jsxFactory`, `jsxFragmentFactory` or `@jsx` pragma) is kept when a macro removed every other use of it.
