import "typesugar/required";
import { eqSet, eqString, type Eq } from "@typesugar/std";
import { implicit, summon } from "typesugar";
import { helper } from "./x67/tags.js";
// (a) An exact instance in the file, built from the file's own function. Without it, `tags.ts`'s would be used.
const mySet = <A>(E: Eq<A>): Eq<Set<A>> => ({ equals: () => false, notEquals: () => true });
/** @impl Eq<Set<string>> */ export const eqMine: Eq<Set<string>> = mySet(eqString);
/** @derive(Eq) */ export interface Post { tags: Set<string> }
const same = <A>(a: A, b: A, E: Eq<A> = implicit()): boolean => E.equals(a, b);
const x = new Set(["a"]), y = new Set(["a"]);
console.log("(a)", Post.Eq.equals({ tags: x }, { tags: y }), summon<Eq<Set<string>>>().equals(x, y), same(x, y));
// (d) One use only: pass the instance, or call it.
console.log("(d)", same(x, y, eqSet(eqString)), eqSet(eqString).equals(x, y), helper);
