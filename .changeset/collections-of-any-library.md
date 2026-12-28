---
"@typesugar/collections": minor
---

**`union`, `filterEntries` and the other functions work on another library's collections.** `@typesugar/collections/immutable` has instances for Immutable.js's `List`, `Set`, `OrderedSet`, `Map` and `OrderedMap`. Install `immutable` 5 to use it.

- **`union(a, b)`, `sorted(xs)` and `new HashSet<Point>()` find their instances.** Without typesugar's transformer pass them, as before: a call without them compiles, and throws when it runs.
- **A union of two `HashSet`s is a set that compares as the first one does.** It used to compare as the instances in the call said, whatever the sets were made with. The results of `intersection`, `difference`, `mapValues` and `filterEntries` too.
- TypeScript takes the types of elements, keys and values from the collection, callbacks included.
- New: `contains`, `readonlySetLike`, `readonlyMapLike`, and `withItems` and `withEntries` on `HashSet` and `HashMap`.

These calls have to be changed:

| Before                                                             | After                                                                        |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| `union(a, b, SL, MSL)`, and the other functions with two instances | `union(a, b)`                                                                |
| `sorted(xs, arraySeqOf(), ord)`                                    | `sorted(xs)`, or `sorted(xs, ord)` for another order                         |
| `arraySeqOf<number>()`                                             | `arraySeqOf()`, which serves read-only arrays and tuples too                 |
| `hashSetLike(eq, hash)` and the other `hash…Like` functions        | `hashSetLike()`                                                              |
| `mutableSetFor(eq, hash)`, then `.create()`                        | `new HashSet(eq, hash)`                                                      |
| `mutableMapFor(eq, hash)`, then `.create()`                        | `new HashMap(eq, hash)`                                                      |
| `mapValues` to another type of value                               | `new Map([...m].map(([k, v]) => [k, f(v)]))`                                 |
| The same for a `HashMap`                                           | `new HashMap<K, W>(eq, hash).withEntries([...m].map(([k, v]) => [k, f(v)]))` |
| `SL.iterator(s)`, `SL.fold(s, z, f)`                               | `for (const x of s)`                                                         |
| `MSL.create()`, `PSL.empty`                                        | `SL.withItems(s, [])`                                                        |
| `ML.keys(m)`, `ML.values(m)`                                       | `for (const [k, v] of m)`                                                    |
| The types `IterableOnce` and `Iterable`                            | TypeScript's own `Iterable<A>`                                               |

An instance that you wrote needs `withItems` or `withEntries` instead of `create`, `empty`, `fold`, `iterator`, `keys` and `values`.

Deprecated, and gone in 0.7.0: `forEach`, `toArray`, `find`, `exists`, `forAll`, `count`, `sum`, `mapEntries`, `seqContains` and `arraySeq`. The editor shows what to write instead of each. Until then:

- They take any JavaScript iterable. A type of yours that isn't one needs a `[Symbol.iterator]`.
- `arrayIterableOnce`, `arrayIterable` and `stringIterable` can only be passed to them. They have no `fold` or `iterator` any more.
- A string is walked by character, not by UTF-16 code unit: `count("💩")` is 1 and was 2. `sorted` does so too.

Also deprecated, and gone in 0.7.0: `HashSet`'s `toArray()` (write `[...set]`) and `HashMap`'s `getOrElse(k, fallback)` (write `getOrElse(map, k, fallback)`, or `map.get(k) ?? fallback` if no value is `undefined` or `null`).

`drop(xs, -1)` gives all elements. It gave an extra `undefined` first. A fraction is cut off: `take(xs, 1.5)` gives one element and gave two.
