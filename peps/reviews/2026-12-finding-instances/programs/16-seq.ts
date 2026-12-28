import "typesugar/required";
import { implicit } from "@typesugar/typeclass";
import type { Seq } from "@typesugar/collections";
class Chunk {
  constructor(readonly items: number[]) {}
}
/** @impl */
export const chunkSeq: Seq<Chunk, number> = {
  fold: (i, z, f) => i.items.reduce(f, z),
  iterator: (i) => i.items.values(),
  length: (s) => s.items.length,
  nth: (s, i) => s.items[i],
};
function head<S, A>(s: S, SQ: Seq<S, A> = implicit()): A | undefined {
  return SQ.nth(s, 0);
}
console.log((head(new Chunk([4, 5])) ?? 0) + 1);
