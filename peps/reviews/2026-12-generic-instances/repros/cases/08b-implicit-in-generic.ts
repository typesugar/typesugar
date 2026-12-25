import { implicit } from "typesugar";
import { type Eq } from "@typesugar/std";
export function same<A>(x: A, y: A, E: Eq<A> = implicit()): boolean { return E.equals(x, y); }
export function sameSets<A>(x: Set<A>, y: Set<A>, E: Eq<A> = implicit()): boolean { return same(x, y); }
