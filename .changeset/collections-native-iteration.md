---
"@typesugar/collections": patch
---

`HashSet` and `HashMap` find every key they were given, including an object that holds `NaN` and an invalid `Date`.
Before, such a key was added again on each `add` or `set` and could not be deleted. `Eq.equals` is no longer called to
compare a key with itself, so an `Eq` that calls a key unequal to itself no longer makes it a second key.

They now iterate like native `Set` and `Map`:

- Keys that share a hash keep insertion order. `@typesugar/graph` can therefore return a different path among equally
  short ones.
- A key added while iterating is always visited. A loop that keeps adding keys, or deletes and re-adds each one, does
  not end; before, it could end when the keys shared a hash.
