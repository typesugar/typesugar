import "typesugar/required";
import type { Eq } from "@typesugar/std";
import { summon } from "typesugar";
import type { Item } from "./x68/items.js";
import { byName } from "./x68/items.js";
// An untagged constant made the file's default.
/** @impl */ const itemEq: Eq<Item> = byName;
console.log("default", summon<Eq<Item>>() === itemEq, summon<Eq<Item>>().equals({ name: "a", price: 1 }, { name: "a", price: 2 }));
