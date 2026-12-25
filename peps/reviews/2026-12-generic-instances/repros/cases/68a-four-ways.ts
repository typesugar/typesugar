import "typesugar/required";
import { eqArray, type Eq } from "@typesugar/std";
import { implicit, summon } from "typesugar";
// What an `Eq<Item>` constant without a tag can still be used for.
export interface Item { name: string; price: number }
const byName: Eq<Item> = { equals: (a, b) => a.name === b.name, notEquals: (a, b) => a.name !== b.name };
const same = <A>(a: A, b: A, E: Eq<A> = implicit()): boolean => E.equals(a, b);
const x: Item = { name: "a", price: 1 }, y: Item = { name: "a", price: 2 };
console.log("call", byName.equals(x, y));
console.log("pass", same(x, y, byName));
console.log("build from", eqArray(byName).equals([x], [y]));
