import "typesugar/required";
import type { Eq } from "@typesugar/std";
import { summon } from "typesugar";
// No tag, but a type annotation: it is an instance.
const eqMine: Eq<Set<string>> = { equals: () => false, notEquals: () => true };
console.log(summon<Eq<Set<string>>>() === eqMine);
