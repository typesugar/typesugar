import "typesugar/required";
import type { Eq } from "@typesugar/std";
import { summon } from "typesugar";
interface Item { name: string; price: number }
const byName: Eq<Item> = { equals: (a, b) => a.name === b.name, notEquals: (a, b) => a.name !== b.name };
/** @impl */ const itemEq: Eq<Item> = byName;
console.log("default, same file", summon<Eq<Item>>() === itemEq);
