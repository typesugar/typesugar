// A same-project @opaque type. Its defining module sees it as declared and
// is not rewritten (transparent scope), so it converts explicitly.
import "typesugar";

/** @opaque number */
export interface Meters {
  readonly value: number;
  add(other: Meters): Meters;
}
export function Meters(n: number): Meters {
  return n as unknown as Meters;
}
export function add(a: Meters, b: Meters): Meters {
  return Meters((a as unknown as number) + (b as unknown as number));
}
