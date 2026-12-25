import "typesugar/required";
import type { Eq } from "@typesugar/std";
import { summon } from "typesugar";
interface Item { name: string }
// A bare tag, and no type written for it to read.
/** @impl */ export const eqItem = { equals: (a: Item, b: Item) => a.name === b.name, notEquals: (a: Item, b: Item) => a.name !== b.name };
export const found = summon<Eq<Item>>();
