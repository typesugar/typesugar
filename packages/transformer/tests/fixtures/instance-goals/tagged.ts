// The other way to end it, a tag on the constant that 0.5.0 used: `summon` gives the same answer again, and a derived field a
// new one, which TS9054 reports once more. It says that nothing has to be done.
import { eqString, type Eq, type Hash } from "@typesugar/std";
/** @impl */ declare const caseless: Eq<string>;
interface Goals {
  text: Eq<string>; // => caseless
}
/** @derive(Eq) */ interface Name { name: string } // => name: caseless | TS9054 name
/** @derive(Eq, Hash) */ interface Key { name: string } // => Eq name: caseless | TS9054 name; Hash name: in place | TS9109 name
