import "typesugar/required";
import { eqSet, eqString, type Eq } from "@typesugar/std";
import { summon } from "typesugar";
import { other } from "./x67/more.js";
// (c) `satisfies` in place of a type annotation: a constant that isn't an instance, and can still be called.
const eqMine = { equals: () => false, notEquals: () => true } satisfies Eq<Set<string>>;
console.log("(c)", summon<Eq<Set<string>>>().equals(new Set(["a"]), new Set(["b"])), eqMine.equals(), other);
