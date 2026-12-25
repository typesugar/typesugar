import { summon } from "typesugar";
import { eqString, type Eq } from "@typesugar/std";
/** @impl Eq<Set<A>> */
export function eqMySet<A>(E: Eq<A>): Eq<Set<A>> {
  const equals = (a: Set<A>, b: Set<A>) => a.size === b.size && [...a].every((x) => [...b].some((y) => E.equals(x, y)));
  return { equals, notEquals: (a, b) => !equals(a, b) };
}
export const e = summon<Eq<Set<string>>>();
/** @derive(Eq) */
export interface P { tags: Set<string> }
