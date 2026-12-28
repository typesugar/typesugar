---
"@typesugar/core": patch
"@typesugar/transformer": patch
"@typesugar/transformer-core": patch
---

More errors in a file that a macro changed are at their place in the source.

- **`typesugar build`** gives an error of a declaration (TS4060, TS4094) at its line in the source. It gave the line of the expansion.
- **`check --strict`** gives an error about `a` in `a.equals(b)` or `a + b` at `a`. It could be at `b`, or at another name on the line. The editor can now rename `a` there, and go to its definition.
- **`check --strict` with `noUnusedLocals`** reports one unused name of several (`import { used, unused }`, `const used = 1, unused = 2`) at that name, and no longer says that all of them are unused. An import that only the tag of a failed `@derive` names isn't reported beside the failure. An unused import is reported where a tag names another type of its name, such as `@impl Show<Item>` in a namespace with an `Item` of its own.
