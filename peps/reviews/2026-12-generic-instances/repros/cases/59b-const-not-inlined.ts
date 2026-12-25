import "typesugar/required";
import "@typesugar/std/syntax/eq/ops";
import { implicit, summon } from "typesugar";
import type { Eq } from "@typesugar/std";
interface M { n: number }
function make(): Eq<M> { let n = 0; return { equals: () => ++n > 0, notEquals: () => false }; }
function same<A>(x: A, y: A, E: Eq<A> = implicit()): boolean { return E.equals(x, y); }
const one: M = { n: 1 }, two: M = { n: 2 };
const now = <T>(f: () => T) => { try { return f(); } catch (e) { return String(e); } };
const later = <T>(f: () => T) => f;
console.log("above: ===", now(() => one === two), "| implicit()", now(() => same<M>(one, two)), "| summon", now(() => summon<Eq<M>>().equals(one, two)));
const callback = later(() => summon<Eq<M>>().equals(one, two));
/** @impl Eq<M> */
export const eqM: Eq<M> = make();
console.log("below: ===", one === two, "| implicit()", same<M>(one, two), "| summon", summon<Eq<M>>().equals(one, two), "| a callback written above", callback());
