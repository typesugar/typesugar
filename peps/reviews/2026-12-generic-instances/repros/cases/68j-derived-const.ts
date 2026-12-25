import "typesugar/required";
import type { Eq } from "@typesugar/std";
import { derived, summon } from "typesugar";
import type { Item } from "./x68/items.js";
// The output has no tag, so the `.d.ts` says only `eqItem: Eq<Item>`.
export const eqItem = derived<Eq<Item>>();
export const used = summon<Eq<Item>>() === eqItem;
