# @typesugar/collections

> 📖 **Full documentation:** [Package reference](https://typesugar.org/reference/packages). The microsite is the canonical reference; this README is a quickstart.

> Typeclasses for sets, maps and sequences of any library, and `HashSet` and `HashMap`, which compare by content.

## Installation

```bash
pnpm add @typesugar/collections @typesugar/std
```

## Quick Start

`HashSet` and `HashMap` use `Eq<K>` + `Hash<K>` for key identity. You pass both instances
to the constructor; for primitives, `@typesugar/std` exports them (`eqNumber`/`hashNumber`,
`eqString`/`hashString`, ...), and `makeEq`/`makeHash` build them for your own types:

```typescript
import { HashSet, union, intersection, hashSetLike } from "@typesugar/collections";
import { makeEq, makeHash } from "@typesugar/std";

interface Point {
  x: number;
  y: number;
}

const eqPoint = makeEq<Point>((a, b) => a.x === b.x && a.y === b.y);
const hashPoint = makeHash<Point>((p) => p.x * 31 + p.y);

const a = new HashSet<Point>(eqPoint, hashPoint);
a.add({ x: 1, y: 2 }).add({ x: 2, y: 3 });

const b = new HashSet<Point>(eqPoint, hashPoint);
b.add({ x: 2, y: 3 }).add({ x: 3, y: 4 });

// The last argument is the SetLike instance. The result compares as `a` does
const u = union(a, b, hashSetLike()); // {1,2}, {2,3}, {3,4}  (size 3)
const i = intersection(a, b, hashSetLike()); // {2,3}
```

With another library's sets, only the instance changes:

```typescript
import * as Immutable from "immutable";
import { union } from "@typesugar/collections";
import { immutableSetLike } from "@typesugar/collections/immutable";

union(Immutable.Set([1, 2]), Immutable.Set([2, 3]), immutableSetLike()); // Set { 1, 2, 3 }
```

Each set decides what is in it: `intersection(a, b)` asks `b` about `a`'s elements, by `b`'s `Eq`.

Instances are not derived or filled in for you: the constructors and the functions
take them as ordinary required parameters.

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

Native `Set`/`Map` use reference equality for objects — `HashSet`/`HashMap` use structural equality via the `Eq` and `Hash` typeclasses you pass in:

```typescript
import { HashSet, HashMap } from "@typesugar/collections";
import { eqNumber, hashNumber, eqString, hashString, makeEq, makeHash } from "@typesugar/std";

// Primitives
const nums = new HashSet<number>(eqNumber, hashNumber);
nums.add(1).add(2).add(1);
nums.size; // 2

const map = new HashMap<string, number>(eqString, hashString);
map.set("a", 1).set("b", 2);
map.get("a"); // 1
map.getOrElse("c", 0); // 0 (key missing → fallback)

// Custom types
interface UserId {
  org: string;
  id: number;
}
const eqUserId = makeEq<UserId>((a, b) => a.org === b.org && a.id === b.id);
const hashUserId = makeHash<UserId>((u) => hashString.hash(u.org) * 31 + u.id);

const users = new HashSet<UserId>(eqUserId, hashUserId);
users.add({ org: "acme", id: 1 });
users.add({ org: "acme", id: 1 }); // duplicate, not added
users.size; // 1
```

**Custom behaviour** — non-default equality (e.g., case-insensitive keys) is just a different pair of instances:

```typescript
import { makeEq, hashBy, hashString } from "@typesugar/std";

const ciEq = makeEq<string>((a, b) => a.toLowerCase() === b.toLowerCase());
const ciHash = hashBy((s: string) => s.toLowerCase(), hashString);

const tags = new HashSet<string>(ciEq, ciHash);
tags.add("TypeScript");
tags.add("typescript"); // duplicate under ciEq, not added
tags.size; // 1
```

Two rules for keys:

- Keys that are equal under `Eq` must have the same `Hash`.
- Don't change a field that `Eq` or `Hash` reads while the key is in a collection: it may no longer be found.

**Iteration** follows insertion order, and you may add or delete while iterating, as with native `Set` and `Map`.

**`NaN`** is one key, as in native `Set` and `Map`. A key object that _holds_ `NaN`, such as `{ x: NaN, y: 0 }`, is found by
that same object, but a copy of it is a different key: `eqPoint` compares with `===`, and `NaN !== NaN`. To make copies
equal, compare the fields with `ordNumber.equals` from `@typesugar/std`, which treats `NaN` as equal to itself:

```typescript
import { makeEq, ordNumber } from "@typesugar/std";

const eqPointNaN = makeEq<Point>(
  (a, b) => ordNumber.equals(a.x, b.x) && ordNumber.equals(a.y, b.y)
);
```

---

## Instances

| Type                                               | Instances                                            | From                               |
| -------------------------------------------------- | ---------------------------------------------------- | ---------------------------------- |
| `A[]`, `readonly A[]`                              | `arraySeqOf()`, `readonlyArraySeqOf()`               | `@typesugar/collections`           |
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

`immutable` is an optional peer dependency: install version 5 to use that entry.

The type `MapOf<R>` says which keys the map has and the type of each one's value. `filterEntries` and `mapValues` return that same type, even when a key is gone or its value has another type. Before calling them, give the map the type `Map<K, V>`: `const scores: Map<string, number> = Map({ ann: 3 })`.

An instance for another library is an object with the methods above. This one is for Effect's `HashSet`:

```typescript
import { HashSet } from "effect";
import type { PersistentSetLike } from "@typesugar/collections";

const effectSetLike: PersistentSetLike<HashSet.HashSet<string>, string> = {
  has: HashSet.has,
  size: HashSet.size,
  withItems: (_s, items) => HashSet.fromIterable(items),
  add: HashSet.add,
  remove: HashSet.remove,
};
```

---

## Functions

| Function                                                            | For          | Gives                                            |
| ------------------------------------------------------------------- | ------------ | ------------------------------------------------ |
| `sorted(xs, ord)`                                                   | Any iterable | An array                                         |
| `contains(xs, a, eq)`                                               | Any iterable | `boolean`                                        |
| `head(s, SQ)`, `last(s, SQ)`                                        | `Seq`        | An element, or `undefined`                       |
| `take(s, n, SQ)`, `drop(s, n, SQ)`                                  | `Seq`        | An array                                         |
| `union(a, b, SL)`, `intersection(a, b, SL)`, `difference(a, b, SL)` | `SetLike`    | A set of `a`'s kind                              |
| `isSubsetOf(a, b, SL)`                                              | `SetLike`    | `boolean`                                        |
| `getOrElse(m, k, fallback, ML)`                                     | `MapLike`    | The value, or `fallback` if there is no such key |
| `mapValues(m, f, ML)`, `filterEntries(m, p, ML)`                    | `MapLike`    | A map of `m`'s kind                              |

For the rest, use JavaScript: `for (const x of xs)`, `[...xs]`, `[...xs].find(p)`.

---

## Generic Code

A function of your own takes the instance as a parameter. Write the iterable into the collection's type, `M & Iterable<readonly [K, V]>` or `S & Iterable<K>`, and TypeScript knows `K` and `V` from the argument:

```typescript
import { HashMap, hashMutableMapLike, type MutableMapLike } from "@typesugar/collections";

function memoize<M, K, V>(
  f: (k: K) => V,
  cache: M & Iterable<readonly [K, V]>,
  ML: MutableMapLike<M, K, V>
): (k: K) => V {
  return (k) => {
    if (!ML.has(cache, k)) ML.set(cache, k, f(k));
    return ML.get(cache, k) as V;
  };
}

// By content: two equal points are calculated once. With a native Map they aren't.
const cache = new HashMap<Point, number>(eqPoint, hashPoint);
const norm = memoize((p: Point) => Math.hypot(p.x, p.y), cache, hashMutableMapLike());
```

---

## Integration

- **@typesugar/std** — provides `Eq`, `Hash` and `Ord`, the primitive instances (`eqNumber`, `hashString`, ...) and the builders `makeEq`, `makeHash`, `hashBy`.
- **@typesugar/graph** — Generic algorithms (`topoSortG`, `dijkstraWithG`, `sccG`) use `HashSet` and `HashMap` internally for visited sets and distance maps.

**Inspired by:** Scala collections, Haskell Data.Set/Data.Map, Rust std::collections

## License

MIT
