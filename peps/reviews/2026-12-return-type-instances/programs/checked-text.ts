// What has to be in the checked text besides the instance: three ways to say F
import type { Kind } from "kind";
import {
  eitherError,
  eitherMonad,
  idM,
  nullM,
  optM,
  some,
  type Either,
  type EitherF,
  type Functor,
  type Monad,
  type MonadError,
  type NullF,
  type Opt,
  type OptF,
} from "../types.js";
declare function half<F>(n: number, ME?: MonadError<F, string>): Kind<F, number>;
declare function lift<F, A>(a: A, M?: Monad<F>): Kind<F, A>;
declare function none<F, A>(M?: Monad<F>): Kind<F, A>;
declare function twice<F, A>(fa: Kind<F, A>, f: (a: A) => A, M?: Functor<F>): Kind<F, A>;
declare function change<F, A, B>(fa: Kind<F, A>, f: (a: A) => B, M?: Functor<F>): Kind<F, B>;
declare function keep<F, A>(xs: A[], f: (a: A) => boolean, M?: Monad<F>): Kind<F, A[]>;
declare function word<F, A extends string>(a: A, M?: Monad<F>): Kind<F, A>;
declare function failing<F, A, E = Error>(a: A, f: (e: E) => A, e: E, M?: Monad<F>): Kind<F, A>;
declare function same<T>(x: T): T;
declare const strings: string[];
declare const plain: { map: <A, B>(fa: Opt<A>, f: (a: A) => B) => Opt<B> };

// 1. The instance alone. These calls are right, and TypeScript refuses them.
export const a1: Opt<"a" | "b"> = lift("a", optM); // want: error
export const a2: Opt<number> = none(optM); // want: error
export const a3 = twice(some, (n) => n + 1, optM); // want: error

// 2. All type arguments, A from the wanted type. These are right too, and refused.
type Maybe = string | undefined;
export const b1: Opt<Maybe[]> = keep<OptF, Maybe>(strings, (s) => s.length > 0, optM); // want: error
export const b2: Opt<string | number> = word<OptF, string | number>("a", optM); // want: error
export const b3: Opt<number> = failing<OptF, number>(1, (e) => e.length, "bad", optM); // want: error

// 3. F alone: the call sees the function that is left once F is fixed, and TypeScript infers the rest.
type Args<T extends (...a: never[]) => unknown> = Parameters<T>;
type Result<T extends (...a: never[]) => unknown> = ReturnType<T>;
const liftO = lift as <A>(...a: Args<typeof lift<OptF, A>>) => Result<typeof lift<OptF, A>>;
const noneO = none as <A>(...a: Args<typeof none<OptF, A>>) => Result<typeof none<OptF, A>>;
const twiceO = twice as <A>(...a: Args<typeof twice<OptF, A>>) => Result<typeof twice<OptF, A>>;
const changeO = change as <A, B>(
  ...a: Args<typeof change<OptF, A, B>>
) => Result<typeof change<OptF, A, B>>;
const keepO = keep as <A>(...a: Args<typeof keep<OptF, A>>) => Result<typeof keep<OptF, A>>;
const wordO = word as <A extends string>(
  ...a: Args<typeof word<OptF, A>>
) => Result<typeof word<OptF, A>>;
const failingO = failing as <A, E = Error>(
  ...a: Args<typeof failing<OptF, A, E>>
) => Result<typeof failing<OptF, A, E>>;
export const c1: Opt<"a" | "b"> = liftO("a", optM);
export const c2: Opt<number> = noneO(optM);
export const c3: Opt<number> = twiceO(some, (n) => n + 1, optM);
export const c4: Opt<string> = changeO(some, (n) => n.toFixed(), optM);
export const c5: Opt<number> = changeO(some, same, optM);
export const c6: Opt<string> = changeO(some, (n) => n.toFixed(), plain);
export const c7: Opt<Maybe[]> = keepO(strings, (s) => s.length > 0, optM);
export const c8: Opt<string | number> = wordO("a", optM);
export const c9: Opt<number> = failingO(1, (e) => e.length, "bad", optM);
export const c10: Opt<Opt<number>> = liftO(some, optM);
export const c11: Opt<number> = changeO(some, (n) => n.toFixed(), optM); // want: error
export const c12: Opt<"a" | "b"> = liftO("c", optM); // want: error
export const c13 = changeO(some, (n) => n.nope, optM); // want: error
export const c14 = liftO(4, idM); // want: error

// The copied type parameters: a constraint that names F gets the chosen one, `const` stays, and a name that the caller has is changed
declare function pair<F, A, FA extends Kind<F, A>>(fa: FA, a: A, M?: Monad<F>): Kind<F, FA>;
declare function exact<F, const A>(a: A, M?: Monad<F>): Kind<F, A>;
export const e1: Opt<Opt<number>> = (
  pair as <A, FA extends Kind<OptF, A>>(
    ...a: Args<typeof pair<OptF, A, FA>>
  ) => Result<typeof pair<OptF, A, FA>>
)(some, 1, optM);
const exactO = (
  exact as <const A>(...a: Args<typeof exact<OptF, A>>) => Result<typeof exact<OptF, A>>
)(["a", 1], optM);
export const e2: Opt<readonly ["a", 1]> = exactO;
export function e3<A>(_: A): Either<A, number> {
  const liftE = lift as <A1>(
    ...a: Args<typeof lift<EitherF<A>, A1>>
  ) => Result<typeof lift<EitherF<A>, A1>>;
  return liftE(1, eitherMonad<A>());
}

// 4. What this form can't say, so these calls keep their type arguments: an overloaded function, and a type predicate
declare function over<F, A>(a: A, M?: Monad<F>): Kind<F, A>;
declare function over<F, A>(a: A | string, M?: Monad<F>): Kind<F, string>;
const overO = over as <A>(...a: Args<typeof over<OptF, A>>) => Result<typeof over<OptF, A>>;
export const f1: Opt<number> = over<OptF, number>(1, optM);
export const f2: Opt<number> = overO(1, optM); // want: error
declare function all<F, A, B extends A>(
  fa: Kind<F, A>,
  g: (a: A) => a is B,
  M?: Functor<F>
): fa is Kind<F, B>;
const allN = all as <A, B extends A>(
  ...a: Args<typeof all<NullF, A, B>>
) => Result<typeof all<NullF, A, B>>;
declare const either: string | number | null;
const isString = (x: string | number): x is string => typeof x === "string";
if (all<NullF, string | number, string>(either, isString, nullM)) g1(either);
if (allN(either, isString, nullM)) g1(either); // want: error
declare function g1(x: string | null): void;

// With F as the only type parameter, writing it is the same
export const d1: Either<string, number> = half<EitherF<string>>(4, eitherError());
export const d2: Either<string, string> = half<EitherF<string>>(4, eitherError()); // want: error

// In another generic call, and what an `async` callback wants
declare function fold<E, A>(x: Either<E, A>, f: (e: E) => number, g: (a: A) => number): number;
export const h1: number = fold(
  half<EitherF<string>>(4, eitherError()),
  (e) => e.length,
  (n) => n
);
export const h2: Promise<number | null>[] = [1].map(async () => one<NullF>(nullM));
// The place of the call wants an `Option<Either<…>>`: leaving out its `null` for Either would be wrong
export const h3: Either<string, number> | null = noneN(nullM);
export const h4: Either<string, number> | null = liftN({ e: "", a: 1 }, nullM);
// TypeScript has narrowed `narrowed` to a number, and still takes it for an `F<A>` of the declared type
const narrowed: number | null = 4;
export const h5: number | null = changeN(narrowed, (n) => n + 1, nullM);
declare function one<F>(M?: Monad<F>): Kind<F, number>;
declare const noneN: <A>(...a: Args<typeof none<NullF, A>>) => Result<typeof none<NullF, A>>;
declare const liftN: <A>(...a: Args<typeof lift<NullF, A>>) => Result<typeof lift<NullF, A>>;
declare const changeN: <A, B>(
  ...a: Args<typeof change<NullF, A, B>>
) => Result<typeof change<NullF, A, B>>;
