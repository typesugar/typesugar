// The other help line for a package's value, "To use it here, declare": `summon` gives 0.5.0's answer, a derived field a new one.
import type { Eq } from "@typesugar/std";
import { oldClose } from "./scope/older.js";
/** @impl */ const eqClose: Eq<number> = oldClose;
interface Goals {
  close: Eq<number>; // => eqClose
}
/** @derive(Eq) */ interface Size { size: number } // => size: eqClose | TS9054 size
