# PEP-079: One Graph API and Collections for Any Library

**Status:** Implemented (Waves 1–4, December 2026)
**Date:** 2026-12-27
**Author:** Claude (with Dean Povey)
**Related:** [PEP-073](PEP-073-generic-instances.md) (generic instances), [PEP-076](PEP-076-finding-instances.md) (finding instances), [PEP-077](PEP-077-sql-connection.md) and [PEP-078](PEP-078-schemas-of-other-libraries.md) (the same question for `sql` and `validate`), [PEP-070](PEP-070-one-form-per-feature.md) (one spelling per job)
**Diagram:** [flow](PEP-079-graph-and-collections-flow.html) (open in a browser; click a step)
**Evidence:** [programs and measurements](reviews/2026-12-graph-collections/README.md)

## Summary

`@typesugar/graph` has two sets of algorithms: one for its own `Graph`, and one for every other graph type, which wants three to five extra arguments. `@typesugar/collections` has a hierarchy of typeclasses, but no instance for any library's collection. This PEP makes both work the same way: **one set of functions, any library's type, and the instance found from an import.**

| Job                                  | Before                                                                                 | After                                                            |
| ------------------------------------ | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Sort a [graphology][g] graph         | Write a `GraphLike` by hand, then `topoSortG(g, graphologyLike, eqString, hashString)` | `import "@typesugar/graph/graphology";`, then `topoSort(g)`      |
| Join two Immutable.js sets           | Write two instances by hand, then `union(a, b, SL, MSL)`                               | `import "@typesugar/collections/immutable";`, then `union(a, b)` |
| Walk a collection                    | `IterableOnce` and `Iterable`, typeclasses of our own                                  | TypeScript's own `Iterable<A>`                                   |
| Join two case-insensitive `HashSet`s | The result compares as the instances you passed say, whatever the sets say             | The result compares as the first set does                        |

[g]: https://graphology.github.io

Both designs were tried on libraries that aren't ours before this was written: graphology for graphs; Immutable.js and Effect for collections. That changed both of them, as described below.

## Graph

### One set of functions

```typescript
import Graph from "graphology";
import { topoSort, shortestPath, dijkstra } from "@typesugar/graph";
import "@typesugar/graph/graphology";

const g = new Graph();
g.mergeEdge("app", "api");
g.mergeEdge("api", "db", { weight: 3 });

const r = topoSort(g); // { ok: true, order: string[] } or { ok: false, cycle: string[] }
const path = shortestPath(g, "app", "db"); // string[] | null
const cheapest = dijkstra(g, "app", "db"); // { path: string[], weight: number } | null
```

`g.topoSort()` is the same call. Any imported function can be called as a method, so nothing extra is written for that, here or in collections.

Every algorithm is written once, for any `G` that has a `GraphLike`. The names without a `G` stay, because they are the ones people use:

| Before                                                                               | Write instead                                                                                        |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| `topoSortG`, `hasCyclesG`, `bfsG`, `dfsG`, `reachableG`, `hasPathG`, `shortestPathG` | The name without `G`                                                                                 |
| `sccG`, `dijkstraWithG`                                                              | `stronglyConnectedComponents`, `dijkstra`                                                            |
| `detectCycles`, `isDAG`: only for our own `Graph`                                    | The same call, for any graph                                                                         |
| `dijkstraWith(g, a, b, { monoid, ord, getWeight })`                                  | `dijkstraWith(g, a, b, getWeight)`, and an `@impl` tag on the `Monoid` and the `Ord`                 |
| `numberMonoid`                                                                       | `monoidNumber` from `@typesugar/std`                                                                 |
| `reachable(g, a)` gives a `Set<string>`                                              | It gives a `HashSet<N>`: `has`, `size` and `for…of` are the same, `Set`'s other methods aren't there |

`transitiveClosure` and `reverseGraph` give a new graph, so they stay functions of our own `Graph`.

### What graphology changed in `GraphLike`

```typescript
export interface GraphLike<G, N, E> {
  nodes(g: G): Iterable<N>;
  edges(g: G): Iterable<E>;
  successors(g: G): (node: N) => Iterable<N>; // was successors(g, node)
  edgeSource(g: G, e: E): N; //                  was edgeSource(e)
  edgeTarget(g: G, e: E): N;
  isDirected(g: G): boolean;
}

export interface WeightedGraphLike<G, N, E, W> extends GraphLike<G, N, E> {
  edgeWeight(g: G, e: E): W; // was edgeWeight(e)
}
```

- **An edge may be only a key.** In graphology it is a string, and only the graph knows its ends. An instance for the old typeclass has to make an object for every edge, and your weight function gets that object, not graphology's key.
- **`successors(g)` is asked once per search.** An instance for a graph that is a list of edges can build an index there. Today only the functions for our own `Graph` do that, and `bfsG(g, a, graphLike, …)` scans all edges at every node.
- **A neighbour may come once or once per edge.** graphology gives it once. `topoSortG` counted edges on one side and neighbours on the other, so two edges from `a` to `b` were reported as a cycle: `{ ok: false, cycle: [] }`. Two hundred random graphs, compared with our own `Graph`, found this. It is fixed.

`new Graph()` in graphology may hold directed and undirected edges at once. Its edges decide which it is, and an algorithm that needs to know throws if it has both.

### Weights of another type

```typescript
/** @impl */
const addDurations: Monoid<Duration> = { … };
/** @impl */
const compareDurations: Ord<Duration> = { … };

dijkstraWith(roads, "home", "work", (road) => road.duration); // weight: Duration
```

One `Monoid` and one `Ord` belong to a type. For a different one in one call, such as the most reliable path (multiply, take the highest), pass them after the weight function, with the other instances.

## Collections

`@typesugar/collections` is marked as frozen, fixes only ([PEP-048](PEP-048-package-triage.md)). This PEP takes that mark off.

### The hierarchy

```text
Iterable<A>                 TypeScript's own: how to walk it
SetLike<S, K>               has, size, withItems
  ├── PersistentSetLike     add, remove            give a new set
  └── MutableSetLike        add, delete, clear     change this one
MapLike<M, K, V>            get, has, size, withEntries
  ├── PersistentMapLike     set, remove
  └── MutableMapLike        set, delete, clear
Seq<S, A>                   length, nth
```

The split between sets, maps and sequences, and between changing a collection and making a new one, was right: Immutable.js and Effect fit into it. Three things change.

**1. `IterableOnce` and `Iterable` go.** Native collections, `HashSet`, `HashMap`, Immutable.js's and Effect's collections are all JavaScript iterables. A typeclass for the same job needs an instance for each, and ours hides TypeScript's own name in every file that imports it. `Foldable` and `Traverse` in `@typesugar/fp` stay. They are for type constructors (`Option`, `Validated`), and do what an iterable can't: give back the same shape.

**2. A function says in its signature what the argument already shows.** TypeScript then knows the element type without any instance:

```typescript
export function union<S, K>(
  a: S & Iterable<K>,
  b: NoInfer<S> & Iterable<K>,
  SL: SetLike<S, K> = implicit()
): S;

const scores = Immutable.Map([
  ["ann", 3],
  ["bob", 5],
]); // Map<string, number>
filterEntries(scores, (name, score) => score > 4); // name: string, score: number; gives a Map<string, number>
```

This holds for native collections, Immutable.js 5 and Effect 3, callbacks included.

**3. `withItems` and `withEntries` replace `empty` and `create()`.** They give a collection of the same kind as the one passed. `create()` can't know how a `HashSet` compares its elements, so today a union of two case-insensitive sets follows the instances of the call:

```typescript
const a = new HashSet(eqIgnoreCase, hashIgnoreCase); // holds "Ann"
const b = new HashSet(eqIgnoreCase, hashIgnoreCase); // holds "ANN"

union(a, b, hashSetLike(eqString, hashString), hashMutableSetLike(eqString, hashString)).size; // 2, today
union(a, b).size; // 1
```

Each set still decides what is in it: `intersection(a, b)` asks `b`, by `b`'s own `Eq`.

It also means that `hashSetLike<K>()` needs no `Eq` and `Hash`, and that `union` takes one instance instead of two.

### The functions

| Kept, for any library's collection                  | Needs              |
| --------------------------------------------------- | ------------------ |
| `sorted(xs)`                                        | `Ord<A>`           |
| `contains(xs, a)`, today `seqContains`              | `Eq<A>`            |
| `head`, `last`, `take`, `drop`                      | `Seq<S, A>`        |
| `union`, `intersection`, `difference`, `isSubsetOf` | `SetLike<S, K>`    |
| `getOrElse`, `mapValues`, `filterEntries`           | `MapLike<M, K, V>` |

`mapValues` keeps the type of the values. Its old signature allowed another type and still returned `M`, which was wrong.

| Removed                                                       | Write instead                                                                        |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `forEach(xs, f)`                                              | `for (const x of xs)`                                                                |
| `toArray(xs)`, `mapEntries(m)`                                | `[...xs]`, `[...m]`                                                                  |
| `find`, `exists`, `forAll`, `count`, `sum`                    | `[...xs].find(p)`, `.some(p)`, `.every(p)`, `.length`, `.reduce((a, b) => a + b, 0)` |
| `HashSet`'s `toArray()`, `HashMap`'s `getOrElse(k, fallback)` | `[...set]`, `getOrElse(map, k, fallback)`                                            |
| `mutableSetFor(eq, hash)`, `mutableMapFor`                    | `hashMutableSetLike()`, `hashMutableMapLike()`                                       |

### Who uses the typeclasses

In this repository, nobody outside the package: `graph` and `graphql` use only the classes `HashSet` and `HashMap`. The package's own functions need `Seq`, `SetLike` and `MapLike`.

No function needs the persistent and mutable ones. They are for a program that is generic in the collection, such as this cache, which takes a `Map`, a `HashMap` that compares by content, or an LRU cache from npm once it has an instance:

```typescript
function memoize<M, K, V>(
  f: (k: K) => V,
  cache: M & Iterable<readonly [K, V]>,
  ML: MutableMapLike<M, K, V> = implicit()
) {
  return (k: K): V => {
    if (!ML.has(cache, k)) ML.set(cache, k, f(k));
    return ML.get(cache, k)!;
  };
}
```

I keep them for that, and add this example to the guide with a test. The alternative is to delete four of the seven typeclasses and add them back when someone asks.

## Where support for a library lives

**In an entry of the generic package, named after the library's package:** `@typesugar/graph/graphology`, `@typesugar/collections/immutable`. The library is an optional peer dependency. PEP-077 uses the same rule for database drivers.

Effect has a package of its own, `@typesugar/effect`, so instances for its `HashSet`, `HashMap` and `Chunk` go there, in the main entry.

| Entry                              | Instances for                                                                                |
| ---------------------------------- | -------------------------------------------------------------------------------------------- |
| `@typesugar/graph/graphology`      | `Graph`, `DirectedGraph`, `UndirectedGraph` and the three `Multi…` classes                   |
| `@typesugar/collections/immutable` | `List`, `Set`, `OrderedSet`, `Map`, `OrderedMap`, and `MapOf`, the type of `Map({ ann: 3 })` |
| `@typesugar/collections`           | Arrays, strings, `Set`, `Map`, their read-only forms, `HashSet`, `HashMap`                   |
| `@typesugar/effect`                | Effect's `HashSet`, `HashMap` and `Chunk`                                                    |

`MapOf` has a `MapLike` and no `PersistentMapLike`. Its type lists the keys the map has, so a `remove` that returned the same type would let `get` of the removed key compile as a value that is never `undefined`.

One instance covers all of graphology's classes and any that extend them (`<G extends AbstractGraph>`). There are two, one for `GraphLike` and one for `WeightedGraphLike`, and our own `Graph` has two in the same way. One of each pair goes when PEP-073's rule for `extends` is built (its Wave 5).

## What it costs at run time

The calls pass their instances. typesugar copies a function into the caller only if it is declared in the same file, so nothing here compiles away, and the documentation shouldn't suggest it.

Against today's code, on native types, in microseconds of CPU per call:

| Case                                           | Today | This PEP | Ratio        | A loop written by hand |
| ---------------------------------------------- | ----- | -------- | ------------ | ---------------------- |
| `topoSort`, our `Graph`                        | 2,285 | 2,500    | 1.09         |                        |
| `topoSort`, a type of the user's               | 835   | 1,024    | 1.23         |                        |
| `bfs`, `shortestPath`, `dijkstra`, our `Graph` |       |          | 0.97 to 1.01 |                        |
| `stronglyConnectedComponents`, our `Graph`     | 2,311 | 2,456    | 1.06         |                        |
| `union` of two `Set`s                          | 90    | 113      | 1.25         | 117                    |
| `intersection` of two `Set`s                   | 45    | 56       | 1.25         | 42                     |
| `union` of two `HashSet`s                      | 370   | 341      | 0.92         |                        |
| `mapValues` of a `Map`                         | 69    | 103      | 1.48         | 65                     |
| `filterEntries` of a `Map`                     | 44    | 76       | 1.71         | 35                     |

The graph has 1,000 nodes and 5,000 edges, the collections 2,000 elements. Median of 11 rounds with the versions in turn, on a busy machine.

- **`topoSort` walks the neighbours once more.** That is the price of the fix for parallel edges.
- **Set and map functions collect the new elements first and then build the collection.** Today they add to a collection that `create()` made, which is quicker, and wrong for a `HashSet` with instances of its own.

## What this needs from PEP-076

Four things. Its Waves 1 to 3 have all of them ([#353](https://github.com/typesugar/typesugar/pull/353), [#355](https://github.com/typesugar/typesugar/pull/355), [#356](https://github.com/typesugar/typesugar/pull/356)):

1. **`= implicit()` in a published function.** Without it, a caller of a package gets `undefined`.
2. **Types that only the instance knows.** Nothing in graphology's `Graph` type says that its nodes are strings, so `topoSort(g).order` needs the instance to be known when TypeScript types the call. typesugar writes the instance into the call before TypeScript checks it: `topoSort(g)` is checked as `topoSort(g, graphologyLike())`. An editor without typesugar's plugin doesn't, and shows `unknown[]`.
3. **Generic instances with several type parameters**, `SetLike<Set<K>, K>`. PEP-073 leaves them to PEP-076.
4. **`new HashSet<Slot>()`** with its `Eq` and `Hash` filled in.

## Needing the transformer

**May `topoSort(g)` on our own `Graph` need typesugar's transformer?** Today that call is a plain function and works in any TypeScript project.

- **A. Yes.** `topoSort(g)` is like every other function with an `= implicit()` parameter. Without the transformer it throws "implicit() requires the typesugar transformer"; `topoSort(g, graphLike(), eqString, hashString)` still works. What breaks: projects that use the package without the transformer. Editors without typesugar's plugin show `unknown[]` for `topoSort(g).order`, where it is `string[]` today, so they underline correct code that uses it. That includes every editor on TypeScript 7 until `typesugar lsp` exists ([PEP-071](PEP-071-typescript-7.md)). For graphs of other libraries, this is PEP-076's question D1.
- **B. No.** Each of the twelve functions gets a second signature for `Graph` that fills in our own instances. Nothing breaks, and the types are right in every editor. The cost is a special rule for one type: twelve overloads to keep, and an error for a wrong call that lists both.

**Answer: A** (Dean, 2026-12-27). The README, the guide and the changelog say what a project without the transformer gets, and what to write there. The reason: the other half of the package, the state machines, is there for its checks at build time, which need the transformer already.

## Waves

| Wave                                 | Size | What                                                                                                                                                                                 | Depends on      |
| ------------------------------------ | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------- |
| **1. Collections**                   | M    | The typeclasses, functions and instances above, and `/immutable`. Instances passed by hand, as today                                                                                 | Nothing         |
| **2. Graph**                         | M    | One set of functions, the new `GraphLike`, `/graphology`, and the change in `effect`'s `layer-graph.ts`. Merged only with `= implicit()`, or `topoSort(g)` would break for a release | Wave 1; PEP-076 |
| **3. Instances found by themselves** | S    | `= implicit()` in collections, `HashSet` and `HashMap`; the guides rewritten around the short calls                                                                                  | PEP-076         |
| **4. Effect's collections**          | S    | Instances in `@typesugar/effect`, with its owner                                                                                                                                     | Wave 1          |

Names whose old calls can still work stay for one release, marked `@deprecated` and `remove-in 0.7.0`: the nine `…G` functions, `numberMonoid`, `seqContains`, `HashSet`'s `toArray()`, `HashMap`'s `getOrElse()`, and the removed functions on iterables. An instance that a user wrote for the old `GraphLike` or `SetLike` has to be changed by hand, and the changelog shows how.

## Checks

- **Laws, on every library.** One suite runs on native collections, `HashSet` and `HashMap`, Immutable.js and Effect: what `has`, `size`, `withItems` and `withEntries` promise, and that the old collection is unchanged.
- **Graph algorithms on two libraries.** Random graphs in graphology and in our own `Graph` must give the same answers. Brute force checks our own.
- **Types.** Inference of elements, keys, values and callback parameters, with no instance in scope.
- **End to end.** A built package, imported by a second project, with the short calls in this document. This is Wave 2's and Wave 3's gate.
