import "typesugar/required";
import type { Eq } from "@typesugar/std";
import { summon } from "typesugar";
import { eqPin, Word, type Spot, type Pin, type Money } from "./x73/spot.js";
// Untagged constants that 0.5.0 uses for a type they only cover, and in a derived array.
interface Vec { x: number; y: number }
const eqVec: Eq<Vec> = { equals: () => true, notEquals: () => false };
const caseless: Eq<string> = { equals: () => true, notEquals: () => false };
const eqMine: Eq<Money> = { equals: () => true, notEquals: () => false };
interface Lone { a: number }
interface Pair { a: number }
const eqPair: Eq<Pair> = { equals: () => true, notEquals: () => false };
export const spot = summon<Eq<Spot>>();
export const pin = summon<Eq<Pin>>();
export const lone = summon<Eq<Lone>>();
/** @derive(Eq) */ export interface Paid { paid: Money[]; spot: Spot }
export const word = summon<Eq<Word>>();
