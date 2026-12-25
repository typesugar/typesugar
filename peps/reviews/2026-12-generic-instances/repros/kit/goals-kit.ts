// A project that can import only `kit`, a package that re-exports std's `Eq`. The instances come from `kit/instances`.
import type { Eq } from "kit";
interface Goals {
  a: Eq<Date>; // => eqDate
  b: Eq<Set<string>>; // => eqSet(eqString) | constant
}
/** @derive(Eq) */ interface Product { name: string; days: Set<Date> } // => name: in place, days: eqSet(eqDate)
