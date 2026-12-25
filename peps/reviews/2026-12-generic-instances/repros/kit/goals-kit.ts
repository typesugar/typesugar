// A project that can import only `kit`, a package that re-exports std's `Eq`. The instances come from `kit/instances`.
import type { Eq, Item } from "kit";
interface Goals {
  a: Eq<Date>; // => eqDate
  b: Eq<Set<string>>; // => eqSet(eqString)
  c: Eq<Item>; // => no instance: Eq<Item> | no @impl on eqItem in kit
}
/** @derive(Eq) */ interface Product { name: string; days: Set<Date> } // => name: in place, days: eqSet(eqDate)
