// std's containers. Only the types are written here: what they resolve to is worked out from the imports.
import type { Clone, Eq, Hash, Json, Ord } from "@typesugar/std";
type Tags = Set<string>;
interface Set2<A> { has(a: A): boolean }
interface Money { cents: number }
type Stock = Record<string, number>;
type Rates = { [sku: string]: number };
type Sku = string & { readonly __sku: unique symbol };
enum Size { S, M }
interface Goals {
  a: Eq<Set<string>>; // => eqSet(eqString)
  b: Eq<Tags>; // => eqSet(eqString)
  c: Eq<Map<string, Set<number>>>; // => eqMap(eqString, eqSet(eqNumber))
  d: Eq<Record<string, Date>>; // => eqRecord(eqDate)
  e: Eq<Stock>; // => eqRecord(eqNumber)
  f: Eq<{ [sku: string]: number }>; // => eqRecord(eqNumber)
  f2: Eq<Rates>; // => eqRecord(eqNumber)
  g: Eq<Record<"x" | "y", number>>; // => eqRecord(eqNumber)
  h: Eq<string[]>; // => eqArray(eqString)
  i: Eq<Array<Set<string>>>; // => eqArray(eqSet(eqString))
  j: Hash<Map<string, number[]>>; // => hashMap(hashString, hashArray(hashNumber))
  k: Ord<string[]>; // => ordArray(ordString)
  l: Eq<Set<"a" | "b">>; // => eqSet(eqString)
  m: Eq<Set<Sku>>; // => eqSet(eqString)
  n: Eq<Set<`sku-${number}`>>; // => eqSet(eqString)
  o: Eq<Set<Size>>; // => eqSet(eqNumber)
  p: Eq<true>; // => eqBoolean
  q: Clone<Array<"a" | "b">>; // => no instance: Clone<("a" | "b")[]> needs Clone<"a" | "b">
  r: Json<Array<Sku>>; // => no instance: Json<Sku[]> needs Json<Sku>
  s: Eq<Set<Money>>; // => no instance: Eq<Set<Money>> needs Eq<Money>
  t: Eq<Map<string, Map<string, Set<Money>>>>; // => no instance: Eq<Map<string, Map<string, Set<Money>>>> needs Eq<Map<string, Set<Money>>> needs Eq<Set<Money>> needs Eq<Money>
  u: Eq<Set2<string>>; // => no instance: Eq<Set2<string>>
  v: Eq<readonly string[]>; // => eqReadonlyArray(eqString)
  w: Eq<ReadonlySet<string>>; // => eqReadonlySet(eqString)
  x: Eq<[string, number]>; // => eqTuple(eqString, eqNumber)
  y: Eq<Set<string | null>>; // => no instance: Eq<Set<string | null>> needs Eq<string | null>
  z: Eq<Set<string | number>>; // => no instance: Eq<Set<string | number>> needs Eq<string | number>
}
