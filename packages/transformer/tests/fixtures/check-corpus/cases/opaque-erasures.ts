// Every point where the expansion erases an @opaque or @adt type, used as
// declared: none is an error. The expanded check reads the types as declared
// and each erasure asserts its boundary (PEP-060 item 3 Q1 (b)), so B types
// every site as the source does.
import "typesugar";
import { type Option, Some, None } from "@typesugar/fp";
import { Circle, Empty, area, type Shape } from "./shapes";
import { Meters } from "./meters";

// Constructors and constants of a library @opaque type (a .d.ts in node_modules).
export const some = Some(3);
export const none: Option<number> = None;
export function half(n: number) {
  return n % 2 ? None : Some(n / 2);
}
export function wrap<T>(x: T): Option<T> {
  return Some(x);
}
export const mapped = Some(2).map((n) => n + 1);
export const total: number = half(4).fold(
  () => 0,
  (n) => n
);

// A same-project @opaque type from another file: its method call, its
// constructor and its identity accessor are erased here.
export const length = Meters(3).add(Meters(4));
export const raw: number = length.value;

// An @adt null-represented variant, imported.
export const empty: Shape = Empty;
export const shapes: Shape[] = [Circle(1), Empty];
export const sum = shapes.map(area).reduce((a, b) => a + b, 0);

// Operands that `as` would split, or that end in a comment.
declare const flag: boolean;
declare const maybe: number | undefined;
export const commented = Some(
  42 // the answer
);
export const block = Some((n: number) => {
  return n;
});
export const doubler: Option<(n: number) => number> = Some((x) => x * 2);
export const either: Option<string | number> = Some(flag ? "x" : 2);
export const fallback = Some(maybe ?? 0);
export const negated = -Meters(-1).value;
export const plus = +Meters(+1).value;
