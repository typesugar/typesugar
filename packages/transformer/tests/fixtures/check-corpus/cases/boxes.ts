// Helper module for opaque-missed.ts and opaque-narrowing.ts: a generic
// @opaque type with an identity accessor, and the uses of it that can't be
// erased inside its own module (PEP-060 item 3 W2).
import "typesugar";

/** @opaque A */
export interface Box<A> {
  value: A;
  /** No companion function: nothing to call in its place. */
  describe(): string;
}
export function Box<A>(a: A): Box<A> {
  return a as unknown as Box<A>;
}

/** @opaque A */
export interface Ref<A> {
  value: A;
  /** A property, so `A` is invariant. */
  readonly includes: (a: A) => boolean;
}
export function Ref<A>(a: A): Ref<A> {
  return a as unknown as Ref<A>;
}
export function includes<A>(r: Ref<A>, a: A): boolean {
  return (r as unknown as A) === a;
}

export const inside = Box(1)./*!TS9228@expanded*/value;
export const converted = (b: Box<number>): number => b as unknown as number;

/** @opaque string */
export interface Name {
  /** The representation's own: there at run time. */
  readonly length: number;
  shout(): Name;
}
export function Name(s: string): Name {
  return s as unknown as Name;
}
export function shout(n: Name): Name {
  return Name((n as unknown as string).toUpperCase());
}
export const size = Name("ab").length;
export const loud = () => Name("ab")./*!TS9228@expanded*/shout();

/** Another type of the same name: its members are its own. */
export function label(text: string) {
  interface Name {
    shout: string;
  }
  const own: Name = { shout: text };
  return own.shout;
}
