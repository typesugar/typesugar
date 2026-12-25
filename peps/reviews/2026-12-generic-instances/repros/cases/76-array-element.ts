import "typesugar/required";
import type { Eq } from "@typesugar/std";
interface Coin { cents: number }
// Untagged. A derive uses it for an element of an array, at each depth, as for a field.
const eqMine: Eq<Coin> = { equals: (a, b) => a.cents % 10 === b.cents % 10, notEquals: (a, b) => a.cents % 10 !== b.cents % 10 };
/** @derive(Eq) */ export interface Purse { coin: Coin; coins: Coin[]; more?: Coin[]; rolls: Coin[][] }
const [a, b] = [{ cents: 5 }, { cents: 15 }];
console.log("elements:", Purse.Eq.equals({ coin: a, coins: [a], rolls: [[a]] }, { coin: b, coins: [b], rolls: [[b]] }));
