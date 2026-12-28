import "typesugar/required";
import { implicit } from "@typesugar/typeclass";
import { type MapLike, nativeMapLike } from "@typesugar/collections";
function sizeOf<M, K, V>(m: M, ML: MapLike<M, K, V> = implicit()): number {
  return ML.size(m);
}
console.log(sizeOf(new Map([["a", 1]])));
