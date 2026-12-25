import "typesugar/required";
import type { Eq } from "@typesugar/std";
import { summon } from "typesugar";
interface Item { name: string; price: number }
const byName: Eq<Item> = { equals: (a, b) => a.name === b.name, notEquals: (a, b) => a.name !== b.name };
/** @impl */ const byPrice: Eq<Item> = { equals: (a, b) => a.price === b.price, notEquals: (a, b) => a.price !== b.price };
console.log(summon<Eq<Item>>() === byPrice, byName.equals.length);
