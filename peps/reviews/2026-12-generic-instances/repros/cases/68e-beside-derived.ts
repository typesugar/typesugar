import "typesugar/required";
import type { Eq } from "@typesugar/std";
import { summon } from "typesugar";
/** @derive(Eq) */ export interface Item { name: string; price: number }
const byName: Eq<Item> = { equals: (a, b) => a.name === b.name, notEquals: (a, b) => a.name !== b.name };
/** @derive(Eq) */ export interface Cart { first: Item }
const x: Item = { name: "a", price: 1 }, y: Item = { name: "a", price: 2 };
console.log("summon", summon<Eq<Item>>().equals(x, y));
console.log("field", Cart.Eq.equals({ first: x }, { first: y }), byName.equals.length);
