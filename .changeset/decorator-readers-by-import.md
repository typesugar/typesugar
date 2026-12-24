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
of your own named `Effect` or `Schema` is left alone, and `compileGen` says so.

So do the macros that read the decorators of a declaration:

- **Codec's `@since`, `@removed`, `@renamed` and `@defaultValue`.** A project's own `@since(2)` no longer reaches the schema.
- **`@codec`.** Two of them under another name (`import { codec as c }`) are reported. Before, the schema was declared twice.
- **`@pure`, `@effect` and `@transition`** of `@typesugar/type-system` are found under another name, and a function of the project with one
  of these names is left alone.

So does a name in `@derive(...)`. `@derive(Read)` and `@derive(Codec)` ran `@typesugar/sql`'s derive even where the file imports another
package's `Read` or `Codec`, or declares one. Now the import decides, and it may rename the derive:
`import type { Read as Row } from "@typesugar/sql"`, then `/** @derive(Row) */`. A derive of a package must be imported from that package, or
from a file or package that passes it on. If it isn't, the "Unknown derive" error gives the import and the `@derive(...)` to write.

A name that the file neither declares nor imports still means typesugar's.

`typesugarDecoratorName(checker, decorator)` and `deriveMacroAt(checker, name, declaration)` in `@typesugar/core` answer this for a macro of
your own. `hasExtensionDecorator` is gone from `@typesugar/macros` and `@typesugar/transformer-core`: it was true only for a class, which can't be
an extension.
