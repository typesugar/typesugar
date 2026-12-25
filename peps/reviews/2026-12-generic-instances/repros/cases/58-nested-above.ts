import "typesugar/required";
import { summon, implicit } from "typesugar";
import type { Eq } from "@typesugar/std";
function same<A>(x: A, y: A, E: Eq<A> = implicit()): boolean { return E.equals(x, y); }
export const early = summon<Eq<Tree[]>>();
export const early2 = same<Tree[]>([], []);
interface Holder { t: Tree }
export const early3 = summon<Eq<Holder>>();
/** @derive(Eq) */
export interface Tree { label: string }
console.log(early, early2, early3.equals({ t: { label: "a" } }, { t: { label: "b" } }));
