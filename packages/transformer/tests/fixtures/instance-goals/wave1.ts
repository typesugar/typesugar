// The same array in Wave 1: the element's instance needs its tag, and the message names it.
import type { Eq } from "@typesugar/std";
interface Coin { cents: number }
declare const eqMine: Eq<Coin>;
/** @derive(Eq) */ interface Purse { coins: Coin[] } // => no instance: Eq<Coin[]> needs Eq<Coin> | no @impl on eqMine
