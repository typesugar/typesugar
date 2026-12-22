---
"@typesugar/core": patch
"@typesugar/macros": patch
"@typesugar/transformer-core": patch
---

An import used only by a JSDoc macro tag no longer stays in the JavaScript when `verbatimModuleSyntax` is on. `import { Clone } from "typesugar"` for `/** @derive(Clone) */` used to leave a runtime import of `typesugar` in the output; the decorator form never did. The same goes for `@tailrec` and other tags, and for every type an `@impl` tag names, as in `/** @impl Eq<Option<Point>[]> */`.

Under `noUnusedLocals`, `typesugar check` no longer reports an import as unused when an `@impl` or `@instance` tag names it, or when it is the macro a tag applies (`import { tailrec }` with `/** @tailrec */`). It already did this for `@derive`.

An import that only `import C = Clone` or `export import` refers to now stays; it used to be dropped once a macro from the same import had expanded. When the names left in a trimmed import are all `type` ones, it becomes `import type`, so nothing is imported at run time.
