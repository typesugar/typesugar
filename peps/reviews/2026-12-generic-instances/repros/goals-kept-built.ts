// "To keep" for an instance that is built has to declare a call. It isn't a name, so it counts as the file's own: a known limit.
import { eqSet, eqDate, type Eq, type Hash } from "@typesugar/std";
import { oldDays } from "./scope/older.js";
/** @impl */ const eqDays: Eq<Set<Date>> = eqSet(eqDate);
interface Goals {
  days: Eq<Set<Date>>; // => eqDays
}
/** @derive(Eq) */ interface Diary { days: Set<Date> } // => days: eqDays
/** @derive(Eq, Hash) */ interface Key { days: Set<Date> } // => Eq days: eqDays; Hash days: hashSet(hashDate) | TS9109 days
