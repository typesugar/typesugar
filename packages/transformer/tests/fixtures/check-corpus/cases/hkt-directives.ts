// A directive in the arguments of `F<…>`, and a template that doesn't parse as written.
import "@typesugar/std/syntax/do";

export interface Mapped<F> {
  map<A, B>(
    fa: F<
      // @ts-ignore
      A
    >,
    f: (a: A) => B
  ): F<B>;
}

export const label = `total ${let: { a << [1, 2] } yield: { a + 1 }} items`;

// @ts-ignore
export const wrong: string = 1;
