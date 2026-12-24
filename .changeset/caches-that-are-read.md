---
"@typesugar/transformer": patch
"unplugin-typesugar": patch
---

`typesugar build --cache` no longer writes a cache. It never read what it wrote, so it only cost time. The option still works for `typesugar run`, where a second run skips the transform, and the bundler plugins have `diskCache`. On `build`, `check` and `watch` it does nothing and says so.

With `strict: "incremental"`, the bundler plugins now check every file again after an installed package was updated, also one that only another package imports. Until now, files that weren't edited kept their last result, so a build could pass over errors from the new types.
