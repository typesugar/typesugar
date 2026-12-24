// Größe, 数, 🎸: characters of two, three and four bytes before every rewritten position.
/** @typeclass */
export interface Mappable<F> {
  map<A, B>(fa: F<A>, f: (a: A) => B): F<B>;
  of<A>(a: A): F<A>;
}
export interface Pair<F, G> { both<A>(fa: F<A>, ga: G<A>): readonly [F<A>, G<F<A>>]; }
export function lift<F, A, B>(F: Mappable<F>, f: (a: A) => B): (fa: F<A>) => F<B> { return (fa) => F.map(fa, f); }
export const wrong: string = 1;
export const label = "é🎸"; export const alsoWrong: number = label;
