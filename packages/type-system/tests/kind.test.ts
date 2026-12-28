/**
 * `Kind<F, A>` to TypeScript itself, without the transformer: what a project with plain `tsc` sees.
 */
import { describe, expect, it } from "vitest";
import { typeErrorsOf } from "./helpers.js";

const PRELUDE = `
import type { ArrayF, HigherKinded, Kind, PromiseF, TypeFunction } from "@typesugar/type-system";
interface Either<E, A> { readonly left?: E; readonly right?: A }
interface EitherF<E> extends TypeFunction { readonly _: Either<E, this["__kind__"]> }
interface MaybeF extends TypeFunction { readonly _: this["__kind__"] | null }
interface Functor<F> extends HigherKinded<F> { readonly map: <A, B>(fa: Kind<F, A>, f: (a: A) => B) => Kind<F, B> }
interface Applicative<F> extends Functor<F> { readonly pure: <A>(a: A) => Kind<F, A> }
interface Monad<F> extends Applicative<F> { readonly flatMap: <A, B>(fa: Kind<F, A>, f: (a: A) => Kind<F, B>) => Kind<F, B> }
interface MonadError<F, E> extends Monad<F> { readonly raiseError: <A>(e: E) => Kind<F, A> }
declare const arrays: Monad<ArrayF>;
declare const promises: Monad<PromiseF>;
declare const maybes: Monad<MaybeF>;
declare function eithers<E>(): MonadError<EitherF<E>, E>;
declare function lift<F>(n: number, F: Applicative<F>): Kind<F, number>;
declare function half<F>(n: number, F: MonadError<F, string>): Kind<F, number>;
declare function traverse<F>(F: Applicative<F>): <A, B>(xs: A[], f: (a: A) => Kind<F, B>) => Kind<F, B[]>;
`;

/** The errors of each program, in one check. */
function errorsOf(programs: Record<string, string>): Record<string, string[]> {
  const names = Object.keys(programs);
  const errors = typeErrorsOf(names.map((name) => `${PRELUDE}\n${programs[name]}\nexport {};`));
  return Object.fromEntries(names.map((name, i) => [name, errors[i]]));
}

describe("Kind<F, A> once F is known", () => {
  const right = {
    "is the type itself": `const xs: number[] = [] as Kind<ArrayF, number>; const ys: Kind<ArrayF, number> = [1];`,
    "with a parameter of its own": `const e: Either<string, number> = {} as Kind<EitherF<string>, number>;`,
    "that is a union with null": `const m: number | null = {} as Kind<MaybeF, number>; const n: Kind<MaybeF, number> = null;`,
    "as the result of a generic function": `const p: Promise<number> = lift(4, promises); const m: number | null = lift(4, maybes);`,
    "from an instance that a function gives": `const e: Either<string, number> = half(4, eithers<string>());`,
    "from an F that is written": `const xs: number[] = lift<ArrayF>(4, arrays);`,
    "in what a callback takes": `const xs: string[] = arrays.map([1], (n) => n.toFixed());`,
    "in what a callback gives": `const p: Promise<string[]> = traverse(promises)([1], async (n) => n.toFixed());`,
    "for an instance that is an object of its own": `
      const mine = { map: <A, B>(xs: A[], f: (a: A) => B): B[] => xs.map(f), pure: <A>(a: A): A[] => [a] };
      const xs: number[] = lift<ArrayF>(4, mine);`,
  };
  const errors = errorsOf(right);
  it.each(Object.keys(right))("%s", (name) => expect(errors[name]).toEqual([]));
});

describe("Kind<F, A> while F is open", () => {
  const right = {
    "goes through a typeclass's methods": `
      export function f<F>(M: Monad<F>, fa: Kind<F, number>): Kind<F, string> {
        return M.flatMap(fa, (n) => M.map(M.pure(n + 1), (m) => m.toFixed()));
      }
      const xs: string[] = f(arrays, [1]);`,
    "is given to a function that asks for less": `
      export function f<F>(M: Monad<F>): Kind<F, number> { return lift(4, M); }`,
    nests: `
      export function f<F, G>(F: Monad<F>, G: Monad<G>, x: Kind<F, Kind<G, number>>): Kind<F, Kind<G, string>> {
        return F.map(x, (g) => G.map(g, (n) => n.toFixed()));
      }
      const p: Promise<string[]> = f(promises, arrays, Promise.resolve([1]));`,
  };
  const errors = errorsOf(right);
  it.each(Object.keys(right))("%s", (name) => expect(errors[name]).toEqual([]));
});

describe("a mistake is an error", () => {
  const wrong = {
    "another element": [`const xs: string[] = lift(4, arrays);`, "'number'"],
    "another type constructor": [`const xs: number[] = lift(4, promises);`, "Promise<number>"],
    "another error type": [
      `const e: Either<number, number> = half(4, eithers<string>());`,
      "'string'",
    ],
    "something that is no type function": [`const x: Kind<string, number> = "a";`, "__kind__"],
    "a union with one of those": [`const x: Kind<ArrayF | string, number> = [1];`, "'number'"],
    "an instance of another one": [`const m: Monad<ArrayF> = promises;`, "Monad<PromiseF>"],
    "an open F taken for a type": [
      `export function f<F>(M: Monad<F>): number[] { return M.pure(1); }`,
      "Kind<F, number>",
    ],
  } as const;
  const errors = errorsOf(
    Object.fromEntries(Object.entries(wrong).map(([name, [program]]) => [name, program]))
  );
  it.each(Object.entries(wrong))("%s", (name, [, says]) => {
    expect(errors[name]).toHaveLength(1);
    expect(errors[name][0]).toContain(says);
  });
});
