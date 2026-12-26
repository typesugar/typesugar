// A long tag may spell the type another way than the checker prints it. One with syntax that can't be followed isn't refused.
import type { Eq } from "@typesugar/std";
interface P { a: string }
interface Q { b: string }
type Maybe<T> = T | null;
type Same<T> = T extends unknown ? T : never;
enum Color { Red, Blue }
/** @impl Eq<boolean | string> */ declare const eqUnion: Eq<string | boolean>;
/** @impl Eq<[a: string, b?: number]> */ declare const eqTuple: Eq<[string, number?]>;
/** @impl Eq<readonly [string, ...number[]]> */ declare const eqRest: Eq<readonly [string, ...number[]]>;
/** @impl Eq<Maybe<string> | Color> */ declare const eqNested: Eq<Color | string | null>;
/** @impl Eq<{ a: string; b?: number | boolean }> */ declare const eqShape: Eq<{ a: string; b?: boolean | number }>;
/** @impl Eq<Same<P>[]> */ declare const eqSame: Eq<P[]>;
/** @impl Eq<Partial<P>> */ declare const eqMissed: Eq<Partial<Q>>; // A known miss: a mapped type isn't followed
interface Goals {
  union: Eq<string | boolean>; // => eqUnion
  tuple: Eq<[string, number?]>; // => eqTuple
  rest: Eq<readonly [string, ...number[]]>; // => eqRest
  nested: Eq<Color | string | null>; // => eqNested
  shape: Eq<{ a: string; b?: boolean | number }>; // => eqShape
  same: Eq<P[]>; // => eqSame
  missed: Eq<Partial<Q>>; // => eqMissed
}
