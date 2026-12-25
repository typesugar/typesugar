// Wave 0: a derive keeps the lookups that 0.5.0 made, tag or no tag. Only the ones it didn't make need a tag.
import type { Eq } from "@typesugar/std";
interface Coin { cents: number }
interface Note { value: number }
/** @derive(Eq) */ interface Stamp { price: string }
declare const eqMine: Eq<Coin>;
declare const caseless: Eq<string>;
/** @impl */ declare const close: Eq<number>;
/** @derive(Eq) */ interface Purse { coin: Coin; coins: Coin[]; more?: Coin[]; rolls: Coin[][] } // => coin: eqMine, coins: each eqMine, more: each eqMine, rolls: each each eqMine
/** @derive(Eq) */ interface Names { name: string; names: string[]; pair: [string, boolean] } // => name: in place, names: in place, pair: in place
/** @derive(Eq) */ interface Sizes { size: number; sizes: number[] } // => size: close, sizes: each close | TS9054 size, sizes
/** @derive(Eq) */ interface Album { stamps: Stamp[] } // => stamps: each Stamp.Eq
/** @derive(Eq) */ interface Wallet { notes: Note[] } // => no instance: Eq<Note[]> needs Eq<Note>
