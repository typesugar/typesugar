---
"@typesugar/eslint-plugin": patch
---

`eslint --fix` no longer deletes code that macros use.

- `configs.recommended` reported names used only in a decorator, a contract block, a JSDoc `@derive`
  or an extension call as unused, and `--fix` could remove their imports. It now lints contract
  blocks and class decorators as written, and counts the names macros use.
- `--fix` and editor suggestions no longer remove an unused import, or apply
  `consistent-type-imports`, under `configs.recommended`: only the type checker knows whether a macro
  uses the import. Both are still reported.
- `configs.full` turns off `no-unused-labels` and `no-labels`. In a file it didn't expand, `--fix`
  deleted labels such as `requires:`. The lightweight processor now also ignores those rules on macro
  labels when it is used without a preset.
- Any decorator is accepted on an interface, function, type alias, variable, enum or namespace, for
  example `@tailrec`, `@cfgAttr` and `@service`. ESLint used to stop with "Decorators are not valid here".
- `configs.recommended` covers `.mts` and `.cts` files.
- An unused import from a package whose name only starts with `typesugar` is reported.

Class decorators now reach the parser, so the config needs a TypeScript parser, as the setup shows.
