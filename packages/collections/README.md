# @typesugar/collections

> 📖 **Full documentation:** [Package reference](https://typesugar.org/reference/packages). The microsite is the canonical reference; this README is a quickstart.

> Typeclasses for sets, maps and sequences of any library, and `HashSet` and `HashMap`, which compare by content.

## Installation

```bash
pnpm add @typesugar/collections @typesugar/std
```

The short calls below need typesugar's transformer, which finds the instances: [set it up](https://typesugar.org/getting-started/). Without it they compile, and throw when they run. Make `import "typesugar/required";` the file's first import to have it fail when the file is bundled or loaded instead (a plain `tsc` still passes), or [pass the instances by hand](#instances-by-hand).

## Quick Start

```typescript
import { HashSet, union, intersection } from "@typesugar/collections";
import type { Eq, Hash } from "@typesugar/std";

/** @derive(Eq, Hash) */
interface Point {
  x: number;
  y: number;
}

const a = new HashSet<Point>().add({ x: 1, y: 2 }).add({ x: 2, y: 3 });
const b = new HashSet<Point>().add({ x: 2, y: 3 }).add({ x: 3, y: 4 });

union(a, b).size; // 3: {1,2}, {2,3}, {3,4}
intersection(a, b).size; // 1: {2,3}
```

The same functions take another library's collections once the file imports their instances:

```typescript
import * as Immutable from "immutable";
import { union } from "@typesugar/collections";
import "@typesugar/collections/immutable";

union(Immutable.Set([1, 2]), Immutable.Set([2, 3])); // Set { 1, 2, 3 }
```

Each set decides what is in it: `intersection(a, b)` asks `b` about `a`'s elements, by `b`'s `Eq`.

---

## Typeclasses

```text
SetLike<S, K>               has, size, withItems
  ├── PersistentSetLike     add, remove            give a new set
  └── MutableSetLike        add, delete, clear     change this one
MapLike<M, K, V>            get, has, size, withEntries
  ├── PersistentMapLike     set, remove
  └── MutableMapLike        set, delete, clear
Seq<S, A>                   length, nth
```

- **How to walk a collection isn't in them.** TypeScript's own `Iterable<A>` says that, and native collections, Immutable.js's and Effect's all have it.
- **`withItems(s, items)`** gives a set of the same kind as `s` that holds `items` instead. For a `HashSet` the kind includes its `Eq` and `Hash`. `withEntries` does the same for maps.

---

## HashSet and HashMap

Native `Set` and `Map` compare objects by reference. `HashSet` and `HashMap` compare them by content, with the `Eq` and `Hash` of the key's type. Numbers, strings, booleans, bigints and dates have both, and `/** @derive(Eq, Hash) */` writes them for a type of yours:

```typescript
import { HashSet, HashMap, getOrElse } from "@typesugar/collections";
import type { Eq, Hash } from "@typesugar/std";

const ages = new HashMap<string, number>();
ages.set("ann", 31).set("bob", 27);
ages.get("ann"); // 31
getOrElse(ages, "cy", 0); // 0: no such key

/** @derive(Eq, Hash) */
interface UserId {
  org: string;
  id: number;
}

const users = new HashSet<UserId>();
users.add({ org: "acme", id: 1 });
users.add({ org: "acme", id: 1 }); // the same user, not added
users.size; // 1
```

**To compare in another way**, such as without regard to case, pass both instances. With only an `Eq`, the usual `Hash` is found, which tells "TypeScript" from "typescript":

```typescript
import { eqBy, eqString, hashBy, hashString } from "@typesugar/std";

const lower = (s: string) => s.toLowerCase();
const tags = new HashSet<string>(eqBy(lower, eqString), hashBy(lower, hashString));
tags.add("TypeScript");
tags.add("typescript"); // the same tag, not added
tags.size; // 1
```

Two rules for keys:

- Keys that are equal under `Eq` must have the same `Hash`.
- Don't change a field that `Eq` or `Hash` reads while the key is in a collection: it may no longer be found.

**Iteration** follows insertion order, and you may add or delete while iterating, as with native `Set` and `Map`.

**`NaN`** is one key, as in native `Set` and `Map`. A key object that _holds_ `NaN`, such as `{ x: NaN, y: 0 }`, is found by
that same object, but a copy of it is a different key: the derived `Eq` compares with `===`, and `NaN !== NaN`. To make copies
equal, pass an `Eq` that compares the fields with `ordNumber.equals` from `@typesugar/std`, which treats `NaN` as equal to itself:

```typescript
import { summon } from "typesugar";
import { makeEq, ordNumber, type Hash } from "@typesugar/std";

const eqPointNaN = makeEq<Point>(
  (a, b) => ordNumber.equals(a.x, b.x) && ordNumber.equals(a.y, b.y)
);
const points = new HashSet<Point>(eqPointNaN, summon<Hash<Point>>()); // the derived Hash gives NaN one hash
```

---

## Instances

| Type                                               | Instances                                            | From                               |
| -------------------------------------------------- | ---------------------------------------------------- | ---------------------------------- |
| `A[]`, `readonly A[]`, tuples                      | `arraySeqOf()`                                       | `@typesugar/collections`           |
| `string`                                           | `stringSeq`, by UTF-16 code unit                     | `@typesugar/collections`           |
| `Set<K>`                                           | `nativeSetLike()`, `nativeMutableSetLike()`          | `@typesugar/collections`           |
| `ReadonlySet<K>`                                   | `readonlySetLike()`                                  | `@typesugar/collections`           |
| `Map<K, V>`                                        | `nativeMapLike()`, `nativeMutableMapLike()`          | `@typesugar/collections`           |
| `ReadonlyMap<K, V>`                                | `readonlyMapLike()`                                  | `@typesugar/collections`           |
| `HashSet<K>`                                       | `hashSetLike()`, `hashMutableSetLike()`              | `@typesugar/collections`           |
| `HashMap<K, V>`                                    | `hashMapLike()`, `hashMutableMapLike()`              | `@typesugar/collections`           |
| [Immutable.js](https://immutable-js.com) `List<A>` | `listSeqOf()`                                        | `@typesugar/collections/immutable` |
| `Set<K>`                                           | `immutableSetLike()`, `immutablePersistentSetLike()` | `@typesugar/collections/immutable` |
| `OrderedSet<K>`                                    | `orderedSetLike()`, `orderedPersistentSetLike()`     | `@typesugar/collections/immutable` |
| `Map<K, V>`                                        | `immutableMapLike()`, `immutablePersistentMapLike()` | `@typesugar/collections/immutable` |
| `MapOf<R>`, the type of `Map({ ann: 3 })`          | `immutableMapOfLike()`                               | `@typesugar/collections/immutable` |
| `OrderedMap<K, V>`                                 | `orderedMapLike()`, `orderedPersistentMapLike()`     | `@typesugar/collections/immutable` |
| [Effect](https://effect.website)'s `HashSet<K>`    | `effectSetLike()`, `effectPersistentSetLike()`       | `@typesugar/effect`                |
| `HashMap<K, V>`                                    | `effectMapLike()`, `effectPersistentMapLike()`       | `@typesugar/effect`                |
| `Chunk<A>`                                         | `chunkSeqOf()`                                       | `@typesugar/effect`                |

`immutable` is an optional peer dependency: install version 5 to use that entry.

The type `MapOf<R>` says which keys the map has and the type of each one's value. `filterEntries` and `mapValues` return that same type, even when a key is gone or its value has another type. Before calling them, give the map the type `Map<K, V>`: `const scores: Map<string, number> = Map({ ann: 3 })`.

An instance for another library has the methods above, and an `@impl` tag on a line of its own. This one is for Effect's `MutableHashSet`, whatever its elements are:

```typescript
import { MutableHashSet } from "effect";
import { union, type SetLike } from "@typesugar/collections";

/** @impl */
function mutableHashSetLike<K>(): SetLike<MutableHashSet.MutableHashSet<K>, K> {
  return {
    has: MutableHashSet.has,
    size: MutableHashSet.size,
    withItems: (_s, items) => MutableHashSet.fromIterable(items),
  };
}

union(MutableHashSet.make(1, 2), MutableHashSet.make(2, 3)); // holds 1, 2 and 3
```

An instance is found only for the typeclass it is declared as, so code that adds and removes elements needs a second one, for `MutableSetLike`.

---

## Functions

| Function                                                | Needs              | Gives                                            |
| ------------------------------------------------------- | ------------------ | ------------------------------------------------ |
| `sorted(xs)`                                            | `Ord<A>`           | An array                                         |
| `contains(xs, a)`                                       | `Eq<A>`            | `boolean`                                        |
| `head(s)`, `last(s)`                                    | `Seq<S, A>`        | An element, or `undefined`                       |
| `take(s, n)`, `drop(s, n)`                              | `Seq<S, A>`        | An array                                         |
| `union(a, b)`, `intersection(a, b)`, `difference(a, b)` | `SetLike<S, K>`    | A set of `a`'s kind                              |
| `isSubsetOf(a, b)`                                      | `SetLike<S, K>`    | `boolean`                                        |
| `getOrElse(m, k, fallback)`                             | `MapLike<M, K, V>` | The value, or `fallback` if there is no such key |
| `mapValues(m, f)`, `filterEntries(m, p)`                | `MapLike<M, K, V>` | A map of `m`'s kind                              |

`xs` is anything iterable.

For the rest, use JavaScript: `for (const x of xs)`, `[...xs]`, `[...xs].find(p)`.

### Instances by Hand

The instance is the last parameter, and the constructors take `Eq` and `Hash`:

```typescript
import { eqNumber, hashNumber } from "@typesugar/std";
import { HashSet, hashSetLike, union } from "@typesugar/collections";

const evens = new HashSet<number>(eqNumber, hashNumber).add(2);
const odds = new HashSet<number>(eqNumber, hashNumber).add(1);
union(evens, odds, hashSetLike()); // compares as `evens` does
```

---

## Generic Code

A function of your own takes the instance as a parameter. Write the iterable into the collection's type, `M & Iterable<readonly [K, V]>` or `S & Iterable<K>`, and TypeScript knows `K` and `V` from the argument:

```typescript
import { implicit } from "typesugar";
import { HashMap, type MutableMapLike } from "@typesugar/collections";

function memoize<M, K, V>(
  f: (k: K) => V,
  cache: M & Iterable<readonly [K, V]>,
  ML: MutableMapLike<M, K, V> = implicit()
): (k: K) => V {
  return (k) => {
    if (!ML.has(cache, k)) ML.set(cache, k, f(k));
    return ML.get(cache, k) as V;
  };
}

// By content: two equal points are calculated once. With a native Map they aren't.
const norm = memoize((p: Point) => Math.hypot(p.x, p.y), new HashMap<Point, number>());
```

Inside such a function, pass its instance on to this package's functions: `getOrElse(cache, k, fallback, ML)`. `getOrElse(cache, k, fallback)` doesn't find it, because the type of `cache` there is `M & Iterable<…>`, not `M`.

---

## Integration

- **@typesugar/std** — provides `Eq`, `Hash` and `Ord`, the primitive instances (`eqNumber`, `hashString`, ...) and the builders `makeEq`, `makeHash`, `eqBy`, `hashBy`.
- **@typesugar/graph** — Its algorithms use `HashSet` and `HashMap` internally for visited sets and distance maps.

**Inspired by:** Scala collections, Haskell Data.Set/Data.Map, Rust std::collections

## License

MIT
