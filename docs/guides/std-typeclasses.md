# Standard Typeclasses

Overview of the standard typeclasses provided by `@typesugar/std`: Eq, Hash, Ord, Show, Monoid, and FlatMap.

## Quick Start

```bash
npm install @typesugar/std
```

Nothing is derived automatically: you ask for instances with `@derive` (or, for a
type you don't own, [`derived<TC<T>>()`](./typeclasses.md#external-types)), and
operator sugar (`===`, `<`, `+`) is switched on per typeclass with a
`@typesugar/std/syntax/<typeclass>/ops` import. Without that import the
operator keeps its plain JavaScript meaning.

```typescript
import { summon } from "typesugar";
import type { Eq, Ord, Show } from "@typesugar/std";
import "@typesugar/std/syntax/eq/ops";
import "@typesugar/std/syntax/ord/ops";

/** @derive(Eq, Ord, Show) */
interface Point {
  x: number;
  y: number;
}

const p1: Point = { x: 1, y: 2 };
const p2: Point = { x: 1, y: 3 };

p1 === p2; // Uses Eq — false (compiles to Point.Eq.equals(p1, p2))
p1 < p2; // Uses Ord — true: x ties, then y decides
summon<Show<Point>>().show(p1); // Uses Show — "Point(x = 1, y = 2)"
```

## Available Typeclasses

### Eq — Equality

Structural equality comparison via `===` and `!==` (and their loose spellings `==`
and `!=`), after `import "@typesugar/std/syntax/eq/ops"`.

```typescript
import type { Eq } from "@typesugar/std";
import "@typesugar/std/syntax/eq/ops";

/** @derive(Eq) */
interface User {
  id: number;
  name: string;
}
user1 === user2; // Compiles to User.Eq.equals(user1, user2)
```

For a collection, build the instance from the one for its contents: `eqArray(E)`, `eqSet(E)`, `eqMap(EK, EV)` and
`eqRecord(E)`. Arrays compare in order; sets, maps and records compare in any order. `eqUint8Array` compares bytes.

```typescript
import { eqSet, eqDate } from "@typesugar/std";

const a = new Set([new Date(1), new Date(2)]);
const b = new Set([new Date(2), new Date(1)]);
eqSet(eqDate).equals(a, b); // true
```

### Hash — Hash Codes

A number for hash-based collections. Equal values must hash alike, so each `Eq` above has its `Hash`: `hashArray(H)`,
`hashSet(H)`, `hashMap(HK, HV)`, `hashRecord(H)` and `hashUint8Array`. Use the pair together, built from matching
instances. The [std README](https://github.com/typesugar/typesugar/tree/main/packages/std#eq-and-hash-for-collections)
has the exact rules.

```typescript
import { hashSet, hashDate } from "@typesugar/std";

const byTime = hashSet(hashDate);
byTime.hash(new Set([new Date(1), new Date(2)])) ===
  byTime.hash(new Set([new Date(2), new Date(1)])); // true
```

### Ord — Ordering

Comparison operations via `<`, `>`, `<=`, `>=`, after
`import "@typesugar/std/syntax/ord/ops"`.

```typescript
// With /** @derive(Ord) */ on User: lexicographic comparison by field order
user1 < user2; // Compares id first, then name
```

### Show — String Representation

Human-readable string conversion. std ships no `.show()` method sugar, so call
the instance: `summon<Show<Point>>().show(point)` or the derived companion
`Point.Show.show(point)`.

```typescript
Point.Show.show(point); // "Point(x = 1, y = 2)"
```

### Monoid — Combining Values

Associative binary operation with identity. `+` dispatches to `combine` after
`import "@typesugar/std/syntax/monoid/ops"` (or `.../syntax/semigroup/ops` for a
`Semigroup` instance) when the type has an instance in scope.

```typescript
import { type Monoid } from "@typesugar/std";
import "@typesugar/std/syntax/monoid/ops";

interface Totals {
  count: number;
  sum: number;
}

/** @impl Monoid<Totals> */
const totalsMonoid: Monoid<Totals> = {
  empty: () => ({ count: 0, sum: 0 }),
  combine: (a, b) => ({ count: a.count + b.count, sum: a.sum + b.sum }),
};

const value1: Totals = { count: 1, sum: 10 };
const value2: Totals = { count: 2, sum: 5 };
const combined = value1 + value2; // { count: 3, sum: 15 }
```

### FlatMap — Sequencing

Enables `seq:/yield:` do-notation for any type. Instance resolution is scope-based (PEP-052): the built-in instances for Array, Promise, Iterable, and AsyncIterable come with the `import "@typesugar/std/syntax/do"` marker, and custom types declare an `@impl`-tagged instance instead of calling a registration function:

```typescript
// Declare in this file, or export and import the module
import type { FlatMap } from "@typesugar/std";

/** @impl FlatMap<Option> */
export const flatMapOption = {
  map: (fa, f) => fa.map(f),
  flatMap: (fa, f) => fa.flatMap(f),
};
```

## Learn More

- [Extension Methods Guide](/guides/extension-methods)
- [Do-Notation Guide](/guides/do-notation)
- [API Reference](/reference/packages#std)
