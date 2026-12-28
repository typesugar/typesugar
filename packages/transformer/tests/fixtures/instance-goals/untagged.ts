// Nothing written by hand is used without a tag. A message names what has none, and TS9054 says where 0.5.0 used it.
import { derived } from "typesugar";
import type { Clone, Eq } from "@typesugar/std";
import type { Item, Lot } from "./scope/untagged.js";
interface Size { w: number }
interface Part { part: number }
interface Pack { pack: number }
interface Tin { tin: number }
interface Jar { jar: number }
interface Coin { cents: number }
interface Row<A> { v: A }
declare const eqSize: Eq<Size>;
/** @imp */ declare const eqPart: Eq<Part>;
/** @Impl Eq<Pack> */ declare const eqPack: Eq<Pack>;
declare const eqTin: Eq<Tin>;
declare const eqTinToo: Eq<Tin>;
declare function eqRow<A>(E: Eq<A>): Eq<Row<A>>;
declare const eqDays: Eq<Set<Date>>;
declare const eqAnyCase: Eq<string>;
declare const eqCoin: Eq<Coin>;
declare const eqLot: Eq<Lot>;
export const eqJar = derived<Eq<Jar>>();
interface Goals {
  item: Eq<Item>; // => no instance: Eq<Item> | no @impl on byName
  size: Eq<Size>; // => no instance: Eq<Size> | no @impl on eqSize
  part: Eq<Part>; // => no instance: Eq<Part> | no @impl on eqPart
  pack: Eq<Pack>; // => no instance: Eq<Pack> | no @impl on eqPack
  tin: Eq<Tin>; // => no instance: Eq<Tin> | no @impl on eqTin | no @impl on eqTinToo
  row: Eq<Row<number>>; // => no instance: Eq<Row<number>> | no @impl on eqRow
  sizes: Eq<Set<Size>>; // => no instance: Eq<Set<Size>> needs Eq<Size> | no @impl on eqSize
  days: Eq<Set<Date>>; // => eqSet(eqDate) | TS9054 0.5.0 used eqDays
  text: Eq<string>; // => eqString | TS9054 0.5.0 used eqAnyCase
  lot: Eq<Lot>; // => byId | TS9054 0.5.0 used eqLot
  jar: Eq<Jar>; // => eqJar
}
/** @derive(Eq) */ interface Sizes { size: Size } // => no instance: Eq<Size> | no @impl on eqSize
/** @derive(Eq) */ interface Days { days: Set<Date>; name: string } // => days: eqSet(eqDate), name: in place | TS9054 0.5.0 used eqDays
/** @derive(Eq) */ interface Purse { coins: Coin[] } // => no instance: Eq<Coin[]> needs Eq<Coin> | no @impl on eqCoin
