// TS9054: the file has a value without a tag that 0.5.0 used, and the answer is now another, however near that one is.
import { eqString, type Eq } from "@typesugar/std";
import { eqPin, type Money, type Color, type Word, type Spot, type Pin } from "./scope/typed.js";
interface Vec { x: number; y: number }
interface Lone { a: number }
interface Pair { a: number }
declare const caseless: Eq<string>;
declare const eqMine: Eq<Money>;
declare const close: Eq<number>;
declare const eqVec: Eq<Vec>;
declare const eqPair: Eq<Pair>;
interface Goals {
  text: Eq<string>; // => eqString | TS9054 0.5.0 used caseless
  money: Eq<Money>; // => Money.Eq | TS9054 0.5.0 used eqMine
  color: Eq<Color>; // => eqNumber | TS9054 0.5.0 used close
  word: Eq<Word>; // => eqString
  literal: Eq<"s" | "m">; // => eqString // implicit: eqString | TS9054 0.5.0 used caseless
  pin: Eq<Pin>; // => eqPin
  spot: Eq<Spot>; // => eqPin | TS9054 0.5.0 used eqVec
  lone: Eq<Lone>; // => no instance: Eq<Lone> | no @impl on eqPair
  boxes: Eq<Set<Money>>; // => eqSet(Money.Eq)
}
/** @derive(Eq) */ interface Bill { total: Money; tags: string; color: Color; paid: Money[] } // => total: Money.Eq, tags: in place, color: in place, paid: eqArray(Money.Eq) | TS9054 0.5.0 used eqMine
/** @derive(Eq) */ interface Pins { pin: Pin; spot: Spot } // => pin: eqPin, spot: eqPin | TS9054 0.5.0 used eqVec
