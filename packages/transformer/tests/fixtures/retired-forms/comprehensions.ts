import "@typesugar/std/syntax/do";

export const sums = (xs: number[]): number[] =>
  let: {
    x << xs;
    y << [x, x * 10];
  }
  yield: { x + y }

export const both = (): Promise<number> =>
  all: {
    a << Promise.resolve(1);
    b << Promise.resolve(2);
  }
  yield: { a + b }
