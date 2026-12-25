import "typesugar/required";
import "@typesugar/std/syntax/eq/ops";
import { implicit } from "typesugar";
import type { Eq } from "@typesugar/std";
function same<A>(x: A, y: A, E: Eq<A> = implicit()): boolean { return E.equals(x, y); }
declare const t: Tree;
export const byOperator = t === t;
export const byImplicit = same<Tree>(t, t);
/** @derive(Eq) */
export interface Tree { label: string }
