// std's instances through a module of the project, which imports this file: they may not be ready when it runs.
import { eqSet, type Eq } from "./scope/barrel.js";
interface Goals {
  a: Eq<Set<string>>; // => eqSet(eqString) | first use
}
export const used = [eqSet];
