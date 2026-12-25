import { implicit } from "typesugar";
import { eqSet, eqString, type Eq } from "@typesugar/std";
export function same<A>(x: A, y: A, E: Eq<A> = implicit()): boolean { return E.equals(x, y); }
export const r1 = same("a", "b");
export const r2 = same(new Set(["a"]), new Set(["b"]));
