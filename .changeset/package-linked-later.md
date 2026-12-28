---
"@typesugar/transformer": patch
"@typesugar/core": patch
"@typesugar/macros": patch
---

A file is expanded again when a package that so far only another package could import gets a link in the project's own `node_modules`, as in pnpm's layout, and no package manager's list says what is installed. `cash.doubled()` on an `@opaque` type of that package stayed a method call in cached output, and `summon<Label<string>>()` stayed an error, also in `typesugar watch`, until the file was edited. `watch` notices the link at the next change, or at once if a file imports the package.
