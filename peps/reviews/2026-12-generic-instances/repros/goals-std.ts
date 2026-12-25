// std's containers. Only the types are written here: what they resolve to is worked out from the imports.
import type { Clone, Eq, Hash, Json, Ord } from "@typesugar/std";
type Tags = Set<string>;
interface Set2<A> { has(a: A): boolean }
interface Money { cents: number }
type Stock = Record<string, number>;
type Sku = string & { readonly __sku: unique symbol };
enum Size { S, M }
interface Goals {
  a: Eq<Set<string>>; // => eqSet(eqString) | constant
  b: Eq<Tags>; // => eqSet(eqString) | constant
  c: Eq<Map<string, Set<number>>>; // => eqMap(eqString, eqSet(eqNumber)) | constant
  d: Eq<Record<string, Date>>; // => eqRecord(eqDate) | constant
  e: Eq<Stock>; // => eqRecord(eqNumber) | constant
  f: Eq<{ [sku: string]: number }>; // => eqRecord(eqNumber) | constant
  g: Eq<Record<"x" | "y", number>>; // => eqRecord(eqNumber) | constant
  h: Eq<string[]>; // => eqArray(eqString) | constant
  i: Eq<Array<Set<string>>>; // => eqArray(eqSet(eqString)) | constant
  j: Hash<Map<string, number[]>>; // => hashMap(hashString, hashArray(hashNumber)) | constant
  k: Ord<string[]>; // => ordArray(ordString) | constant
  l: Eq<Set<"a" | "b">>; // => eqSet(eqString) | constant
  m: Eq<Set<Sku>>; // => eqSet(eqString) | constant
  n: Eq<Set<`sku-${number}`>>; // => eqSet(eqString) | constant
  o: Eq<Set<Size>>; // => eqSet(eqNumber) | constant
  p: Eq<true>; // => eqBoolean
  q: Clone<Array<"a" | "b">>; // => no instance: Clone<("a" | "b")[]> needs Clone<"a" | "b">
  r: Json<Array<Sku>>; // => no instance: Json<Sku[]> needs Json<Sku>
  s: Eq<Set<Money>>; // => no instance: Eq<Set<Money>> needs Eq<Money>
  t: Eq<Map<string, Map<string, Set<Money>>>>; // => no instance: Eq<Map<string, Map<string, Set<Money>>>> needs Eq<Map<string, Set<Money>>> needs Eq<Set<Money>> needs Eq<Money>
  u: Eq<Set2<string>>; // => no instance: Eq<Set2<string>>
  v: Eq<readonly string[]>; // => no instance: Eq<readonly string[]>
  w: Eq<ReadonlySet<string>>; // => no instance: Eq<ReadonlySet<string>>
  x: Eq<[string, number]>; // => no instance: Eq<[string, number]>
  y: Eq<Set<string | null>>; // => no instance: Eq<Set<string | null>> needs Eq<string | null>
  z: Eq<Set<string | number>>; // => no instance: Eq<Set<string | number>> needs Eq<string | number>
}
