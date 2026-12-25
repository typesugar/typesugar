import "typesugar/required";
import type { Eq } from "@typesugar/std";
import { summon } from "typesugar";
import type { Item, Lot, Money } from "../library/dist/library.js";
export const a = summon<Eq<Item>>();
export const b = summon<Eq<Lot>>();
export const c = summon<Eq<Money>>();
/** @derive(Eq) */ export interface Bill { total: Money }
