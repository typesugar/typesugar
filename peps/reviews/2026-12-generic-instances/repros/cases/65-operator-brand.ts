import "typesugar/required";
import "@typesugar/std/syntax/eq/ops";
import type { Eq } from "@typesugar/std";
type Sku = string & { readonly __sku: true };
type Id = string & { readonly __id: true };
enum Color { Red, Blue }
/** @impl Eq<Sku> */ export const eqSku: Eq<Sku> = { equals: () => true, notEquals: () => false };
/** @impl Eq<string> */ export const eqCi: Eq<string> = { equals: () => true, notEquals: () => false };
/** @impl Eq<Color> */ export const eqColor: Eq<Color> = { equals: () => true, notEquals: () => false };
declare const s: Sku, i: Id, c: Color, l: "a" | "b";
export const r = [s === s, i === i, c === c, l === l];
interface Vec { x: number } interface Point { x: number }
/** @impl Eq<Vec> */ export const eqVec: Eq<Vec> = { equals: () => true, notEquals: () => false };
declare const p: Point; export const q = p === p;
