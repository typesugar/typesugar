// What has to be in the checked text besides the instance
import type { Kind } from "kind";
import {
  idM,
  optM,
  some,
  type Functor,
  type IdF,
  type Monad,
  type Opt,
  type OptF,
} from "../types.js";
declare function lift<F, A>(a: A, M?: Monad<F>): Kind<F, A>;
declare function none<F, A>(M?: Monad<F>): Kind<F, A>;
declare function twice<F, A>(fa: Kind<F, A>, f: (a: A) => A, M?: Functor<F>): Kind<F, A>;
declare function change<F, A, B>(fa: Kind<F, A>, f: (a: A) => B, M?: Functor<F>): Kind<F, B>;
// The instance alone isn't enough: these three are right, and TypeScript refuses them
export const a1: Opt<"a" | "b"> = lift("a", optM); // want: error
export const a2: Opt<number> = none(optM); // want: error
export const a3 = twice(some, (n) => n + 1, optM); // want: error
// With F and A, as the match of the wanted type or of an argument gives them
export const b1: Opt<"a" | "b"> = lift<OptF, "a" | "b">("a", optM);
export const b2: Opt<number> = none<OptF, number>(optM);
export const b3: Opt<[number, string]> = lift<OptF, [number, string]>([1, "a"], optM);
export const b4 = twice<OptF, number>(some, (n) => n + 1, optM);
export const b5: Opt<number> = lift<IdF, Opt<number>>(some, idM);
export const b6: Opt<"a" | "b"> = lift<OptF, "a" | "b">("c", optM); // want: error
// B is only in what the callback returns: with its parameter typed, TypeScript infers it
export const c1: Opt<string> = change(some, (n: number) => n.toFixed(), optM);
export const c2: Opt<number> = change(some, (n: number) => n.toFixed(), optM); // want: error
