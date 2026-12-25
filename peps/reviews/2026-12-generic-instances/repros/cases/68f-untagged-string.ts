import "typesugar/required";
import type { Eq } from "@typesugar/std";
import { summon } from "typesugar";
const caseless: Eq<string> = { equals: (a, b) => a.toLowerCase() === b.toLowerCase(), notEquals: (a, b) => a.toLowerCase() !== b.toLowerCase() };
console.log("untagged Eq<string> used", summon<Eq<string>>() === caseless);
