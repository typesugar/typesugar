---
"@typesugar/std": patch
---

Three extension functions that returned wrong values:

- `words("MAX_RETRY")` gives `["MAX", "RETRY"]`. It used to split the first word into letters, so
  `camelCase("MAX_RETRY")` gave `"mAXRetry"`. All the case converters are affected.
- `deepMerge` replaces a `Date`, a `Map` or a class instance with the new value. It used to merge them as plain objects,
  which turned a `Date` into `{}`. A plain object still merges with the fields already there.
- `setPath` copies an array on the path as an array. It used to turn it into an object.
