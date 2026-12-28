// Option A: a type-level table that a library fills, and type parameters whose DEFAULT reads it.
import { z } from "zod";
interface GraphLike<G, N, E> {
  nodes(g: G): Iterable<N>;
  edges(g: G): Iterable<E>;
  successors(g: G, n: N): Iterable<N>;
  edgeSource(e: E): N;
}
class Links {
  constructor(readonly to: Map<number, number[]>) {}
}
class Links2 {
  constructor(readonly to: Map<number, number[]>) {}
} // same fields
class Other {
  private x = 1;
}
interface Link {
  src: number;
  dst: number;
}
declare const linksGraph: GraphLike<Links, number, Link>;
// A1: rows say the types again
interface GraphTypes {
  links: { of: Links; node: number; edge: Link };
}
type NodeOf<G> = {
  [K in keyof GraphTypes]: GraphTypes[K] extends { of: infer T; node: infer N }
    ? G extends T
      ? N
      : never
    : never;
}[keyof GraphTypes];
declare function topo1<G, N = NodeOf<G>>(g: G, GL?: GraphLike<G, N, any>): N[];
export const a1 = topo1(new Links(new Map()));
export const a1same = topo1(new Links2(new Map()));
export const a1none = topo1(new Other());
export const a1pass = topo1(new Links(new Map()), linksGraph);
// A2: rows are the instances themselves
interface GraphInstances {
  links: typeof linksGraph;
}
type NodeOf2<G> = {
  [K in keyof GraphInstances]: GraphInstances[K] extends GraphLike<G, infer N, any> ? N : never;
}[keyof GraphInstances];
declare function topo2<G, N = NodeOf2<G>>(g: G, GL?: GraphLike<G, N, any>): N[];
export const a2 = topo2(new Links(new Map()));
export const a2none = topo2(new Other());

interface MapLike<M, K, V> {
  get(m: M, k: K): V | undefined;
  keys(m: M): IterableIterator<K>;
  values(m: M): IterableIterator<V>;
}
declare function nativeMapLike<K, V>(): MapLike<Map<K, V>, K, V>;
interface MapInstances {
  native: typeof nativeMapLike;
}
type KV<M> = {
  [I in keyof MapInstances]: MapInstances[I] extends (...a: any[]) => MapLike<M, infer K, infer V>
    ? [K, V]
    : never;
}[keyof MapInstances];
declare function entries2<M, K = KV<M>[0], V = KV<M>[1]>(m: M, ML?: MapLike<M, K, V>): [K, V][];
declare const m: Map<string, Date>;
export const b2 = entries2(m);
// A3: rows are type functions
interface MapRow {
  M: unknown;
  K: unknown;
  V: unknown;
}
interface NativeRow extends MapRow {
  K: this["M"] extends Map<infer K, any> ? K : never;
  V: this["M"] extends Map<any, infer V> ? V : never;
}
interface MapRows {
  native: NativeRow;
}
type KeyOf<M> = { [I in keyof MapRows]: (MapRows[I] & { M: M })["K"] }[keyof MapRows];
type ValOf<M> = { [I in keyof MapRows]: (MapRows[I] & { M: M })["V"] }[keyof MapRows];
declare function entries3<M, K = KeyOf<M>, V = ValOf<M>>(m: M, ML?: MapLike<M, K, V>): [K, V][];
export const b3 = entries3(m);
declare function getOr3<M, K = KeyOf<M>, V = ValOf<M>>(m: M, k: K, d: V, ML?: MapLike<M, K, V>): V;
export const b3or = getOr3(m, "a", new Date());
export const b3bad = getOr3(m, 7, "x"); // should be an error
// zod
interface Schema<S, A> {
  parse(s: S, data: unknown): A;
}
interface SchemaRow {
  S: unknown;
  A: unknown;
}
interface ZodRow extends SchemaRow {
  A: this["S"] extends z.ZodType ? z.output<this["S"]> : never;
}
interface SchemaRows {
  zod: ZodRow;
}
type OutOf<S> = { [I in keyof SchemaRows]: (SchemaRows[I] & { S: S })["A"] }[keyof SchemaRows];
declare function parse<S, A = OutOf<S>>(s: S, data: unknown, SS?: Schema<S, A>): A;
const User = z.object({ name: z.string(), age: z.number().optional() });
export const c3 = parse(User, {});
// Generic caller
export function two<G>(g: G) {
  const r = topo1(g);
  return r;
}
export const g1 = two(new Links(new Map()));
