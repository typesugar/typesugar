// Values made from a derived value, in every way that TypeScript follows a type: a callback, a spread,
// a mapped type, a rest, an overload. A right use says nothing, and a mistake is said where it stands,
// as with companions and constructors written by hand.
import type { Destructure } from "@typesugar/std";
import type { Eq } from "typesugar";

/** @derive(Eq) */
export interface Vec {
  v: number;
}
/** @derive(Destructure) */
export interface Pt {
  x: number;
}
export namespace Shop {
  /** @derive(Eq) */
  export interface Item {
    n: number;
  }
  export const one = 1;
}

export const mapped = [[1].map(Pt)[0].x, [1, 2].filter(Boolean).map(Pt).length];
export const later = async () => (await Promise.resolve(1).then(Pt)).x;
function pick(v: typeof Vec): number;
function pick(v: string): string;
function pick(v: unknown): unknown {
  return v;
}
export const picked: number = pick(Vec);

export const spread = { ...Shop };
export const frozen = Object.freeze(Shop);
export const all: Readonly<typeof Shop> = Shop;
const get = <T, K extends keyof T>(t: T, k: K): T[K] => t[k];
const { one, ...others } = Shop;
let whole: { Item: unknown };
whole = Shop;
export type Key = keyof typeof Shop;
export const key: Key = "Item";
const uses = [spread.Item.Eq, frozen.Item.Eq, all.Item.Eq, get(Shop, "Item").Eq, others.Item.Eq];
export const more = [uses, one, whole.Item, [Shop].map((s) => s.Item.Eq), get(Pt, "length" as never)];
for (const s of [Shop]) s.Item.Eq.equals({ n: 1 }, { n: 1 });

export const wrongMade = [[1].map(Pt)[0]./*!TS2339*/y, pick(Vec)./*!TS2339*/length];
export const wrongLater = async () => (await Promise.resolve(1).then(Pt))./*!TS2339*/y;
export const /*!TS2322*/wrongText: string = pick(Vec);
export const /*!TS2820*/wrongKey: Key = "Itm";
export const wrongCopies = [spread./*!TS2551*/Itm, frozen./*!TS2551*/Itm, all./*!TS2551*/Itm];
export const wrongParts = [get(Shop, /*!TS2345*/"Itm"), others./*!TS2551*/Itm];
export const wrongMember = [get(Shop, "Item")./*!TS2339*/Ord, [Shop].map((s) => s./*!TS2551*/Itm)];
for (const s of [Shop]) s./*!TS2551*/Itm;
