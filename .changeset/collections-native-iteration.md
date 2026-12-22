---
"@typesugar/collections": patch
---

`HashSet` and `HashMap` find every key object they were given, including one that holds `NaN` and an invalid `Date`.
Before, such a key was added again on each `add` or `set` and could not be deleted.

They now iterate in insertion order when keys collide, and a key added while iterating is always visited, as in native
`Set` and `Map`. `Eq.equals` is no longer called to compare an object with itself, so an `Eq` that calls an object
unequal to itself no longer makes it a second key.
