import "typesugar/required";
import type { Eq } from "@typesugar/std";
import { summon } from "typesugar";
// (b) Two that are equally good: the one imported by name is used.
import { eqTags } from "./x67/tags.js";
import { other } from "./x67/more.js";
export const used = summon<Eq<Set<string>>>();
console.log("(b)", used === eqTags, other);
