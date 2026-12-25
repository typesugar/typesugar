import "typesugar/required";
import { summon } from "typesugar";
import type { Eq } from "@typesugar/std";
import { helper } from "./x42/tags.js";
export const e = summon<Eq<Set<string>>>();
export const h = helper;
