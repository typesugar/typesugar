---
"@typesugar/transformer": patch
"unplugin-typesugar": patch
---

`typesugar build --cache` no longer writes a cache. It never read what it wrote, so it only cost time. The option still works for `typesugar run`, where a second run skips the transform, and the bundler plugins have `diskCache`. On `build`, `check` and `watch` it does nothing and says so.

With `strict: "incremental"`, the bundler plugins now see new types in an installed package. Until now, files that weren't edited kept their last result after an update of the package.
