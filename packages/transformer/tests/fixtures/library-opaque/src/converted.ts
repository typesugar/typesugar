import "typesugar";

/**
 * A distance in kilometres; a plain number at run time.
 *
 * @opaque number
 */
export interface Km {
  readonly value: number;
  plus(other: Km): Km;
}

/** Converts its argument, so its calls stay calls, here and in a consumer. */
export function Km(text: string): Km {
  return parseFloat(text) as unknown as Km;
}

export function plus(a: Km, b: Km): Km {
  return ((a as unknown as number) + (b as unknown as number)) as unknown as Km;
}
