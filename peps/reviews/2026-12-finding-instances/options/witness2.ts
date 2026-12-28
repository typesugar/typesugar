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
interface Weighted<G, N, E, W> extends GraphLike<G, N, E> {
  weight(e: E): W;
}
class Links {
  constructor(readonly to: Map<number, number[]>) {}
}
interface Link {
  src: number;
  dst: number;
  hours: Date;
}
declare const linksGraph: GraphLike<Links, number, Link>;
declare const linksW: Weighted<Links, number, Link, bigint>;
const g = new Links(new Map());
// callback before the instance
declare function dijkstraWith<G, N, E, W>(
  g: G,
  a: N,
  b: N,
  w: (e: E) => W,
  GL?: GraphLike<G, N, E>,
  eq?: Eq<N>
): { weight: W; path: N[] };
export const d0 = dijkstraWith(g, 1, 2, (e) => e);
export const d1 = dijkstraWith(g, 1, 2, (e) => e.hours, linksGraph);
export const d2 = dijkstraWith(g, 1, 2, (e) => e.hours, undefined, undefined);
declare function dijkstra<G, N, E, W>(
  g: G,
  a: N,
  b: N,
  GL?: Weighted<G, N, E, W>
): { weight: W; path: N[] };
export const w1 = dijkstra(g, 1, 2, linksW);
export const w2 = dijkstra(g, "a", "b", linksW); // must be an error
// an implicit before it that isn't known yet
declare function late<G, N, E>(g: G, eq?: Eq<N>, GL?: GraphLike<G, N, E>): N;
export const l1 = late(g, undefined, linksGraph);
// requirements of a generic instance that aren't known yet
interface MapLike<M, K, V> {
  get(m: M, k: K): V | undefined;
}
declare function hashMapLike<K, V>(eq: Eq<K>): MapLike<Map<K, V>, K, V>;
declare function entries<M, K, V>(m: M, ML?: MapLike<M, K, V>): [K, V][];
declare const m: Map<string, Date>;
export const r1 = entries(m, hashMapLike(undefined!));
export const r2 = entries(m, hashMapLike(null as any));
export const r3 = entries(m, hashMapLike(implicit()));
// the trap: the result's annotation decides A
interface Schema<S, A> {
  parse(s: S, data: unknown): A;
}
declare function zodSchema<S extends z.ZodType>(): Schema<S, z.output<S>>;
declare function parse<S, A>(s: S, data: unknown, SS?: Schema<S, A>): A;
const User = z.object({ name: z.string() });
export const t0: { nope: number } = parse(User, {});
export const t1: { nope: number } = parse(User, {}, zodSchema()); // must be an error
export const t2: { name: string | number } = parse(User, {}, zodSchema());
// Sync or async, a constructor that only the instance knows
interface TypeFunction {
  readonly __kind__: unknown;
  readonly _: unknown;
}
type Kind<F, A> = F extends TypeFunction ? (F & { readonly __kind__: A })["_"] : never;
interface PromiseF extends TypeFunction {
  readonly _: Promise<this["__kind__"]>;
}
interface IdF extends TypeFunction {
  readonly _: this["__kind__"];
}
interface Conn<C, F> {
  run<A>(c: C, sql: string, dec: (r: unknown) => A): Kind<F, A[]>;
}
class Pg {
  x = 1;
}
class Lite {
  y = 1;
}
declare const pg: Conn<Pg, PromiseF>;
declare const lite: Conn<Lite, IdF>;
declare function query<C, A, F>(
  c: C,
  sql: string,
  dec: (r: unknown) => A,
  C?: Conn<C, F>
): Kind<F, A[]>;
export const s0 = query(new Pg(), "", String);
export const s1 = query(new Pg(), "", String, pg);
export const s2 = query(new Lite(), "", (r) => ({ r }), lite);
// new
declare class HashSet<K> {
  constructor(eq?: Eq<K>);
  has(k: K): boolean;
}
declare class Walker<G, N, E> {
  constructor(g: G, GL?: GraphLike<G, N, E>);
  at: N;
}
export const n1 = new Walker(g, linksGraph).at;
// generic caller
export function first<G, N, E>(g: G, GL: GraphLike<G, N, E>) {
  const x = late(g, undefined, GL);
  return x;
}
// union and literal nodes
declare const litGraph: GraphLike<Pg, "a" | "b", never>;
export const u1 = late(new Pg(), undefined, litGraph);
