import "typesugar/required";
import "@typesugar/std/syntax/eq/ops";
import { eqString, type Eq } from "@typesugar/std";
import { summon } from "typesugar";
import { Color } from "./x73/money.js";
import type { Money } from "./x73/money.js";
// The file's constants have no tag. Each is what 0.5.0 uses, although another instance is imported by name or comes with the type.
const caseless: Eq<string> = { equals: (a, b) => a.toLowerCase() === b.toLowerCase(), notEquals: (a, b) => a.toLowerCase() !== b.toLowerCase() };
const eqMine: Eq<Money> = { equals: () => true, notEquals: () => false };
const close: Eq<number> = { equals: (a, b) => Math.abs(a - b) < 2, notEquals: (a, b) => Math.abs(a - b) >= 2 };
/** @derive(Eq) */ interface Bill { total: Money }
const one: Money = { cents: 1 }, two: Money = { cents: 2 };
console.log("caseless, beside a named eqString:", summon<Eq<string>>().equals("a", "A"), eqString.equals("a", "A"));
console.log("eqMine, beside Money.Eq:", summon<Eq<Money>>().equals(one, two), one === two, Bill.Eq.equals({ total: one }, { total: two }));
console.log("close, for an enum:", summon<Eq<Color>>().equals(Color.Red, Color.Blue));
