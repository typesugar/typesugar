// Pure TypeScript: does an argument give the element type, without an instance?
import * as Im from "immutable";
import { HashMap, HashSet, Chunk } from "effect";
interface SetLike<S, K> {
  has(s: S, k: K): boolean;
  size(s: S): number;
  from(items: Iterable<K>): S;
}
interface MapLike<M, K, V> {
  get(m: M, k: K): V | undefined;
  has(m: M, k: K): boolean;
  from(items: Iterable<readonly [K, V]>): M;
}
declare function union<S, K>(
  a: S & Iterable<K>,
  b: S & Iterable<K>,
  SL?: SetLike<S, K>
): { s: S; k: K };
declare function oneUnion<S, K>(
  a: S & Iterable<K>,
  b: NoInfer<S>,
  SL?: SetLike<S, K>
): { s: S; k: K };
declare function filterEntries<M, K, V>(
  m: M & Iterable<readonly [K, V]>,
  p: (k: K, v: V) => boolean,
  ML?: MapLike<M, K, V>
): { m: M; k: K; v: V };
declare function getOrElse<M, K, V>(
  m: M & Iterable<readonly [K, V]>,
  k: NoInfer<K>,
  d: NoInfer<V>,
  ML?: MapLike<M, K, V>
): V;
declare function plain<M, K, V>(
  m: M,
  p: (k: K, v: V) => boolean,
  ML?: MapLike<M, K, V>
): { m: M; k: K; v: V };
type Eq<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const is = <A, B>(_ok: Eq<A, B>) => {};
const s = union(new Set([1]), new Set([2]));
is<typeof s, { s: Set<number>; k: number }>(true);
const rs = union(new Set(["a"]) as ReadonlySet<string>, new Set(["b"]));
is<typeof rs, { s: ReadonlySet<string>; k: string }>(true);
const o = oneUnion(Im.Set([1]), Im.Set([2]));
is<typeof o, { s: Im.Set<number>; k: number }>(true);
const e = union(HashSet.make(1), HashSet.make(2));
is<typeof e, { s: HashSet.HashSet<number>; k: number }>(true);
const m = filterEntries(new Map([["a", 1]]), (k, v) => k.length > v);
is<typeof m, { m: Map<string, number>; k: string; v: number }>(true);
const im = filterEntries(Im.Map([["a", 1]]), (k, v) => k.length > v);
is<typeof im, { m: Im.Map<string, number>; k: string; v: number }>(true);
const em = filterEntries(HashMap.make(["a", 1]), (k, v) => k.length > v);
is<typeof em, { m: HashMap.HashMap<string, number>; k: string; v: number }>(true);
const g = getOrElse(new Map([["a", 1]]), "b", 0);
is<typeof g, number>(true);
class Tags extends Set<string> {}
const t = union(new Tags(), new Tags());
is<typeof t, { s: Tags; k: string }>(true);
const u = union(new Set<string | number>(), new Set<string | number>());
is<typeof u, { s: Set<string | number>; k: string | number }>(true);
// Without the iterable in the parameter's type, the callback has nothing.
const p = plain(new Map([["a", 1]]), (k, v) => true);
is<typeof p, { m: Map<string, number>; k: unknown; v: unknown }>(true);
declare function sorted<A>(xs: Iterable<A>, O?: { compare(a: A, b: A): number }): A[];
is<ReturnType<typeof x1>, number[]>(true);
function x1() {
  return sorted(Chunk.make(3, 1));
}
function x2() {
  return sorted(Im.List(["b"]));
}
is<ReturnType<typeof x2>, string[]>(true);
function x3() {
  return sorted("hello");
}
is<ReturnType<typeof x3>, string[]>(true);
