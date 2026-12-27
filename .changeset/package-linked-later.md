---
"@typesugar/transformer": patch
"@typesugar/core": patch
"@typesugar/macros": patch
---

A file is expanded again when the project gets a link to a package that only another package had one to, in a layout like pnpm's without a list of what is installed. In the cache and in `typesugar watch`, `cash.doubled()` on an `@opaque` type of that package stayed a method call, and `summon<Label<string>>()` stayed an error, until the file was edited.
