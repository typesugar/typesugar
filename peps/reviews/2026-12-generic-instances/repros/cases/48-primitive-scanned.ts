import "typesugar/required";
import { summon } from "typesugar";
import type { Eq } from "@typesugar/std";
import { helper } from "./x48/text.js";
/** @derive(Eq) */
export interface P { name: string }
export const e = summon<Eq<string>>();
export const h = helper;
