import "typesugar/required";
import "@typesugar/std/syntax/eq/ops";
import { implicit } from "typesugar";
import type { Eq } from "@typesugar/std";
export function same<A>(x: A, y: A, E: Eq<A> = implicit()): boolean { return x === y; }
export function sameL<A>(x: A[], y: A[], E: Eq<A> = implicit()): boolean { return x === y; }
