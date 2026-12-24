---
"@typesugar/macros": minor
---

Breaking: a derived `Hash` gives a different hash for a number field that isn't a 32-bit integer. Hashes that were stored, or compared with ones from an earlier version, no longer match for values with a fraction, a number beyond ±2³¹, `NaN` or `Infinity`. Hashes of 32-bit integers and of the other field types are the same, unless the changed order of a union's members moves them.

Every such number was cut down to an integer, so `1.5` and `1.25` had the hash of `1`, and `2 ** 32 + 1` too.

A derived `Hash` also takes a `null` or `undefined` field in a project without `strictNullChecks`, and an absent one with `exactOptionalPropertyTypes`. It threw a TypeError for a string or bigint field.
