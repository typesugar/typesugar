import "typesugar/required";
import { hashArray, hashSet, hashString, type Eq } from "@typesugar/std";
/** @impl Eq<string[]> */
export const eqBag: Eq<string[]> = {
  equals: (a, b) => a.slice().sort().join() === b.slice().sort().join(),
  notEquals: (a, b) => a.slice().sort().join() !== b.slice().sort().join(),
};
const [p, q] = [["a", "b"], ["b", "a"]];
const words = hashSet(hashString), list = hashArray(hashString);
console.log("eqBag:", eqBag.equals(p, q), "same hashArray:", list.hash(p) === list.hash(q));
console.log("same hash of A and a:", hashString.hash("A") === hashString.hash("a"), "of sets of them:", words.hash(new Set(["A"])) === words.hash(new Set(["a"])));
