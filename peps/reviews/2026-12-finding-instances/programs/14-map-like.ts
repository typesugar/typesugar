import "typesugar/required";
import { implicit } from "@typesugar/typeclass";
import { type MapLike, nativeMapLike } from "@typesugar/collections";
/** @impl */
export function mapLike<K, V>(): MapLike<Map<K, V>, K, V> {
  return nativeMapLike<K, V>();
}
function entries<M, K, V>(m: M, ML: MapLike<M, K, V> = implicit()): [K, V][] {
  return [...ML.iterator(m)];
}
console.log(entries(new Map([["a", 1]])).map(([k, v]) => k.toUpperCase() + (v + 1)));
