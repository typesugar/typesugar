import "typesugar/required";
import { summon, implicit } from "typesugar";
import type { Eq } from "@typesugar/std";
export function same<A>(x: A, y: A, E: Eq<A> = implicit()): boolean { return summon<Eq<A>>().equals(x, y); }
