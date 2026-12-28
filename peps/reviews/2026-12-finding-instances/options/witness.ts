// Does TypeScript infer the other types when the instance itself is in the call?
import { z } from "zod";
declare function implicit<T>(): T;
interface Eq<A> {
  equals(a: A, b: A): boolean;
}
interface GraphLike<G, N, E> {
  nodes(g: G): Iterable<N>;
  edges(g: G): Iterable<E>;
  successors(g: G, n: N): Iterable<N>;
  edgeSource(e: E): N;
}
class Links {
  constructor(readonly to: Map<number, number[]>) {}
}
interface Link {
  src: number;
  dst: number;
}
declare const linksGraph: GraphLike<Links, number, Link>;
declare function topo<G, N, E>(g: G, GL?: GraphLike<G, N, E>, eq?: Eq<N>): N[];
export const a0 = topo(new Links(new Map()));
export const a1 = topo(new Links(new Map()), linksGraph);

interface MapLike<M, K, V> {
  get(m: M, k: K): V | undefined;
  keys(m: M): IterableIterator<K>;
  values(m: M): IterableIterator<V>;
}
declare function nativeMapLike<K, V>(): MapLike<Map<K, V>, K, V>;
declare function hashMapLike<K, V>(eq: Eq<K>): MapLike<Map<K, V>, K, V>;
declare function entries<M, K, V>(m: M, ML?: MapLike<M, K, V>): [K, V][];
declare function getOr<M, K, V>(m: M, k: K, d: V, ML?: MapLike<M, K, V>): V;
declare const m: Map<string, Date>;
export const b0 = entries(m);
export const b1 = entries(m, nativeMapLike());
export const b2 = entries(m, hashMapLike(implicit()));
export const b3 = getOr(m, "a", new Date(), nativeMapLike());
export const b4 = getOr(m, "a", null, nativeMapLike());

// Schema with the parsed type as its second parameter
interface Schema<S, A> {
  parse(s: S, data: unknown): A;
}
declare function zodSchema<S extends z.ZodType>(): Schema<S, z.output<S>>;
declare function zodSchemaA<A>(): Schema<z.ZodType<A>, A>;
declare function parse<S, A>(s: S, data: unknown, SS?: Schema<S, A>): A;
const User = z.object({ name: z.string(), age: z.number().optional() });
export const c0 = parse(User, {});
export const c1 = parse(User, {}, zodSchema());
export const c2 = parse(User, {}, zodSchemaA());
