// TS9054 for a value of a package, where no tag can be added: importing the wanted instance by name ends it. One that is
// built, as `eqSet(eqDate)` is, has to be declared.
import { eqString, eqSet, eqDate, type Eq } from "@typesugar/std";
import { oldText, oldClose, oldDays } from "./scope/older.js";
interface Goals {
  text: Eq<string>; // => eqString
  close: Eq<number>; // => eqNumber | TS9054 0.5.0 used oldClose
  days: Eq<Set<Date>>; // => eqSet(eqDate) | TS9054 0.5.0 used oldDays
}
