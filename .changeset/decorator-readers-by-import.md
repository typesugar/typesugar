---
"@typesugar/core": minor
"@typesugar/codec": patch
"@typesugar/type-system": patch
"@typesugar/effect": minor
"@typesugar/macros": minor
"@typesugar/transformer-core": minor
---

Macros go by what the file imports, not by the written name.

`compileGen`, `@compiled`, `fusePipeline`, `@fused` and `specializeSchema` find effect's `Effect` and `Schema` under another name
(`import { Effect as Fx } from "effect"`), as a module (`import * as Effect from "effect/Effect"`) and through a file that passes them on. A module
of your own named `Effect` or `Schema` is left alone.

So do the macros that read the decorators of a declaration:

- **Codec's `@since`, `@removed`, `@renamed` and `@defaultValue`.** A project's own `@since(2)` no longer reaches the schema.
- **`@codec`.** Two of them under another name (`import { codec as c }`) are reported. Before, the schema was declared twice.
- **`@pure`, `@effect` and `@transition`** of `@typesugar/type-system` are found under another name, and a function of the project with one
  of these names is left alone.

A name that the file neither declares nor imports still means typesugar's.

`typesugarDecoratorName(checker, decorator)` in `@typesugar/core` answers this for a macro of your own. `hasExtensionDecorator` is gone from
`@typesugar/macros` and `@typesugar/transformer-core`: TypeScript has no decorators on the declarations it was asked about, so it was always false.
