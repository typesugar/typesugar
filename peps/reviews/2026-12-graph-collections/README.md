# Evidence for PEP-079 (graph and collections)

Programs behind [PEP-079](../../PEP-079-graph-and-collections.md), run on 27 December 2026 with Node, TypeScript 5.9.3, graphology 0.26.0, Immutable.js 5.1.4 and Effect 3.19.19. "Today" is `main` at a292f5226.

## Files

| File        | What it shows                                                                                                                                                                                        |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `infer.ts`  | TypeScript infers elements, keys, values and callback parameters from `S & Iterable<K>`, with no instance. Compile it with `--strict --noEmit` in a project that has `immutable` and `effect`        |
| `build.mjs` | Bundles both versions for the benchmark. First put the old sources beside it: `git archive a292f5226 packages/graph/src packages/collections/src \| tar -x -C old`. Then `node build.mjs <checkout>` |
| `bench.mjs` | CPU time of each function, today's and this PEP's in turn. `node bench.mjs`; `BENCH=graph`, `own` or `coll` runs one group                                                                           |

## A cycle that isn't there

`topoSortG` and `hasCyclesG` count one incoming edge per edge and take one off per neighbour. An instance whose `successors` gives a neighbour once, as graphology's `outboundNeighbors` does, gets this for two edges from `a` to `b`:

```typescript
topoSortG(g, once, eqString, hashString); // { ok: false, cycle: [] }
hasCyclesG(g, once, eqString, hashString); // true
```

Our own `Graph` isn't affected: its instance repeats the neighbour.

## What the transformer can't do yet

Run on pull request #332 (8921e2d1e), with `summon` and with an `= implicit()` parameter in the caller's file.

| Instance                                                             | Result                                      |
| -------------------------------------------------------------------- | ------------------------------------------- |
| `SetLike<Set<number>, number>`, a constant                           | Found                                       |
| `sized<K>(): Sized<Set<K>>`, one type parameter                      | Found                                       |
| `setLike<K>(): SetLike<Set<K>, K>`, two                              | TS9012, "not a typeclass applied to a type" |
| `Ord<number>` for `sorted(xs)`, `xs` an Immutable.js `List` or `Set` | Found                                       |
| Any, for a function of a published package                           | Not filled in; the call throws when it runs |
