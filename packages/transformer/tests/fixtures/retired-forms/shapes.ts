import { match } from "@typesugar/std";

export type Shape =
  | { kind: "circle"; r: number }
  | { kind: "rect"; w: number; h: number }
  | { kind: "dot" };

export function area(shape: Shape): number {
  return match(shape, {
    circle: ({ r }) => 3 * r * r,
    // Width by height.
    rect: (s) => s.w * s.h,
    dot: () => 0,
  });
}

/** Its type comes from the match, so `fix` leaves it to a person. */
export const corners = (shape: Shape) => match(shape, { rect: () => 4, _: () => 0 });

export const size = (n: number): string => match(n, { 0: () => "none", 1: () => "one", _: (x) => `${x}` });
