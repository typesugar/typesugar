import "typesugar";

/**
 * A length in metres; a plain number at run time.
 *
 * @opaque number
 */
export interface Meters {
  readonly value: number;
  add(other: Meters): Meters;
  scale(by: number): Meters;
}

/**
 * A number is one already.
 *
 * @opaque-identity
 */
export function Meters(n: number): Meters {
  return n as unknown as Meters;
}

// The defining module sees the type as declared and is not rewritten
// (transparent scope), so it converts to the representation explicitly.
const metres = (m: Meters): number => m as unknown as number;

export function add(a: Meters, b: Meters): Meters {
  return Meters(metres(a) + metres(b));
}

export function scale(m: Meters, by: number): Meters {
  return Meters(metres(m) * by);
}
