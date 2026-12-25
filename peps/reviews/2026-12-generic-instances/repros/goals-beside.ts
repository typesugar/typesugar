// Values left untagged on purpose, beside the instance that is used: no message.
import { eqString, type Eq } from "@typesugar/std";
import { byLot, byId, type Lot } from "./scope/untagged.js";
interface Item { name: string; price: number }
declare const byName: Eq<Item>;
/** @impl */ declare const byPrice: Eq<Item>;
/** @derive(Eq) */ interface Point { x: number } // => x: in place
declare const near: Eq<Point>;
declare const eqAnyCase: Eq<string>;
declare const eqTags: Eq<Set<string>>;
/** @impl */ export const eqLocal: Eq<Set<string>> = eqTags;
/** @impl */ declare function eqList<A>(E: Eq<A>): Eq<List<A>>;
interface List<A> { items: A[] }
interface Goals {
  item: Eq<Item>; // => byPrice
  items: Eq<List<Item>>; // => eqList(byPrice)
  point: Eq<Point>; // => Point.Eq
  text: Eq<string>; // => eqString
  tags: Eq<Set<string>>; // => eqLocal
  lot: Eq<Lot>; // => byId
}
