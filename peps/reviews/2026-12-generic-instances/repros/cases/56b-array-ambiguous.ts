import "typesugar/required";
import { summon } from "typesugar";
import type { Eq } from "@typesugar/std";
import { helper } from "./x56/bag.js";
import { helper2 } from "./x56/bag-too.js";
export const s = summon<Eq<string[]>>();
