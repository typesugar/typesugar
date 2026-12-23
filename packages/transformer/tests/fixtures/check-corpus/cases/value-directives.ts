// Directives in and next to a labeled block that is a value: the preprocessor moves
// the text around the block, and TypeScript parses a nested block more than once.
import "@typesugar/std/syntax/do";

export const nested = let: {
  y << [1];
  z << let: {
    // @ts-expect-error
    x << [1, 2].map((n): string => n);
  } yield: { x };
} yield: { z + y };

export const first = 1,
  // @ts-expect-error
  second: string = 2,
  // @ts-ignore: on the line of a declaration that the block is the value of
  third = let: { x << [1, 2] } yield: { x + 1 };

// @ts-ignore
export const wrong: string = 1;

export function returned() {
  return // @ts-expect-error
    let: { x << [1, 2].map((n): string => n) } yield: { x };
}

export const commented = // @ts-expect-error
  let: { x << [1, 2].map((n): string => n) } yield: { x };

/*!TS2578*/// @ts-expect-error
export const right: string = "x";
