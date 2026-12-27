---
"@typesugar/collections": minor
---

**`union`, `filterEntries` and the other functions work on another library's collections.** `@typesugar/collections/immutable` has instances for Immutable.js's `List`, `Set`, `OrderedSet`, `Map` and `OrderedMap`. Install `immutable` 5 to use it.

- **A union of two `HashSet`s compares as the first one does.** It used to compare as the instances in the call said, whatever the sets were made with. `intersection`, `difference`, `mapValues` and `filterEntries` too.
- TypeScript takes the types of elements, keys and values from the collection, callbacks included.
- New: `contains`, `readonlySetLike`, `readonlyMapLike`, `readonlyArraySeqOf`, and `withItems` and `withEntries` on `HashSet` and `HashMap`.

These calls have to be changed:

| Before                                                             | After                                        |
| ------------------------------------------------------------------ | -------------------------------------------- |
| `union(a, b, SL, MSL)`, and the other functions with two instances | `union(a, b, SL)`                            |
| `sorted(xs, arraySeqOf(), ord)`                                    | `sorted(xs, ord)`                            |
| `hashSetLike(eq, hash)` and the other `hash…Like` functions        | `hashSetLike()`                              |
| `mutableSetFor(eq, hash)`, then `.create()`                        | `new HashSet(eq, hash)`                      |
| `mutableMapFor(eq, hash)`, then `.create()`                        | `new HashMap(eq, hash)`                      |
| `mapValues` to another type of value                               | `new Map([...m].map(([k, v]) => [k, f(v)]))` |
| `SL.iterator(s)`, `SL.fold(s, z, f)`                               | `for (const x of s)`                         |
| `MSL.create()`, `PSL.empty`                                        | `SL.withItems(s, [])`                        |
| `ML.keys(m)`, `ML.values(m)`                                       | `for (const [k, v] of m)`                    |
| The types `IterableOnce` and `Iterable`                            | TypeScript's own `Iterable<A>`               |

An instance that you wrote needs `withItems` or `withEntries` instead of `create`, `empty`, `fold`, `iterator`, `keys` and `values`.

Deprecated, and gone in 0.7.0: `forEach`, `toArray`, `find`, `exists`, `forAll`, `count`, `sum`, `mapEntries`, `seqContains`, `arraySeq`, `arrayIterableOnce`, `arrayIterable` and `stringIterable`. The editor shows what to write instead of each.
