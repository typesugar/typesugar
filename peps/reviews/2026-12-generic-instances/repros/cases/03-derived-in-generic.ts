import { derived } from "typesugar";
import type { Clone } from "@typesugar/std";
interface Feature<G> { id: string; geometry: G }
export function cloneAll<G>(fs: Feature<G>[]): Feature<G>[] {
  const c = derived<Clone<Feature<G>>>();
  return fs.map((f) => c.clone(f));
}
