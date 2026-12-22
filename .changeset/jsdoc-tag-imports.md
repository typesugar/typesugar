---
"@typesugar/transformer-core": patch
---

An import used only by a JSDoc macro tag no longer stays in the JavaScript when `verbatimModuleSyntax` is on. `import { Clone } from "typesugar"` for `/** @derive(Clone) */` used to leave a runtime import of `typesugar` in the output; the decorator form never did. The same goes for `@tailrec` and other tags, and for the typeclass in `/** @impl Eq<Point> */`.
