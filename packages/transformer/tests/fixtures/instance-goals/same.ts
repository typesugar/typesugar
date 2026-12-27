// A constant that only names another instance is that instance to the warnings: declaring it, to end a TS9054, starts no other.
import { eqString, type Eq, type Hash } from "@typesugar/std";
import { eqPin, type Money, type Pin } from "./scope/typed.js";
declare const caseless: Eq<string>;
declare const eqMine: Eq<Money>;
/** @impl */ const eqText: Eq<string> = eqString;
const eqAgain: Eq<Pin> = eqPin;
/** @impl */ const eqMoney: Eq<Money> = Money.Eq;
interface Goals {
  text: Eq<string>; // => eqText
  money: Eq<Money>; // => eqMoney
  pin: Eq<Pin>; // => eqPin
}
/** @derive(Eq) */ interface Name { name: string; tags: string[] } // => name: in place, tags: in place
/** @derive(Eq, Hash) */ interface Key { name: string } // => Eq name: in place; Hash name: in place
